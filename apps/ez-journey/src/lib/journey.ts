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

export function setFixedBounds(element: HTMLElement, bounds: ElementBounds) {
	element.style.position = 'fixed';
	element.style.inset = 'auto';
	element.style.top = `${bounds.top}px`;
	element.style.left = `${bounds.left}px`;
	element.style.width = `${bounds.width}px`;
	element.style.height = `${bounds.height}px`;
}

export function clearFixedBounds(element: HTMLElement) {
	element.style.removeProperty('position');
	element.style.removeProperty('inset');
	element.style.removeProperty('top');
	element.style.removeProperty('left');
	element.style.removeProperty('width');
	element.style.removeProperty('height');
}

export function animateBounds(
	element: HTMLElement,
	from: ElementBounds,
	to: ElementBounds
): Animation | undefined {
	if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;

	return element.animate(
		[
			{
				top: `${from.top}px`,
				left: `${from.left}px`,
				width: `${from.width}px`,
				height: `${from.height}px`
			},
			{
				top: `${to.top}px`,
				left: `${to.left}px`,
				width: `${to.width}px`,
				height: `${to.height}px`
			}
		],
		{ duration: 360, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
	);
}
