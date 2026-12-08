import test from 'node:test';
import assert from 'node:assert/strict';
import { REPEAT_LOCAL_SCHEMA, RepeatStorage } from '../src/lib/repeat/storage.ts';

test('memory storage persists session mutations', async () => {
	RepeatStorage.resetForTests();
	const seeded = await RepeatStorage.loadSnapshot('anonymous');

	assert.deepEqual(seeded, { habits: [], completions: [] });

	await RepeatStorage.addHabit({
		id: 'habit-test',
		userId: 'anonymous',
		title: 'Test habit',
		targetCount: 1,
		recurrence: { type: 'days', interval: 1 },
		createdAt: '2026-05-12T00:00:00.000',
		updatedAt: '2026-05-12T00:00:00.000',
		archivedAt: null,
		deletedAt: null,
		replacesHabitId: null,
		lastSyncedAt: null
	});
	for (let count = 0; count < 5; count += 1) {
		await RepeatStorage.incrementCompletion({
			userId: 'anonymous',
			habitId: 'habit-test',
			completedOn: '2026-05-12',
			count: 1,
			createdAt: '2026-05-12T00:00:00.000',
			updatedAt: '2026-05-12T00:00:00.000',
			lastSyncedAt: null
		});
	}

	const updated = await RepeatStorage.loadSnapshot('anonymous');
	assert.equal(
		updated.habits.some((habit) => habit.id === 'habit-test'),
		true
	);
	assert.equal(
		updated.completions.find(
			(completion) => completion.habitId === 'habit-test' && completion.completedOn === '2026-05-12'
		)?.count,
		5
	);

	await RepeatStorage.decrementCompletion('habit-test', '2026-05-12', '2026-05-13T00:00:00.000');
	const undone = await RepeatStorage.loadSnapshot('anonymous');
	assert.equal(undone.completions[0]?.count, 4);

	await RepeatStorage.deleteHabit('habit-test', '2026-05-13T00:00:00.000');
	const deleted = await RepeatStorage.loadSnapshot('anonymous');
	assert.equal(
		deleted.habits.some((habit) => habit.id === 'habit-test' && habit.deletedAt !== null),
		true
	);
});

function createFakeUpgradeDb(storeNames: string[]) {
	const stores = new Set(storeNames);
	const log: string[] = [];
	const db = {
		objectStoreNames: { contains: (name: string) => stores.has(name) },
		createObjectStore(name: string) {
			stores.add(name);
			log.push(`create ${name}`);
			return { createIndex: () => undefined };
		},
		deleteObjectStore(name: string) {
			stores.delete(name);
			log.push(`delete ${name}`);
		}
	};
	return { db: db as unknown as IDBDatabase, log };
}

test('local schema rebuilds prerelease completions only when upgrading from before version 3', () => {
	assert.equal(REPEAT_LOCAL_SCHEMA.version, 3);

	const prerelease = createFakeUpgradeDb(['habits', 'completions', 'settings']);
	REPEAT_LOCAL_SCHEMA.upgrade(prerelease.db, {} as IDBTransaction, 2);
	assert.deepEqual(prerelease.log, ['delete completions', 'create completions']);

	const fresh = createFakeUpgradeDb([]);
	REPEAT_LOCAL_SCHEMA.upgrade(fresh.db, {} as IDBTransaction, 0);
	assert.deepEqual(fresh.log, ['create habits', 'create completions', 'create settings']);

	// A future step appended after version 3 must not rerun the rebuild and lose completions.
	const current = createFakeUpgradeDb(['habits', 'completions', 'settings']);
	REPEAT_LOCAL_SCHEMA.upgrade(current.db, {} as IDBTransaction, 3);
	assert.deepEqual(current.log, []);
});
