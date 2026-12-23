export type JourneyEntry = {
	id: string;
	text: string;
	/** When the entry happened: now, or a time on the day it was written for. */
	createdAt: string;
	/** Where it happened, as typed; null or missing when untagged. */
	place?: string | null;
	/** Google place id when the place was picked from search, so a map can find it later. */
	placeId?: string | null;
	/** When it was actually written, only for an entry written for an earlier day. */
	writtenAt?: string | null;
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

// Reveal the final layout through the source rectangle. Animating layout bounds would
// resize the editor and its scroll area on every frame (including during close).
export function entryClipPath(source: ElementBounds, viewport: ElementBounds): string {
	const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
	const top = clamp(source.top - viewport.top, viewport.height);
	const left = clamp(source.left - viewport.left, viewport.width);
	const bottom = clamp(source.top + source.height - viewport.top, viewport.height);
	const right = clamp(source.left + source.width - viewport.left, viewport.width);
	return `inset(${top}px ${viewport.width - right}px ${viewport.height - bottom}px ${left}px)`;
}

export function animateEntryReveal(
	element: HTMLElement,
	from: string,
	to: string,
	closing = false
): Animation | undefined {
	if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
	return element.animate([{ clipPath: from }, { clipPath: to }], {
		duration: 360,
		easing: 'cubic-bezier(0.2, 0, 0, 1)',
		fill: closing ? 'forwards' : 'none'
	});
}
