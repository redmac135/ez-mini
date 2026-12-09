import {
	expect,
	test,
	type BrowserContext,
	type Page,
	type Route,
	type WebSocketRoute
} from 'playwright/test';
import * as Y from 'yjs';

const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const TIME = '2099-01-01T00:00:00.000Z';
const account = {
	sessionId: 'session-a',
	userId: 'user-a',
	email: 'a@example.test',
	username: 'A',
	createdAt: 1,
	lastUsedAt: 2,
	active: true
};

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

/** The Worker and database for one account, as the API would answer the browser. */
class FakeApi {
	clock = 1;
	live: FakeLiveRoom | null = null;
	rows = new Map<string, Row>();
	seed: Uint8Array | null = null;
	log: Uint8Array[] = [];
	blocked = false;
	docReads = new Map<BrowserContext, number>();
	createdPageIds: string[] = [];

	constructor(content: string) {
		this.rows.set(PAGE_ID, {
			id: PAGE_ID,
			user_id: account.userId,
			title: firstLine(content),
			content,
			created_at: TIME,
			updated_at: TIME,
			deleted_at: null,
			revision: 1,
			change_seq: 1,
			crdt_enabled: false,
			crdt_seq: 0
		});
	}

	text() {
		return this.doc().getText('content').toString();
	}

	doc() {
		const doc = new Y.Doc();
		if (this.seed) Y.applyUpdate(doc, this.seed);
		for (const update of this.log) Y.applyUpdate(doc, update);
		return doc;
	}

	async attach(context: BrowserContext) {
		await context.route('http://localhost:1350/v1/**', (route) => this.handle(context, route));
	}

	private async handle(context: BrowserContext, route: Route) {
		const request = route.request();
		const url = new URL(request.url());
		const path = url.pathname.replace('/v1', '');
		const method = request.method();
		if (path === '/auth/session' || path === '/auth/accounts') {
			return route.fulfill({ json: { activeSession: account, sessions: [account] } });
		}
		if (this.blocked) return route.abort('internetdisconnected');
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
				this.createdPageIds.push(payload.id);
				const created = {
					...payload,
					user_id: account.userId,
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
			const row = this.rows.get(doc[1]!)!;
			if (doc[2] === 'topic') return route.fulfill({ status: 404, json: { error: 'Off.' } });
			if (doc[2] === 'seed') {
				if (!row.crdt_enabled && row.revision === request.postDataJSON().expected_revision) {
					const seed = new Y.Doc();
					seed.clientID = 0;
					seed.getText('content').insert(0, row.content);
					this.seed = Y.encodeStateAsUpdate(seed);
					row.crdt_enabled = true;
				}
				return route.fulfill({
					json: { conflict: !row.crdt_enabled, enabled: row.crdt_enabled, revision: row.revision }
				});
			}
			if (method === 'POST') {
				const update = new Uint8Array(Buffer.from(request.postDataJSON().update, 'base64'));
				this.log.push(update);
				row.crdt_seq = this.log.length;
				this.live?.publishUpdate(String(row.crdt_seq), update);
				row.content = this.text();
				row.title = firstLine(row.content);
				row.revision += 1;
				row.change_seq = ++this.clock;
				return route.fulfill({ json: { seq: String(row.crdt_seq), revision: row.revision } });
			}
			this.docReads.set(context, (this.docReads.get(context) ?? 0) + 1);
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
					snapshot: since === 0 && this.seed ? b64(this.seed) : null,
					updates: this.log
						.map((update, index) => ({ seq: String(index + 1), update: b64(update) }))
						.slice(since)
				}
			});
		}
		if (path === '/pages/shared') return route.fulfill({ json: { pages: [] } });
		return route.fulfill({ json: null });
	}
}

/** A page-scoped WebSocket room that models the Worker's welcome, cursor, and update frames. */
class FakeLiveRoom {
	private peers = new Map<
		WebSocketRoute,
		{ id: string; name: string; color: string; role: 'owner' | 'edit' | 'view'; cursor: unknown }
	>();
	private nextId = 0;

