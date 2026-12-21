import type { JourneyEntry } from '../journey';
import { journeyDateKey } from './navigation';

/** Entries from this same day of the year in earlier years, the most recent year first. */
export function onThisDay<T extends JourneyEntry>(entries: T[], today: Date): T[] {
	const todayKey = journeyDateKey(today);
	const monthDay = todayKey.slice(5);
	return entries
		.filter((entry) => {
			const key = journeyDateKey(new Date(entry.createdAt));
			return key.slice(5) === monthDay && key < todayKey;
		})
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** How many years ago an entry was, for a label such as "1 year ago". */
export function yearsAgo(entry: JourneyEntry, today: Date) {
	return today.getFullYear() - new Date(entry.createdAt).getFullYear();
}
