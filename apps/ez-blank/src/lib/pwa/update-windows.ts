/**
 * What a new service worker does about the tabs that are still running the version it replaced.
 *
 * Only the service worker can reach a tab that is already open, and it cannot make the tab
 * save, sign out or stop typing. So it never reloads a tab someone may be using:
 *
 * - A visible tab is told a new version is ready and is left alone. A page of this version
 *   shows a notice with a Reload button; an older page only shows the "App updated" notice it
 *   already had.
 * - A hidden tab is reloaded once it has been hidden for a quiet period and its page has
 *   confirmed nothing is unsaved. A page of this version acknowledges the question at once,
 *   finishes its saves, and then gives a final answer; it is reloaded only on a final "ready",
 *   however long its saves take within the final-answer wait. A page that acknowledged and then
 *   says "not ready", or gives no final answer in time, is left as it is.
 * - A deployed older page cannot acknowledge or answer. Silence within the acknowledgement wait
 *   is taken to mean nothing is pending, so it is reloaded after the quiet period without any
 *   confirmation. If such a page's last device write failed, the text it held only in memory is
 *   lost with the reload; nothing the worker can ask it closes that.
 *
 * A tab that is offline cannot fetch the new worker, a tab the browser has frozen is not
 * running its page, and a tab that is visible when the check runs is not reloaded later by the
 * worker. Those stay as they are until the person reloads them.
 */

/** Sent to a hidden window: "save what you have and say whether a reload would lose anything". */
export const PREPARE_RELOAD = 'blank-prepare-reload';
/** Sent to a visible window: "a new version is ready; this page keeps running its own". */
export const UPDATE_READY = 'blank-update-ready';

/** How long a window must stay hidden before it is reloaded. */
export const HIDDEN_QUIET_MS = 2500;
/** How long a hidden page has to acknowledge the question; silence marks an older page. */
export const ANSWER_WAIT_MS = 1500;
/** How long a page that acknowledged has to finish its saves and give its final answer. */
export const FINAL_ANSWER_WAIT_MS = 30_000;

export interface UpdateWindow {
	id: string;
	url: string;
	visibilityState: string;
	postMessage(message: unknown, transfer: Transferable[]): void;
	navigate(url: string): Promise<unknown>;
}

export type WindowOutcome =
	| 'reloaded'
	/** Visible, so it was told a new version is ready and left alone. */
	| 'warned'
	/** The page said a reload would lose something. */
	| 'unsaved'
	/** Closed before it could be reloaded. */
	| 'closed'
	| 'failed';

export interface WindowReport {
	id: string;
	outcome: WindowOutcome;
}

export interface UpdatePassOptions {
	/** Every window of the app, controlled or not. */
	listWindows(): Promise<UpdateWindow[]>;
	sleep?(ms: number): Promise<void>;
	quietMs?: number;
	answerMs?: number;
	finalAnswerMs?: number;
}

interface ReloadAnswer {
	ready: boolean;
}

function isAnswer(value: unknown): value is ReloadAnswer {
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as ReloadAnswer).ready === 'boolean'
	);
}

function isAcknowledgement(value: unknown) {
	return typeof value === 'object' && value !== null && (value as { ack?: unknown }).ack === true;
}

/**
 * What a page says when asked whether it can be reloaded: `ready` or `unsaved` from a page that
 * answers, `silent` from one that never acknowledged (an older page).
 */
type PageReply = 'ready' | 'unsaved' | 'silent';

function askWindow(target: UpdateWindow, ackMs: number, finalMs: number): Promise<PageReply> {
	return new Promise((resolve) => {
		const channel = new MessageChannel();
		let timer = setTimeout(() => finish('silent'), ackMs);
		function finish(reply: PageReply) {
			clearTimeout(timer);
			channel.port1.close();
			resolve(reply);
		}
		channel.port1.onmessage = (event) => {
			if (isAnswer(event.data)) finish(event.data.ready ? 'ready' : 'unsaved');
			else if (isAcknowledgement(event.data)) {
				clearTimeout(timer);
				timer = setTimeout(() => finish('unsaved'), finalMs);
			}
		};
		try {
			target.postMessage({ type: PREPARE_RELOAD }, [channel.port2]);
		} catch {
			finish('silent');
		}
	});
}

function tell(target: UpdateWindow) {
	try {
		target.postMessage({ type: UPDATE_READY }, []);
	} catch {
		// A window that cannot be messaged is simply not told.
	}
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Brings windows forward as described above and reports what happened to each. */
export async function updateOpenWindows(options: UpdatePassOptions): Promise<WindowReport[]> {
	const sleep = options.sleep ?? wait;
	const quietMs = options.quietMs ?? HIDDEN_QUIET_MS;
	const answerMs = options.answerMs ?? ANSWER_WAIT_MS;
	const finalAnswerMs = options.finalAnswerMs ?? FINAL_ANSWER_WAIT_MS;
	const reports = new Map<string, WindowOutcome>();

	const first = await options.listWindows();
	for (const window of first) {
		if (window.visibilityState === 'hidden') continue;
		tell(window);
		reports.set(window.id, 'warned');
	}
	let candidates = first.filter((window) => window.visibilityState === 'hidden');
	const stillHidden = async (windows: UpdateWindow[]) => {
		const now = new Map((await options.listWindows()).map((window) => [window.id, window]));
		const kept: UpdateWindow[] = [];
		for (const window of windows) {
			const current = now.get(window.id);
			if (!current) reports.set(window.id, 'closed');
			else if (current.visibilityState !== 'hidden') {
				tell(current);
				reports.set(window.id, 'warned');
			} else kept.push(current);
		}
		return kept;
	};

	if (candidates.length > 0) await sleep(quietMs);
	candidates = await stillHidden(candidates);

	// The page is asked last, so what it saves covers the whole quiet period.
	const replies = new Map<string, PageReply>();
	await Promise.all(
		candidates.map(async (window) =>
			replies.set(window.id, await askWindow(window, answerMs, finalAnswerMs))
		)
	);
	candidates = candidates.filter((window) => {
		if (replies.get(window.id) === 'unsaved') {
			reports.set(window.id, 'unsaved');
			return false;
		}
		return true;
	});
	candidates = await stillHidden(candidates);

	await Promise.all(
		candidates.map(async (window) => {
			try {
				await window.navigate(window.url);
				reports.set(window.id, 'reloaded');
			} catch {
				reports.set(window.id, 'failed');
			}
		})
	);

	return [...reports].map(([id, outcome]) => ({ id, outcome }));
}