	constructor(private readonly api: FakeApi) {}

	attach(context: BrowserContext, name: string, role: 'owner' | 'edit' | 'view' = 'owner') {
		return context.routeWebSocket(
			(url) => url.pathname === `/v1/pages/${PAGE_ID}/live`,
			(socket) => this.connect(socket, name, role)
		);
	}

	get connections() {
		return [...this.peers.values()];
	}

	publishUpdate(seq: string, update: Uint8Array) {
		this.broadcast({ type: 'update', seq, update: b64(update) });
	}

	private connect(socket: WebSocketRoute, name: string, role: 'owner' | 'edit' | 'view') {
		const peer = {
			id: `peer-${++this.nextId}`,
			name,
			color: '#2f7fd1',
			role,
			cursor: null as unknown
		};
		const others = [...this.peers.values()];
		this.peers.set(socket, peer);
		socket.send(
			JSON.stringify({
				type: 'welcome',
				self: peer.id,
				role,
				ownerId: account.userId,
				head: String(this.api.log.length),
				peers: others
			})
		);
		for (const other of others) this.send(other, { type: 'join', peer });
		socket.onMessage((raw) => {
			if (typeof raw !== 'string') return;
			let message: Record<string, unknown>;
			try {
				message = JSON.parse(raw) as Record<string, unknown>;
			} catch {
				return;
			}
			if (message.type !== 'cursor' || role === 'view') return;
			peer.cursor = message.cursor;
			this.broadcast({ type: 'cursor', id: peer.id, cursor: peer.cursor }, socket);
		});
		socket.onClose(() => {
			if (!this.peers.delete(socket)) return;
			this.broadcast({ type: 'leave', id: peer.id });
		});
	}

	private send(
		peer: { id: string; name: string; color: string; role: string; cursor: unknown },
		message: unknown
	) {
		const socket = [...this.peers.entries()].find(([, value]) => value === peer)?.[0];
		if (socket) socket.send(JSON.stringify(message));
	}

	private broadcast(message: unknown, except?: WebSocketRoute) {
		for (const socket of this.peers.keys()) {
			if (socket !== except) socket.send(JSON.stringify(message));
		}
	}
}

/** Stores pages for the account on the app origin before the app first loads. */
async function storeLocalPages(page: Page, records: Array<Record<string, unknown>>) {
	await page.goto('/robots.txt');
	await page.evaluate(
		async ({ account, records }) => {
			localStorage.setItem('mini-auth-session', JSON.stringify(account));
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
					const tx = request.result.transaction('pages', 'readwrite');
					for (const record of records) {
						const crdt = record.crdt as { state: number[]; serverVector: number[] } | undefined;
						tx.objectStore('pages').put({
							...record,
							...(crdt && {
								crdt: {
									...crdt,
									state: new Uint8Array(crdt.state),
									serverVector: new Uint8Array(crdt.serverVector)
								}
							})
						});
					}
					tx.oncomplete = () => resolve();
					tx.onerror = () => reject(tx.error);
				};
			});
		},
		{ account, records }
	);
}

function pageRecord(content: string, extra: Record<string, unknown> = {}) {
	return {
		id: PAGE_ID,
		userId: account.userId,
		title: firstLine(content),
		content,
		selectionStart: 0,
		selectionEnd: 0,
		createdAt: TIME,
		updatedAt: TIME,
		deletedAt: null,
		lastSyncedAt: TIME,
		lastKnownRemoteUpdatedAt: TIME,
		lastKnownRemoteDeletedAt: null,
		serverRevision: 1,
		editGeneration: 0,
		syncStatus: 'synced',
		isEphemeral: false,
		...extra
	};
}

function storedContent(page: Page) {
	return page.evaluate(
		(id) =>
			new Promise<string | null>((resolve) => {
				const request = indexedDB.open('blank');
				request.onsuccess = () => {
					const read = request.result.transaction('pages').objectStore('pages').get(['user-a', id]);
					read.onsuccess = () => resolve(read.result?.content ?? null);
				};
			}),
		PAGE_ID
	);
}

