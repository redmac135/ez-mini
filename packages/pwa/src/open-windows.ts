/**
 * What a new service worker does about the tabs that still run the version it replaced.
 *
 * It never reloads a tab someone may be using, and never one that holds something unsaved:
 *
 * - A visible tab is left alone. Its page notices the new version and offers a Reload button
 *   (client.ts).
 * - A hidden tab is reloaded once it has stayed hidden for a quiet period and its page, asked
 *   last, has saved what it holds and answered that a reload loses nothing. No answer is a no:
 *   a page from before these questions, or one that is still starting, stays as it is.
 */

/** Asks a page to save what it has and say whether a reload would lose anything. */
export const prepareReloadMessage = (app: string) => `${app}-prepare-reload`;

/** How long a tab must stay hidden before it is reloaded. */
export const HIDDEN_QUIET_MS = 2500;
/** How long a page has to finish its saves and answer. */
export const ANSWER_WAIT_MS = 30_000;

export interface OpenWindow {
	id: string;
	url: string;
	visibilityState: string;
	postMessage(message: unknown, transfer: Transferable[]): void;
	navigate(url: string): Promise<unknown>;
}

export interface ReloadHiddenOptions {
	app: string;
	listWindows(): Promise<OpenWindow[]>;
	sleep?(ms: number): Promise<void>;
	answerMs?: number;
}

/** Resolves to true only when the page answers that it is ready. */
function askToReload(app: string, target: OpenWindow, answerMs: number) {
	return new Promise<boolean>((resolve) => {
		const channel = new MessageChannel();
		const timer = setTimeout(() => finish(false), answerMs);
		function finish(ready: boolean) {
			clearTimeout(timer);
			channel.port1.close();
			resolve(ready);
		}
		channel.port1.onmessage = (event) => {
			const ready = (event.data as { ready?: unknown } | null)?.ready;
			if (typeof ready === 'boolean') finish(ready);
		};
		try {
			target.postMessage({ type: prepareReloadMessage(app) }, [channel.port2]);
		} catch {
			finish(false);
		}
	});
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Reloads the hidden windows as described above and returns their ids. */
export async function reloadHiddenWindows({
	app,
	listWindows,
	sleep = wait,
	answerMs = ANSWER_WAIT_MS
}: ReloadHiddenOptions): Promise<string[]> {
	const hiddenNow = async (among?: Set<string>) =>
		(await listWindows()).filter(
			(window) => window.visibilityState === 'hidden' && (!among || among.has(window.id))
		);

	const hidden = new Set((await hiddenNow()).map((window) => window.id));
	if (hidden.size === 0) return [];
	await sleep(HIDDEN_QUIET_MS);

	const reloaded: string[] = [];
	await Promise.all(
		(await hiddenNow(hidden)).map(async (asked) => {
			if (!(await askToReload(app, asked, answerMs))) return;
			// It may have been looked at, or closed, while it was answering.
			const [window] = await hiddenNow(new Set([asked.id]));
			if (!window) return;
			await window.navigate(window.url).then(
				() => reloaded.push(window.id),
				() => {}
			);
		})
	);
	return reloaded;
}
