import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import {
	createPage,
	derivePageTitle,
	updatePageState,
	updatePageTitle,
	type EditorPage,
	type EditorSession
} from '../src/lib/editor/core/session.ts';
import {
	applyCrdtMerges,
	captureSessionCrdtEdits,
	reconcileSyncResult,
	syncUserPages,
	type PagesApi,
	type RemoteSharedPage
} from '../src/lib/editor/sync.ts';
import { EditorStorage } from '../src/lib/editor/persistence/storage.ts';
import { applyTextDiff } from '../src/lib/editor/collab/page-doc.ts';
import { createTabDocs, type TabDocs } from '../src/lib/editor/collab/tab-docs.ts';

const OWNER = 'owner-account';
const EDITOR = 'editor-account';
const VIEWER = 'viewer-account';
const PAGE = '57b177d2-4a84-42df-873d-dbb8e45def49';
const TIME = '2026-06-01T00:00:00.000Z';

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
const unb64 = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));

/** Models the Worker plus RPCs: access checks, seeding, the update log and compaction. */
class FakeServer {
	rows = new Map<string, Row>();
	snapshots = new Map<string, { state: Uint8Array; compacted: number }>();
	log = new Map<string, Array<{ seq: number; update: Uint8Array }>>();
	shares = new Map<string, Map<string, 'view' | 'edit'>>();
	clock = 0;
	requests: string[] = [];
	compactEvery = Infinity;

	addPage(content: string, owner = OWNER, id = PAGE) {
		this.rows.set(id, {
			id,
			user_id: owner,
			title: derivePageTitle(content),
			content,
			created_at: TIME,
			updated_at: TIME,
			deleted_at: null,
			revision: 1,
			change_seq: ++this.clock,
			crdt_enabled: false,
			crdt_seq: 0
		});
	}

	share(pageId: string, userId: string, role: 'view' | 'edit') {
		const shares = this.shares.get(pageId) ?? new Map();
		shares.set(userId, role);
		this.shares.set(pageId, shares);
	}

	role(pageId: string, userId: string) {
		const row = this.rows.get(pageId);
		if (!row || row.deleted_at) return null;
		return row.user_id === userId ? 'owner' : (this.shares.get(pageId)?.get(userId) ?? null);
	}

	doc(pageId: string) {
		const doc = new Y.Doc();
		const snapshot = this.snapshots.get(pageId);
		if (snapshot) Y.applyUpdate(doc, snapshot.state);
		for (const entry of this.log.get(pageId) ?? []) Y.applyUpdate(doc, entry.update);
		return doc;
	}

	text(pageId = PAGE) {
		return this.doc(pageId).getText('content').toString();
	}

	bump(row: Row) {
		row.revision += 1;
		row.change_seq = ++this.clock;
	}

