import type { BrowserContext, Page, Route, WebSocketRoute } from 'playwright/test';
import * as Y from 'yjs';

/**
 * The Blank API (protocol 4) and its database, in the test process. Every browser context a
 * test attaches talks to the same server, so two contexts behave as two devices, or as two
 * people, sharing pages. It enforces what the real Worker and database do: access is decided
 * here, pages are Yjs update logs, deleted and revoked pages are gone, and the live room
 * relays stored updates and carets.
 */

export const TIME = '2099-01-01T00:00:00.000Z';

export interface FakeAccount {
	sessionId: string;
	userId: string;
	email: string;
	displayName: string;
}

export const accountA: FakeAccount = {
	sessionId: 'session-a',
	userId: '0a0a0a0a-0000-4000-8000-00000000000a',
	email: 'a@example.test',
	displayName: 'Account A'
};
export const accountB: FakeAccount = {
	sessionId: 'session-b',
	userId: '0b0b0b0b-0000-4000-8000-00000000000b',
	email: 'b@example.test',
	displayName: 'Account B'
};

export const summary = (account: FakeAccount, active: boolean) => ({
	sessionId: account.sessionId,
	userId: account.userId,
	email: account.email,
	username: account.displayName,
	displayName: account.displayName,
	createdAt: 1,
	lastUsedAt: 2,
	active
});

interface ServerPage {
	id: string;
	owner: string;
	createdAt: string;
	updatedAt: string;
	deletedAt: string | null;
	log: Uint8Array[];
	changeSeq: number;
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));

/** A Yjs update that writes `content` into an empty page document. */
/** One page as the single-page route answers it, before it is merged for a batch answer. */
export interface SingleDoc {
	role: 'owner' | 'edit' | 'view';
	head_seq: string;
	snapshot: string | null;
	updates: Array<{ seq: string; update: string }>;
}

/**
 * Answers `POST /v1/pages/docs` from a single-page answer per page, as the Worker does: each
 * page comes back as one merged update. `docOf` returns null for a page the account can't read.
 */
export function batchAnswer(
	body: { pages: Array<{ id: string; since_seq: string }> },
	docOf: (id: string, since: number) => SingleDoc | null
) {
	return {
		pages: body.pages.map(({ id, since_seq }) => {
			const doc = docOf(id, Number(since_seq));
			if (!doc) return { id, missing: true };
			const parts = [
				...(doc.snapshot ? [unb64(doc.snapshot)] : []),
				...doc.updates.map((entry) => unb64(entry.update))
			];
			return {
				id,
				role: doc.role,
				head_seq: doc.head_seq,
				update: parts.length === 0 ? null : b64(Y.mergeUpdates(parts))
			};
		})
	};
}

export function pageUpdate(content: string, title = '') {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, content);
	if (title) doc.getText('title').insert(0, title);
	const update = Y.encodeStateAsUpdate(doc);
	doc.destroy();
	return update;
}

interface LivePeer {
	socket: WebSocketRoute;
	id: string;
	pageId: string;
	userId: string;
	name: string;
	color: string;
	role: 'owner' | 'edit' | 'view';
	/** Came by link. */
	guest: boolean;
	cursor: unknown;
}

/** One red pixel, a picture every browser can decode. */
export const PIXEL = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64'
);

export class FakeServer {
	readonly pages = new Map<string, ServerPage>();
	/** pageId → email → role */
	readonly shares = new Map<string, Map<string, 'view' | 'edit'>>();
	readonly accounts = new Map<string, FakeAccount>();
	readonly devices: FakeDevice[] = [];
	/** `account/page` of a public address → the page it opens, and for what. */
	readonly addresses = new Map<string, { pageId: string; role: 'view' | 'edit' }>();
	/** `owner id/photo id` → the picture. A page's photos are its owner's. */
	readonly photos = new Map<string, Buffer>();
	/** Photo storage is down; everything else works. */
	photosBlocked = false;
	/** Page data cannot be reached, as when the server is down; sign-in still answers. */
	pagesBlocked = false;
	/** Invitation mail the server would have sent. */
	readonly mail: Array<{ to: string; pageId: string }> = [];
	/** Every data request: which session it acted as, and what it asked. */
	readonly requests: Array<{ sessionId: string | null; method: string; path: string }> = [];
	private readonly clocks = new Map<string, number>();
	private readonly peers = new Set<LivePeer>();
	private nextPeer = 0;
	private time = Date.parse('2030-01-01T00:00:00.000Z');

