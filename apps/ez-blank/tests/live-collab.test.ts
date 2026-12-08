import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { createPage, derivePageTitle, type EditorPage } from '../src/lib/editor/core/session.ts';
import {
	captureCrdtEdits,
	syncCrdtPage,
	type PageDocsApi,
	type RemotePageDoc
} from '../src/lib/editor/collab/crdt-sync.ts';
import { hasPendingChanges, createPageDoc } from '../src/lib/editor/collab/page-doc.ts';
import {
	applyLiveUpdates,
	encodeLiveCursor,
	mergeServerMark,
	resolveLiveCursors,
	type LiveCursor
} from '../src/lib/editor/collab/live-page.ts';

const PAGE = '57b177d2-4a84-42df-873d-dbb8e45def49';
const OWNER = 'owner-account';
const TIME = '2026-06-01T00:00:00.000Z';
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const unb64 = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));

type Role = 'owner' | 'edit' | 'view';

/**
 * The document routes plus the live room: every stored update is relayed to each
 * connected client, in whatever order the test delivers it.
 */
class LiveServer {
	seed: Uint8Array;
	log: Uint8Array[] = [];
	roles = new Map<string, Role>();
	clients: LiveClient[] = [];

	constructor(content: string) {
		const doc = new Y.Doc();
		doc.clientID = 0;
		doc.getText('content').insert(0, content);
		this.seed = Y.encodeStateAsUpdate(doc);
	}

	text() {
		const doc = new Y.Doc();
		Y.applyUpdate(doc, this.seed);
		for (const update of this.log) Y.applyUpdate(doc, update);
		return doc.getText('content').toString();
	}

	api(userId: string): PageDocsApi {
		const role = () => {
			const value = this.roles.get(userId);
			if (!value) throw Object.assign(new Error('Page not found.'), { status: 404 });
			return value;
		};
		return {
			getPageDoc: async (pageId, sinceSeq) => {
				const access = role();
				const since = Number(sinceSeq);
				return {
					page_id: pageId,
					owner_id: OWNER,
					role: access,
					enabled: true,
					revision: this.log.length + 1,
					head_seq: String(this.log.length),
					compacted_seq: '0',
					snapshot: since === 0 ? b64(this.seed) : null,
					updates: this.log
						.map((update, index) => ({ seq: String(index + 1), update: b64(update) }))
						.slice(since)
				} satisfies RemotePageDoc;
			},
			pushPageDocUpdate: async (_pageId, body) => {
				if (role() === 'view') {
					throw Object.assign(new Error('This page is shared view only.'), { status: 403 });
				}
				const update = unb64(body.update);
				this.log.push(update);
				const seq = String(this.log.length);
				for (const client of this.clients) client.inbox.set(seq, update);
				return { seq, revision: this.log.length + 1 };
			},
			seedPageDoc: async () => {
				throw new Error('Pages in this test are seeded already.');
			},
			writePageMetadata: async () => {
				throw new Error('Not used.');
			}
		};
	}
}

/** One collaborator's tab: its page, as the app holds it, and what the room delivered. */
class LiveClient {
	page: EditorPage;
	inbox = new Map<string, Uint8Array>();
	readonly api: PageDocsApi;

	constructor(
		readonly server: LiveServer,
		readonly userId: string,
		readonly role: Role
	) {
		server.roles.set(userId, role);
		server.clients.push(this);
		this.api = server.api(userId);
		const doc = new Y.Doc();
		Y.applyUpdate(doc, server.seed);
		const content = doc.getText('content').toString();
		this.page = {
			...createPage(content, { id: PAGE, userId, now: TIME, isEphemeral: false }),
			...(role !== 'owner' && { sharedRole: role }),
			serverRevision: 1,
			syncStatus: 'synced',
			crdt: {
				state: Y.encodeStateAsUpdate(doc),
				serverVector: Y.encodeStateVector(doc),
				serverSeq: '0'
			}
		};
	}

	/** Types at a position without syncing, as the editor does. */
	type(at: number, text: string) {
		const content = this.page.content.slice(0, at) + text + this.page.content.slice(at);
		this.page = {
			...this.page,
			content,
			text: content,
			title: derivePageTitle(content),
			selectionStart: at + text.length,
			selectionEnd: at + text.length,
			syncStatus: 'dirty'
		};
	}

	select(start: number, end = start) {
		this.page = { ...this.page, selectionStart: start, selectionEnd: end };
	}

	/** The live push: record edits, then push and pull this page's document. */
	async push() {
		this.page = captureCrdtEdits(this.page);
		const outcome = await syncCrdtPage(this.api, this.page, null, {
			canEdit: this.role !== 'view',
			ownerId: OWNER
		});
		assert.ok(outcome);
		this.page = outcome.page;
		this.prune();
		return outcome;
	}

