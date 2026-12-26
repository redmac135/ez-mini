import * as Y from 'yjs';
import type { EncodedCursor as LiveCursor } from './doc';
import type { PageLink } from './local-store';

/**
 * The open page's live room: a WebSocket to the API that relays collaborators' cursors, the
 * document updates the API has stored, and editors' drafts. A draft is an edit sent as it is
 * typed so others see it at once; it is never stored from the room, and the same edit still
 * goes through the document routes, which validate and store it. Nothing waits on this
 * socket: it opens after the page has rendered, and a page without it syncs on the usual
 * triggers.
 */

export type LiveRole = 'owner' | 'edit' | 'view';

export interface LivePeer {
	id: string;
	name: string;
	color: string;
	role: LiveRole;
	cursor: LiveCursor | null;
}

export interface LiveJoin {
	self: string;
	role: LiveRole;
	ownerId: string;
	/** The page's update log position when this connection was authorized. */
	head: string;
}

export interface LiveTarget {
	/** Changes whenever the connection must be made again, such as an account switch. */
	key: string;
	pageId: string;
	/** Set for a page opened by link; joining needs no account then. */
	link?: PageLink;
}

export interface LiveSocketLike {
	readonly readyState: number;
	onopen: ((event: unknown) => void) | null;
	onmessage: ((event: { data: unknown }) => void) | null;
	onclose: ((event: { code: number }) => void) | null;
	onerror: ((event: unknown) => void) | null;
	send(data: string): void;
	close(code?: number, reason?: string): void;
}

export interface LiveRoomOptions {
	url(target: LiveTarget): string;
	createSocket?(url: string, protocols: string[]): LiveSocketLike;
	onJoined(pageId: string, join: LiveJoin): void;
	onPeers(pageId: string, peers: LivePeer[]): void;
	onUpdate(pageId: string, seq: string, update: Uint8Array): void;
	/**
	 * A collaborator's edit, relayed as they type and before the server has stored it. Merge
	 * it into the page so the text appears at once; do not store it, because the stored update
	 * follows through `onUpdate` or a pull.
	 */
	onDraft?(pageId: string, update: Uint8Array): void;
	/** View-only connections get only the new position; pull the page to read it. */
	onNotice(pageId: string, seq: string): void;
	/** Sharing changed or the page went away; refresh the page's permissions. */
	onAccessChanged(pageId: string): void;
	onLeft(pageId: string): void;
	setTimer?(callback: () => void, ms: number): unknown;
	clearTimer?(handle: unknown): void;
	random?(): number;
}

export interface LiveRoom {
	watch(target: LiveTarget | null): void;
	/** Shares this device's selection, or clears it. Sent once connected; latest wins. */
	sendCursor(cursor: LiveCursor | null): void;
	/**
	 * Shows an edit made here to the other editors in the room straight away. Best effort:
	 * it is dropped while not joined, when nobody else is here, or when it is large, because
	 * the stored update reaches everyone anyway.
	 */
	sendDraft(update: Uint8Array): void;
	/** Tries again after giving up, for example when the browser comes back online. */
	retry(): void;
	close(): void;
}

const OPEN = 1;
const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/** Consecutive failed connections, without one welcome, before waiting for `retry()`. */
const MAX_FAILED_CONNECTIONS = 4;
const HEARTBEAT_MS = 25_000;
const CURSOR_SEND_DELAY_MS = 50;
/** Keystrokes this close together go out as one draft. */
const DRAFT_SEND_DELAY_MS = 16;
/** Larger edits, such as a paste, wait for the stored update instead. */
export const MAX_DRAFT_BYTES = 12 * 1024;
const MAX_NAME_LENGTH = 40;

const CLOSE_REAUTHORIZE = 4401;
const CLOSE_ACCESS_CHANGED = 4403;
const CLOSE_GONE = 4404;
const CLOSE_FULL = 4429;
const CLOSE_INVALID = 4400;