	api(userId: string): PagesApi {
		const notFound = () => Object.assign(new Error('Page not found.'), { status: 404 });
		const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
		return {
			listPages: async ({ since } = {}) => {
				this.requests.push(`${userId} list`);
				return json({
					pages: [...this.rows.values()].filter(
						(row) => row.user_id === userId && row.change_seq > Number(since ?? 0)
					),
					cursor: String(this.clock)
				});
			},
			upsertPage: async (payload) => {
				this.requests.push(`${userId} write ${payload.id}`);
				const row = this.rows.get(payload.id);
				if (!row) {
					if (payload.expected_revision !== null) return { conflict: true, page: null };
					const created: Row = {
						...payload,
						user_id: userId,
						revision: 1,
						change_seq: ++this.clock,
						crdt_enabled: false,
						crdt_seq: 0
					};
					this.rows.set(created.id, created);
					return json({ conflict: false, page: created });
				}
				if (row.user_id !== userId) return { conflict: true, page: null };
				if (row.revision !== payload.expected_revision || row.crdt_enabled) {
					return json({ conflict: true, page: row });
				}
				Object.assign(row, {
					title: payload.title,
					content: payload.content,
					updated_at: payload.updated_at,
					deleted_at: payload.deleted_at
				});
				this.bump(row);
				return json({ conflict: false, page: row });
			},
			getSettings: async () => null,
			updateSettings: async () => ({ user_id: userId, active_page_id: null }),
			shared: {
				listSharedPages: async () =>
					json({
						pages: [...this.rows.values()]
							.filter((row) => row.user_id !== userId && this.role(row.id, userId))
							.map((row) => ({ ...row, role: this.role(row.id, userId) }))
					}) as { pages: RemoteSharedPage[] },
				writeSharedPage: async (payload) => {
					const row = this.rows.get(payload.id)!;
					const role = this.role(payload.id, userId) as 'view' | 'edit';
					if (row.revision !== payload.expected_revision || row.crdt_enabled) {
						return json({ conflict: true, page: { ...row, role } });
					}
					Object.assign(row, { title: payload.title, content: payload.content });
					this.bump(row);
					return json({ conflict: false, page: { ...row, role } });
				}
			},
			docs: {
				getPageDoc: async (pageId, sinceSeq) => {
					this.requests.push(`${userId} get ${sinceSeq}`);
					const role = this.role(pageId, userId);
					if (!role) throw notFound();
					const row = this.rows.get(pageId)!;
					const snapshot = this.snapshots.get(pageId);
					const since = Number(sinceSeq);
					// Like the Worker, anyone but the owner gets the current state and no log.
					const current = role !== 'owner' && row.crdt_enabled;
					return json({
						page_id: pageId,
						owner_id: row.user_id,
						role,
						enabled: row.crdt_enabled,
						revision: row.revision,
						head_seq: String(row.crdt_seq),
						compacted_seq: String(snapshot?.compacted ?? 0),
						snapshot: current
							? b64(Y.encodeStateAsUpdate(this.doc(pageId)))
							: snapshot && (since === 0 || since < snapshot.compacted)
								? b64(snapshot.state)
								: null,
						updates: current
							? []
							: (this.log.get(pageId) ?? [])
									.filter((entry) => entry.seq > Math.max(since, snapshot?.compacted ?? 0))
									.map((entry) => ({ seq: String(entry.seq), update: b64(entry.update) }))
					});
				},
				seedPageDoc: async (pageId, expectedRevision) => {
					this.requests.push(`${userId} seed`);
					if (!this.role(pageId, userId)) throw notFound();
					const row = this.rows.get(pageId)!;
					if (row.crdt_enabled) return { conflict: false, enabled: true, revision: row.revision };
					if (row.revision !== expectedRevision) {
						return { conflict: true, enabled: false, revision: row.revision };
					}
					const seed = new Y.Doc();
					seed.clientID = 0;
					seed.getText('content').insert(0, row.content);
					if (row.title !== derivePageTitle(row.content))
						seed.getText('title').insert(0, row.title);
					this.snapshots.set(pageId, { state: Y.encodeStateAsUpdate(seed), compacted: 0 });
					row.crdt_enabled = true;
					return { conflict: false, enabled: true, revision: row.revision };
				},
				pushPageDocUpdate: async (pageId, body) => {
					this.requests.push(`${userId} push`);
					const role = this.role(pageId, userId);
					if (!role) throw notFound();
					if (role === 'view') throw Object.assign(new Error('View only.'), { status: 403 });
					const row = this.rows.get(pageId)!;
					if (!row.crdt_enabled)
						throw Object.assign(new Error('Page document is not seeded yet.'), { status: 409 });
					row.crdt_seq += 1;
					const log = this.log.get(pageId) ?? [];
					log.push({ seq: row.crdt_seq, update: unb64(body.update) });
					this.log.set(pageId, log);
					this.bump(row);
					row.updated_at = new Date().toISOString();
					const doc = this.doc(pageId);
					row.content = doc.getText('content').toString();
					row.title = doc.getText('title').toString() || derivePageTitle(row.content);
					if (row.crdt_seq - (this.snapshots.get(pageId)?.compacted ?? 0) >= this.compactEvery) {
						this.snapshots.set(pageId, {
							state: Y.encodeStateAsUpdate(doc),
							compacted: row.crdt_seq
						});
						this.log.set(pageId, []);
					}
					return { seq: String(row.crdt_seq), revision: row.revision };
				},
				writePageMetadata: async (payload) => {
					this.requests.push(`${userId} metadata`);
					const row = this.rows.get(payload.id);
					if (!row || row.user_id !== userId) return { conflict: true, page: null };
					if (row.revision !== payload.expected_revision || !row.crdt_enabled) {
						return json({ conflict: true, page: row });
					}
					Object.assign(row, { updated_at: payload.updated_at, deleted_at: payload.deleted_at });
					this.bump(row);
					return json({ conflict: false, page: row });
				}
			}
		};
	}
}

/** A device: its own local session, synced like the app's performSync. */
class Device {
	constructor(
		readonly server: FakeServer,
		readonly userId: string,
		public session: EditorSession = { pages: [], activePageId: PAGE }
	) {}

	async sync(duringPass?: (device: Device) => void, api = this.server.api(this.userId)) {
		this.session = captureSessionCrdtEdits(this.session);
		const source = this.session;
		const pending = syncUserPages(api, this.userId, source);
		duringPass?.(this);
		const result = await pending;
		const reconciled =
			this.session === source
				? result.session
				: reconcileSyncResult(this.session, source, result.session);
		this.session = applyCrdtMerges(reconciled, this.session, source, result.crdtMerges).session;
		return result;
	}

	page(id = PAGE) {
		return this.session.pages.find((page) => page.id === id)!;
	}

	edit(transform: (text: string) => string, selection?: number, id = PAGE) {
		const page = this.page(id);
		const text = transform(page.content);
		const caret = selection ?? text.length;
		this.session = {
			...this.session,
			pages: this.session.pages.map((entry) =>
				entry.id === id
					? updatePageState(entry, { text, selectionStart: caret, selectionEnd: caret })
					: entry
			)
		};
	}

	select(position: number, id = PAGE) {
		this.session = {
			...this.session,
			pages: this.session.pages.map((entry) =>
				entry.id === id ? { ...entry, selectionStart: position, selectionEnd: position } : entry
			)
		};
	}
}

const forks = (device: Device) =>
	device.session.pages.filter((page) => page.title.includes('(Local conflict'));

