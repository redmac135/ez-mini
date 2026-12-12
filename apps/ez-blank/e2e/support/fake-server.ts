import type { BrowserContext, Page, Route, WebSocketRoute } from 'playwright/test';
import * as Y from 'yjs';

export const TIME = '2099-01-01T00:00:00.000Z';

export interface FakeAccount {
	sessionId: string;
	userId: string;
	email: string;
	displayName: string;
}

export const accountA: FakeAccount = {
	sessionId: 'session-a',
	userId: 'user-a',
	email: 'a@example.test',
	displayName: 'Account A'
};
export const accountB: FakeAccount = {
	sessionId: 'session-b',
	userId: 'user-b',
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

type Row = {
	id: string;
	user_id: string;
	title: string;
	content: string;
	created_at: string;
	updated_at: string;
	deleted_at: string | null;
	revision: number;
	change_seq: number;
	crdt_enabled: boolean;
	crdt_seq: number;
};

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

function firstLine(content: string) {
	const line = content
		.split('\n')
		.map((entry) => entry.trim())
		.find(Boolean);
	return line ? line.replace(/\s+/g, ' ').slice(0, 48) : 'Untitled';
}

/** One account's pages and documents, as the Worker and database would hold them. */
class AccountData {
	clock = 1;
	rows = new Map<string, Row>();
	docs = new Map<string, { seed: Uint8Array | null; log: Uint8Array[] }>();
	requests: string[] = [];

	constructor(readonly account: FakeAccount) {}

	addPage(id: string, content: string) {
		this.rows.set(id, {
			id,
			user_id: this.account.userId,
			title: firstLine(content),
			content,
			created_at: TIME,
			updated_at: TIME,
			deleted_at: null,
			revision: 1,
			change_seq: this.clock,
			crdt_enabled: false,
			crdt_seq: 0
		});
	}

	private store(id: string) {
		let doc = this.docs.get(id);
		if (!doc) this.docs.set(id, (doc = { seed: null, log: [] }));
		return doc;
	}

	text(id: string) {
		const store = this.store(id);
		const doc = new Y.Doc();
		if (store.seed) Y.applyUpdate(doc, store.seed);
		for (const update of store.log) Y.applyUpdate(doc, update);
		const text = doc.getText('content').toString();
		doc.destroy();
		return text;
	}

	async handle(route: Route, path: string) {
		const request = route.request();
		const url = new URL(request.url());
		const method = request.method();
		this.requests.push(`${method} ${path}`);
		if (path === '/pages/sync' && method === 'GET') {
			const since = Number(url.searchParams.get('since') ?? 0);
			return route.fulfill({
				json: {
					pages: [...this.rows.values()].filter((row) => row.change_seq > since),
					cursor: String(this.clock)
				}
			});
		}
		if (path === '/pages/sync' && method === 'POST') {
			const payload = request.postDataJSON();
			const row = this.rows.get(payload.id);
			if (!row) {
				const created: Row = {
					...payload,
					user_id: this.account.userId,
					revision: 1,
					change_seq: ++this.clock,
					crdt_enabled: false,
					crdt_seq: 0
				};
				this.rows.set(payload.id, created);
				return route.fulfill({ json: { conflict: false, page: created } });
			}
			const textWrite = 'content' in payload && !payload.metadata_only;
			if (row.revision !== payload.expected_revision || row.crdt_enabled === textWrite) {
				return route.fulfill({ json: { conflict: true, page: row } });
			}
			Object.assign(row, {
				...(textWrite && { title: payload.title, content: payload.content }),
				updated_at: payload.updated_at,
				deleted_at: payload.deleted_at,
				revision: row.revision + 1,
				change_seq: ++this.clock
			});
			return route.fulfill({ json: { conflict: false, page: row } });
		}
		const doc = /^\/pages\/([^/]+)\/doc(?:\/(seed|topic))?$/.exec(path);
		if (doc) {
			const row = this.rows.get(doc[1]!);
			if (!row) return route.fulfill({ status: 404, json: { error: 'No page.' } });
			const store = this.store(row.id);
			if (doc[2] === 'topic') return route.fulfill({ status: 404, json: { error: 'Off.' } });
			if (doc[2] === 'seed') {
				if (!row.crdt_enabled && row.revision === request.postDataJSON().expected_revision) {
					const seed = new Y.Doc();
					seed.clientID = 0;
					if (row.content) seed.getText('content').insert(0, row.content);
					store.seed = Y.encodeStateAsUpdate(seed);
					row.crdt_enabled = true;
				}
				return route.fulfill({
					json: { conflict: !row.crdt_enabled, enabled: row.crdt_enabled, revision: row.revision }
				});
			}
			if (method === 'POST') {
				store.log.push(new Uint8Array(Buffer.from(request.postDataJSON().update, 'base64')));
				row.crdt_seq = store.log.length;
				row.content = this.text(row.id);
				row.title = firstLine(row.content);
				row.revision += 1;
				row.change_seq = ++this.clock;
				return route.fulfill({ json: { seq: String(row.crdt_seq), revision: row.revision } });
			}
			const since = Number(url.searchParams.get('since_seq') ?? 0);
			return route.fulfill({
				json: {
					page_id: row.id,
					owner_id: row.user_id,
					role: 'owner',
					enabled: row.crdt_enabled,
					revision: row.revision,
					head_seq: String(row.crdt_seq),
					compacted_seq: '0',
					snapshot: since === 0 && store.seed ? b64(store.seed) : null,
					updates: store.log
						.map((update, index) => ({ seq: String(index + 1), update: b64(update) }))
						.slice(since)
				}
			});
		}
		if (path === '/pages/shared') return route.fulfill({ json: { pages: [] } });
		return route.fulfill({ json: null });
	}
}

/**
 * A page's live room as the Worker models it: one entry per connected socket, which is how a
 * second tab of the same account looks to the first. Relays carets only.
 */
export class FakeLiveRoom {
	private peers = new Map<
		WebSocketRoute,
		{ id: string; name: string; color: string; role: 'owner'; cursor: unknown }
	>();
	private nextId = 0;

	constructor(
		private readonly account: FakeAccount,
		private readonly head: () => number
	) {}

	attach(context: BrowserContext, pageId: string) {
		return context.routeWebSocket(
			(url) => url.pathname === `/v1/pages/${pageId}/live`,
			(socket) => this.connect(socket)
		);
	}

	get connections() {
		return [...this.peers.values()];
	}

	private connect(socket: WebSocketRoute) {
		const peer = {
			id: `peer-${++this.nextId}`,
			// The room knows the account's name, not which tab it is.
			name: this.account.displayName,
			color: '#2f7fd1',
			role: 'owner' as const,
			cursor: null as unknown
		};
		const others = [...this.peers.values()];
		this.peers.set(socket, peer);
		socket.send(
			JSON.stringify({
				type: 'welcome',
				self: peer.id,
				role: 'owner',
				ownerId: this.account.userId,
				head: String(this.head()),
				peers: others
			})
		);
		for (const [other, entry] of this.peers) {
			if (entry !== peer) other.send(JSON.stringify({ type: 'join', peer }));
		}
		socket.onMessage((raw) => {
			if (typeof raw !== 'string') return;
			let message: Record<string, unknown>;
			try {
				message = JSON.parse(raw) as Record<string, unknown>;
			} catch {
				return;
			}
			if (message.type !== 'cursor') return;
			peer.cursor = message.cursor;
			for (const other of this.peers.keys()) {
				if (other !== socket) {
					other.send(JSON.stringify({ type: 'cursor', id: peer.id, cursor: peer.cursor }));
				}
			}
		});
		socket.onClose(() => {
			if (!this.peers.delete(socket)) return;
			for (const other of this.peers.keys()) {
				other.send(JSON.stringify({ type: 'leave', id: peer.id }));
			}
		});
	}
}

/**
 * The Worker for a device: a cookie that names the active session (shared by every tab), the
 * list of signed-in sessions, and one account's data per session. A data request acts as the
 * session it names in `x-ez-session`, as the real Worker does, and as the cookie's otherwise.
 */
export class FakeServer {
	accounts = new Map<string, AccountData>();
	signedIn: FakeAccount[] = [];
	activeSessionId: string | null = null;
	/** Pages and documents cannot be reached; sign-in endpoints still answer. */
	pagesBlocked = false;
	/** How long each session's data requests take to answer, in milliseconds. */
	slowSessions = new Map<string, number>();
	logoutCalls: string[] = [];
	switchCalls: string[] = [];
	/** Which session each data request acted as. */
	dataRequests: Array<{ sessionId: string | null; path: string; method: string }> = [];

	signIn(account: FakeAccount, options: { active?: boolean } = {}) {
		this.signedIn.push(account);
		this.accounts.set(account.sessionId, new AccountData(account));
		if (options.active ?? this.activeSessionId === null) this.activeSessionId = account.sessionId;
		return this.accounts.get(account.sessionId)!;
	}

	data(account: FakeAccount) {
		return this.accounts.get(account.sessionId)!;
	}

	private sessions() {
		return {
			activeSession: this.signedIn.find((a) => a.sessionId === this.activeSessionId)
				? summary(this.signedIn.find((a) => a.sessionId === this.activeSessionId)!, true)
				: null,
			sessions: this.signedIn.map((a) => summary(a, a.sessionId === this.activeSessionId))
		};
	}

	/** Set when a test gives a page a live room. */
	room: FakeLiveRoom | null = null;

	async attach(
		context: BrowserContext,
		options: { room?: { account: FakeAccount; pageId: string } } = {}
	) {
		await context.route(/supabase\.co/, (route) => route.abort());
		if (options.room) {
			const { account, pageId } = options.room;
			this.room = new FakeLiveRoom(
				account,
				() => this.accounts.get(account.sessionId)?.docs.get(pageId)?.log.length ?? 0
			);
			await this.room.attach(context, pageId);
		} else {
			// The live room's socket would otherwise reach whatever listens on :1350 on this machine.
			await context.routeWebSocket(
				(url) => url.port === '1350',
				(socket) => socket.close()
			);
		}
		await context.route('http://localhost:1350/v1/**', (route) => this.handle(route));
	}

	private async handle(route: Route) {
		const request = route.request();
		const path = new URL(request.url()).pathname.replace('/v1', '');
		const method = request.method();
		if (path === '/auth/session' || path === '/auth/accounts') {
			return route.fulfill({ json: this.sessions() });
		}
		if (path === '/auth/switch') {
			const { sessionId } = request.postDataJSON();
			this.switchCalls.push(sessionId);
			if (this.signedIn.some((a) => a.sessionId === sessionId)) this.activeSessionId = sessionId;
			return route.fulfill({ json: this.sessions() });
		}
		if (path === '/auth/anonymous') {
			this.activeSessionId = null;
			return route.fulfill({ json: this.sessions() });
		}
		if (path === '/auth/logout') {
			const sessionId = request.postDataJSON()?.sessionId ?? this.activeSessionId;
			this.logoutCalls.push(sessionId);
			this.signedIn = this.signedIn.filter((a) => a.sessionId !== sessionId);
			if (this.activeSessionId === sessionId)
				this.activeSessionId = this.signedIn[0]?.sessionId ?? null;
			return route.fulfill({ json: this.sessions() });
		}
		const sessionId = request.headers()['x-ez-session'] ?? this.activeSessionId;
		this.dataRequests.push({ sessionId, path, method });
		if (this.pagesBlocked) return route.abort('internetdisconnected');
		const delay = sessionId ? this.slowSessions.get(sessionId) : undefined;
		if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
		const account = sessionId ? this.accounts.get(sessionId) : undefined;
		if (!account) return route.fulfill({ status: 401, json: { error: 'No active session.' } });
		return account.handle(route, path);
	}
}

/** Stores an account's pages in the app origin's IndexedDB before the app first loads. */
export async function storeLocalPages(
	page: Page,
	account: FakeAccount,
	records: Array<{ id: string; content: string; updatedAt: string; syncStatus?: string }>,
	options: {
		activePageId?: string;
		/** What this browser remembers: the account on screen and the accounts it knows. */
		active?: boolean;
		knownAccounts?: FakeAccount[];
	} = {}
) {
	await page.goto('/robots.txt');
	await page.evaluate(
		async ({ account, records, options, TIME, active, known }) => {
			if (active) localStorage.setItem('blank-last-auth-session', JSON.stringify(active));
			if (known) localStorage.setItem('blank-auth-sessions', JSON.stringify(known));
			await new Promise<void>((resolve, reject) => {
				const request = indexedDB.open('blank', 1);
				request.onupgradeneeded = () => {
					const pages = request.result.createObjectStore('pages', { keyPath: ['userId', 'id'] });
					pages.createIndex('userId', 'userId');
					pages.createIndex('updatedAt', ['userId', 'updatedAt']);
					const settings = request.result.createObjectStore('settings', {
						keyPath: ['userId', 'key']
					});
					settings.createIndex('userId', 'userId');
				};
				request.onerror = () => reject(request.error);
				request.onsuccess = () => {
					const tx = request.result.transaction(['pages', 'settings'], 'readwrite');
					for (const record of records) {
						const first =
							record.content
								.split('\n')
								.map((entry: string) => entry.trim())
								.find(Boolean) ?? 'Untitled';
						tx.objectStore('pages').put({
							id: record.id,
							userId: account.userId,
							title: first.slice(0, 48),
							content: record.content,
							selectionStart: 0,
							selectionEnd: 0,
							createdAt: TIME,
							updatedAt: record.updatedAt,
							deletedAt: null,
							lastSyncedAt: TIME,
							lastKnownRemoteUpdatedAt: TIME,
							lastKnownRemoteDeletedAt: null,
							serverRevision: 1,
							editGeneration: 0,
							syncStatus: record.syncStatus ?? 'synced',
							isEphemeral: false
						});
					}
					if (options.activePageId) {
						tx.objectStore('settings').put({
							userId: account.userId,
							key: 'activePageId',
							value: options.activePageId,
							updatedAt: TIME
						});
					}
					tx.oncomplete = () => {
						request.result.close();
						resolve();
					};
					tx.onerror = () => reject(tx.error);
				};
			});
		},
		{
			account,
			records,
			options,
			TIME,
			active: options.active === false ? null : summary(account, true),
			known: options.knownAccounts?.map((entry) => summary(entry, entry.userId === account.userId))
		}
	);
}

export const triggerSync = (page: Page) =>
	page.evaluate(() => window.dispatchEvent(new Event('blur')));
