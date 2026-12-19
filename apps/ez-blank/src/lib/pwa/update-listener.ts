import { PREPARE_RELOAD, UPDATE_READY } from './update-windows';

export interface UpdateHandlers {
	/** Saves what the page holds and says whether reloading now would lose anything. */
	readyToReload(): Promise<boolean>;
	/** A new version is ready and this page keeps running the one it has. */
	updateReady(): void;
}

type MessageSource = Pick<ServiceWorkerContainer, 'addEventListener' | 'removeEventListener'>;

/** Answers the service worker's messages about a new version. Returns a function that stops. */
export function listenForUpdate(source: MessageSource, handlers: UpdateHandlers) {
	function onMessage(event: MessageEvent) {
		const type = (event.data as { type?: unknown } | null)?.type;
		if (type === UPDATE_READY) {
			handlers.updateReady();
		} else if (type === PREPARE_RELOAD) {
			const port = event.ports[0];
			// Said at once, so the worker knows this page will answer and waits for its saves.
			port?.postMessage({ ack: true });
			// Any failure is "not ready": the page is then left as it is.
			handlers.readyToReload().then(
				(ready) => port?.postMessage({ ready }),
				() => port?.postMessage({ ready: false })
			);
		}
	}
	source.addEventListener('message', onMessage as EventListener);
	return () => source.removeEventListener('message', onMessage as EventListener);
}

export interface ReloadState {
	/** Local pages have been read, so nothing typed so far is waiting for them. */
	loaded: boolean;
	/** The device refused the latest save, so the newest text exists only in this page. */
	localSaveFailed: boolean;
	/** The page holds edits it cannot save yet. */
	savingBlocked: boolean;
	/** A question that needs an answer first, such as signing out without saving. */
	promptOpen: boolean;
}

/** A reload is safe when everything this page holds is on the device and nobody is mid-decision. */
export function safeToReload(state: ReloadState) {
	return state.loaded && !state.localSaveFailed && !state.savingBlocked && !state.promptOpen;
}