async function seededPair(content = '# Notes\nhello world\n') {
	const server = new FakeServer();
	server.addPage(content);
	const a = new Device(server, OWNER);
	const b = new Device(server, OWNER);
	await a.sync();
	await b.sync();
	assert.ok(a.page().crdt && b.page().crdt, 'opening the page seeds its document');
	return { server, a, b };
}

test('the open page is seeded once from server text and never duplicated', async () => {
	const { server, a, b } = await seededPair();
	assert.equal(server.requests.filter((entry) => entry.endsWith('seed')).length, 2);
	assert.equal(server.snapshots.size, 1);
	await a.sync();
	await b.sync();
	assert.equal(a.page().content, '# Notes\nhello world\n');
	assert.equal(b.page().content, '# Notes\nhello world\n');
	assert.equal(server.text(), '# Notes\nhello world\n');
	assert.equal(a.page().syncStatus, 'synced');
});

test('concurrent offline edits on two devices of one account merge without conflict copies', async () => {
	const { server, a, b } = await seededPair();
	a.edit((text) => text.replace('hello', 'hello brave'));
	b.edit((text) => text.replace('world', 'world!!') + 'tail\n');
	await a.sync();
	await b.sync();
	await a.sync();
	const merged = '# Notes\nhello brave world!!\ntail\n';
	assert.equal(server.text(), merged);
	assert.equal(a.page().content, merged);
	assert.equal(b.page().content, merged);
	assert.equal(server.rows.get(PAGE)!.content, merged, 'server keeps a text projection');
	assert.deepEqual(forks(a), []);
	assert.deepEqual(forks(b), []);
	assert.equal(a.page().syncStatus, 'synced');
	assert.equal(b.page().syncStatus, 'synced');
});

test('a shared editor and the owner merge concurrent edits; a viewer only reads', async () => {
	const server = new FakeServer();
	server.addPage('one two');
	server.share(PAGE, EDITOR, 'edit');
	server.share(PAGE, VIEWER, 'view');
	const owner = new Device(server, OWNER);
	const editor = new Device(server, EDITOR);
	const viewer = new Device(server, VIEWER);
	await owner.sync();
	await editor.sync();
	await viewer.sync();
	assert.equal(editor.page().sharedRole, 'edit');
	assert.ok(editor.page().crdt);

	owner.edit((text) => `zero ${text}`);
	editor.edit((text) => `${text} three`);
	await owner.sync();
	await editor.sync();
	await owner.sync();
	await viewer.sync();
	for (const device of [owner, editor, viewer]) {
		assert.equal(device.page().content, 'zero one two three');
		assert.deepEqual(forks(device), []);
	}
	assert.equal(viewer.page().sharedRole, 'view');
	assert.ok(!server.requests.some((entry) => entry === `${VIEWER} push`));
});

test('edits typed while a sync pass is in flight are replayed once on the merged text', async () => {
	const { server, a, b } = await seededPair('alpha beta');
	b.edit(() => 'alpha beta gamma');
	await b.sync();
	a.edit((text) => `>${text}`);
	await a.sync((device) => device.edit((text) => text.replace('alpha', 'alpha!')));
	assert.equal(a.page().content, '>alpha! beta gamma');
	assert.equal(a.page().syncStatus, 'dirty', 'the in-flight edit is still unsent');
	await a.sync();
	await b.sync();
	assert.equal(server.text(), '>alpha! beta gamma');
	assert.equal(b.page().content, '>alpha! beta gamma');
	assert.equal(a.page().syncStatus, 'synced');
});

test('re-sending the same document update is idempotent', async () => {
	const { server, a, b } = await seededPair('base');
	a.edit((text) => `${text} more`);
	// The app saves captured edits before pushing; the tab then closes before it can
	// save the merged result, and the next launch pushes again.
	const saved = captureSessionCrdtEdits(a.session);
	a.session = saved;
	await a.sync();
	a.session = saved;
	await a.sync();
	await b.sync();
	assert.equal(server.text(), 'base more');
	assert.equal(a.page().content, 'base more');
	assert.equal(b.page().content, 'base more');
});

test('a remote insert before the caret keeps the caret on the same text', async () => {
	const { a, b } = await seededPair('hello world');
	b.edit((text) => `PREFIX ${text}`);
	await b.sync();
	a.select('hello '.length);
	await a.sync();
	const page = a.page();
	assert.equal(page.content, 'PREFIX hello world');
	assert.equal(page.content.slice(page.selectionStart), 'world');
});

test('a custom title merges, and an automatic title follows the merged first line', async () => {
	const { server, a, b } = await seededPair('first line\nbody');
	b.edit((text) => text.replace('first', 'First'));
	await b.sync();
	await a.sync();
	assert.equal(a.page().title, 'First line');

	a.session = {
		...a.session,
		pages: a.session.pages.map((page) => updatePageTitle(page, 'Pinned'))
	};
	await a.sync();
	await b.sync();
	assert.equal(b.page().title, 'Pinned');
	assert.equal(server.rows.get(PAGE)!.title, 'Pinned');
});

test('a draft on a page seeded elsewhere merges when the server text has not moved', async () => {
	const server = new FakeServer();
	server.addPage('shared base');
	const b = new Device(server, OWNER);
	await b.sync();
	// Model a device that pulled the page before it was seeded elsewhere.
	b.session = {
		...b.session,
		pages: b.session.pages.map((page) => ({ ...page, crdt: undefined }))
	};
	b.edit((text) => `${text} from b`);
	await b.sync();
	assert.equal(server.text(), 'shared base from b');
	assert.deepEqual(forks(b), []);
});