function storedPageRecords(page: Page) {
	return page.evaluate(
		() =>
			new Promise<Array<{ id: string; content: string; syncStatus: string; writerId?: string }>>(
				(resolve) => {
					const request = indexedDB.open('blank');
					request.onsuccess = () => {
						const read = request.result
							.transaction('pages')
							.objectStore('pages')
							.index('userId')
							.getAll('user-a');
						read.onsuccess = () =>
							resolve(
								read.result.map((record) => ({
									id: record.id,
									content: record.content,
									syncStatus: record.syncStatus,
									writerId: record.writerId
								}))
							);
					};
				}
			)
	);
}

async function triggerSync(page: Page) {
	await page.evaluate(() => window.dispatchEvent(new Event('blur')));
}

test('two devices of one account merge concurrent edits without a conflict copy', async ({
	browser
}) => {
	const api = new FakeApi('alpha\nbeta\n');
	const contexts = [await browser.newContext(), await browser.newContext()];
	const [a, b] = await Promise.all(
		contexts.map(async (context) => {
			await api.attach(context);
			const page = await context.newPage();
			await storeLocalPages(page, [pageRecord('alpha\nbeta\n')]);
			await page.goto('/');
			return page;
		})
	);
	const editorA = a.getByRole('textbox', { name: 'Markdown editor' });
	const editorB = b.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editorA).toContainText('alpha', { timeout: 15000 });
	await expect(editorB).toContainText('alpha', { timeout: 15000 });
	// Opening the page seeds its document once; both devices then load it.
	await expect
		.poll(() => contexts.every((context) => (api.docReads.get(context) ?? 0) > 0))
		.toBe(true);
	expect(api.seed).not.toBeNull();

	// Both devices edit while the API is unreachable.
	api.blocked = true;
	await editorA.click();
	await a.keyboard.press('Control+End');
	await a.keyboard.type('gamma');
	await editorB.click();
	await b.keyboard.press('Control+Home');
	await b.keyboard.type('zero ');
	await expect(editorA).toContainText('gamma');
	await expect(editorB).toContainText('zero alpha');

	api.blocked = false;
	await triggerSync(a);
	await expect.poll(() => api.text()).toContain('gamma');
	await triggerSync(b);
	await expect.poll(() => api.text()).toBe('zero alpha\nbeta\ngamma');
	await triggerSync(a);
	for (const editor of [editorA, editorB]) {
		await expect(editor).toContainText('zero alpha');
		await expect(editor).toContainText('gamma');
	}
	expect(api.rows.get(PAGE_ID)!.content).toBe('zero alpha\nbeta\ngamma');
	expect(api.createdPageIds).toEqual([]);

	// Undo after a merge never removes the other device's text.
	await editorA.click();
	await a.keyboard.press('Control+z');
	await expect(editorA).toContainText('zero alpha');
	await Promise.all(contexts.map((context) => context.close()));
});

test('a CRDT page renders from local state and stays editable while remote work hangs', async ({
	page
}) => {
	const seed = new Y.Doc();
	seed.clientID = 0;
	seed.getText('content').insert(0, 'local document');
	const state = [...Y.encodeStateAsUpdate(seed)];
	const vector = [...Y.encodeStateVector(seed)];
	const pending: string[] = [];
	await page.route('http://localhost:1350/v1/**', async (route) => {
		const path = new URL(route.request().url()).pathname;
		if (path.endsWith('/auth/session') || path.endsWith('/auth/accounts')) {
			await route.fulfill({ json: { activeSession: account, sessions: [account] } });
			return;
		}
		// Page and document requests never answer: nothing may wait on them.
		pending.push(path);
	});
	await storeLocalPages(page, [
		pageRecord('local document', {
			serverRevision: 2,
			crdt: { state, serverVector: vector, serverSeq: '0' }
		})
	]);
	await page.goto('/');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toContainText('local document', { timeout: 15000 });
	await expect.poll(() => pending.some((path) => path.endsWith('/pages/sync'))).toBe(true);
	await editor.click();
	await page.keyboard.press('Control+End');
	await page.keyboard.type(' edited');
	await expect(editor).toContainText('local document edited');
	await expect.poll(() => storedContent(page)).toBe('local document edited');
	await page.reload();
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toContainText(
		'local document edited',
		{ timeout: 15000 }
	);
});

