import { splitPhotoText } from '@ez/media';
import type { JourneyEntry } from '../journey';
import { journeyEntryDateKey } from './navigation';

/** One calendar dot for every this many words. */
export const WORDS_PER_DOT = 200;
export const MAX_DOTS = 3;

/** Words written in an entry, captions included, split the way Blank's count splits them. */
export function entryWords(text: string) {
	return splitPhotoText(text).reduce((total, part) => {
		const written = part.type === 'photo' ? part.caption : part.text;
		return total + (written.match(/\S+/g)?.length ?? 0);
	}, 0);
}

/**
 * How many dots each day gets in the calendar, from all the words in the entries for that day,
 * whenever they were written: one up to 200 words, two up to 400, three beyond. None without words.
 */
export function dotsByDay(entries: Pick<JourneyEntry, 'text' | 'createdAt'>[]) {
	const words = new Map<string, number>();
	for (const entry of entries) {
		const day = journeyEntryDateKey(entry.createdAt);
		words.set(day, (words.get(day) ?? 0) + entryWords(entry.text));
	}
	return new Map(
		[...words].map(([day, count]) => [day, Math.min(MAX_DOTS, Math.ceil(count / WORDS_PER_DOT))])
	);
}
