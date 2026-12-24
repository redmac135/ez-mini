import type { JourneyEntry } from '../journey';
import { journeyDateKey } from './navigation';

const MINUTE = 60_000;

/**
 * When an entry was really written and last changed, whatever day it is for. `modified` is null
 * when it never was: the two are shown to the minute, so a save within the same one is part of
 * writing it.
 */
export function entryDetails(entry: Pick<JourneyEntry, 'createdAt' | 'writtenAt' | 'updatedAt'>): {
	created: Date;
	modified: Date | null;
} {
	const created = new Date(entry.writtenAt ?? entry.createdAt);
	const updated = entry.updatedAt ? new Date(entry.updatedAt) : null;
	const changed =
		updated !== null &&
		Math.floor(updated.getTime() / MINUTE) > Math.floor(created.getTime() / MINUTE);
	return { created, modified: changed ? updated : null };
}

/**
 * The moments of a photo entry saved `now` that sits at `at`. When that time was chosen, or is on
 * another day, it also keeps when it was written; otherwise the two are the same moment, give or
 * take the time saving the photo took.
 */
export function photoMoments(at: Date, chosen: boolean, now: Date) {
	const own = chosen || journeyDateKey(at) !== journeyDateKey(now);
	const createdAt = at.toISOString();
	return {
		createdAt,
		writtenAt: own ? now.toISOString() : null,
		updatedAt: own ? now.toISOString() : createdAt
	};
}
