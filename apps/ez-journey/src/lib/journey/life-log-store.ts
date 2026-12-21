import { DEFAULT_TIMELINE_SOURCES, type LifeLogSnapshot, type TimelineSources } from './life-log';

/**
 * The last read of repeat and connect, kept per account in localStorage so the timeline shows
 * those rows on first render and offline, then refreshes them in the background.
 */
const SNAPSHOT_KEY = 'ez-journey-life-log';
const SOURCES_KEY = 'ez-journey-timeline-sources';

export function readLifeLogSnapshot(userId: string): LifeLogSnapshot | null {
	try {
		const stored = JSON.parse(localStorage.getItem(`${SNAPSHOT_KEY}:${userId}`) ?? 'null');
		return stored && Array.isArray(stored.habits) ? (stored as LifeLogSnapshot) : null;
	} catch {
		return null;
	}
}

export function writeLifeLogSnapshot(userId: string, snapshot: LifeLogSnapshot) {
	try {
		localStorage.setItem(`${SNAPSHOT_KEY}:${userId}`, JSON.stringify(snapshot));
	} catch {
		// Storage full or blocked: the rows still show until the page reloads.
	}
}

export function readTimelineSources(): TimelineSources {
	try {
		const stored = JSON.parse(localStorage.getItem(SOURCES_KEY) ?? 'null');
		if (!stored || typeof stored !== 'object') return DEFAULT_TIMELINE_SOURCES;
		return {
			meetups: stored.meetups !== false,
			checkins: stored.checkins !== false,
			people: stored.people !== false,
			hiddenHabits: Array.isArray(stored.hiddenHabits)
				? stored.hiddenHabits.filter((id: unknown) => typeof id === 'string')
				: []
		};
	} catch {
		return DEFAULT_TIMELINE_SOURCES;
	}
}

export function writeTimelineSources(sources: TimelineSources) {
	try {
		localStorage.setItem(SOURCES_KEY, JSON.stringify(sources));
	} catch {
		// Kept for this visit only.
	}
}
