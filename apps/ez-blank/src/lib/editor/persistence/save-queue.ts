import type { EditorSession } from '../core/session';
import type { ChangedPageEvent } from './session-events';
import type { PageAdoption } from './storage';

export interface SaveJob {
	userId: string;
	/** The whole session as it should be stored. Later snapshots include earlier edits. */
	snapshot: EditorSession;
	removedPageIds: string[];
	adoptions: PageAdoption[];
	events: ChangedPageEvent[];
}

interface Waiting extends SaveJob {
	waiters: Array<{ resolve: () => void; reject: (error: unknown) => void }>;
}

/**
 * Saves to IndexedDB one at a time, in order, and folds saves that wait into one. Every
 * snapshot holds the document state of all earlier edits, so only the newest of the saves
 * that are waiting needs to be written; removals and notices from the older ones are kept.
 * A burst of typing therefore costs a few writes, not one per keystroke, and a save that
 * began earlier is always finished before anything that follows it, such as deleting an
 * account's data.
 */
export function createSaveQueue(run: (job: SaveJob) => Promise<void>) {
	const waiting: Waiting[] = [];
	const discarded = new Set<string>();
	let active: Promise<void> | null = null;
	let lastFailure: unknown = null;

	function pump() {
		if (active || waiting.length === 0) return;
		const job = waiting.shift()!;
		active = run(job)
			.then(
				() => {
					for (const waiter of job.waiters) waiter.resolve();
				},
				(error) => {
					lastFailure = error;
					for (const waiter of job.waiters) waiter.reject(error);
				}
			)
			.finally(() => {
				active = null;
				pump();
			});
	}

	return {
		/** Resolves once the job, or a newer one that replaced it, has been saved. */
		enqueue(job: SaveJob): Promise<void> {
			if (discarded.has(job.userId)) return Promise.resolve();
			return new Promise<void>((resolve, reject) => {
				const waiter = { resolve, reject };
				const earlier = waiting.find((entry) => entry.userId === job.userId);
				if (earlier) {
					earlier.snapshot = job.snapshot;
					earlier.removedPageIds = [...new Set([...earlier.removedPageIds, ...job.removedPageIds])];
					earlier.adoptions = [...earlier.adoptions, ...job.adoptions];
					const seen = new Set(earlier.events.map((event) => `${event.type}:${event.id}`));
					for (const event of job.events) {
						if (!seen.has(`${event.type}:${event.id}`)) earlier.events.push(event);
					}
					earlier.waiters.push(waiter);
				} else {
					waiting.push({ ...job, waiters: [waiter] });
				}
				pump();
			});
		},

		/** Resolves when everything enqueued so far has been written or has failed. */
		async idle(): Promise<void> {
			while (active || waiting.length > 0) {
				await (active ?? Promise.resolve());
				if (!active && waiting.length > 0) pump();
			}
		},

		/**
		 * Stops saving for an account whose data is being deleted: waiting saves are dropped
		 * and later ones are ignored until `allow`, so nothing writes the account back.
		 */
		discard(userId: string) {
			discarded.add(userId);
			for (let index = waiting.length - 1; index >= 0; index -= 1) {
				if (waiting[index]!.userId !== userId) continue;
				for (const waiter of waiting[index]!.waiters) waiter.resolve();
				waiting.splice(index, 1);
			}
		},

		allow(userId: string) {
			discarded.delete(userId);
		},

		get lastFailure() {
			return lastFailure;
		},

		clearFailure() {
			lastFailure = null;
		}
	};
}

export type SaveQueue = ReturnType<typeof createSaveQueue>;