	/** Registers an account, so it can be shared with by email before it signs in anywhere. */
	register(account: FakeAccount) {
		this.accounts.set(account.sessionId, account);
	}

	private now() {
		this.time += 1000;
		return new Date(this.time).toISOString();
	}

	private tick(owner: string) {
		const next = (this.clocks.get(owner) ?? 0) + 1;
		this.clocks.set(owner, next);
		return next;
	}

	/** Creates a page on the server, as another device of its owner would. */
	addPage(owner: FakeAccount, id: string, content: string, title = '') {
		const now = this.now();
		this.pages.set(id, {
			id,
			owner: owner.userId,
			createdAt: now,
			updatedAt: now,
			deletedAt: null,
			log: [pageUpdate(content, title)],
			changeSeq: this.tick(owner.userId)
		});
	}

	text(id: string) {
		const page = this.pages.get(id);
		if (!page) return null;
		const doc = new Y.Doc();
		for (const update of page.log) Y.applyUpdate(doc, update);
		const text = doc.getText('content').toString();
		doc.destroy();
		return text;
	}

	/** Appends an update as the server does after validating it, and tells the live room. */
	append(id: string, update: Uint8Array) {
		const page = this.pages.get(id)!;
		page.log.push(update);
		page.updatedAt = this.now();
		page.changeSeq = this.tick(page.owner);
		const seq = String(page.log.length);
		for (const peer of this.peers) {
			if (peer.pageId === id) {
				peer.socket.send(JSON.stringify({ type: 'update', seq, update: b64(update) }));
			}
		}
		return seq;
	}

	/** Edits a page as someone on another device: inserts `value` at `index`. */
	editAs(id: string, index: number, value: string) {
		const doc = new Y.Doc();
		for (const update of this.pages.get(id)!.log) Y.applyUpdate(doc, update);
		const vector = Y.encodeStateVector(doc);
		doc.getText('content').insert(index, value);
		const update = Y.encodeStateAsUpdate(doc, vector);
		doc.destroy();
		return this.append(id, update);
	}

	share(id: string, account: FakeAccount, role: 'view' | 'edit') {
		const shares = this.shares.get(id) ?? new Map();
		shares.set(account.email, role);
		this.shares.set(id, shares);
		this.reauthorize(id, 'shared');
	}

	/** Opens a page to anyone with its address, such as `ann/recipes`. */
	publish(id: string, address: string, role: 'view' | 'edit') {
		this.addresses.set(address, { pageId: id, role });
	}

	unshare(id: string, account: FakeAccount) {
		this.shares.get(id)?.delete(account.email);
		this.reauthorize(id, 'shared');
	}

	deletePage(id: string) {
		const page = this.pages.get(id)!;
		page.deletedAt = this.now();
		page.changeSeq = this.tick(page.owner);
		this.reauthorize(id, 'all');
	}

	roleOf(id: string, userId: string): 'owner' | 'edit' | 'view' | null {
		const page = this.pages.get(id);
		if (!page || page.deletedAt !== null) return null;
		if (page.owner === userId) return 'owner';
		const account = [...this.accounts.values()].find((entry) => entry.userId === userId);
		return (account && this.shares.get(id)?.get(account.email)) ?? null;
	}

	/** A page's title as the Worker lists it: its custom title, else its first line. */
	titleOf(id: string) {
		const page = this.pages.get(id);
		if (!page) return 'Untitled';
		const doc = new Y.Doc();
		for (const update of page.log) Y.applyUpdate(doc, update);
		const custom = doc.getText('title').toString().trim();
		const first = doc
			.getText('content')
			.toString()
			.split('\n')
			.find((line) => line.trim())
			?.trim();
		doc.destroy();
		return (custom || first || 'Untitled').slice(0, 200);
	}

