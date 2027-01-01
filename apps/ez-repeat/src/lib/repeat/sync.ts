import { createSyncEngine } from '@ez/sync';
import { RepeatStorage } from './storage';
import type { Completion, Habit, HabitRecurrence } from './types';

export interface RemoteRepeatHabitRow {
	id: string;
	user_id: string;
	title: string;
	target_count: number;
	recurrence: unknown;
	replaces_habit_id: string | null;
	archived_at: string | null;
	deleted_at: string | null;
	created_at: string;
	updated_at: string;
	/** When the server last stored the row. A Worker before v0.2.29 leaves it out. */
	sync_updated_at?: string;
}

export interface RemoteRepeatCompletionRow {
	user_id: string;
	habit_id: string;
	completed_on: string;
	count: number;
	created_at: string;
	updated_at: string;
	/** When the server last stored the row. A Worker before v0.2.29 leaves it out. */
	sync_updated_at?: string;
}

export interface RepeatApi {
	listHabits(options?: {
		since?: string | null;
		signal?: AbortSignal;
	}): Promise<RemoteRepeatHabitRow[]>;
	upsertHabit(
		habit: RemoteRepeatHabitRow,
		options?: { signal?: AbortSignal; keepalive?: boolean }
	): Promise<RemoteRepeatHabitRow>;
	listCompletions(options?: {
		since?: string | null;
		signal?: AbortSignal;
	}): Promise<RemoteRepeatCompletionRow[]>;
	upsertCompletion(
		completion: RemoteRepeatCompletionRow,
		options?: { signal?: AbortSignal; keepalive?: boolean }
	): Promise<RemoteRepeatCompletionRow>;
}

export interface RepeatSyncResult {
	habitsPushed: number;
	habitsPulled: number;
	completionsPushed: number;
	completionsPulled: number;
}

export function getRepeatSyncNotice(
	result: RepeatSyncResult,
	options: { showSuccessNotice?: boolean } = {}
) {
	const pulledChanges = result.habitsPulled + result.completionsPulled;
	const totalChanges =
		result.habitsPushed + result.habitsPulled + result.completionsPushed + result.completionsPulled;

	if (pulledChanges > 0) {
		return 'Sync complete';
	}

	if (!options.showSuccessNotice) {
		return null;
	}

	return totalChanges === 0 ? 'Sync complete (no changes)' : 'Sync complete';
}

export async function syncRepeatData(
	api: RepeatApi,
	userId: string,
	signal?: AbortSignal
): Promise<RepeatSyncResult> {
	// Habits first: the server refuses a completion whose habit it doesn't have yet.
	const habitResult = await syncHabits(api, userId, signal);
	const completionResult = await syncCompletions(api, userId, signal);

	return {
		habitsPushed: habitResult.pushed,
		habitsPulled: habitResult.pulled,
		completionsPushed: completionResult.pushed,
		completionsPulled: completionResult.pulled
	};
}

/**
 * From when to ask for changes: the newest the server has told this device about. Null, which asks
 * for everything, until each synced record has its place in the server's order.
 */
function newestRemoteChange(
	records: Array<{ lastSyncedAt: string | null; lastRemoteChangeAt?: string | null }>
) {
	let newest: string | null = null;
	for (const { lastSyncedAt, lastRemoteChangeAt } of records) {
		if (lastSyncedAt && !lastRemoteChangeAt) return null;
		if (lastRemoteChangeAt && (!newest || lastRemoteChangeAt > newest)) newest = lastRemoteChangeAt;
	}
	return newest;
}

function syncHabits(api: RepeatApi, userId: string, signal?: AbortSignal) {
	let before: Habit[] = [];
	return createSyncEngine<Habit, RemoteRepeatHabitRow>({
		pull: (since) => api.listHabits({ since, signal }),
		push: (habit) => api.upsertHabit(habit, { signal }),
		getLocal: async () => (before = (await RepeatStorage.loadSnapshot(userId)).habits),
		saveLocal: (habits) => RepeatStorage.saveSyncedHabits(before, habits),
		toRemote: (habit) => toRemoteHabit(habit, userId),
		toLocal: toLocalHabit,
		getId: (habit) => habit.id,
		pullIsDelta: true,
		getSince: newestRemoteChange,
		getLocalUpdatedAt: (habit) => habit.updatedAt,
		getRemoteUpdatedAt: (habit) => habit.updated_at,
		getLocalDeletedAt: (habit) => habit.deletedAt,
		getRemoteDeletedAt: (habit) => habit.deleted_at,
		getLastSyncedAt: (habit) => habit.lastSyncedAt,
		setLastSyncedAt: (habit, value) => ({ ...habit, lastSyncedAt: value }),
		areStatesEqual: (local, remote) =>
			local.title === remote.title &&
			local.targetCount === remote.target_count &&
			JSON.stringify(local.recurrence) === JSON.stringify(remote.recurrence) &&
			(local.replacesHabitId ?? null) === (remote.replaces_habit_id ?? null) &&
			(local.archivedAt ?? null) === (remote.archived_at ?? null) &&
			(local.deletedAt ?? null) === (remote.deleted_at ?? null),
		onConflict: async (local, remote, { push }) => [
			local.updatedAt > remote.updated_at
				? await push(local)
				: { ...toLocalHabit(remote), lastSyncedAt: remote.updated_at }
		]
	}).sync();
}

