import * as Y from 'yjs';
import { CLIENT_HEADER, CLIENT_PROTOCOL_HEADER } from '@ez/version';
import { getCorsHeaders } from '../http/cors.ts';
import { ApiError } from '../http/errors.ts';
import { requireActiveSession } from '../auth/session-store.ts';
import { ANONYMOUS_FRUITS } from '../../../../packages/editor/src/basic/anonymous-author.ts';
import { supabaseRest } from '../supabase/client.ts';
import type { Env, RequestContext, StoredSession } from '../types.ts';
import { loadPageAccess } from './access.ts';
import { clientIdAuthor } from './client-ids.ts';
import { getLinkVisitorSession, readLinkKeyHash, readVanityRoute } from './links.ts';

/**
 * Live editing for one Blank page: a WebSocket room in a Durable Object per page.
 *
 * The Worker authorizes every connection as the signed-in account (session cookie, app
 * origin, and the same access check as the document routes), then hands the room only the
 * identity it needs. The room relays three things: collaborators' cursors, document updates
 * the Worker has already validated and stored, and drafts.
 *
 * A draft is an editor's edit sent through the room as it is typed, so other editors see the
 * text at once instead of when the stored update arrives (issue #72). The room checks that a
 * draft is a small update to the page's two plain texts, and relays it only from and to
 * editors and the owner. Clients never store a draft: the same edit still goes through the
 * validated document routes, and the stored copy is what reaches IndexedDB and the database.
 * View-only sockets get no drafts, only the new seq of stored updates, and pull those through
 * the document route, which checks their access again; editors get the bytes.
 *
 * People editing through a link join as guests at `/links/<page>/live`, with or without an
 * account. They see where the others are but not who they are, and others see them under the
 * fruit name their edits carry. A view-only link has no seat here: a public page can have any
 * number of readers.
 */

const LIVE_PATH = /^\/(pages|links)\/([^/]+)\/live$/;
/**
 * The subprotocol a link visitor's app speaks. A browser cannot set headers on a WebSocket, and
 * an unlisted link's key must not be in a URL, so it offers the key as a second one, `key.<key>`.
 */
export const LINK_SUBPROTOCOL = 'blank-link';
const IDENTITY_HEADER = 'x-ez-live-identity';
/** A connection is authorized for this long, then reconnects and is checked again. */
export const LIVE_AUTH_TTL_MS = 5 * 60_000;
export const MAX_ROOM_CONNECTIONS = 50;
/** Sockets one account may hold in one room; a newer one closes the oldest beyond this. */
export const MAX_ACCOUNT_CONNECTIONS = 5;
/** Seats guests may take in one room, so a public page always has room for its owner. */
export const MAX_GUEST_CONNECTIONS = 20;
const MAX_CLIENT_MESSAGE_LENGTH = 1024;
/** A draft's update, base64. Matches the app's 12 KiB draft limit with room for JSON. */
const MAX_DRAFT_MESSAGE_LENGTH = 17 * 1024;
const DRAFT_BURST = 60;
const DRAFT_PER_SECOND = 40;
const MAX_CURSOR_LENGTH = 256;
const CURSOR_BURST = 40;
const CURSOR_PER_SECOND = 20;
const NAME_MAX_LENGTH = 40;
/** The latest seq the database can hold; asks for no updates, only access and head. */
const ACCESS_ONLY_SINCE = '9007199254740991';

/** Close codes the app understands. */
export const LIVE_CLOSE = {
	/** The authorization window ended; reconnect to be checked again. */
	reauthorize: 4401,
	/** Sharing changed; reconnect, and refresh the page's permissions. */
	accessChanged: 4403,
	/** The page was deleted. */
	gone: 4404,
	/** The room is full, or this account has too many sockets in it. */
	full: 4429,
	/** The client broke the protocol. */
	invalid: 4400
} as const;

/** Colors for collaborators' cursors, readable on light and dark backgrounds. */
const CURSOR_COLORS = [
	'#d94f45',
	'#2f7fd1',
	'#2e9c5b',
	'#b5651d',
	'#8a56c9',
	'#c2417f',
	'#16867f',
	'#7a7f12'
] as const;

export type LiveRole = 'owner' | 'edit' | 'view';