export function createLiveRoom(options: LiveRoomOptions): LiveRoom {
	const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
	const clearTimer =
		options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
	const random = options.random ?? Math.random;
	const createSocket =
		options.createSocket ??
		((url: string, protocols: string[]) =>
			new WebSocket(url, protocols) as unknown as LiveSocketLike);

	let target: LiveTarget | null = null;
	let socket: LiveSocketLike | null = null;
	let joined = false;
	let failures = 0;
	let gaveUp = false;
	let gone = false;
	let retryTimer: unknown = null;
	let heartbeatTimer: unknown = null;
	let cursorTimer: unknown = null;
	let draftTimer: unknown = null;
	let drafts: Uint8Array[] = [];
	let role: LiveRole | null = null;
	let cursor: LiveCursor | null = null;
	let sentCursor: string | null = null;
	const peers = new Map<string, LivePeer>();

	function emitPeers() {
		if (target) options.onPeers(target.pageId, [...peers.values()]);
	}

	function clearTimers() {
		for (const handle of [retryTimer, heartbeatTimer, cursorTimer, draftTimer]) {
			if (handle !== null) clearTimer(handle);
		}
		retryTimer = heartbeatTimer = cursorTimer = draftTimer = null;
		drafts = [];
	}

	function disconnect() {
		clearTimers();
		const closing = socket;
		socket = null;
		if (closing) {
			closing.onopen = closing.onmessage = closing.onclose = closing.onerror = null;
			try {
				closing.close(1000, 'Done');
			} catch {
				// Already closed.
			}
		}
		const wasJoined = joined;
		joined = false;
		role = null;
		sentCursor = null;
		if (peers.size > 0) {
			peers.clear();
			emitPeers();
		}
		if (wasJoined && target) options.onLeft(target.pageId);
	}

	function connect() {
		if (!target || socket || gaveUp) return;
		const current = target;
		let next: LiveSocketLike;
		try {
			next = createSocket(options.url(current), linkProtocols(current));
		} catch {
			scheduleRetry();
			return;
		}
		socket = next;
		next.onmessage = (event) => {
			if (socket !== next || target !== current) return;
			handleMessage(current, event.data);
		};
		next.onclose = (event) => {
			if (socket !== next) return;
			socket = null;
			const wasJoined = joined;
			disconnect();
			handleClose(current, event.code, wasJoined);
		};
		next.onerror = () => {
			// A close event always follows.
		};
	}

	function handleClose(closed: LiveTarget, code: number, wasJoined: boolean) {
		if (target !== closed) return;
		if (code === CLOSE_ACCESS_CHANGED || code === CLOSE_GONE) {
			options.onAccessChanged(closed.pageId);
			if (code === CLOSE_GONE) {
				gone = true;
				gaveUp = true;
				return;
			}
		}
		if (code === CLOSE_INVALID) {
			gaveUp = true;
			return;
		}
		if (wasJoined) failures = 0;
		else failures += 1;
		if (failures >= MAX_FAILED_CONNECTIONS) {
			// Live editing is off or unreachable: the page keeps syncing without it.
			gaveUp = true;
			return;
		}
		if (code === CLOSE_REAUTHORIZE || code === CLOSE_ACCESS_CHANGED) {
			// Reconnect soon, spread out so a whole room does not reconnect at once.
			scheduleRetry(250 + random() * 750);
			return;
		}
		scheduleRetry(code === CLOSE_FULL ? 30_000 : undefined);
	}

	function scheduleRetry(delay?: number) {
		if (!target || retryTimer !== null || gaveUp) return;
		const base = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)]!;
		retryTimer = setTimer(
			() => {
				retryTimer = null;
				connect();
			},
			delay ?? base * (0.75 + random() * 0.5)
		);
	}

	function handleMessage(current: LiveTarget, data: unknown) {
		if (typeof data !== 'string') return;
		let message: Record<string, unknown>;
		try {
			const parsed = JSON.parse(data) as unknown;
			if (!parsed || typeof parsed !== 'object') return;
			message = parsed as Record<string, unknown>;
		} catch {
			return;
		}
		switch (message.type) {
			case 'welcome': {
				const joinedRole = readRole(message.role);
				if (
					typeof message.self !== 'string' ||
					!joinedRole ||
					typeof message.ownerId !== 'string' ||
					typeof message.head !== 'string' ||
					!/^\d+$/.test(message.head) ||
					!Array.isArray(message.peers)
				) {
					return;
				}
				joined = true;
				failures = 0;
				role = joinedRole;
				peers.clear();
				for (const value of message.peers) {
					const peer = readPeer(value);
					if (peer && peer.id !== message.self) peers.set(peer.id, peer);
				}
				startHeartbeat();
				options.onJoined(current.pageId, {
					self: message.self,
					role: joinedRole,
					ownerId: message.ownerId,
					head: message.head
				});
				emitPeers();
				flushCursor();
				return;
			}
			case 'join': {
				const peer = readPeer(message.peer);
				if (!joined || !peer) return;
				peers.set(peer.id, peer);
				emitPeers();
				return;
			}
			case 'leave': {
				if (typeof message.id === 'string' && peers.delete(message.id)) emitPeers();
				return;
			}
			case 'cursor': {
				const peer = typeof message.id === 'string' ? peers.get(message.id) : undefined;
				const next = readCursor(message.cursor);
				if (!peer || next === undefined) return;
				peers.set(peer.id, { ...peer, cursor: next });
				emitPeers();
				return;
			}
			case 'draft': {
				if (
					!joined ||
					role === 'view' ||
					typeof message.id !== 'string' ||
					!peers.has(message.id) ||
					typeof message.update !== 'string'
				) {
					return;
				}
				let update: Uint8Array;
				try {
					update = fromBase64(message.update);
				} catch {
					return;
				}
				options.onDraft?.(current.pageId, update);
				return;
			}
			case 'notice': {
				if (!joined || typeof message.seq !== 'string' || !/^\d+$/.test(message.seq)) return;
				options.onNotice(current.pageId, message.seq);
				return;
			}
			case 'update': {
				if (
					!joined ||
					typeof message.seq !== 'string' ||
					!/^\d+$/.test(message.seq) ||
					typeof message.update !== 'string'
				) {
					return;
				}
				let update: Uint8Array;
				try {
					update = fromBase64(message.update);
				} catch {
					return;
				}
				options.onUpdate(current.pageId, message.seq, update);
				return;
			}
		}
	}

	function startHeartbeat() {
		if (heartbeatTimer !== null) clearTimer(heartbeatTimer);
		heartbeatTimer = setTimer(() => {
			heartbeatTimer = null;
			if (!socket || socket.readyState !== OPEN) return;
			try {
				socket.send('ping');
			} catch {
				// The close event reconnects.
			}
			startHeartbeat();
		}, HEARTBEAT_MS);
	}

	function flushDraft() {
		if (draftTimer !== null) {
			clearTimer(draftTimer);
			draftTimer = null;
		}
		const pending = drafts;
		drafts = [];
		if (pending.length === 0 || !joined || role === 'view' || peers.size === 0) return;
		if (!socket || socket.readyState !== OPEN) return;
		const update = pending.length === 1 ? pending[0]! : Y.mergeUpdates(pending);
		if (update.byteLength > MAX_DRAFT_BYTES) return;
		try {
			socket.send(JSON.stringify({ type: 'draft', update: toBase64(update) }));
		} catch {
			// The stored update still reaches everyone.
		}
	}

	function flushCursor() {
		// A caret can point into text that is only in a draft, so the draft goes first.
		flushDraft();
		if (!joined || !socket || socket.readyState !== OPEN) return;
		const message = JSON.stringify({ type: 'cursor', cursor });
		if (message === sentCursor) return;
		try {
			socket.send(message);
			sentCursor = message;
		} catch {
			// Sent again after reconnecting.
		}
	}

	return {
		watch(next) {
			if (next?.key === target?.key && next?.pageId === target?.pageId) return;
			disconnect();
			target = next;
			cursor = null;
			failures = 0;
			gaveUp = false;
			gone = false;
			connect();
		},
		sendCursor(next) {
			cursor = next;
			if (cursorTimer !== null) return;
			cursorTimer = setTimer(() => {
				cursorTimer = null;
				flushCursor();
			}, CURSOR_SEND_DELAY_MS);
		},
		sendDraft(update) {
			if (!joined || role === 'view' || peers.size === 0) return;
			drafts.push(update);
			if (draftTimer !== null) return;
			draftTimer = setTimer(() => {
				draftTimer = null;
				flushDraft();
			}, DRAFT_SEND_DELAY_MS);
		},
		retry() {
			if (!target || socket || gone) return;
			gaveUp = false;
			failures = 0;
			if (retryTimer !== null) {
				clearTimer(retryTimer);
				retryTimer = null;
			}
			connect();
		},
		close() {
			disconnect();
			target = null;
		}
	};
}