test('a draft whose base text moved on the server is kept as a conflict copy once', async () => {
	const server = new FakeServer();
	server.addPage('v1');
	const a = new Device(server, OWNER);
	const b = new Device(server, OWNER);
	await b.sync();
	b.session = {
		...b.session,
		pages: b.session.pages.map((page) => ({ ...page, crdt: undefined }))
	};
	await a.sync();
	a.edit(() => 'v2 from a');
	await a.sync();
	b.edit(() => 'v1 edited offline by b');
	await b.sync();
	assert.equal(b.page().content, 'v2 from a');
	assert.equal(forks(b).length, 1);
	assert.equal(forks(b)[0]!.content, 'v1 edited offline by b');
	assert.equal(server.text(), 'v2 from a');
});

test('deleting a document page wins over concurrent edits and keeps the unsent draft', async () => {
	const { server, a, b } = await seededPair('to delete');
	a.session = {
		...a.session,
		pages: a.session.pages.map((page) => ({
			...page,
			deletedAt: '2026-06-02T00:00:00.000Z',
			updatedAt: '2026-06-02T00:00:00.000Z',
			syncStatus: 'dirty' as const
		}))
	};
	b.edit((text) => `${text} but edited`);
	await a.sync();
	assert.ok(server.rows.get(PAGE)!.deleted_at, 'metadata-only delete reached the server');
	assert.equal(server.rows.get(PAGE)!.content, 'to delete');
	await b.sync();
	assert.equal(
		b.session.pages.find((page) => page.id === PAGE),
		undefined
	);
	assert.equal(forks(b).length, 1);
	assert.equal(forks(b)[0]!.content, 'to delete but edited');
});

test('a device behind compaction catches up from the snapshot', async () => {
	const { server, a, b } = await seededPair('x');
	server.compactEvery = 2;
	for (const suffix of ['1', '2', '3']) {
		a.edit((text) => `${text}${suffix}`);
		await a.sync();
	}
	assert.ok(server.snapshots.get(PAGE)!.compacted >= 2);
	b.edit((text) => `<${text}`);
	await b.sync();
	await a.sync();
	assert.equal(server.text(), '<x123');
	assert.equal(a.page().content, '<x123');
	assert.equal(b.page().content, '<x123');
});

test('a server without document routes keeps whole-text sync', async () => {
	const server = new FakeServer();
	server.addPage('legacy');
	const api = server.api(OWNER);
	delete api.docs;
	const { session } = await syncUserPages(api, OWNER, { pages: [], activePageId: PAGE });
	assert.equal(session.pages[0]!.crdt, undefined);
	assert.equal(server.rows.get(PAGE)!.crdt_enabled, false);
});

test('a failing seed leaves the page on whole-text sync without failing the pass', async () => {
	const server = new FakeServer();
	server.addPage('legacy');
	const api = server.api(OWNER);
	api.docs!.seedPageDoc = async () => {
		throw Object.assign(new Error('Not found.'), { status: 404 });
	};
	const result = await syncUserPages(api, OWNER, { pages: [], activePageId: PAGE });
	assert.equal(result.session.pages[0]!.content, 'legacy');
	assert.equal(result.session.pages[0]!.crdt, undefined);
});

test('document state survives storage round trips', async () => {
	EditorStorage.resetForTests();
	const { a } = await seededPair('persist me');
	await EditorStorage.saveUserState(OWNER, a.session);
	const loaded = (await EditorStorage.loadUserState(OWNER))!;
	const page = loaded.pages.find((entry) => entry.id === PAGE)! as EditorPage;
	assert.ok(page.crdt?.state instanceof Uint8Array);
	assert.equal(page.crdt.serverSeq, a.page().crdt!.serverSeq);
	const doc = new Y.Doc();
	Y.applyUpdate(doc, page.crdt.state);
	assert.equal(doc.getText('content').toString(), 'persist me');
});

test('text diffs never split surrogate pairs', () => {
	const doc = new Y.Doc();
	const text = doc.getText('content');
	applyTextDiff(text, 'a😀b');
	applyTextDiff(text, 'a😁b');
	assert.equal(text.toString(), 'a😁b');
	applyTextDiff(text, 'a😁😁b');
	assert.equal(text.toString(), 'a😁😁b');
	applyTextDiff(text, '');
	assert.equal(text.toString(), '');
	assert.equal(createPage('').crdt, undefined);
});

test('losing edit access keeps unsent edits as a copy and shows only the server text', async () => {
	const server = new FakeServer();
	server.addPage('owner text');
	server.share(PAGE, EDITOR, 'edit');
	const editor = new Device(server, EDITOR);
	await editor.sync();
	assert.ok(editor.page().crdt);
	editor.edit((text) => `${text} plus unsent`);
	editor.session = captureSessionCrdtEdits(editor.session);
	server.share(PAGE, EDITOR, 'view');
	await editor.sync();
	assert.equal(editor.page().sharedRole, 'view');
	assert.equal(editor.page().content, 'owner text');
	assert.equal(forks(editor).length, 1);
	assert.equal(forks(editor)[0]!.content, 'owner text plus unsent');
	assert.equal(server.text(), 'owner text');
});

