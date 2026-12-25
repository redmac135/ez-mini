import { RepeatStorage } from './storage';
import { toRemoteCompletion, toRemoteHabit, type RepeatApi } from './sync';

/** The records one tap wrote on this device. */
export interface RepeatChange {
	habitIds: string[];
	completions: Array<{ habitId: string; completedOn: string }>;
}

export interface QuickPush {
	/** Sends the change now, or right after the one being sent. */
	request(change: RepeatChange): void;
	/** Resolves once nothing is being sent. */
	idle(): Promise<void>;
}

/**
 * Sends what was just tapped at once, so other devices and journey see it without waiting for the
 * debounced sync, and it is on its way before the app is closed or put in the background. One
 * change goes at a time, so a later count can't be overtaken by an earlier one. A change that
 * fails to send stays unsynced on the device, and the sync that follows sends it.
 */
export function createQuickPush(push: (change: RepeatChange) => Promise<void>): QuickPush {
	let waiting: RepeatChange | null = null;
	let running: Promise<void> | null = null;

	async function run() {
		while (waiting) {
			const change = waiting;
			waiting = null;
			try {
				await push(change);
			} catch {
				// The sync that follows sends it and reports any problem.
			}
		}
		running = null;
	}

	return {
		request(change) {
			waiting = waiting
				? {
						habitIds: [...waiting.habitIds, ...change.habitIds],
						completions: [...waiting.completions, ...change.completions]
					}
				: change;
			running ??= run();
		},
		idle: () => running ?? Promise.resolve()
	};
}

/** Sends the change's records as they are stored now, each habit before what refers to it. */
export async function pushRepeatChange(api: RepeatApi, userId: string, change: RepeatChange) {
	const { habits, completions } = await RepeatStorage.loadSnapshot(userId);
	const changed = completions.filter((completion) =>
		change.completions.some(
			(key) => key.habitId === completion.habitId && key.completedOn === completion.completedOn
		)
	);
	// The server refuses a completion whose habit it doesn't have yet.
	const unsent = changed
		.map((completion) => completion.habitId)
		.filter((id) => habits.some((habit) => habit.id === id && habit.lastSyncedAt === null));
	// Keepalive lets the request finish when the app is closed right after the tap.
	const options = { keepalive: true };
	for (const id of new Set([...change.habitIds, ...unsent])) {
		const habit = habits.find((habit) => habit.id === id);
		if (habit) await api.upsertHabit(toRemoteHabit(habit, userId), options);
	}
	await Promise.all(
		changed.map((completion) =>
			api.upsertCompletion(toRemoteCompletion(completion, userId), options)
		)
	);
}