/**
 * How a page opened by link says so. A browser can't set headers on a WebSocket, and an unlisted
 * link's key must not be in a URL, which can end up in a log, so it goes in a subprotocol.
 */
function linkProtocols({ link }: LiveTarget) {
	return link ? ['blank-link', ...(link.key ? [`key.${link.key}`] : [])] : [];
}

function readRole(value: unknown): LiveRole | null {
	return value === 'owner' || value === 'edit' || value === 'view' ? value : null;
}

function readPeer(value: unknown): LivePeer | null {
	if (!value || typeof value !== 'object') return null;
	const peer = value as Record<string, unknown>;
	const role = readRole(peer.role);
	const cursor = readCursor(peer.cursor);
	if (
		typeof peer.id !== 'string' ||
		typeof peer.name !== 'string' ||
		typeof peer.color !== 'string' ||
		!/^#[0-9a-f]{6}$/i.test(peer.color) ||
		!role ||
		cursor === undefined
	) {
		return null;
	}
	const name = Array.from(peer.name.trim()).slice(0, MAX_NAME_LENGTH).join('') || 'Collaborator';
	return { id: peer.id, name, color: peer.color, role, cursor };
}

function readCursor(value: unknown): LiveCursor | null | undefined {
	if (value === null || value === undefined) return null;
	if (typeof value !== 'object') return undefined;
	const { start, end } = value as Record<string, unknown>;
	return typeof start === 'string' && typeof end === 'string' ? { start, end } : undefined;
}

function toBase64(value: Uint8Array) {
	let binary = '';
	for (let offset = 0; offset < value.length; offset += 0x8000) {
		binary += String.fromCharCode(...value.subarray(offset, offset + 0x8000));
	}
	return btoa(binary);
}

function fromBase64(value: string) {
	const binary = atob(value);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