export interface LiveIdentity {
	pageId: string;
	ownerId: string;
	userId: string;
	role: LiveRole;
	name: string;
	color: string;
	head: string;
	expiresAt: number;
	/** Came by link. */
	guest?: boolean;
}

export interface LiveCursor {
	start: string;
	end: string;
}

export type LiveRoomCommand =
	| { type: 'update'; seq: string; update: string }
	| { type: 'reauthorize'; scope: 'shared' | 'all' };

export function isPageLivePath(path: string) {
	return LIVE_PATH.test(path);
}

/**
 * Version headers for a live request. A browser cannot set headers on a WebSocket, so the
 * app sends the same claims as query parameters.
 */
export function liveVersionHeaders(url: URL) {
	const headers = new Headers();
	const client = url.searchParams.get('client');
	const protocol = url.searchParams.get('protocol');
	if (client !== null) headers.set(CLIENT_HEADER, client);
	if (protocol !== null) headers.set(CLIENT_PROTOCOL_HEADER, protocol);
	return headers;
}

export async function handlePageLive(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string
): Promise<Response> {
	if (request.method !== 'GET') throw new ApiError(405, 'Method not allowed.');
	if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
		throw new ApiError(426, 'Expected a WebSocket upgrade.');
	}
	// Browsers always send Origin on a WebSocket handshake. Requiring an app origin stops
	// another site from opening a socket with this user's cookies.
	if (
		!request.headers.get('origin') ||
		!getCorsHeaders(request, env).has('access-control-allow-origin')
	) {
		throw new ApiError(403, 'App origin is not allowed.');
	}
	const [, via, page] = LIVE_PATH.exec(path)!;
	const pageId = decodePageId(page!);
	if (!env.PAGE_LIVE) throw new ApiError(404, 'Live editing is not configured.');
	const identity =
		via === 'links'
			? await linkIdentity(request, env, context, pageId)
			: await accountIdentity(env, context, pageId);
	// A fresh request: nothing from the browser reaches the room except the upgrade.
	const response = await env.PAGE_LIVE.get(env.PAGE_LIVE.idFromName(pageId)).fetch(
		'https://page-live/connect',
		{ headers: { upgrade: 'websocket', [IDENTITY_HEADER]: JSON.stringify(identity) } }
	);
	if (via !== 'links' || !response.webSocket) return response;
	// A browser drops the connection unless one of the subprotocols it offered is accepted.
	return new Response(null, {
		status: 101,
		webSocket: response.webSocket,
		headers: { 'sec-websocket-protocol': LINK_SUBPROTOCOL }
	});
}

async function linkIdentity(
	request: Request,
	env: Env,
	context: RequestContext,
	pageId: string
): Promise<LiveIdentity> {
	const params = new URL(request.url).searchParams;
	const offered = (request.headers.get('sec-websocket-protocol') ?? '').split(/,\s*/);
	if (!offered.includes(LINK_SUBPROTOCOL)) throw new ApiError(400, 'Invalid page link request.');
	const key = offered.find((value) => value.startsWith('key.'))?.slice('key.'.length) ?? null;
	const link = { route: readVanityRoute(params), keyHash: await readLinkKeyHash(request, key) };
	const active = await getLinkVisitorSession(env, context);
	const access = await loadPageAccess(env, active, { id: pageId, link });
	if (access.role === 'view') throw new ApiError(403, 'This page link is view only.');
	const guest = access.role !== 'owner';
	const userId = active?.userId ?? (await clientIdAuthor(null, context));
	const fruit = params.get('name') ?? '';
	return {
		pageId,
		ownerId: access.ownerId,
		userId,
		role: access.role,
		name: !guest
			? liveDisplayName(active!)
			: (ANONYMOUS_FRUITS as readonly string[]).includes(fruit)
				? `Anonymous ${fruit}`
				: 'Anonymous',
		color: liveColor(userId),
		head: access.headSeq,
		expiresAt: Date.now() + LIVE_AUTH_TTL_MS,
		guest
	};
}