function syncCompletions(api: RepeatApi, userId: string, signal?: AbortSignal) {
	let before: Completion[] = [];
	return createSyncEngine<Completion, RemoteRepeatCompletionRow>({
		pull: (since) => api.listCompletions({ since, signal }),
		push: (completion) => api.upsertCompletion(completion, { signal }),
		getLocal: async () => (before = (await RepeatStorage.loadSnapshot(userId)).completions),
		saveLocal: (completions) => RepeatStorage.saveSyncedCompletions(before, completions),
		toRemote: (completion) => toRemoteCompletion(completion, userId),
		toLocal: toLocalCompletion,
		getId: (completion) =>
			'habit_id' in completion
				? `${completion.habit_id}::${completion.completed_on}`
				: `${completion.habitId}::${completion.completedOn}`,
		pullIsDelta: true,
		getSince: newestRemoteChange,
		getLocalUpdatedAt: (completion) => completion.updatedAt,
		getRemoteUpdatedAt: (completion) => completion.updated_at,
		getLocalDeletedAt: () => null,
		getRemoteDeletedAt: () => null,
		getLastSyncedAt: (completion) => completion.lastSyncedAt,
		setLastSyncedAt: (completion, value) => ({ ...completion, lastSyncedAt: value }),
		areStatesEqual: (local, remote) => local.count === remote.count,
		onConflict: async (local, remote, { push }) => [
			local.updatedAt > remote.updated_at
				? await push(local)
				: { ...toLocalCompletion(remote), lastSyncedAt: remote.updated_at }
		]
	}).sync();
}

export function toRemoteHabit(habit: Habit, userId: string): RemoteRepeatHabitRow {
	return {
		id: habit.id,
		user_id: userId,
		title: habit.title,
		target_count: habit.targetCount,
		recurrence: habit.recurrence,
		replaces_habit_id: habit.replacesHabitId,
		archived_at: habit.archivedAt,
		deleted_at: habit.deletedAt,
		created_at: habit.createdAt,
		updated_at: habit.updatedAt,
		sync_updated_at: habit.lastRemoteChangeAt ?? ''
	};
}

export function toRemoteCompletion(
	completion: Completion,
	userId: string
): RemoteRepeatCompletionRow {
	return {
		user_id: userId,
		habit_id: completion.habitId,
		completed_on: completion.completedOn,
		count: completion.count,
		created_at: completion.createdAt,
		updated_at: completion.updatedAt,
		sync_updated_at: completion.lastRemoteChangeAt ?? ''
	};
}

function toLocalHabit(remote: RemoteRepeatHabitRow): Habit {
	return {
		id: remote.id,
		userId: remote.user_id,
		title: remote.title,
		targetCount: remote.target_count,
		recurrence: normalizeRecurrence(remote.recurrence),
		replacesHabitId: remote.replaces_habit_id,
		archivedAt: remote.archived_at,
		deletedAt: remote.deleted_at,
		createdAt: remote.created_at,
		updatedAt: remote.updated_at,
		lastSyncedAt: null,
		lastRemoteChangeAt: remote.sync_updated_at ?? null
	};
}

function toLocalCompletion(remote: RemoteRepeatCompletionRow): Completion {
	return {
		userId: remote.user_id,
		habitId: remote.habit_id,
		completedOn: remote.completed_on,
		count: remote.count,
		createdAt: remote.created_at,
		updatedAt: remote.updated_at,
		lastSyncedAt: null,
		lastRemoteChangeAt: remote.sync_updated_at ?? null
	};
}

function normalizeRecurrence(value: unknown): HabitRecurrence {
	if (value && typeof value === 'object' && 'type' in value) {
		const recurrence = value as HabitRecurrence;
		if (
			recurrence.type === 'days' ||
			recurrence.type === 'weeks' ||
			recurrence.type === 'daysOfWeek'
		) {
			return recurrence;
		}
	}

	return { type: 'days', interval: 1 };
}