test('deleting text alone on a CRDT page reaches the server and the other device', async ({
	browser
}) => {
	// Oracle: after one device deletes " world" from "hello world", the merged document and
	// its plain-text projection must read "hello" everywhere. A delete adds no Yjs item, so a
	// client that only compares state vectors would wrongly report nothing to push.
	const api = new FakeApi('hello world');
	const contexts = [await browser.newContext(), await browser.newContext()];
	const [a, b] = await Promise.all(
		contexts.map(async (context) => {
			await api.attach(context);
			const page = await context.newPage();
			await storeLocalPages(page, [pageRecord('hello world')]);
			await page.goto('/');
			return page;
		})
	);
	const editorA = a.getByRole('textbox', { name: 'Markdown editor' });
	const editorB = b.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editorA).toContainText('hello world', { timeout: 15000 });
	await expect(editorB).toContainText('hello world', { timeout: 15000 });
	await expect
		.poll(() => contexts.every((context) => (api.docReads.get(context) ?? 0) > 0))
		.toBe(true);
	const appendsBefore = api.log.length;

	await editorA.click();
	await a.keyboard.press('Control+End');
	for (let i = 0; i < ' world'.length; i++) await a.keyboard.press('Backspace');
	await expect(editorA).not.toContainText('world');
	await triggerSync(a);

	await expect.poll(() => api.text()).toBe('hello');
	expect(api.log.length).toBeGreaterThan(appendsBefore);
	expect(api.rows.get(PAGE_ID)!.content).toBe('hello');
	await expect.poll(() => storedContent(a)).toBe('hello');

	await triggerSync(b);
	await expect(editorB).not.toContainText('world', { timeout: 15000 });
	await expect(editorB).toContainText('hello');
	await Promise.all(contexts.map((context) => context.close()));
});

test('same-profile offline tabs preserve both local edits in IndexedDB', async ({ browser }) => {
	const context = await browser.newContext();
	const api = new FakeApi('shared');
	api.blocked = true;
	await api.attach(context);
	await context.addInitScript(() => {
		if (typeof BroadcastChannel !== 'undefined') {
			Object.defineProperty(BroadcastChannel.prototype, 'onmessage', {
				configurable: true,
				get: () => null,
				set: () => {}
			});
		}
	});
	const seed = new Y.Doc({ gc: true });
	seed.clientID = 0;
	seed.getText('content').insert(0, 'shared');
	const crdt = {
		state: [...Y.encodeStateAsUpdate(seed)],
		serverVector: [...Y.encodeStateVector(seed)],
		serverSeq: '0'
	};
	const first = await context.newPage();
	await storeLocalPages(first, [pageRecord('shared', { crdt, serverRevision: 2 })]);
	await first.goto('/');
	const second = await context.newPage();
	await second.goto('/');
	const editorA = first.getByRole('textbox', { name: 'Markdown editor' });
	const editorB = second.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editorA).toHaveText('shared', { timeout: 15000 });
	await expect(editorB).toHaveText('shared', { timeout: 15000 });
	await context.setOffline(true);

	// No server or BroadcastChannel can help these two tabs: the only shared state is
	// their IndexedDB record. Both loaded the same CRDT snapshot before either edit.
	await editorA.click();
	await first.keyboard.press('Control+End');
	await first.keyboard.type(' from left');
	await editorB.click();
	await second.keyboard.press('Control+End');
	await second.keyboard.type(' from right');
	await expect(editorA).toContainText('from left');
	await expect(editorB).toContainText('from right');
	await expect
		.poll(async () => {
			const content = await storedContent(first);
			return content?.includes('from left') && content.includes('from right');
		})
		.toBe(true);
	await context.close();
	seed.destroy();
});