	/** One page as the single-page route answers it, or null when the account can't read it. */
	singleDoc(id: string, userId: string, since: number): SingleDoc | null {
		const role = this.roleOf(id, userId);
		if (!role) return null;
		const page = this.pages.get(id)!;
		return {
			role,
			head_seq: String(page.log.length),
			snapshot: role === 'owner' || page.log.length === 0 ? null : b64(Y.mergeUpdates(page.log)),
			updates:
				role === 'owner'
					? page.log
							.map((update, index) => ({ seq: String(index + 1), update: b64(update) }))
							.slice(since)
					: []
		};
	}

	/** What a link visitor may do with the page their request's address names. */
	private visitorAccess(url: URL) {
		const address = `${url.searchParams.get('username')}/${url.searchParams.get('page')}`;
		const access = this.addresses.get(address);
		return access && this.pages.get(access.pageId)?.deletedAt === null ? access : null;
	}

	/** Stores or answers one photo, once the caller's access to its page is known. */
	private async photo(route: Route, owner: string, id: string, allowed: boolean) {
		const request = route.request();
		if (this.photosBlocked) return route.fulfill({ status: 503, json: { error: 'Down.' } });
		if (!allowed) return route.fulfill({ status: 404, json: { error: 'Photo not found.' } });
		const key = `${owner}/${id}`;
		if (request.method() === 'PUT') {
			// Chromium does not show a test the bytes of a Blob it uploads.
			this.photos.set(key, request.postDataBuffer() ?? PIXEL);
			return route.fulfill({ status: 201, json: { id } });
		}
		const body = this.photos.get(key);
		if (!body) return route.fulfill({ status: 404, json: { error: 'Photo not found.' } });
		return route.fulfill({ body, contentType: 'image/png' });
	}

	/** The routes of someone who came by link, who may have no account. */
	private async handleVisitor(route: Route, url: URL, path: string) {
		const request = route.request();
		const access = this.visitorAccess(url);
		if (!access) return route.fulfill({ status: 404, json: { error: 'Page link not found.' } });
		const { pageId, role } = access;
		const page = this.pages.get(pageId)!;
		if (path === '/links/resolve') {
			return route.fulfill({
				json: {
					page_id: pageId,
					role,
					title: this.titleOf(pageId),
					content: this.text(pageId),
					revision: 1,
					updated_at: page.updatedAt,
					crdt_enabled: true,
					username_slug: url.searchParams.get('username'),
					page_slug: url.searchParams.get('page')
				}
			});
		}
		const photo = /\/photos\/([a-z0-9]{20})$/.exec(path);
		if (photo) {
			const allowed =
				request.method() === 'PUT'
					? role === 'edit'
					: this.text(pageId)!.includes(`photo:${photo[1]}`);
			return this.photo(route, page.owner, photo[1]!, allowed);
		}
		if (request.method() === 'POST') {
			if (role !== 'edit') return route.fulfill({ status: 403, json: { error: 'View only.' } });
			const seq = this.append(pageId, unb64(request.postDataJSON().update));
			return route.fulfill({ json: { seq, revision: 1 } });
		}
		return route.fulfill({
			json: {
				page_id: pageId,
				role,
				enabled: true,
				revision: 1,
				head_seq: String(page.log.length),
				compacted_seq: '0',
				snapshot: b64(Y.mergeUpdates(page.log)),
				updates: []
			}
		});
	}

	/** Who is in a page's live room. */
	livePeers(id: string) {
		return [...this.peers].filter((peer) => peer.pageId === id);
	}

	private reauthorize(id: string, scope: 'shared' | 'all') {
		for (const peer of [...this.peers]) {
			if (peer.pageId !== id) continue;
			if (scope === 'all' || peer.role !== 'owner') {
				this.peers.delete(peer);
				peer.socket.close({ code: scope === 'all' ? 4404 : 4403, reason: 'Access changed.' });
			}
		}
	}