async function accountIdentity(
	env: Env,
	context: RequestContext,
	pageId: string
): Promise<LiveIdentity> {
	const active = await requireActiveSession(env, context);
	const access = await supabaseRest<{
		page_id: string;
		owner_id: string;
		role: LiveRole;
		enabled: boolean;
		head_seq: string;
	}>(env, active, '/rpc/get_page_doc', {
		method: 'POST',
		schema: 'blank',
		body: {
			p_page_id: pageId,
			p_since_seq: ACCESS_ONLY_SINCE,
			p_worker_key: env.CRDT_WORKER_KEY
		}
	});
	if (
		!access ||
		access.page_id !== pageId ||
		(access.role !== 'owner' && access.role !== 'edit' && access.role !== 'view') ||
		typeof access.owner_id !== 'string' ||
		!/^\d+$/.test(String(access.head_seq))
	) {
		throw new ApiError(502, 'Invalid page access response.');
	}
	if (!access.enabled) throw new ApiError(409, 'Page document is not seeded yet.');

	return {
		pageId,
		ownerId: access.owner_id,
		userId: active.userId,
		role: access.role,
		name: liveDisplayName(active),
		color: liveColor(active.userId),
		head: String(access.head_seq),
		expiresAt: Date.now() + LIVE_AUTH_TTL_MS
	};
}

/** Tells a page's room something happened. Best effort: live updates are an optimization. */
export async function notifyLiveRoom(env: Env, pageId: string, command: LiveRoomCommand) {
	if (!env.PAGE_LIVE) return;
	try {
		const response = await env.PAGE_LIVE.get(env.PAGE_LIVE.idFromName(pageId)).fetch(
			'https://page-live/command',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(command)
			}
		);
		await response.body?.cancel();
	} catch (error) {
		console.warn(`Live room notice failed for page ${pageId}.`, error);
	}
}

/**
 * The name collaborators see on this account's cursor. A name that is an email address
 * shows only the part before the @, so recipients of a page do not learn each other's
 * addresses from it.
 */
export function liveDisplayName(session: Pick<StoredSession, 'displayName' | 'username'>) {
	for (const candidate of [session.displayName, session.username]) {
		const value = candidate?.replace(/\s+/g, ' ').trim();
		if (!value) continue;
		const name = /^[^@\s]+@[^@\s]+$/.test(value) ? value.slice(0, value.indexOf('@')) : value;
		return Array.from(name).slice(0, NAME_MAX_LENGTH).join('');
	}
	return 'Collaborator';
}

export function liveColor(userId: string) {
	let hash = 0x811c9dc5;
	for (let index = 0; index < userId.length; index += 1) {
		hash = Math.imul(hash ^ userId.charCodeAt(index), 0x01000193);
	}
	return CURSOR_COLORS[(hash >>> 0) % CURSOR_COLORS.length]!;
}

function decodePageId(value: string) {
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
		throw new ApiError(400, 'Invalid page id.');
	}
	return value.toLowerCase();
}

// ---------------------------------------------------------------------------------------
// The room

export interface LiveSocket {
	send(message: string): void;
	close(code?: number, reason?: string): void;
	serializeAttachment(value: unknown): void;
	deserializeAttachment(): unknown;
}

export interface LiveRoomHost {
	sockets(): LiveSocket[];
	now(): number;
	getAlarm(): number | null | Promise<number | null>;
	setAlarm(at: number): void | Promise<void>;
}

interface Connection extends LiveIdentity {
	id: string;
	connectedAt: number;
	cursor: LiveCursor | null;
	tokens: number;
	tokensAt: number;
	draftTokens?: number;
	draftTokensAt?: number;
}

type Entry = { socket: LiveSocket; connection: Connection };

/** Room logic, separate from the Durable Object so it runs in tests. */
export class LiveRoomCore {
	private readonly host: LiveRoomHost;

	constructor(host: LiveRoomHost) {
		this.host = host;
	}

