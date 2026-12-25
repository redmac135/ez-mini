/**
 * How the tabs of one browser profile tell each other what they stored. Messages carry Yjs
 * updates and page IDs, never decisions: every receiver applies an update to its own document,
 * or reads the page again from IndexedDB, which is the record everyone shares. A tab that
 * misses messages (frozen, closed, or a browser without BroadcastChannel) catches up by reading
 * IndexedDB again when it becomes visible.
 */
export type TabMessage =
	/** New document bytes were stored for a page. */
	| { type: 'update'; scope: string; pageId: string; update: Uint8Array; from: string }
	/** A page record changed: created, removed, access, or its unsent edits. */
	| { type: 'page'; scope: string; pageId: string; from: string }
	/** The server took a page's edits: its record and unsent edits changed, its text did not. */
	| { type: 'sent'; scope: string; pageId: string; from: string }
	/** A page was emptied to load again from the server; rebuild it from storage. */
	| { type: 'reset'; scope: string; pageId: string; from: string }
	/** Many pages of a scope changed at once, such as an account removed from this device. */
	| { type: 'scope'; scope: string; from: string }
	/** A tab asks whichever tab can to sync a scope now. */
	| { type: 'sync'; scope: string; from: string }
	/** The account's folders, or where its pages are filed, changed (issue #52). */
	| { type: 'folders'; scope: string; from: string };

export interface TabBus {
	post(message: TabMessage): void;
	subscribe(listener: (message: TabMessage) => void): () => void;
	close(): void;
}

export const TAB_BUS_NAME = 'blank-pages';

export function createBroadcastBus(name = TAB_BUS_NAME): TabBus {
	const listeners = new Set<(message: TabMessage) => void>();
	let channel: BroadcastChannel | null = null;
	try {
		channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null;
	} catch {
		channel = null;
	}
	if (channel) {
		channel.onmessage = (event) => {
			const message = readMessage(event.data);
			if (message) for (const listener of listeners) listener(message);
		};
	}
	return {
		post(message) {
			try {
				channel?.postMessage(message);
			} catch {
				// Other tabs catch up from IndexedDB.
			}
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		close() {
			listeners.clear();
			if (channel) channel.onmessage = null;
			channel?.close();
			channel = null;
		}
	};
}

/** A BroadcastChannel stand-in for tests: delivers to every other bus of the hub, later. */
export function createMemoryHub() {
	const buses = new Set<{ deliver(message: TabMessage): void }>();
	return {
		connect(): TabBus {
			const listeners = new Set<(message: TabMessage) => void>();
			const bus = {
				deliver(message: TabMessage) {
					for (const listener of listeners) listener(message);
				}
			};
			buses.add(bus);
			return {
				post(message) {
					const copy = structuredClone(message);
					for (const other of buses) {
						if (other !== bus) setTimeout(() => other.deliver(copy), 0);
					}
				},
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				close() {
					listeners.clear();
					buses.delete(bus);
				}
			};
		}
	};
}

function readMessage(value: unknown): TabMessage | null {
	if (!value || typeof value !== 'object') return null;
	const message = value as Record<string, unknown>;
	if (typeof message.scope !== 'string' || typeof message.from !== 'string') return null;
	switch (message.type) {
		case 'update':
			return typeof message.pageId === 'string' && message.update instanceof Uint8Array
				? (message as TabMessage)
				: null;
		case 'page':
		case 'sent':
		case 'reset':
			return typeof message.pageId === 'string' ? (message as TabMessage) : null;
		case 'scope':
		case 'sync':
		case 'folders':
			return message as TabMessage;
		default:
			return null;
	}
}