test('a page deleted after the page list keeps the unsent draft instead of failing sync', async () => {
	const { server, a } = await seededPair('soon gone');
	a.edit((text) => `${text}, edited`);
	const api = server.api(OWNER);
	api.docs!.pushPageDocUpdate = async () => {
		throw Object.assign(new Error('Page not found.'), { status: 404 });
	};
	const result = await syncUserPages(api, OWNER, captureSessionCrdtEdits(a.session));
	assert.equal(
		result.session.pages.find((page) => page.id === PAGE),
		undefined
	);
	const copies = result.session.pages.filter((page) => page.title.includes('(Local conflict'));
	assert.equal(copies.length, 1);
	assert.equal(copies[0]!.content, 'soon gone, edited');
});

test('a delete-only edit reaches the server and other devices', async () => {
	const { server, a, b } = await seededPair('hello world');
	a.edit(() => 'hello');
	await a.sync();
	assert.equal(server.text(), 'hello');
	assert.equal(server.rows.get(PAGE)!.content, 'hello');
	assert.equal(a.page().syncStatus, 'synced');
	await b.sync();
	assert.equal(b.page().content, 'hello');
});

test('clearing a custom title back to the automatic title is pushed', async () => {
	const { server, a, b } = await seededPair('first line\nbody');
	a.session = {
		...a.session,
		pages: a.session.pages.map((page) => updatePageTitle(page, 'Pinned'))
	};
	await a.sync();
	await b.sync();
	assert.equal(b.page().title, 'Pinned');

	a.session = {
		...a.session,
		pages: a.session.pages.map((page) => updatePageTitle(page, 'first line'))
	};
	await a.sync();
	assert.equal(server.doc(PAGE).getText('title').toString(), '');
	assert.equal(server.rows.get(PAGE)!.title, 'first line');
	await b.sync();
	assert.equal(b.page().title, 'first line');
});

test('a delete-only edit typed during a sync pass stays dirty and is sent next pass', async () => {
	const { server, a, b } = await seededPair('hello world');
	a.edit((text) => `>${text}`);
	await a.sync((device) => device.edit((text) => text.replace(' world', '')));
	assert.equal(a.page().content, '>hello');
	assert.equal(a.page().syncStatus, 'dirty');
	assert.equal(server.text(), '>hello world');
	await a.sync();
	assert.equal(server.text(), '>hello');
	assert.equal(a.page().syncStatus, 'synced');
	await b.sync();
	assert.equal(b.page().content, '>hello');
});

test('a delete-only draft is kept as a copy when edit access is lost', async () => {
	const server = new FakeServer();
	server.addPage('owner text and more');
	server.share(PAGE, EDITOR, 'edit');
	const editor = new Device(server, EDITOR);
	await editor.sync();
	editor.edit(() => 'owner text');
	editor.session = captureSessionCrdtEdits(editor.session);
	server.share(PAGE, EDITOR, 'view');
	await editor.sync();
	assert.equal(editor.page().content, 'owner text and more');
	assert.equal(forks(editor).length, 1);
	assert.equal(forks(editor)[0]!.content, 'owner text');
	assert.equal(server.text(), 'owner text and more');
});

test('a page saved before deletes were tracked still sends its deletes', async () => {
	const { server, a, b } = await seededPair('keep this tail');
	a.session = {
		...a.session,
		pages: a.session.pages.map((page) => ({
			...page,
			crdt: {
				state: page.crdt!.state,
				serverVector: page.crdt!.serverVector,
				serverSeq: page.crdt!.serverSeq
			}
		}))
	};
	a.edit(() => 'keep this');
	await a.sync();
	assert.equal(server.text(), 'keep this');
	assert.equal(a.page().syncStatus, 'synced');
	await a.sync();
	assert.equal(a.page().syncStatus, 'synced');
	await b.sync();
	assert.equal(b.page().content, 'keep this');
});

test("a receiving device's edit time advances with a remote merged edit", async () => {
	const { server, a, b } = await seededPair('before');
	assert.equal(b.page().updatedAt, TIME);
	a.edit((text) => `${text} after`);
	await a.sync();
	const editedAt = server.rows.get(PAGE)!.updated_at;
	assert.ok(Date.parse(editedAt) > Date.parse(TIME), 'the append moved the server edit time');
	await b.sync();
	assert.equal(b.page().content, 'before after');
	assert.equal(b.page().updatedAt, editedAt);
});

const SECOND = '8d0c3f4a-3a35-4f53-9a6b-2f5f0a2b1c11';
const THIRD = 'c2b7f0de-6f0e-4c1f-8f0a-0b9d5a7e2d33';
const failure = (status: number, message: string) => Object.assign(new Error(message), { status });

/** A server whose document pushes for PAGE fail. */
function rejectingPush(server: FakeServer, error: Error) {
	const api = server.api(OWNER);
	const push = api.docs!.pushPageDocUpdate;
	api.docs!.pushPageDocUpdate = (pageId, body, signal) =>
		pageId === PAGE ? Promise.reject(error) : push(pageId, body, signal);
	return api;
}

