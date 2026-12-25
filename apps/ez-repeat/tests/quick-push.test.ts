import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createQuickPush,
	pushRepeatChange,
	type RepeatChange
} from '../src/lib/repeat/quick-push.ts';
import { RepeatStorage } from '../src/lib/repeat/storage.ts';
import { syncRepeatData, type RepeatApi } from '../src/lib/repeat/sync.ts';
import type { Habit } from '../src/lib/repeat/types.ts';

// Intent: a tap reaches the server at once, in order, and the sync that follows agrees with it.

const USER = 'user-a';
const DAY = '2026-12-24';

const habit = (id: string, lastSyncedAt: string | null): Habit => ({
	id,
	userId: USER,
	title: id,
	targetCount: 1,
	recurrence: { type: 'days', interval: 1 },
	createdAt: '2026-12-01T00:00:00.000Z',
	updatedAt: '2026-12-01T00:00:00.000Z',
	archivedAt: null,
	deletedAt: null,
	replacesHabitId: null,
	lastSyncedAt
});

const tap = (habitId: string, updatedAt: string) =>
	RepeatStorage.incrementCompletion({
		userId: USER,
		habitId,
		completedOn: DAY,
		count: 1,
		createdAt: updatedAt,
		updatedAt,
		lastSyncedAt: null
	});

const done = (habitId: string): RepeatChange => ({
	habitIds: [],
	completions: [{ habitId, completedOn: DAY }]
});

/** An API that keeps rows and stamps updates with its own time, as the database does. */
function fakeApi() {
	const calls: string[] = [];
	const habits = new Map();
	const completions = new Map();
	const api: RepeatApi = {
		listHabits: async () => [...habits.values()],
		listCompletions: async () => [...completions.values()],
		async upsertHabit(row, options) {
			calls.push(`habit ${row.id}${options?.keepalive ? ' keepalive' : ''}`);
			habits.set(row.id, row);
			return row;
		},
		async upsertCompletion(row, options) {
			calls.push(`${row.habit_id} ${row.count}${options?.keepalive ? ' keepalive' : ''}`);
			if (!habits.has(row.habit_id)) throw new Error('No such habit.');
			const saved = { ...row, updated_at: '2026-12-24T12:00:09.000Z' };
			completions.set(row.habit_id, saved);
			return saved;
		}
	};
	return { api, calls, habits, completions };
}

test('a tap sends only its own record, with the count stored now', async () => {
	RepeatStorage.resetForTests();
	const { api, calls, habits } = fakeApi();
	habits.set('gym', {});
	await RepeatStorage.saveHabits([
		habit('gym', '2026-12-01T00:00:00.000Z'),
		habit('read', '2026-12-01T00:00:00.000Z')
	]);
	await tap('read', '2026-12-24T12:00:00.000Z');
	await tap('gym', '2026-12-24T12:00:01.000Z');
	await tap('gym', '2026-12-24T12:00:02.000Z');
	await pushRepeatChange(api, USER, done('gym'));
	assert.deepEqual(calls, ['gym 2 keepalive']);
});

test('a habit the server has not seen goes before its completion', async () => {
	RepeatStorage.resetForTests();
	const { api, calls } = fakeApi();
	await RepeatStorage.addHabit(habit('new', null));
	await tap('new', '2026-12-24T12:00:00.000Z');
	await pushRepeatChange(api, USER, done('new'));
	assert.deepEqual(calls, ['habit new keepalive', 'new 1 keepalive']);
});

test('the sync after a sent tap sends nothing twice and marks it synced', async () => {
	RepeatStorage.resetForTests();
	const { api, calls } = fakeApi();
	await RepeatStorage.addHabit(habit('gym', null));
	await tap('gym', '2026-12-24T12:00:00.000Z');
	await pushRepeatChange(api, USER, done('gym'));
	calls.length = 0;
	const result = await syncRepeatData(api, USER);
	assert.deepEqual(calls, []);
	assert.equal(result.completionsPushed + result.completionsPulled, 0);
	const [completion] = (await RepeatStorage.loadSnapshot(USER)).completions;
	assert.equal(completion.count, 1);
	assert.equal(completion.lastSyncedAt, '2026-12-24T12:00:09.000Z');
});

test('changes go one at a time, those made meanwhile together, and a failure stops nothing', async () => {
	const sent: string[][] = [];
	const answers: Array<{ resolve: () => void; reject: (reason: unknown) => void }> = [];
	const push = createQuickPush((change) => {
		sent.push(change.completions.map((key) => key.habitId));
		return new Promise<void>((resolve, reject) => answers.push({ resolve, reject }));
	});
	await push.idle();
	push.request(done('a'));
	push.request(done('b'));
	push.request(done('c'));
	assert.deepEqual(sent, [['a']]);
	const idle = push.idle();
	answers[0].reject(new Error('offline'));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(sent, [['a'], ['b', 'c']]);
	answers[1].resolve();
	await idle;
	push.request(done('d'));
	assert.deepEqual(sent.at(-1), ['d']);
	answers[2].resolve();
	await push.idle();
});