	/**
	 * Serves one browser context as one device: its cookie names the active session, and it
	 * has its own list of signed-in accounts.
	 */
	async attach(context: BrowserContext, signedIn: FakeAccount[] = []) {
		const device = new FakeDevice(this);
		for (const account of signedIn) device.signIn(account);
		this.devices.push(device);
		await context.route(/supabase\.co|127\.0\.0\.1:54321/, (route) => route.abort());
		await context.routeWebSocket(
			(url) => url.port === '1350',
			(socket) => this.connectLive(device, socket)
		);
		await context.route('http://localhost:1350/v1/**', (route) => this.handle(device, route));
		return device;
	}

	private connectLive(device: FakeDevice, socket: WebSocketRoute) {
		const url = new URL(socket.url());
		const match = /\/v1\/(pages|links)\/([^/]+)\/live$/.exec(url.pathname);
		const guest = match?.[1] === 'links';
		const account = guest ? null : device.active();
		const role = guest
			? this.visitorAccess(url)?.role
			: match && account
				? this.roleOf(match[2]!, account.userId)
				: null;
		if (!match || !role || (guest && role !== 'edit')) {
			socket.close({ code: 4404, reason: 'No access.' });
			return;
		}
		const peer: LivePeer = {
			socket,
			id: `peer-${++this.nextPeer}`,
			pageId: match[2]!,
			userId: account?.userId ?? 'guest',
			name: account?.displayName ?? `Anonymous ${url.searchParams.get('name')}`,
			color: guest ? '#b5651d' : '#2f7fd1',
			role,
			guest,
			cursor: null
		};
		const others = this.livePeers(peer.pageId);
		this.peers.add(peer);
		const publicPeer = (entry: LivePeer, viewer: LivePeer) => ({
			id: entry.id,
			name: viewer.guest && !entry.guest ? 'Page owner' : entry.name,
			color: entry.color,
			role: entry.role,
			cursor: entry.cursor
		});
		socket.send(
			JSON.stringify({
				type: 'welcome',
				self: peer.id,
				role,
				ownerId: this.pages.get(peer.pageId)!.owner,
				head: String(this.pages.get(peer.pageId)!.log.length),
				peers: others.map((other) => publicPeer(other, peer))
			})
		);
		for (const other of others)
			other.socket.send(JSON.stringify({ type: 'join', peer: publicPeer(peer, other) }));
		socket.onMessage((raw) => {
			if (typeof raw !== 'string' || raw === 'ping') return;
			let message: Record<string, unknown>;
			try {
				message = JSON.parse(raw) as Record<string, unknown>;
			} catch {
				return;
			}
			if (message.type !== 'cursor' || peer.role === 'view') return;
			peer.cursor = message.cursor;
			for (const other of this.livePeers(peer.pageId)) {
				if (other !== peer) {
					other.socket.send(JSON.stringify({ type: 'cursor', id: peer.id, cursor: peer.cursor }));
				}
			}
		});
		socket.onClose(() => {
			if (!this.peers.delete(peer)) return;
			for (const other of this.livePeers(peer.pageId)) {
				other.socket.send(JSON.stringify({ type: 'leave', id: peer.id }));
			}
		});
	}