test('one rejected page stays unsent while the pages after it still sync', async () => {
	const server = new FakeServer();
	server.addPage('big page');
	server.addPage('second page', OWNER, SECOND);
	const a = new Device(server, OWNER);
	await a.sync();
	a.session = { ...a.session, activePageId: SECOND };
	await a.sync();
	assert.ok(a.page().crdt && a.page(SECOND).crdt, 'both pages have documents');
	a.edit((text) => `${text} oversized`);
	a.edit((text) => `${text} edited`, undefined, SECOND);
	const added = createPage('brand new', { userId: OWNER, id: THIRD, isEphemeral: false });
	// The failing page comes first.
	a.session = { ...a.session, pages: [a.page(), a.page(SECOND), added] };
	const cursor = a.session.syncCursor;

	const api = rejectingPush(server, failure(413, 'Page update is too large.'));
	const result = await a.sync(undefined, api);

	assert.equal((result.pageSyncError as Error).message, 'Page update is too large.');
	assert.equal(server.text(SECOND), 'second page edited');
	assert.equal(server.rows.get(THIRD)!.content, 'brand new');
	assert.equal(server.text(), 'big page');
	assert.equal(a.page().content, 'big page oversized');
	assert.equal(a.page().syncStatus, 'dirty');
	assert.equal(a.page(SECOND).syncStatus, 'synced');
	assert.equal(result.session.syncCursor, cursor, 'the pass is listed again');
	assert.deepEqual(forks(a), []);

	const retry = await a.sync();
	assert.equal(retry.pageSyncError, undefined);
	assert.equal(server.text(), 'big page oversized');
	assert.equal(a.page().syncStatus, 'synced');
	assert.equal(a.session.pages.length, 3);
});

test('a page whose pull failed still receives the change on the next pass', async () => {
	const { server, a, b } = await seededPair('base');
	b.edit((text) => `${text} from b`);
	await b.sync();
	const api = server.api(OWNER);
	api.docs!.getPageDoc = async () => {
		throw failure(502, 'Upstream error.');
	};
	const failed = await a.sync(undefined, api);
	assert.ok(failed.pageSyncError);
	assert.equal(a.page().content, 'base');

	await a.sync();
	assert.equal(a.page().content, 'base from b');
});

test('a conflict copy that cannot be saved leaves the local draft in place', async () => {
	const server = new FakeServer();
	server.addPage('base');
	const wholeText = () => {
		const api = server.api(OWNER);
		delete api.docs;
		return api;
	};
	const a = new Device(server, OWNER);
	await a.sync(undefined, wholeText());
	a.edit(() => 'local draft');
	const row = server.rows.get(PAGE)!;
	row.content = 'remote change';
	server.bump(row);

	const api = wholeText();
	const write = api.upsertPage;
	api.upsertPage = (page, options) =>
		page.id === PAGE ? write(page, options) : Promise.reject(failure(502, 'Upstream error.'));
	const failed = await a.sync(undefined, api);

	assert.ok(failed.pageSyncError);
	assert.equal(failed.conflictCount, 0);
	assert.equal(a.page().content, 'local draft');
	assert.equal(a.page().syncStatus, 'dirty');
	assert.equal(a.session.pages.length, 1);

	await a.sync(undefined, wholeText());
	assert.equal(forks(a).length, 1);
	assert.equal(forks(a)[0]!.content, 'local draft');
	assert.equal(a.page().content, 'remote change');
});

test('session, client version and cancellation failures still stop the whole pass', async () => {
	for (const status of [401, 426]) {
		const { server, a } = await seededPair('base');
		a.edit((text) => `${text} more`);
		const api = rejectingPush(server, failure(status, `HTTP ${status}`));
		await assert.rejects(a.sync(undefined, api), new RegExp(`HTTP ${status}`));
		assert.equal(a.page().content, 'base more');
	}

	const { server, a } = await seededPair('base');
	a.edit((text) => `${text} more`);
	const controller = new AbortController();
	const api = server.api(OWNER);
	api.docs!.pushPageDocUpdate = async () => {
		controller.abort();
		throw new DOMException('Aborted', 'AbortError');
	};
	await assert.rejects(
		syncUserPages(api, OWNER, captureSessionCrdtEdits(a.session), new Date(), controller.signal),
		{ name: 'AbortError' }
	);
});

/** Three pages this device made and never sent. */
function unsentPages(device: Device) {
	device.session = {
		...device.session,
		pages: [PAGE, SECOND, THIRD].map((id) =>
			createPage(`draft ${id}`, { userId: OWNER, id, isEphemeral: false })
		)
	};
}

test('a pass stops at the first page another account answers for', async () => {
	const server = new FakeServer();
	const a = new Device(server, OWNER);
	unsentPages(a);
	// The session switched to another account after this pass listed the owner's pages.
	const api = { ...server.api(EDITOR), listPages: server.api(OWNER).listPages };

	await assert.rejects(a.sync(undefined, api), { name: 'AccountChangedError' });

	const written = server.requests.filter((request) => request.startsWith(`${EDITOR} write`));
	assert.equal(written.length, 1, 'no page after the first reaches the other account');
	assert.deepEqual(
		a.session.pages.map((page) => [page.content, page.syncStatus]),
		[PAGE, SECOND, THIRD].map((id) => [`draft ${id}`, 'dirty'])
	);
});

