import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { BlankDevice } from '../src/lib/blank/device';
import { createMemoryStore } from '../src/lib/blank/local-store';
import { createMemoryLocks } from '../src/lib/blank/locks';
import { createMemoryHub } from '../src/lib/blank/tab-bus';
import type { AccountApi, DocApi } from '../src/lib/blank/sync';

// A public link opened during startup must follow the account transition, not expose its aborted pull.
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