test('same-profile offline tabs preserve divergent text-only drafts as local copies', async ({
	browser
}) => {
	const context = await browser.newContext();
	const api = new FakeApi('shared');
	api.blocked = true;
	await api.attach(context);
	await context.addInitScript(() => {
		if (typeof BroadcastChannel !== 'undefined') {
			Object.defineProperty(BroadcastChannel.prototype, 'onmessage', {
				configurable: true,
				get: () => null,
				set: () => {}
			});
		}
	});
	const first = await context.newPage();
	await storeLocalPages(first, [pageRecord('shared', { serverRevision: 2 })]);
	await first.goto('/');
	const second = await context.newPage();
	await second.goto('/');
	const editorA = first.getByRole('textbox', { name: 'Markdown editor' });
	const editorB = second.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editorA).toHaveText('shared', { timeout: 15000 });
	await expect(editorB).toHaveText('shared', { timeout: 15000 });
	await context.setOffline(true);

	await editorA.click();
	await first.keyboard.press('Control+End');
	await first.keyboard.type(' from left');
	await expect(editorA).toContainText('from left');
	await expect.poll(() => storedContent(first)).toBe('shared from left');
	await editorB.fill('shared from right');
	await expect(editorB).toContainText('from right');
	await expect
		.poll(
			async () => {
				const records = await storedPageRecords(first);
				return (
					records.some((record) => record.content.includes('from left')) &&
					records.some((record) => record.content.includes('from right'))
				);
			},
			{ timeout: 15000 }
		)
		.toBe(true);
	await context.close();
});

test('two browser clients exchange edits and show a collaborator name on cursor hover', async ({
	browser
}) => {
	const api = new FakeApi('alpha beta\n');
	api.live = new FakeLiveRoom(api);
	const contexts = [await browser.newContext(), await browser.newContext()];
	const [owner, editor] = await Promise.all(
		contexts.map(async (context, index) => {
			await api.attach(context);
			await api.live!.attach(context, index === 0 ? 'Olive Owner' : 'Eddie Editor');
			const page = await context.newPage();
			await storeLocalPages(page, [pageRecord('alpha beta\n')]);
			await page.goto('/');
			return page;
		})
	);
	const ownerEditor = owner.getByRole('textbox', { name: 'Markdown editor' });
	const editing = editor.getByRole('textbox', { name: 'Markdown editor' });
	await expect(ownerEditor).toContainText('alpha beta', { timeout: 15000 });
	await expect(editing).toContainText('alpha beta', { timeout: 15000 });
	await expect
		.poll(() => contexts.every((context) => (api.docReads.get(context) ?? 0) > 0))
		.toBe(true);
	await expect.poll(() => api.live!.connections.length).toBe(2);

	// The editor's selection is sent as a relative Yjs position; the owner renders it on
	// the corresponding text and reveals the server-provided name only when hovered.
	await editing.click();
	await editor.keyboard.press('Control+Home');
	await editor.keyboard.press('ArrowRight');
	const remoteCaret = owner.locator('[data-remote-cursor="Eddie Editor"]');
	await expect(remoteCaret).toHaveCount(1, { timeout: 10000 });
	const label = remoteCaret.locator('.remote-caret-label');
	await expect(label).toBeHidden();
	await remoteCaret.hover();
	await expect(label).toBeVisible();
	await expect(label).toHaveText('Eddie Editor');

	// Stored document updates arrive through the live room without waiting for a later pull.
	await editing.click();
	await editor.keyboard.press('Control+End');
	await editor.keyboard.type(' and shared');
	await expect.poll(() => api.text(), { timeout: 15000 }).toBe('alpha beta\n and shared');
	await expect(ownerEditor).toContainText('and shared', { timeout: 15000 });
	await expect(editing).toContainText('and shared');
	await Promise.all(contexts.map((context) => context.close()));
});
