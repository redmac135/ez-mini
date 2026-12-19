import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { createMemoryStore, type LocalStore } from '../src/lib/blank/local-store';
import { createMemoryLocks } from '../src/lib/blank/locks';
import {
	importLegacyOnce,
	importLegacyPages,
	type LegacyPage
} from '../src/lib/blank/legacy-import';

// Intent: the captain chose to import the old `blank` database on the first Blank 4 start, so no
// page that only that database held becomes unreachable (review of the retire-text-sync migration).

const base = {
	userId: 'user-1',
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-02T00:00:00.000Z',
	deletedAt: null
};

async function textOf(store: LocalStore, scope: string, id: string) {
	const page = await store.loadPage(scope, id);
	assert.ok(page, `page ${id} is stored`);
	const doc = new Y.Doc();
	for (const update of page.updates) Y.applyUpdate(doc, update.update);
	return { meta: page.meta, content: doc.getText('content').toString(), page };
}

function seededPage(id: string, serverText: string, localText: string): LegacyPage {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, serverText);
	return {
		...base,
		id,
		title: 'Notes',
		content: localText,
		crdt: { state: Y.encodeStateAsUpdate(doc), serverSeq: '7' }
	};
}

test('a page the server never saw as a document is stored as an unsent page under a new id', async () => {
	const store = createMemoryStore();
	const old: LegacyPage = { ...base, id: 'old-page', title: 'Groceries', content: 'milk\neggs' };
	const result = await importLegacyPages(store, [old]);
	assert.deepEqual(result, { imported: 1, skipped: 0 });
	const pages = await store.listPages('user-1');
	assert.equal(pages.length, 1);
	assert.notEqual(pages[0]!.id, 'old-page');
	assert.equal(pages[0]!.remote, false);
	assert.equal(pages[0]!.createdAt, base.createdAt);
	const { content, page } = await textOf(store, 'user-1', pages[0]!.id);
	assert.equal(content, 'milk\neggs');
	assert.ok(page.updates.every((update) => update.pending));
});

test('a server-seeded page keeps its id and its unsent text, and resumes from its server position', async () => {
	const store = createMemoryStore();
	await importLegacyPages(store, [seededPage('seeded', 'hello', 'hello world')]);
	const { meta, content } = await textOf(store, 'user-1', 'seeded');
	assert.equal(content, 'hello world');
	assert.equal(meta.remote, true);
	assert.equal(meta.serverSeq, '7');
	assert.equal(meta.access, 'owner');
});

test('deleted, shared, linked, empty and ephemeral records are left behind', async () => {
	const store = createMemoryStore();
	const result = await importLegacyPages(store, [
		{ ...base, id: 'a', title: '', content: 'x', deletedAt: '2026-02-01T00:00:00.000Z' },
		{ ...base, id: 'b', title: '', content: 'x', sharedRole: 'view' },
		{ ...base, id: 'c', title: '', content: 'x', link: { path: '/a/b', role: 'view' } },
		{ ...base, id: 'd', title: '', content: '' },
		{ ...base, id: 'e', title: '', content: 'x', isEphemeral: true }
	]);
	assert.deepEqual(result, { imported: 0, skipped: 5 });
	assert.deepEqual(await store.listPages('user-1'), []);
});

test('importing twice stores each page once, and a stored page is never replaced', async () => {
	const store = createMemoryStore();
	const pages = [{ ...base, id: 'one', title: '', content: 'first' }, seededPage('two', 'a', 'a')];
	await importLegacyPages(store, pages);
	const [first] = await store.listPages('user-1');
	await store.addLocalUpdate(
		'user-1',
		first!.id,
		(() => {
			const doc = new Y.Doc();
			doc.getText('content').insert(0, 'edited ');
			return Y.encodeStateAsUpdate(doc);
		})()
	);
	const again = await importLegacyPages(store, pages);
	assert.deepEqual(again, { imported: 0, skipped: 2 });
	assert.equal((await store.listPages('user-1')).length, 2);
});

test('the import runs once per device and a failed read is retried at the next start', async () => {
	const store = createMemoryStore();
	const locks = createMemoryLocks();
	const old: LegacyPage = { ...base, id: 'p', title: '', content: 'kept' };
	await assert.rejects(
		importLegacyOnce(store, locks, async () => {
			throw new Error('read failed');
		})
	);
	assert.deepEqual(await store.listPages('user-1'), []);
	assert.deepEqual(await importLegacyOnce(store, locks, async () => [old]), {
		imported: 1,
		skipped: 0
	});
	assert.equal(await importLegacyOnce(store, locks, async () => [old]), null);
	assert.equal((await store.listPages('user-1')).length, 1);
});

test('a browser that keeps nothing imports nothing', async () => {
	const store = createMemoryStore({ durable: false });
	assert.equal(
		await importLegacyOnce(store, createMemoryLocks(), async () => [
			{ ...base, id: 'p', title: '', content: 'x' }
		]),
		null
	);
});