	async connect(socket: LiveSocket, identity: LiveIdentity) {
		const now = this.host.now();
		let others = this.sweep().filter((entry) => entry.socket !== socket);
		// Oldest first, so a tie on the clock still closes the socket that arrived first.
		const mine = others
			.filter((entry) => entry.connection.userId === identity.userId)
			.sort((a, b) => a.connection.connectedAt - b.connection.connectedAt);
		const evicted = new Set<Entry>();
		for (const entry of mine.slice(0, Math.max(0, mine.length - (MAX_ACCOUNT_CONNECTIONS - 1)))) {
			evicted.add(entry);
		}
		if (evicted.size > 0) {
			others = others.filter((entry) => !evicted.has(entry));
			for (const entry of evicted) {
				closeQuietly(entry.socket, LIVE_CLOSE.full, 'Too many connections for this account.');
				markClosed(entry.socket, entry.connection);
				sendAll(others, { type: 'leave', id: entry.connection.id });
			}
		}
		const guests = others.filter((entry) => entry.connection.guest).length;
		if (
			others.length >= MAX_ROOM_CONNECTIONS ||
			(identity.guest && guests >= MAX_GUEST_CONNECTIONS)
		) {
			closeQuietly(socket, LIVE_CLOSE.full, 'Room is full.');
			return;
		}
		const connection: Connection = {
			...identity,
			id: crypto.randomUUID(),
			connectedAt: now,
			cursor: null,
			tokens: CURSOR_BURST,
			tokensAt: now
		};
		socket.serializeAttachment(connection);
		sendQuietly(socket, {
			type: 'welcome',
			self: connection.id,
			role: connection.role,
			ownerId: connection.guest ? '' : connection.ownerId,
			head: connection.head,
			peers: others.map(({ connection: peer }) => publicPeer(peer, connection))
		});
		for (const { socket: other, connection: viewer } of others) {
			sendQuietly(other, { type: 'join', peer: publicPeer(connection, viewer) });
		}
		await this.scheduleAlarm(connection.expiresAt);
	}

	async message(socket: LiveSocket, raw: string | ArrayBuffer) {
		const connection = readConnection(socket);
		if (!connection) return;
		const now = this.host.now();
		if (connection.expiresAt <= now) {
			this.sweep();
			return;
		}
		if (typeof raw !== 'string' || raw.length > MAX_DRAFT_MESSAGE_LENGTH) {
			this.end({ socket, connection }, LIVE_CLOSE.invalid, 'Invalid message.');
			return;
		}
		let message: unknown;
		try {
			message = JSON.parse(raw);
		} catch {
			this.end({ socket, connection }, LIVE_CLOSE.invalid, 'Invalid message.');
			return;
		}
		if (!message || typeof message !== 'object') return;
		const type = (message as { type?: unknown }).type;
		if (type === 'draft') {
			this.draft(socket, connection, (message as { update?: unknown }).update, now);
			return;
		}
		if (raw.length > MAX_CLIENT_MESSAGE_LENGTH) {
			this.end({ socket, connection }, LIVE_CLOSE.invalid, 'Invalid message.');
			return;
		}
		if (type !== 'cursor') return;
		// View-only collaborators follow along but do not place a cursor.
		if (connection.role === 'view') return;
		const cursor = readCursor((message as { cursor?: unknown }).cursor);
		if (cursor === undefined) {
			this.end({ socket, connection }, LIVE_CLOSE.invalid, 'Invalid cursor.');
			return;
		}
		connection.tokens = Math.min(
			CURSOR_BURST,
			connection.tokens + ((now - connection.tokensAt) / 1000) * CURSOR_PER_SECOND
		);
		connection.tokensAt = now;
		if (connection.tokens < 1) return;
		connection.tokens -= 1;
		connection.cursor = cursor;
		socket.serializeAttachment(connection);
		this.broadcast({ type: 'cursor', id: connection.id, cursor }, socket);
	}

	/** Relays an editor's draft to the other editors, after checking what it is. */
	private draft(socket: LiveSocket, connection: Connection, update: unknown, now: number) {
		// View-only collaborators cannot edit, so they have nothing to draft.
		if (connection.role === 'view') return;
		if (typeof update !== 'string' || !isPageDraft(update)) {
			this.end({ socket, connection }, LIVE_CLOSE.invalid, 'Invalid draft.');
			return;
		}
		const tokens = Math.min(
			DRAFT_BURST,
			(connection.draftTokens ?? DRAFT_BURST) +
				((now - (connection.draftTokensAt ?? now)) / 1000) * DRAFT_PER_SECOND
		);
		connection.draftTokensAt = now;
		// Over the rate, a draft is dropped: the stored update still reaches everyone.
		if (tokens < 1) {
			connection.draftTokens = tokens;
			socket.serializeAttachment(connection);
			return;
		}
		connection.draftTokens = tokens - 1;
		socket.serializeAttachment(connection);
		const data = JSON.stringify({ type: 'draft', id: connection.id, update });
		for (const entry of this.sweep()) {
			if (entry.socket === socket || entry.connection.role === 'view') continue;
			sendQuietly(entry.socket, data);
		}
	}

