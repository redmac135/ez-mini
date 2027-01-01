import type { StoredJourneyEntry } from '../journey';

/**
 * The entry as deleted. It stays stored, hidden, so the deletion can reach the server and every
 * other device. It always counts as newer than the copy it deletes, also when that was saved on a
 * device whose clock runs ahead; the server would otherwise keep the entry and send it back.
 */
export function deletedEntry(entry: StoredJourneyEntry, now: Date): StoredJourneyEntry {
	const at = new Date(
		Math.max(now.getTime(), new Date(entry.updatedAt).getTime() + 1)
	).toISOString();
	return { ...entry, deletedAt: at, updatedAt: at };
}
