import test from 'node:test';
import assert from 'node:assert/strict';
import { createOfflineAuthStore } from '../src/lib/auth/offline-auth-store.ts';

function memoryStorage() {
	const values = new Map<string, string>();
	return {
		values,
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => void values.set(key, value)
	};
}

const session = {
	sessionId: 's1',
	userId: 'u1',
	email: 'a@example.test',
	username: 'a',
	displayName: 'A',
	createdAt: 1,
	lastUsedAt: 2,
	active: true
};

test('the account list and pending actions round-trip through storage', () => {
	const storage = memoryStorage();
	const store = createOfflineAuthStore(storage);
	assert.equal(store.readSessions(), null);
	assert.deepEqual(store.readPending(), { switchTo: null, signOuts: [] });
	store.writeSessions([session]);
	store.writePending({ switchTo: 's1', signOuts: [{ sessionId: 's2', userId: 'u2' }] });
	assert.deepEqual(createOfflineAuthStore(storage).readSessions(), [session]);
	assert.deepEqual(createOfflineAuthStore(storage).readPending(), {
		switchTo: 's1',
		signOuts: [{ sessionId: 's2', userId: 'u2' }]
	});
});

test('damaged or foreign storage is ignored, and no token is ever stored', () => {
	const storage = memoryStorage();
	storage.setItem('blank-auth-sessions', '{not json');
	storage.setItem(
		'blank-auth-pending',
		JSON.stringify({ switchTo: 5, signOuts: [null, { x: 1 }] })
	);
	const store = createOfflineAuthStore(storage);
	assert.equal(store.readSessions(), null);
	assert.deepEqual(store.readPending(), { switchTo: null, signOuts: [] });
	store.writeSessions([{ ...session, supabaseAccessToken: 'secret' } as never]);
	assert.ok(!storage.getItem('blank-auth-sessions')!.includes('secret'), 'not even in storage');
	assert.deepEqual(Object.keys(store.readSessions()![0]!).sort(), [
		'active',
		'createdAt',
		'displayName',
		'email',
		'lastUsedAt',
		'sessionId',
		'userId',
		'username'
	]);
});

test('when a switch was queued survives a restart, and goes with the switch', () => {
	const storage = memoryStorage();
	const store = createOfflineAuthStore(storage);
	store.writePending({ switchTo: 's1', switchQueuedAt: 1234, signOuts: [] });
	assert.deepEqual(createOfflineAuthStore(storage).readPending(), {
		switchTo: 's1',
		switchQueuedAt: 1234,
		signOuts: []
	});
	storage.setItem('blank-auth-pending', JSON.stringify({ switchTo: null, switchQueuedAt: 1234 }));
	assert.deepEqual(createOfflineAuthStore(storage).readPending(), { switchTo: null, signOuts: [] });
});
