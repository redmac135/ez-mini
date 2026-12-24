import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { BlankDevice } from '../src/lib/blank/device';
import { createMemoryStore } from '../src/lib/blank/local-store';
import { createMemoryLocks } from '../src/lib/blank/locks';
import { createMemoryHub } from '../src/lib/blank/tab-bus';
import type { AccountApi, DocApi } from '../src/lib/blank/sync';
import { forgetScope, readPageAddress, writePageAddress } from '../src/lib/blank/snapshot';
import { FakeBlankServer } from './support/fake-blank-server';

test('a public link follows the shown account when its anonymous pull is stopped', async (t) => {
	const store = createMemoryStore();
	const doc = new Y.Doc();
	doc.getText('content').insert(0, 'A train and a ferry');
	const snapshot = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
	doc.destroy();
	let started!: () => void;
	const firstPull = new Promise<void>((resolve) => (started = resolve));
	let pulls = 0;
	const linkApi: DocApi = {
		getDoc: async (_id, _since, signal) => {
			pulls += 1;
			if (pulls === 1) {
				started();
				await new Promise<void>((_resolve, reject) => {
					if (signal?.aborted) reject(signal.reason);
					else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
				});
			}
			return { role: 'edit', head_seq: '1', snapshot, updates: [] };
		},
		pushDoc: async () => ({ seq: '1' })
	};
	const accountApi: AccountApi = {
		...linkApi,
		feed: async () => ({ pages: [], cursor: '0' }),
		shared: async () => ({ pages: [] }),
		getDocs: async () => ({ pages: [] }),
		deletePage: async () => ({ deleted: true })
	};
	const device = new BlankDevice({
		tabId: 'tab',
		store,
		bus: createMemoryHub().connect(),
		locks: createMemoryLocks(),
		accountApi: () => accountApi,
		linkApi: () => linkApi,
		isOnline: () => false
	});
	t.after(() => device.destroy());
	const opening = device.addLinkPage({
		id: '57b177d2-4a84-42df-873d-dbb8e45def49',
		access: 'edit',
		link: { path: '/bob-marley/trip-plans', role: 'edit' },
		createdAt: '2026-06-01T00:00:00.000Z',
		updatedAt: '2026-06-01T00:00:00.000Z'
	});
	await firstPull;
	device.setAccounts([{ userId: 'visitor', sessionId: 'session' }]);
	device.show('visitor');
	const result = await opening;
	assert.equal(result?.scope, 'visitor');
	assert.equal(device.scope, 'visitor');
	const pages = await store.loadScope('visitor');
	const saved = pages.find(({ meta }) => meta.id === result?.id);
	assert.ok(saved);
	const restored = new Y.Doc();
	for (const update of saved.updates) Y.applyUpdate(restored, update.update);
	assert.equal(restored.getText('content').toString(), 'A train and a ferry');
	restored.destroy();
});

const OWN_PAGE = '57b177d2-4a84-42df-873d-dbb8e45def49';
const TIME = '2026-06-01T00:00:00.000Z';
const ownLink = { path: '/ann/notes', role: 'view' as const };

/**
 * Ann's public page as the server has it, and one of Ann's devices, signed in. The device syncs
 * only when the test says so.
 */
async function annsDevice(options: { synced: boolean }) {
	const server = new FakeBlankServer();
	const doc = new Y.Doc();
	doc.getText('content').insert(0, 'Notes');
	await server.api('ann').pushDoc(OWN_PAGE, {
		update: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
		client_id: 1,
		create: true,
		created_at: TIME
	});
	doc.destroy();
	server.links.set(OWN_PAGE, ownLink);
	const store = createMemoryStore();
	let online = false;
	const device = new BlankDevice(
		{
			tabId: 'tab',
			store,
			bus: createMemoryHub().connect(),
			locks: createMemoryLocks(),
			accountApi: () => server.api('ann'),
			linkApi: (link) => server.linkApi(link),
			isOnline: () => online
		},
		'ann'
	);
	device.setAccounts([{ userId: 'ann', sessionId: 'session' }]);
	device.show('ann');
	const sync = async () => {
		online = true;
		await device.syncNow('ann');
		online = false;
	};
	if (options.synced) await sync();
	server.requests.length = 0;
	return { server, store, device, sync };
}

