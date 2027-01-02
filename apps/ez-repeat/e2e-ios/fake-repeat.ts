import { startFakeApi, type FakeRoute } from '../../../packages/native/testing/fake-api';
import type { RemoteRepeatCompletionRow, RemoteRepeatHabitRow } from '../src/lib/repeat/sync';

const EMAIL = 'a@example.test';

const session = {
	sessionId: 'session-a',
	userId: '0a0a0a0a-0000-4000-8000-00000000000a',
	email: EMAIL,
	username: 'Account A',
	displayName: 'Account A',
	createdAt: 1,
	lastUsedAt: 2,
	active: true
};

/** Repeat's API and its database, for one account. */
export async function startFakeRepeat() {
	const habits = new Map<string, RemoteRepeatHabitRow>();
	const completions = new Map<string, RemoteRepeatCompletionRow>();
	let changes = 0;

	/** Keeps a row as the database does, which says when it took it in. */
	function keep<Row extends object>(rows: Map<string, Row>, key: string, row: Row) {
		const at = new Date(Date.UTC(2027, 0, 1) + (changes += 1)).toISOString();
		const kept = { ...row, user_id: session.userId, sync_updated_at: at };
		rows.set(key, kept);
		return kept;
	}

	class Device {
		private signedIn = false;
		signIn() {
			this.signedIn = true;
		}
		sessions() {
			const sessions = this.signedIn ? [session] : [];
			return { activeSession: sessions[0] ?? null, sessions };
		}
	}

	function answer(device: Device, route: FakeRoute) {
		const request = route.request();
		const url = new URL(request.url());
		const path = url.pathname.replace('/v1', '');
		const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
		if (path === '/auth/session' || path === '/auth/accounts') return json(device.sessions());
		if (!device.sessions().activeSession) return json({ error: 'Sign in first.' }, 401);

		const sends = request.method() === 'POST';
		const since = url.searchParams.get('since') ?? '';
		const changed = <Row extends { sync_updated_at?: string }>(rows: Map<string, Row>) =>
			[...rows.values()].filter((row) => (row.sync_updated_at ?? '') > since);
		if (path === '/repeat/habits') {
			if (!sends) return json(changed(habits));
			const habit = request.postDataJSON() as RemoteRepeatHabitRow;
			return json(keep(habits, habit.id, habit));
		}
		if (path === '/repeat/completions') {
			if (!sends) return json(changed(completions));
			const done = request.postDataJSON() as RemoteRepeatCompletionRow;
			if (!habits.has(done.habit_id)) return json({ error: 'No such habit.' }, 404);
			return json(keep(completions, `${done.habit_id} ${done.completed_on}`, done));
		}
		return json({});
	}

	const api = await startFakeApi(EMAIL, () => new Device(), answer);
	return {
		...api,
		titles: () => [...habits.values()].map((habit) => habit.title),
		/** How often each habit was done, of those that were. */
		done: () =>
			Object.fromEntries(
				[...completions.values()].map((done) => [habits.get(done.habit_id)!.title, done.count])
			),
		add(title: string) {
			const at = new Date(Date.UTC(2026, 11, 1) + (changes += 1)).toISOString();
			const id = crypto.randomUUID();
			keep(habits, id, {
				id,
				user_id: session.userId,
				title,
				target_count: 1,
				recurrence: { type: 'days', interval: 1 },
				replaces_habit_id: null,
				archived_at: null,
				deleted_at: null,
				created_at: at,
				updated_at: at
			});
		}
	};
}