	private async handle(device: FakeDevice, route: Route) {
		const request = route.request();
		const url = new URL(request.url());
		const path = url.pathname.replace('/v1', '');
		const method = request.method();
		const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
		if (path === '/auth/session' || path === '/auth/accounts') return json(device.sessions());
		if (path === '/auth/switch') {
			const { sessionId } = request.postDataJSON();
			if (device.signedIn.some((entry) => entry.sessionId === sessionId)) {
				device.activeSessionId = sessionId;
			}
			return json(device.sessions());
		}
		if (path === '/auth/anonymous') {
			device.activeSessionId = null;
			return json(device.sessions());
		}
		if (path === '/auth/logout') {
			const sessionId = request.postDataJSON()?.sessionId ?? device.activeSessionId;
			device.logouts.push(sessionId);
			device.signedIn = device.signedIn.filter((entry) => entry.sessionId !== sessionId);
			if (device.activeSessionId === sessionId) {
				device.activeSessionId = device.signedIn[0]?.sessionId ?? null;
			}
			return json(device.sessions());
		}
		const sessionId = request.headers()['x-ez-session'] ?? device.activeSessionId;
		this.requests.push({ sessionId, method, path });
		if (this.pagesBlocked) return route.abort('internetdisconnected');
		if (path.startsWith('/links/')) return this.handleVisitor(route, url, path);
		const account = sessionId ? this.accounts.get(sessionId) : undefined;
		if (!account || !device.signedIn.includes(account)) {
			return json({ error: 'No active session.' }, 401);
		}
		const user = account.userId;

		const photo = /^(?:\/pages\/([^/]+))?\/photos\/([a-z0-9]{20})$/.exec(path);
		if (photo && method !== 'DELETE') {
			const role = photo[1] ? this.roleOf(photo[1], user) : 'owner';
			const owner = photo[1] ? (this.pages.get(photo[1])?.owner ?? '') : user;
			const allowed = !!role && (method !== 'PUT' || role !== 'view');
			return this.photo(route, owner, photo[2]!, allowed);
		}

		if (path === '/pages/feed' && method === 'GET') {
			const since = Number(url.searchParams.get('since') ?? 0);
			return json({
				cursor: String(this.clocks.get(user) ?? 0),
				pages: [...this.pages.values()]
					.filter((page) => page.owner === user && page.changeSeq > since)
					.sort((left, right) => left.changeSeq - right.changeSeq)
					.map((page) => ({
						id: page.id,
						title: this.titleOf(page.id),
						created_at: page.createdAt,
						updated_at: page.updatedAt,
						deleted_at: page.deletedAt,
						head_seq: String(page.log.length)
					}))
			});
		}
		if (path === '/pages/shared' && method === 'GET') {
			return json({
				pages: [...this.pages.values()].flatMap((page) => {
					const role = this.roleOf(page.id, user);
					return role && role !== 'owner'
						? [
								{
									id: page.id,
									title: this.titleOf(page.id),
									role,
									created_at: page.createdAt,
									updated_at: page.updatedAt,
									head_seq: String(page.log.length)
								}
							]
						: [];
				})
			});
		}
		const pageRoute = /^\/pages\/([0-9a-f-]{36})$/.exec(path);
		if (pageRoute && method === 'DELETE') {
			const page = this.pages.get(pageRoute[1]!);
			if (!page || page.owner !== user) return json({ deleted: false });
			if (!page.deletedAt) this.deletePage(page.id);
			return json({ deleted: true });
		}
		if (path === '/pages/docs' && method === 'POST') {
			return json(
				batchAnswer(request.postDataJSON(), (id, since) => this.singleDoc(id, user, since))
			);
		}
		const doc = /^\/pages\/([^/]+)\/doc(\/topic)?$/.exec(path);
		if (doc) {
			const id = doc[1]!;
			if (doc[2]) return json({ error: 'Live updates are not configured.' }, 404);
			if (method === 'POST') {
				const body = request.postDataJSON();
				if (body.create) {
					const existing = this.pages.get(id);
					if (existing && (existing.owner !== user || existing.deletedAt)) {
						return json({ error: 'page not found' }, 404);
					}
					if (!existing) {
						const now = this.now();
						this.pages.set(id, {
							id,
							owner: user,
							createdAt: body.created_at ?? now,
							updatedAt: now,
							deletedAt: null,
							log: [],
							changeSeq: this.tick(user)
						});
					}
				}
				const role = this.roleOf(id, user);
				if (!role) return json({ error: 'page not found' }, 404);
				if (role === 'view') return json({ error: 'This page is shared view only.' }, 403);
				return json({ seq: this.append(id, unb64(body.update)), revision: 1 });
			}
			const since = Number(url.searchParams.get('since_seq') ?? 0);
			const answer = this.singleDoc(id, user, since);
			if (!answer) return json({ error: 'page not found' }, 404);
			if (since > Number(answer.head_seq)) return json({ error: 'ahead' }, 409);
			return json({ page_id: id, enabled: true, revision: 1, compacted_seq: '0', ...answer });
		}
		if (path === '/pages/shares/lookup' && method === 'POST') {
			const { email } = request.postDataJSON();
			return json({
				exists: [...this.accounts.values()].some((entry) => entry.email === email)
			});
		}
		const shares = /^\/pages\/([^/]+)\/shares(?:\/([^/]+))?$/.exec(path);
		if (shares) {
			const id = shares[1]!;
			if (this.roleOf(id, user) !== 'owner') return json({ error: 'page not found' }, 404);
			if (method === 'GET') {
				return json({
					shares: [...(this.shares.get(id) ?? new Map()).entries()].map(([email, role]) => ({
						email,
						role,
						...([...this.accounts.values()].some((entry) => entry.email === email)
							? {}
							: { pending: true })
					}))
				});
			}
			if (method === 'PUT') {
				const { email, role } = request.postDataJSON();
				const recipient = [...this.accounts.values()].find((entry) => entry.email === email);
				if (!recipient) return json({ error: 'No ez account' }, 422);
				this.share(id, recipient, role);
				return json({ share: { email, role } });
			}
			if (method === 'DELETE') {
				const email = decodeURIComponent(shares[2]!);
				const removed = this.shares.get(id)?.delete(email) ?? false;
				this.reauthorize(id, 'shared');
				return json({ removed });
			}
		}
		const invitation = /^\/pages\/([^/]+)\/invitations$/.exec(path);
		if (invitation && method === 'POST') {
			const id = invitation[1]!;
			if (this.roleOf(id, user) !== 'owner') return json({ error: 'page not found' }, 404);
			const { email, role } = request.postDataJSON();
			const shareMap = this.shares.get(id) ?? new Map();
			shareMap.set(email, role);
			this.shares.set(id, shareMap);
			this.mail.push({ to: email, pageId: id });
			return json({ share: { email, role, pending: true } });
		}
		if (/^\/pages\/[^/]+\/(links|slug)/.test(path)) {
			return json(
				method === 'GET' ? { public: 'private', keys: [], slug: null, username_slug: null } : {}
			);
		}
		return json({ error: 'Not found' }, 404);
	}
}