	/** Applies whatever the room delivered. */
	receive() {
		const result = applyLiveUpdates(this.page, this.inbox, this.role !== 'view');
		this.page = result.page;
		this.prune();
		return result;
	}

	private prune() {
		const seq = BigInt(this.page.crdt!.serverSeq);
		for (const key of this.inbox.keys()) if (BigInt(key) <= seq) this.inbox.delete(key);
	}
}

test('three collaborators typing at once converge, live, without losing unsent text', async () => {
	const server = new LiveServer('shared plan\n');
	const owner = new LiveClient(server, OWNER, 'owner');
	const editor = new LiveClient(server, 'editor-account', 'edit');
	const viewer = new LiveClient(server, 'viewer-account', 'view');

	owner.type(0, '# ');
	editor.type(editor.page.content.length, 'step one\n');
	await owner.push();

	// The editor is mid-sentence when the owner's change arrives.
	editor.type(editor.page.content.length, 'step tw');
	const received = editor.receive();
	assert.equal(received.gap, false);
	assert.equal(editor.page.content, '# shared plan\nstep one\nstep tw');
	assert.equal(
		editor.page.selectionStart,
		editor.page.content.length,
		'the caret follows its text'
	);
	assert.equal(editor.page.syncStatus, 'dirty', 'unsent text is still waiting to be pushed');

	viewer.receive();
	assert.equal(viewer.page.content, '# shared plan\n');
	assert.equal(viewer.page.syncStatus, 'synced');

	await editor.push();
	owner.receive();
	viewer.receive();
	for (const client of [owner, editor, viewer]) {
		assert.equal(client.page.content, '# shared plan\nstep one\nstep tw', client.userId);
		assert.equal(client.page.syncStatus, 'synced', client.userId);
		assert.equal(client.inbox.size, 0, client.userId);
	}
	assert.equal(server.text(), '# shared plan\nstep one\nstep tw');

	// Concurrent edits in the same spot both survive.
	owner.type(2, 'Our ');
	editor.type(2, 'The ');
	await owner.push();
	await editor.push();
	owner.receive();
	viewer.receive();
	const merged = server.text();
	assert.match(merged, /^# (Our The |The Our )shared plan/);
	for (const client of [owner, editor, viewer]) assert.equal(client.page.content, merged);
});

test('applying relayed updates never marks local text as sent', async () => {
	const server = new LiveServer('hello');
	const owner = new LiveClient(server, OWNER, 'owner');
	const editor = new LiveClient(server, 'editor-account', 'edit');

	owner.type(5, ' world');
	await owner.push();
	editor.type(0, '>> ');
	editor.receive();
	const doc = createPageDoc(editor.page.crdt);
	assert.equal(hasPendingChanges(doc, editor.page.crdt!), true, 'the local prefix is pending');
	const before = server.log.length;
	await editor.push();
	assert.equal(server.log.length, before + 1);
	assert.equal(server.text(), '>> hello world');

	// Nothing left to send: the remote text alone is not re-pushed.
	owner.receive();
	const quiet = await owner.push();
	assert.equal(quiet.pushed, false);
});

test('a relayed delete reaches collaborators and is not sent back', async () => {
	const server = new LiveServer('keep this, drop that');
	const owner = new LiveClient(server, OWNER, 'owner');
	const editor = new LiveClient(server, 'editor-account', 'edit');
	owner.page = {
		...owner.page,
		content: 'keep this',
		text: 'keep this',
		title: 'keep this',
		syncStatus: 'dirty'
	};
	await owner.push();
	editor.receive();
	assert.equal(editor.page.content, 'keep this');
	assert.equal(editor.page.syncStatus, 'synced');
	assert.equal((await editor.push()).pushed, false);
	assert.equal(server.log.length, 1);
});

test('out-of-order relays wait for the missing update, then apply in order', async () => {
	const server = new LiveServer('');
	const writer = new LiveClient(server, OWNER, 'owner');
	const reader = new LiveClient(server, 'editor-account', 'edit');
	for (const word of ['one ', 'two ', 'three ']) {
		writer.type(writer.page.content.length, word);
		await writer.push();
	}
	const second = reader.inbox.get('2')!;
	reader.inbox.delete('2');
	const partial = reader.receive();
	assert.equal(partial.gap, true, 'seq 3 is waiting on seq 2');
	assert.equal(reader.page.content, 'one ');
	assert.equal(reader.page.crdt!.serverSeq, '1');

	reader.inbox.set('2', second);
	const complete = reader.receive();
	assert.equal(complete.gap, false);
	assert.equal(reader.page.content, 'one two three ');
	assert.equal(reader.page.crdt!.serverSeq, '3');

	// A duplicate relay of an applied update changes nothing.
	reader.inbox.set('3', second);
	const page = reader.page;
	assert.equal(reader.receive().page, page);
});

test('a missed update is pulled through the document route instead', async () => {
	const server = new LiveServer('a');
	const writer = new LiveClient(server, OWNER, 'owner');
	const reader = new LiveClient(server, 'editor-account', 'edit');
	writer.type(1, 'b');
	await writer.push();
	writer.type(2, 'c');
	await writer.push();
	reader.inbox.delete('1');
	assert.equal(reader.receive().gap, true);
	const outcome = await syncCrdtPage(reader.api, reader.page, null, {
		canEdit: true,
		ownerId: OWNER,
		pull: true
	});
	assert.equal(outcome!.pulled, true);
	assert.equal(outcome!.page.content, 'abc');
	assert.equal(outcome!.page.crdt!.serverSeq, '2');
});

test('an update built on state this device has not seen is not applied from the relay', () => {
	const base = new Y.Doc();
	base.clientID = 0;
	base.getText('content').insert(0, 'base');
	const page: EditorPage = {
		...createPage('base', { id: PAGE, userId: OWNER, now: TIME, isEphemeral: false }),
		syncStatus: 'synced',
		crdt: {
			state: Y.encodeStateAsUpdate(base),
			serverVector: Y.encodeStateVector(base),
			serverSeq: '4'
		}
	};
	// Another client's second edit, without its first: it depends on unseen items.
	const other = new Y.Doc();
	Y.applyUpdate(other, Y.encodeStateAsUpdate(base));
	other.getText('content').insert(4, ' one');
	const afterFirst = Y.encodeStateVector(other);
	other.getText('content').insert(8, ' two');
	const second = Y.encodeStateAsUpdate(other, afterFirst);
	const result = applyLiveUpdates(page, new Map([['5', second]]), true);
	assert.equal(result.page, page);
	assert.equal(result.gap, true);
});

test('the server mark only grows by what the update holds', () => {
	const doc = new Y.Doc();
	doc.clientID = 7;
	doc.getText('content').insert(0, 'abc');
	const mark = { serverVector: Y.encodeStateVector(new Y.Doc()) };
	const update = Y.encodeStateAsUpdate(doc);
	const merged = mergeServerMark(mark, update);
	assert.deepEqual([...Y.decodeStateVector(merged.serverVector)], [[7, 3]]);
	const vector = Y.encodeStateVector(doc);
	doc.getText('content').delete(0, 1);
	const deletion = Y.encodeStateAsUpdate(doc, vector);
	const withDelete = mergeServerMark(merged, deletion);
	assert.equal(hasPendingChanges(doc, withDelete), false);
	assert.equal(hasPendingChanges(doc, merged), true, 'the delete was not in the first update');
});

test("collaborators' cursors stay on their text through others' edits", async () => {
	const server = new LiveServer('alpha beta gamma');
	const owner = new LiveClient(server, OWNER, 'owner');
	const editor = new LiveClient(server, 'editor-account', 'edit');
	const viewer = new LiveClient(server, 'viewer-account', 'view');

	editor.select(6, 10); // "beta"
	const cursor = encodeLiveCursor(editor.page)!;
	assert.ok(cursor);
	const peer = (value: LiveCursor | null) => [
		{ id: 'editor', name: 'Eddie', color: '#2f7fd1', cursor: value }
	];
	assert.deepEqual(resolveLiveCursors(owner.page, peer(cursor)), [
		{ id: 'editor', name: 'Eddie', color: '#2f7fd1', start: 6, end: 10 }
	]);

	// The owner inserts before the cursor, first locally, then synced.
	owner.type(0, 'NEW ');
	assert.deepEqual(
		resolveLiveCursors(owner.page, peer(cursor)).map(({ start, end }) => [start, end]),
		[[10, 14]]
	);
	await owner.push();
	viewer.receive();
	assert.deepEqual(
		resolveLiveCursors(viewer.page, peer(cursor)).map(({ start, end }) => [start, end]),
		[[10, 14]]
	);

	// A cursor in text not yet received is left out until it arrives.
	editor.receive();
	editor.type(editor.page.content.length, ' delta');
	assert.equal(encodeLiveCursor(editor.page), null, 'unrecorded edits have no stable position');
	editor.page = captureCrdtEdits(editor.page);
	// Inside the new text; a caret at the very end anchors to the end of the document.
	editor.select(editor.page.content.length - 3);
	const ahead = encodeLiveCursor(editor.page)!;
	assert.deepEqual(resolveLiveCursors(owner.page, peer(ahead)), []);
	await editor.push();
	owner.receive();
	assert.deepEqual(
		resolveLiveCursors(owner.page, peer(ahead)).map(({ start, end }) => [start, end]),
		[[owner.page.content.length - 3, owner.page.content.length - 3]]
	);

	assert.deepEqual(resolveLiveCursors(owner.page, peer({ start: '!!', end: 'AAAA' })), []);
	assert.deepEqual(resolveLiveCursors(owner.page, peer(null)), []);
});
