import assert from 'node:assert/strict';
import test from 'node:test';
import { RepeatStorage } from '../src/lib/repeat/storage.ts';
import {
	syncRepeatData,
	type RemoteRepeatCompletionRow,
	type RemoteRepeatHabitRow,
	type RepeatApi
} from '../src/lib/repeat/sync.ts';
import type { Habit } from '../src/lib/repeat/types.ts';

// Intent: a device asks only for what changed, and two devices end with the newest edit of each.

const USER = 'user-a';
const DAY = '2027-01-01';
const at = (minute: number) => `2027-01-01T10:${String(minute).padStart(2, '0')}:00.000Z`;

/** The Worker and its database: the newest edit wins, and each write moves the row's cursor. */
class Server implements RepeatApi {
	habits = new Map<string, RemoteRepeatHabitRow>();
	completions = new Map<string, RemoteRepeatCompletionRow>();
	asked: Array<string | null> = [];
	writes = 0;
	beforeReply?: () => Promise<void>;

	private read<Row extends { sync_updated_at?: string }>(
		rows: Map<string, Row>,
		since?: string | null
	) {
		this.asked.push(since ?? null);
		return [...rows.values()].filter((row) => !since || row.sync_updated_at! >= since);
	}
	private async store<Row extends { updated_at: string }>(
		rows: Map<string, Row>,
		id: string,
		row: Row
	) {
		const current = rows.get(id);
		if (current && row.updated_at <= current.updated_at) return current;
		this.writes += 1;
		const cursor = `2027-01-01T12:00:${String(this.writes).padStart(2, '0')}.000Z`;
		const stored = { ...row, sync_updated_at: cursor };
		rows.set(id, stored);
		await this.beforeReply?.();
		return stored;
	}
	listHabits: RepeatApi['listHabits'] = async (options) => this.read(this.habits, options?.since);
	listCompletions: RepeatApi['listCompletions'] = async (options) =>
		this.read(this.completions, options?.since);
	upsertHabit: RepeatApi['upsertHabit'] = (row) => this.store(this.habits, row.id, row);
	upsertCompletion: RepeatApi['upsertCompletion'] = (row) =>
		this.store(this.completions, `${row.habit_id} ${row.completed_on}`, row);
}

const gym: Habit = {
	id: 'gym',
	userId: USER,
	title: 'Gym',
	targetCount: 1,
	recurrence: { type: 'days', interval: 1 },
	createdAt: at(0),
	updatedAt: at(0),
	archivedAt: null,
	deletedAt: null,
	replacesHabitId: null,
	lastSyncedAt: null
};

const tap = (minute: number) =>
	RepeatStorage.incrementCompletion({
		userId: USER,
		habitId: 'gym',
		completedOn: DAY,
		count: 1,
		createdAt: at(minute),
		updatedAt: at(minute),
		lastSyncedAt: null
	});

const count = async () => (await RepeatStorage.loadSnapshot(USER)).completions[0]?.count;

test.beforeEach(() => RepeatStorage.resetForTests());

test('after the first sync, a device asks only for what changed since', async () => {
	const server = new Server();
	await RepeatStorage.addHabit(gym);
	await tap(1);
	await syncRepeatData(server, USER);
	assert.deepEqual(server.asked, [null, null]);
	assert.equal(server.writes, 2);

	const again = await syncRepeatData(server, USER);
	assert.deepEqual(server.asked.slice(2), [
		server.habits.get('gym')!.sync_updated_at,
		server.completions.get(`gym ${DAY}`)!.sync_updated_at
	]);
	assert.equal(again.habitsPushed + again.completionsPushed, 0);
	assert.equal((await RepeatStorage.loadSnapshot(USER)).habits.length, 1);
});

test('records synced by an older version are read whole once', async () => {
	const server = new Server();
	await RepeatStorage.saveHabits([{ ...gym, lastSyncedAt: at(0) }]);
	server.habits.set('gym', {
		id: 'gym',
		user_id: USER,
		title: 'Gym twice',
		target_count: 2,
		recurrence: gym.recurrence,
		replaces_habit_id: null,
		archived_at: null,
		deleted_at: null,
		created_at: at(0),
		updated_at: at(5),
		sync_updated_at: at(5)
	});
	await syncRepeatData(server, USER);
	await syncRepeatData(server, USER);
	assert.deepEqual([server.asked[0], server.asked[2]], [null, at(5)]);
	assert.equal((await RepeatStorage.loadSnapshot(USER)).habits[0].title, 'Gym twice');
});

test('an edit made offline earlier takes the newer count from another device', async () => {
	const server = new Server();
	await RepeatStorage.addHabit(gym);
	await tap(1);
	await syncRepeatData(server, USER);
	await tap(2);
	const row = server.completions.get(`gym ${DAY}`)!;
	await server.upsertCompletion({ ...row, count: 5, updated_at: at(3) });
	await syncRepeatData(server, USER);
	assert.equal(await count(), 5);
	assert.equal(server.completions.get(`gym ${DAY}`)!.count, 5);
});

test('a tap while a sync runs is kept and sent by the next one', async () => {
	const server = new Server();
	await RepeatStorage.addHabit(gym);
	await tap(1);
	server.beforeReply = async () => {
		if (!server.completions.size) return;
		server.beforeReply = undefined;
		await tap(2);
	};
	await syncRepeatData(server, USER);
	assert.equal(await count(), 2);
	await syncRepeatData(server, USER);
	assert.equal(server.completions.get(`gym ${DAY}`)!.count, 2);
});

test('a tap on a device whose clock is behind still counts as the newest', async () => {
	const server = new Server();
	await RepeatStorage.addHabit(gym);
	await tap(30);
	await syncRepeatData(server, USER);
	await tap(20);
	await syncRepeatData(server, USER);
	assert.equal(await count(), 2);
	assert.equal(server.completions.get(`gym ${DAY}`)!.count, 2);
});