/** One browser context's view of the Worker: its active session and signed-in accounts. */
export class FakeDevice {
	signedIn: FakeAccount[] = [];
	activeSessionId: string | null = null;
	readonly logouts: string[] = [];

	constructor(private readonly server: FakeServer) {}

	signIn(account: FakeAccount, options: { active?: boolean } = {}) {
		this.server.register(account);
		if (!this.signedIn.includes(account)) this.signedIn.push(account);
		if (options.active ?? this.activeSessionId === null) this.activeSessionId = account.sessionId;
	}

	active() {
		return this.signedIn.find((entry) => entry.sessionId === this.activeSessionId) ?? null;
	}

	sessions() {
		const active = this.active();
		return {
			activeSession: active ? summary(active, true) : null,
			sessions: this.signedIn.map((entry) =>
				summary(entry, entry.sessionId === this.activeSessionId)
			)
		};
	}
}

export interface StoredPage {
	id: string;
	scope: string;
	access: string;
	deletedAt: string | null;
	remote: boolean;
	pending: boolean;
	text: string;
}

/** Reads the device's pages straight from IndexedDB, whatever the app has open. */
export async function readStored(page: Page): Promise<StoredPage[]> {
	const raw = await page.evaluate(
		() =>
			new Promise<{
				metas: Array<Record<string, unknown>>;
				updates: Array<{ scope: string; pageId: string; pending: number; update: number[] }>;
			}>((resolve, reject) => {
				const open = indexedDB.open('blank-pages');
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					if (!db.objectStoreNames.contains('pages')) {
						db.close();
						resolve({ metas: [], updates: [] });
						return;
					}
					const t = db.transaction(['pages', 'updates']);
					const result = {
						metas: [] as Array<Record<string, unknown>>,
						updates: [] as Array<{
							scope: string;
							pageId: string;
							pending: number;
							update: number[];
						}>
					};
					t.objectStore('pages').getAll().onsuccess = (event) => {
						result.metas = (event.target as IDBRequest).result;
					};
					t.objectStore('updates').getAll().onsuccess = (event) => {
						result.updates = (
							(event.target as IDBRequest).result as Array<{
								scope: string;
								pageId: string;
								pending: number;
								update: Uint8Array;
							}>
						).map((row) => ({ ...row, update: [...row.update] }));
					};
					t.oncomplete = () => {
						db.close();
						resolve(result);
					};
					t.onerror = () => reject(t.error);
				};
			})
	);
	return raw.metas.map((meta) => {
		const rows = raw.updates.filter((row) => row.scope === meta.scope && row.pageId === meta.id);
		const doc = new Y.Doc();
		for (const row of rows) Y.applyUpdate(doc, new Uint8Array(row.update));
		const text = doc.getText('content').toString();
		doc.destroy();
		return {
			id: meta.id as string,
			scope: meta.scope as string,
			access: meta.access as string,
			deletedAt: (meta.deletedAt as string | null) ?? null,
			remote: meta.remote === true,
			pending: rows.some((row) => row.pending === 1),
			text
		};
	});
}