	/** The client went away. */
	closed(socket: LiveSocket) {
		const connection = readConnection(socket);
		if (!connection) return;
		markClosed(socket, connection);
		this.broadcast({ type: 'leave', id: connection.id }, socket);
	}

	async command(command: unknown) {
		if (!command || typeof command !== 'object') return;
		const { type } = command as { type?: unknown };
		if (type === 'update') {
			const { seq, update } = command as { seq?: unknown; update?: unknown };
			if (typeof seq !== 'string' || !/^\d+$/.test(seq) || typeof update !== 'string') return;
			const notice = JSON.stringify({ type: 'notice', seq });
			const full = JSON.stringify({ type: 'update', seq, update });
			for (const { socket, connection } of this.sweep()) {
				sendQuietly(socket, connection.role === 'view' ? notice : full);
			}
			return;
		}
		if (type === 'reauthorize') {
			const all = (command as { scope?: unknown }).scope === 'all';
			for (const entry of this.sweep()) {
				if (all) this.end(entry, LIVE_CLOSE.gone, 'The page is no longer available.');
				else if (entry.connection.userId !== entry.connection.ownerId) {
					this.end(entry, LIVE_CLOSE.accessChanged, 'Sharing changed.');
				}
			}
		}
	}

	/** Ends connections whose authorization ran out, so they reconnect and are checked. */
	async alarm() {
		const live = this.sweep();
		const next = live.reduce<number | null>(
			(soonest, { connection }) =>
				soonest === null || connection.expiresAt < soonest ? connection.expiresAt : soonest,
			null
		);
		if (next !== null) await this.host.setAlarm(next);
	}

	/** Closes expired connections and returns the rest. */
	private sweep(): Entry[] {
		const now = this.host.now();
		const live: Entry[] = [];
		const expired: Entry[] = [];
		for (const socket of this.host.sockets()) {
			const connection = readConnection(socket);
			if (!connection) continue;
			(connection.expiresAt > now ? live : expired).push({ socket, connection });
		}
		for (const entry of expired) {
			closeQuietly(entry.socket, LIVE_CLOSE.reauthorize, 'Reconnect to continue.');
			markClosed(entry.socket, entry.connection);
			sendAll(live, { type: 'leave', id: entry.connection.id });
		}
		return live;
	}

	/** Closes one connection from the server side and tells the others it left. */
	private end(entry: Entry, code: number, reason: string) {
		closeQuietly(entry.socket, code, reason);
		markClosed(entry.socket, entry.connection);
		this.broadcast({ type: 'leave', id: entry.connection.id }, entry.socket);
	}

	private broadcast(message: unknown, except?: LiveSocket) {
		sendAll(
			this.sweep().filter((entry) => entry.socket !== except),
			message
		);
	}

	private async scheduleAlarm(at: number) {
		const current = await this.host.getAlarm();
		if (current !== null && current <= at) return;
		await this.host.setAlarm(at);
	}
}

function sendAll(entries: Entry[], message: unknown) {
	const data = JSON.stringify(message);
	for (const { socket } of entries) sendQuietly(socket, data);
}

function markClosed(socket: LiveSocket, connection: Connection) {
	try {
		socket.serializeAttachment({ ...connection, closed: true });
	} catch {
		// A closed socket drops out of the room on its own.
	}
}

/** How one connection shows to another. A link names nobody, so a guest gets no names. */
function publicPeer(connection: Connection, viewer: Connection) {
	const named = !viewer.guest || connection.guest;
	return {
		id: connection.id,
		name: named ? connection.name : connection.role === 'owner' ? 'Page owner' : 'Collaborator',
		color: connection.color,
		role: connection.role,
		cursor: connection.cursor
	};
}

function readConnection(socket: LiveSocket): Connection | null {
	try {
		const value = socket.deserializeAttachment() as (Connection & { closed?: boolean }) | null;
		return value && typeof value === 'object' && typeof value.id === 'string' && !value.closed
			? value
			: null;
	} catch {
		return null;
	}
}

