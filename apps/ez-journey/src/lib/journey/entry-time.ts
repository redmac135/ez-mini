import type { JourneyEntry } from '../journey';
import { journeyDateKey } from './navigation';

/**
 * An entry's moments. `createdAt` is the one it is about: it orders the timeline and gives the
 * entry its day. `writtenAt` is when it was written. `timeSet` says `createdAt` has a time to
 * show; without it, that time is only when the entry was written.
 *
 * Entries from before entries started with a time have no `writtenAt` when the two are the same
 * moment, and keep showing it. One with a `writtenAt` and no `timeSet` had its time taken off.
 *
 * Like every other time here, a chosen time is a moment: on a device in another time zone it
 * shows as that zone's time.
 */
export type EntryMoments = Pick<JourneyEntry, 'createdAt' | 'writtenAt' | 'timeSet'>;

/** Local time of day, `HH:MM`, as a time field holds it. */
export function timeOfDay(date: Date) {
	return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** `HH:MM` on a local day. A time that a clock change skips moves on to the next real one. */
export function atTime(day: string, time: string) {
	const [year, month, date] = day.split('-').map(Number);
	const [hours, minutes] = time.split(':').map(Number);
	return new Date(year, month - 1, date, hours, minutes);
}

/** `from`'s time of day on `day`, so entries written for a past day sort by when written. */
export function timeOnDay(day: string, from: Date) {
	if (journeyDateKey(from) === day) return from;
	const date = atTime(day, '12:00');
	date.setHours(from.getHours(), from.getMinutes(), from.getSeconds(), from.getMilliseconds());
	return date;
}

/** The time chosen for an entry, `HH:MM`, or null when it only has the time it was written. */
export function chosenTime(entry: EntryMoments) {
	return entry.timeSet ? timeOfDay(new Date(entry.createdAt)) : null;
}

/** The time a new entry starts with: now, or none when it is for another day. */
export function startingTime(day: string, started: Date) {
	return journeyDateKey(started) === day ? timeOfDay(started) : null;
}

/**
 * `HH:MM` on `day`. When that is the time `source` shows, it keeps its seconds too, so entries
 * and photos from the same minute stay in order.
 */
export function pickedMoment(day: string, time: string, source: Date) {
	return time === timeOfDay(source) ? timeOnDay(day, source) : atTime(day, time);
}

/**
 * An entry's moments for the day and time picked. `time` is null when it has none, and it then
 * sorts by when it was written. When that was never changes. `started` is when a new entry was
 * opened, which is the time it starts with.
 */
export function entryMoments(
	day: string,
	time: string | null,
	now: Date,
	existing: EntryMoments | null = null,
	started: Date = now
): EntryMoments {
	const before = existing ? chosenTime(existing) : null;
	const source = existing ? new Date(existing.createdAt) : started;
	if (existing && time === before && journeyDateKey(source) === day) {
		const { createdAt, writtenAt, timeSet } = existing;
		return { createdAt, writtenAt, timeSet };
	}
	const writtenAt = existing?.writtenAt ?? existing?.createdAt ?? now.toISOString();
	const moment =
		time === null
			? timeOnDay(day, existing && before === null ? source : new Date(writtenAt))
			: pickedMoment(day, time, source);
	return {
		createdAt: moment.toISOString(),
		writtenAt,
		// An entry an older version stored doesn't say whether its time was chosen; keep it so.
		timeSet: time !== null || (before === null && existing ? existing.timeSet : false)
	};
}
