export type JourneyEntry = {
	id: string;
	text: string;
	/** When the entry happened: now, or a time on the day it is for. Orders the timeline. */
	createdAt: string;
	/** Where it happened, as typed; null or missing when untagged. */
	place?: string | null;
	/** Google place id when the place was picked from search, so a map can find it later. */
	placeId?: string | null;
	/** When it was actually written, only for an entry given another day or its own time. */
	writtenAt?: string | null;
	/**
	 * The time in `createdAt` was chosen, not just when it was written. Missing on entries stored
	 * by a version that didn't know about it, until the next sync asks the server.
	 */
	timeSet?: boolean;
	/** When it was last saved with a change, or first saved. Syncing never moves it. */
	updatedAt?: string;
};

export type StoredJourneyEntry = JourneyEntry & {
	userId: string;
	updatedAt: string;
	deletedAt: string | null;
	lastSyncedAt: string | null;
	lastRemoteChangeAt?: string | null;
};

/** One row of the timeline: something written here, or a row from repeat or connect. */
export type TimelineItem =
	| { kind: 'entry'; at: string; entry: JourneyEntry }
	| { kind: 'log'; at: string; log: import('./journey/life-log').LifeLogItem };

/** The pages the drawer switches between. */
export type JourneyView = 'timeline' | 'photos';

export const ANONYMOUS_USER_ID = 'anonymous';

export type ElementBounds = {
	top: number;
	left: number;
	width: number;
	height: number;
};

export function readBounds(element: Element): ElementBounds {
	const { top, left, width, height } = element.getBoundingClientRect();
	return { top, left, width, height };
}