/** A cursor is two encoded Yjs positions, or null. Returns undefined when invalid. */
function readCursor(value: unknown): LiveCursor | null | undefined {
	if (value === null) return null;
	if (!value || typeof value !== 'object') return undefined;
	const { start, end } = value as { start?: unknown; end?: unknown };
	const valid = (part: unknown): part is string =>
		typeof part === 'string' &&
		part.length > 0 &&
		part.length <= MAX_CURSOR_LENGTH &&
		/^[A-Za-z0-9+/]+={0,2}$/.test(part);
	return valid(start) && valid(end) ? { start, end } : undefined;
}

/**
 * A draft must be what a page edit can be: inserts of plain text into the page's `content` or
 * `title` and deletions, as the document routes allow. Anything else, such as formatting, maps
 * or embedded types, is refused.
 */
export function isPageDraft(base64: string) {
	if (base64.length === 0 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
		return false;
	}
	try {
		const binary = atob(base64);
		const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
		const { structs } = Y.decodeUpdate(bytes);
		for (const struct of structs) {
			if (!(struct instanceof Y.Item)) continue;
			if (struct.parentSub !== null) return false;
			// A decoded item names its root type by name; positions inside one carry an id.
			const parent = struct.parent as unknown;
			if (typeof parent === 'string' && parent !== 'content' && parent !== 'title') return false;
			const content = struct.content;
			if (!(content instanceof Y.ContentString || content instanceof Y.ContentDeleted)) {
				return false;
			}
		}
		return true;
	} catch {
		return false;
	}
}

function sendQuietly(socket: LiveSocket, message: unknown) {
	try {
		socket.send(typeof message === 'string' ? message : JSON.stringify(message));
	} catch {
		// A socket that is closing misses this message; it reconnects and catches up.
	}
}

function closeQuietly(socket: LiveSocket, code: number, reason: string) {
	try {
		socket.close(code, reason);
	} catch {
		// Already closed.
	}
}

function readIdentity(value: string | null): LiveIdentity | null {
	if (!value) return null;
	try {
		const identity = JSON.parse(value) as LiveIdentity;
		return identity &&
			typeof identity.pageId === 'string' &&
			typeof identity.ownerId === 'string' &&
			typeof identity.userId === 'string' &&
			(identity.role === 'owner' || identity.role === 'edit' || identity.role === 'view') &&
			typeof identity.name === 'string' &&
			typeof identity.color === 'string' &&
			typeof identity.head === 'string' &&
			typeof identity.expiresAt === 'number'
			? identity
			: null;
	} catch {
		return null;
	}
}

/**
 * One room per page, reachable only through the Worker's PAGE_LIVE binding. It uses the
 * hibernation API, so idle rooms cost nothing between messages.
 */
export class PageLiveRoom {
	private readonly state: DurableObjectState;
	private readonly core: LiveRoomCore;

	constructor(state: DurableObjectState) {
		this.state = state;
		state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
		this.core = new LiveRoomCore({
			sockets: () => state.getWebSockets(),
			now: () => Date.now(),
			getAlarm: () => state.storage.getAlarm(),
			setAlarm: (at) => state.storage.setAlarm(at)
		});
	}

	async fetch(request: Request) {
		const url = new URL(request.url);
		if (url.pathname === '/connect') {
			const identity = readIdentity(request.headers.get(IDENTITY_HEADER));
			if (!identity || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
				return new Response(null, { status: 400 });
			}
			const [client, server] = Object.values(new WebSocketPair());
			this.state.acceptWebSocket(server!);
			await this.core.connect(server!, identity);
			return new Response(null, { status: 101, webSocket: client });
		}
		if (url.pathname === '/command' && request.method === 'POST') {
			await this.core.command(await request.json().catch(() => null));
			return new Response(null, { status: 204 });
		}
		return new Response(null, { status: 404 });
	}

	async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
		await this.core.message(socket, message);
	}

	async webSocketClose(socket: WebSocket, code: number) {
		this.core.closed(socket);
		closeQuietly(socket, code === 1005 || code === 1006 ? 1000 : code, 'Closed.');
	}

	async webSocketError(socket: WebSocket) {
		this.core.closed(socket);
	}

	async alarm() {
		await this.core.alarm();
	}
}
