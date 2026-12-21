import test from 'node:test';
import assert from 'node:assert/strict';
import { BlankDevice, ANONYMOUS_SCOPE } from '../src/lib/blank/device';
import { createMemoryStore, type PageMeta } from '../src/lib/blank/local-store';
import { createMemoryHub } from '../src/lib/blank/tab-bus';
import { createMemoryLocks } from '../src/lib/blank/locks';
import * as Y from 'yjs';

const pageUpdate = (text: string) => {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, text);
	return Y.encodeStateAsUpdate(doc);
};

const meta = (id: string, link?: PageMeta['link']): PageMeta => ({
	id,
	scope: ANONYMOUS_SCOPE,
	access: 'owner',
	...(link ? { link } : {}),
	createdAt: '2030-01-01T00:00:00.000Z',
	updatedAt: '2030-01-01T00:00:00.000Z',
	deletedAt: null,
	remote: false,
	serverSeq: '0'
});

// Ctrl+S signed out must not say "Shared pages synced" while a shared page still holds unsent
// edits, and must not count private pages, which stay pending on the device for good.
test('signed out, only pages with a public link count as unsynced for Ctrl+S', async (t) => {
	const store = createMemoryStore();
	const device = new BlankDevice({
		tabId: 'tab',
		store,
		bus: createMemoryHub().connect(),
		locks: createMemoryLocks(),
		accountApi: () => {
			throw new Error('no account');
		},
		linkApi: () => {
			throw new Error('offline');
		},
		isOnline: () => false
	});
	// Sync timers would keep the runner alive after a failed assertion.
	t.after(() => device.destroy());
	const shared = meta('shared-page', { path: '/ann/notes', role: 'edit' });
	await store.addLocalUpdate(ANONYMOUS_SCOPE, shared.id, pageUpdate('shared edit'), shared);
	const privatePage = meta('private-page');
	await store.addLocalUpdate(ANONYMOUS_SCOPE, privatePage.id, pageUpdate('private'), privatePage);

	assert.equal(await device.unsyncedPages(ANONYMOUS_SCOPE, { sharedOnly: true }), 1);

	const pending = await store.readPending(ANONYMOUS_SCOPE, shared.id);
	await store.markPushed(ANONYMOUS_SCOPE, shared.id, pending.keys);
	assert.equal(await device.unsyncedPages(ANONYMOUS_SCOPE, { sharedOnly: true }), 0);
	assert.equal(await device.unsyncedPages(ANONYMOUS_SCOPE), 1);
});
