import type { JourneyEntry } from '../journey';
import { journeyDateKey } from './navigation';

/**
 * An entry's moments. `createdAt` is the one it is about: it orders the timeline and gives the
 * entry its day. `writtenAt` is when it was written, kept whenever the two differ. `timeSet`
 * says the time of day in `createdAt` was chosen, so the card can show it.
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

/**
 * An entry's moments for the day and time picked. `time` is null when none is chosen. When it
 * was written never changes: picking a day or a time records it, and taking them off again goes
 * back to it.
 */
export function entryMoments(
	day: string,
	time: string | null,
	now: Date,
	existing: EntryMoments | null = null
): EntryMoments {
	const before = existing ? chosenTime(existing) : null;
	const saved = existing ? new Date(existing.createdAt) : now;
	if (existing && time === before && journeyDateKey(saved) === day) {
		const { createdAt, writtenAt, timeSet } = existing;
		return { createdAt, writtenAt, timeSet };
	}
	const writtenAt = existing?.writtenAt ?? existing?.createdAt ?? now.toISOString();
	const written = new Date(writtenAt);
	let moment: Date;
	if (time === before) moment = timeOnDay(day, saved);
	else moment = time === null ? timeOnDay(day, written) : atTime(day, time);
	return {
		createdAt: moment.toISOString(),
		writtenAt: moment.getTime() === written.getTime() ? null : writtenAt,
		// An entry an older version stored doesn't say whether its time was chosen; keep it so.
		timeSet: time !== null || (before === null && existing ? existing.timeSet : false)
	};
}