const openOwnLink = (device: BlankDevice) =>
	device.addLinkPage({
		id: OWN_PAGE,
		access: 'view',
		link: ownLink,
		createdAt: TIME,
		updatedAt: TIME
	});

test('opening the public address of a page the account has leaves its record and text alone', async (t) => {
	const { server, store, device } = await annsDevice({ synced: true });
	t.after(() => device.destroy());
	const before = await store.loadScope('ann');
	assert.equal(before.length, 1);
	const meta = await openOwnLink(device);
	assert.equal(meta?.access, 'owner');
	assert.equal(meta?.link, undefined);
	assert.deepEqual(await store.loadScope('ann'), before);
	assert.deepEqual(server.requests, []);
});

test('a link never replaces the record a sync stored a moment before', async (t) => {
	// The sync lists the account's page between the link looking for it and storing its own.
	const { store, device, sync } = await annsDevice({ synced: false });
	t.after(() => device.destroy());
	const getMeta = store.getMeta.bind(store);
	const putLinkMeta = store.putLinkMeta.bind(store);
	let listed = false;
	const listOnce = async () => {
		if (listed) return;
		listed = true;
		await sync();
	};
	store.getMeta = async (scope, id) => {
		const found = await getMeta(scope, id);
		if (!found) await listOnce();
		return found;
	};
	store.putLinkMeta = async (meta) => {
		await listOnce();
		return putLinkMeta(meta);
	};
	const meta = await openOwnLink(device);
	assert.equal(meta?.access, 'owner');
	assert.equal(meta?.link, undefined);
	assert.equal((await store.loadScope('ann')).length, 1);
});

test("a page opened by its address before the first sync becomes the account's own, once", async (t) => {
	const { store, device, sync } = await annsDevice({ synced: false });
	t.after(() => device.destroy());
	const opened = await openOwnLink(device);
	assert.equal(opened?.link?.path, '/ann/notes');
	await sync();
	const pages = await store.loadScope('ann');
	assert.equal(pages.length, 1);
	assert.equal(pages[0]!.meta.access, 'owner');
	assert.equal(pages[0]!.meta.link, undefined);
	assert.equal(device.workspace.page(OWN_PAGE)?.content, 'Notes');
	assert.equal(device.workspace.page(OWN_PAGE)?.access, 'owner');
});

test('a page address names one page of one account, and signing out forgets it', () => {
	const values = new Map<string, string>();
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
	Object.defineProperty(globalThis, 'localStorage', {
		configurable: true,
		value: {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => void values.set(key, value),
			removeItem: (key: string) => void values.delete(key)
		}
	});
	try {
		writePageAddress('ann', 'page-1', '/ann/notes');
		assert.equal(readPageAddress('ann', '/ann/notes'), 'page-1');
		assert.equal(readPageAddress('bob', '/ann/notes'), null);
		// A new address replaces the page's old one, and a taken-over address its old page.
		writePageAddress('ann', 'page-1', '/ann/journal');
		assert.equal(readPageAddress('ann', '/ann/notes'), null);
		writePageAddress('ann', 'page-2', '/ann/journal');
		assert.equal(readPageAddress('ann', '/ann/journal'), 'page-2');
		writePageAddress('ann', 'page-2', null);
		assert.equal(readPageAddress('ann', '/ann/journal'), null);
		writePageAddress('ann', 'page-3', '/ann/plans');
		forgetScope('ann');
		assert.equal(readPageAddress('ann', '/ann/plans'), null);
		values.set('blank:page-addresses:ann', '{"not":"a list"}');
		assert.equal(readPageAddress('ann', '/ann/plans'), null);
	} finally {
		if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
		else delete (globalThis as { localStorage?: unknown }).localStorage;
	}
});