test('a pass stops at the first page that gets no response', async () => {
	for (const failure of [
		new TypeError('Failed to fetch'),
		new DOMException('The operation timed out.', 'TimeoutError')
	]) {
		const server = new FakeServer();
		const a = new Device(server, OWNER);
		unsentPages(a);
		const api = server.api(OWNER);
		let attempts = 0;
		api.upsertPage = async () => {
			attempts += 1;
			throw failure;
		};

		await assert.rejects(a.sync(undefined, api), { name: failure.name });
		assert.equal(attempts, 1);
		assert.equal(server.rows.size, 0);
	}
});

/** What one tab does for a keystroke: record the change in the page's document, then store it. */
async function typeInTab(
	tab: TabDocs,
	page: EditorPage,
	userId: string,
	transform: (text: string) => string,
	writerId: string
) {
	const current = tab.ensure(page);
	const text = transform(current.content);
	const edited = updatePageState(current, {
		text,
		selectionStart: text.length,
		selectionEnd: text.length
	});
	const captured = tab.capture(edited);
	await EditorStorage.saveUserState(
		userId,
		{ pages: [captured], activePageId: captured.id },
		{ removedPageIds: [], writerId }
	);
	return captured;
}

test('a page created in a tab is made on the server empty, seeded, and then gets its changes', async () => {
	EditorStorage.resetForTests();
	const server = new FakeServer();
	const tab = createTabDocs({ writerId: 'tab' });
	let page = createPage('', { id: PAGE, userId: OWNER, isEphemeral: false });
	for (const ch of 'first note')
		page = await typeInTab(tab, page, OWNER, (text) => text + ch, 'tab');

	const result = await syncUserPages(server.api(OWNER), OWNER, {
		pages: [page],
		activePageId: PAGE
	});

	assert.equal(server.text(), 'first note', 'the typed text is on the server exactly once');
	assert.equal(server.rows.get(PAGE)!.content, 'first note');
	assert.deepEqual(
		server.requests.filter((entry) => /write|seed/.test(entry)),
		[`${OWNER} write ${PAGE}`, `${OWNER} seed`].map((entry) => entry.replace('seed', `seed`)),
		'created empty, then seeded, never uploaded as text first'
	);
	const synced = result.session.pages.find((entry) => entry.id === PAGE)!;
	assert.equal(synced.syncStatus, 'synced');
	assert.equal(synced.content, 'first note');
	assert.ok(synced.crdt);
});

test('two tabs typing into a page that was never synced reach the server as one document', async () => {
	EditorStorage.resetForTests();
	const server = new FakeServer();
	const left = createTabDocs({ writerId: 'left' });
	const right = createTabDocs({ writerId: 'right' });
	const page = createPage('', { id: PAGE, userId: OWNER, isEphemeral: false });
	let leftPage = page;
	let rightPage = page;
	for (const ch of 'aaa')
		leftPage = await typeInTab(left, leftPage, OWNER, (text) => text + ch, 'left');
	for (const ch of 'bbb')
		rightPage = await typeInTab(right, rightPage, OWNER, (text) => text + ch, 'right');

	const stored = (await EditorStorage.loadUserState(OWNER))!;
	await syncUserPages(server.api(OWNER), OWNER, stored);

	assert.equal(server.text().replace(/[^a]/g, '').length, 3);
	assert.equal(server.text().replace(/[^b]/g, '').length, 3);
});

test('a page the server holds as text, edited in two tabs, syncs once and the server document replaces theirs', async () => {
	EditorStorage.resetForTests();
	const server = new FakeServer();
	server.addPage('shared base');
	const first = await syncUserPages(server.api(OWNER), OWNER, { pages: [], activePageId: PAGE });
	// The device knows the page as text only.
	const known = { ...first.session.pages[0]!, crdt: undefined };
	await EditorStorage.saveUserState(OWNER, { pages: [known], activePageId: PAGE });

	const left = createTabDocs({ writerId: 'left' });
	const right = createTabDocs({ writerId: 'right' });
	await typeInTab(left, known, OWNER, (text) => text + ' L', 'left');
	await typeInTab(right, known, OWNER, (text) => text + ' R', 'right');
	const stored = (await EditorStorage.loadUserState(OWNER))!;
	const edited = stored.pages.find((entry) => entry.id === PAGE)!;
	assert.equal(edited.content.match(/shared base/g)?.length, 1, 'tabs agree on one base');
	assert.ok(edited.content.includes(' L') && edited.content.includes(' R'));

	const result = await syncUserPages(server.api(OWNER), OWNER, stored);
	assert.equal(result.adoptions?.length, 1);
	assert.equal(server.text().match(/shared base/g)?.length, 1);
	assert.ok(server.text().includes(' L') && server.text().includes(' R'));

	await EditorStorage.saveUserState(OWNER, result.session, {
		removedPageIds: [],
		adoptions: result.adoptions
	});
	const saved = (await EditorStorage.loadUserPage(OWNER, PAGE))!;
	assert.equal(saved.crdt?.lineage, undefined, 'the server document replaced the local one');
	assert.equal(saved.syncStatus, 'synced');
	assert.equal(saved.content, server.text());
});

