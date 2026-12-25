import type { LifeLogSnapshot } from './life-log';

/** How often the rows are read again while journey is on screen. */
export const LIFE_LOG_POLL_MS = 30_000;
/** Reasons to read that come together, such as a tab's visibility and focus events, read once. */
const SAME_MOMENT_MS = 1000;

export interface LifeLogRefresherOptions {
	read(): Promise<LifeLogSnapshot | null>;
	/** The rows on screen; an answer that matches them changes nothing. */
	getShown(): LifeLogSnapshot | null;
	show(snapshot: LifeLogSnapshot, userId: string): void;
	/** The account on screen, or null when there is nothing to read. */
	getUserId(): string | null;
	now?: () => number;
}

/**
 * Keeps the rows from repeat and connect fresh. Those apps are other sites, so journey can't see
 * what they store on the device; it reads the API when it opens, when you come back to it, and
 * every half minute while it is on screen.
 */
export function createLifeLogRefresher(options: LifeLogRefresherOptions) {
	const now = options.now ?? Date.now;
	let lastRead = { userId: '', at: -Infinity };
	let request = 0;
	let shownRequest = 0;

	async function refresh() {
		const userId = options.getUserId();
		if (!userId) return;
		if (lastRead.userId === userId && now() - lastRead.at < SAME_MOMENT_MS) return;
		const read = { userId, at: now() };
		lastRead = read;
		const current = ++request;
		try {
			const snapshot = await options.read();
			// An answer shows as soon as it arrives, unless a later read's answer came first.
			if (!snapshot || current < shownRequest || options.getUserId() !== userId) return;
			shownRequest = current;
			if (contentOf(snapshot) !== contentOf(options.getShown())) options.show(snapshot, userId);
		} catch {
			// Keep the last rows, and let the next reason to read try again at once.
			if (lastRead === read) lastRead = { userId: '', at: -Infinity };
		}
	}

	/** Reads again when the person comes back to journey, and regularly while it is on screen. */
	function watch() {
		const refreshIfVisible = () => {
			if (document.visibilityState === 'visible') void refresh();
		};
		document.addEventListener('visibilitychange', refreshIfVisible);
		window.addEventListener('focus', refreshIfVisible);
		window.addEventListener('pageshow', refreshIfVisible);
		const poll = window.setInterval(refreshIfVisible, LIFE_LOG_POLL_MS);
		return () => {
			document.removeEventListener('visibilitychange', refreshIfVisible);
			window.removeEventListener('focus', refreshIfVisible);
			window.removeEventListener('pageshow', refreshIfVisible);
			window.clearInterval(poll);
		};
	}

	return { refresh, watch };
}

function contentOf(snapshot: LifeLogSnapshot | null) {
	return snapshot && JSON.stringify([snapshot.habits, snapshot.completions, snapshot.records]);
}
