import type { CursorPeer as RemoteCursorSource, EncodedCursor as LiveCursor } from './doc';

/** A small, stable string hash (FNV-1a) for picking a tab's name and colour. */
function hashString(value: string) {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193);
	}
	return hash >>> 0;
}

/** What tabs tell each other about where their caret is. Never page text. */
type CursorMessage = {
	type: 'cursor';
	tabId: string;
	/** The account the page belongs to, so tabs of different accounts never mix. */
	scope: string;
	pageId: string;
	name: string;
	color: string;
	cursor: LiveCursor | null;
	/** Who the live room knows this tab as, so the room's entry for it is not shown twice. */
	roomPeerId: string | null;
};
type TabMessage = CursorMessage | { type: 'leave'; tabId: string };

export interface TabChannel {
	postMessage(message: unknown): void;
	close(): void;
	onmessage: ((event: { data: unknown }) => void) | null;
}

export interface TabCursorsOptions {
	tabId: string;
	channel: TabChannel | null;
	onChange(): void;
	now?: () => number;
	/** How long a tab's caret stays after its last message. */
	ttlMs?: number;
	heartbeatMs?: number;
	setInterval?: (callback: () => void, ms: number) => unknown;
	clearInterval?: (handle: unknown) => void;
}

export interface TabCursorSource extends RemoteCursorSource {
	roomPeerId: string | null;
}

export interface TabCursors {
	identity: { name: string; color: string };
	/** Shares this tab's caret on a page, or clears it. */
	setCursor(
		scope: string,
		pageId: string,
		cursor: LiveCursor | null,
		roomPeerId?: string | null
	): void;
	/** Other tabs' carets on a page of this account. */
	peers(scope: string, pageId: string): TabCursorSource[];
	close(): void;
}

const NAMES = [
	'Maple',
	'Otter',
	'Heron',
	'Birch',
	'Lynx',
	'Cedar',
	'Finch',
	'Aspen',
	'Wren',
	'Fox',
	'Willow',
	'Marten'
];
const COLORS = [
	'#2f7fd1',
	'#d1572f',
	'#2fa36b',
	'#9a4fd1',
	'#c9a227',
	'#d12f8c',
	'#2fb8c9',
	'#7a8a2f'
];

/** A stable name and colour for a tab, so each tab is recognisable as its own collaborator. */
export function tabIdentity(tabId: string) {
	const hash = hashString(tabId);
	return {
		name: `Tab ${NAMES[hash % NAMES.length]}`,
		color: COLORS[Math.floor(hash / NAMES.length) % COLORS.length]!
	};
}

export function createTabCursors(options: TabCursorsOptions): TabCursors {
	const now = options.now ?? Date.now;
	const ttlMs = options.ttlMs ?? 12_000;
	const identity = tabIdentity(options.tabId);
	const known = new Map<string, { message: CursorMessage; seenAt: number }>();
	let own: {
		scope: string;
		pageId: string;
		cursor: LiveCursor | null;
		roomPeerId: string | null;
	} | null = null;

	function send() {
		if (!own || !options.channel) return;
		const message: TabMessage = {
			type: 'cursor',
			tabId: options.tabId,
			scope: own.scope,
			pageId: own.pageId,
			name: identity.name,
			color: identity.color,
			cursor: own.cursor,
			roomPeerId: own.roomPeerId
		};
		options.channel.postMessage(message);
	}

	if (options.channel) {
		options.channel.onmessage = (event) => {
			const message = event.data as Partial<TabMessage> | null;
			if (!message || typeof message !== 'object' || message.tabId === options.tabId) return;
			if (message.type === 'leave' && typeof message.tabId === 'string') {
				if (known.delete(message.tabId)) options.onChange();
				return;
			}
			const cursor = message as Partial<CursorMessage>;
			if (
				cursor.type !== 'cursor' ||
				typeof cursor.tabId !== 'string' ||
				typeof cursor.scope !== 'string' ||
				typeof cursor.pageId !== 'string' ||
				typeof cursor.name !== 'string' ||
				typeof cursor.color !== 'string'
			) {
				return;
			}
			known.set(cursor.tabId, { message: cursor as CursorMessage, seenAt: now() });
			options.onChange();
		};
	}

	const heartbeatMs = options.heartbeatMs ?? 4000;
	const timer =
		heartbeatMs > 0 && options.channel
			? (options.setInterval ?? globalThis.setInterval)(() => {
					send();
					// Drop tabs that went quiet, such as one that was closed without a goodbye.
					let dropped = false;
					for (const [tabId, entry] of known) {
						if (now() - entry.seenAt > ttlMs) {
							known.delete(tabId);
							dropped = true;
						}
					}
					if (dropped) options.onChange();
				}, heartbeatMs)
			: null;

	return {
		identity,
		setCursor(scope, pageId, cursor, roomPeerId = null) {
			own = { scope, pageId, cursor, roomPeerId };
			send();
		},
		peers(scope, pageId) {
			const peers: TabCursorSource[] = [];
			for (const { message, seenAt } of known.values()) {
				if (message.scope !== scope || message.pageId !== pageId) continue;
				if (now() - seenAt > ttlMs) continue;
				peers.push({
					id: `tab:${message.tabId}`,
					name: message.name,
					color: message.color,
					cursor: message.cursor,
					roomPeerId: typeof message.roomPeerId === 'string' ? message.roomPeerId : null
				});
			}
			return peers;
		},
		close() {
			if (timer !== null) (options.clearInterval ?? globalThis.clearInterval)(timer as never);
			options.channel?.postMessage({ type: 'leave', tabId: options.tabId } satisfies TabMessage);
			if (options.channel) options.channel.onmessage = null;
			options.channel?.close();
		}
	};
}