/** Makes the next app load in this context start as a signed-in account, from its cache. */
export async function rememberSignIn(
	context: BrowserContext,
	account: FakeAccount,
	known: FakeAccount[] = [account]
) {
	await context.addInitScript(
		({ active, sessions }) => {
			if (localStorage.getItem('e2e-remembered')) return;
			localStorage.setItem('e2e-remembered', '1');
			localStorage.setItem('blank-last-auth-session', JSON.stringify(active));
			localStorage.setItem('blank-auth-sessions', JSON.stringify(sessions));
		},
		{
			active: summary(account, true),
			sessions: known.map((entry) => summary(entry, entry.userId === account.userId))
		}
	);
}

/**
 * Stores a page on the device before the app loads, as an earlier session would have: its
 * record and one update with its text, pending when the server does not have it yet.
 */
export async function seedDevicePage(
	page: Page,
	entry: { scope: string; id: string; content: string; pending: boolean; remote?: boolean }
) {
	await page.goto('/robots.txt');
	await page.evaluate(
		({ entry, update, time }) =>
			new Promise<void>((resolve, reject) => {
				const open = indexedDB.open('blank-pages', 1);
				open.onupgradeneeded = () => {
					const db = open.result;
					db.createObjectStore('pages', { keyPath: ['scope', 'id'] }).createIndex('scope', 'scope');
					const updates = db.createObjectStore('updates', { keyPath: 'key', autoIncrement: true });
					updates.createIndex('page', ['scope', 'pageId']);
					updates.createIndex('pending', ['scope', 'pending']);
					updates.createIndex('scope', 'scope');
					db.createObjectStore('settings', { keyPath: ['scope', 'key'] });
				};
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction(['pages', 'updates'], 'readwrite');
					tx.objectStore('pages').put({
						scope: entry.scope,
						id: entry.id,
						access: 'owner',
						createdAt: time,
						updatedAt: time,
						deletedAt: null,
						remote: entry.remote ?? false,
						serverSeq: '0'
					});
					tx.objectStore('updates').add({
						scope: entry.scope,
						pageId: entry.id,
						update: new Uint8Array(update),
						pending: entry.pending ? 1 : 0
					});
					tx.oncomplete = () => {
						db.close();
						resolve();
					};
					tx.onerror = () => reject(tx.error);
				};
			}),
		{ entry, update: [...pageUpdate(entry.content)], time: TIME }
	);
}