test('a new page on a server that cannot keep documents still syncs its text', async () => {
	EditorStorage.resetForTests();
	const server = new FakeServer();
	const tab = createTabDocs({ writerId: 'tab' });
	let page = createPage('', { id: PAGE, userId: OWNER, isEphemeral: false });
	for (const ch of 'plain text')
		page = await typeInTab(tab, page, OWNER, (text) => text + ch, 'tab');
	const api = server.api(OWNER);
	api.docs!.seedPageDoc = async () => {
		throw Object.assign(new Error('Page documents are not configured.'), { status: 503 });
	};

	const result = await syncUserPages(api, OWNER, { pages: [page], activePageId: PAGE });

	assert.equal(server.rows.get(PAGE)!.content, 'plain text', 'the text reached the server');
	const synced = result.session.pages.find((entry) => entry.id === PAGE)!;
	assert.equal(synced.syncStatus, 'synced');
	assert.equal(synced.content, 'plain text');
	assert.equal(result.adoptions?.length, 1);
	assert.equal(result.pageSyncError, undefined);
});

test('a text page an older tab renamed the base of still syncs as text, and is not added twice', async () => {
	EditorStorage.resetForTests();
	const server = new FakeServer();
	server.addPage('shared base');
	const first = await syncUserPages(server.api(OWNER), OWNER, { pages: [], activePageId: PAGE });
	const known = { ...first.session.pages[0]!, crdt: undefined };

	const tab = createTabDocs({ writerId: 'tab' });
	let page = await typeInTab(tab, known, OWNER, (text) => text + ' +edit', 'tab');
	// What an older version leaves behind after merging: the changes, without the base's name.
	const unnamed = { ...page.crdt! };
	delete (unnamed as { lineage?: string }).lineage;
	page = { ...page, crdt: unnamed };

	const result = await syncUserPages(server.api(OWNER), OWNER, {
		pages: [page],
		activePageId: PAGE
	});

	assert.equal(result.adoptions?.length, 1, 'taken through the text path');
	assert.equal(
		server.text().match(/shared base/g)?.length,
		1,
		'the base text is on the server once'
	);
	assert.ok(server.text().includes('+edit'));
});

for (const listed of [true, false]) {
	test(`an empty page the server holds as text, typed into here, reaches the server (${listed ? 'listed again' : 'unchanged since the last pass'})`, async () => {
		EditorStorage.resetForTests();
		const server = new FakeServer();
		server.addPage('');
		const first = await syncUserPages(server.api(OWNER), OWNER, {
			pages: [],
			activePageId: 'other-page'
		});
		const known = first.session.pages.find((entry) => entry.id === PAGE)!;
		assert.equal(server.rows.get(PAGE)!.crdt_enabled, false, 'still text on the server');

		const tab = createTabDocs({ writerId: 'tab' });
		let page = known;
		for (const ch of 'typed') page = await typeInTab(tab, page, OWNER, (text) => text + ch, 'tab');

		const result = await syncUserPages(server.api(OWNER), OWNER, {
			pages: [page],
			activePageId: PAGE,
			...(listed ? {} : { syncCursor: first.session.syncCursor })
		});

		assert.equal(result.pageSyncError, undefined);
		assert.equal(server.rows.get(PAGE)!.content, 'typed');
		assert.equal(server.text(), 'typed');
		const synced = result.session.pages.find((entry) => entry.id === PAGE)!;
		assert.equal(synced.syncStatus, 'synced');
		assert.equal(synced.content, 'typed');

		const again = await syncUserPages(server.api(OWNER), OWNER, result.session);
		assert.equal(again.pageSyncError, undefined);
		assert.equal(server.text(), 'typed');
		assert.equal(again.session.pages.find((entry) => entry.id === PAGE)!.syncStatus, 'synced');
	});
}

test('a new page whose seed failed after its empty row was made reaches the server next pass', async () => {
	EditorStorage.resetForTests();
	const server = new FakeServer();
	const tab = createTabDocs({ writerId: 'tab' });
	let page = createPage('', { id: PAGE, userId: OWNER, isEphemeral: false });
	for (const ch of 'offline') page = await typeInTab(tab, page, OWNER, (text) => text + ch, 'tab');
	const failing = server.api(OWNER);
	failing.docs!.seedPageDoc = async () => {
		throw new TypeError('Failed to fetch');
	};

	await assert.rejects(
		syncUserPages(failing, OWNER, { pages: [page], activePageId: PAGE }),
		TypeError
	);
	assert.equal(server.rows.get(PAGE)!.content, '', 'the empty row was made');

	const result = await syncUserPages(server.api(OWNER), OWNER, {
		pages: [page],
		activePageId: PAGE
	});

	assert.equal(result.pageSyncError, undefined);
	assert.equal(server.rows.get(PAGE)!.content, 'offline');
	assert.equal(server.text(), 'offline');
	const synced = result.session.pages.find((entry) => entry.id === PAGE)!;
	assert.equal(synced.syncStatus, 'synced');
	assert.equal(synced.content, 'offline');
	assert.deepEqual(forks({ session: result.session } as Device), []);
});
