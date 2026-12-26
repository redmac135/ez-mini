import { prepareReloadMessage } from './open-windows.ts';

/** How often a page that is looked at again asks whether there is a new version. */
export const CHECK_EVERY_MS = 60 * 60_000;

export interface AppUpdateOptions {
	/** The app's name, the same as in its service worker. */
	app: string;
	/** Saves what the page holds and says whether reloading now would lose anything. */
	readyToReload(): boolean | Promise<boolean>;
	/** A new version is on the device, and this page still runs the one before. */
	updateReady(): void;
}

/**
 * Tells a page about new versions of the app, and answers the new version's service worker when
 * it asks whether a hidden tab can be reloaded.
 */
export function watchForUpdate(container: ServiceWorkerContainer, options: AppUpdateOptions) {
	// On a first visit the page gets its first worker, which is no update.
	let controlled = Boolean(container.controller);
	let checkedAt = Date.now();

	function onControllerChange() {
		if (controlled) options.updateReady();
		controlled = true;
	}

	function onMessage(event: MessageEvent) {
		const type = (event.data as { type?: unknown } | null)?.type;
		const port = event.ports[0];
		if (type !== prepareReloadMessage(options.app) || !port) return;
		// Workers before v0.2.25 take a page that doesn't say this at once for an older version,
		// and reload it unasked. A rollback can bring one back.
		port.postMessage({ ack: true });
		void canReload().then((ready) => port.postMessage({ ready }));
	}

	/** Any failure is a no: the page is then left as it is. */
	async function canReload() {
		// A dialog holds what is being typed or decided in it, such as a sign-in code.
		if (document.querySelector('[role="dialog"], dialog[open]')) return false;
		try {
			return await options.readyToReload();
		} catch {
			return false;
		}
	}

	/** The browser looks for a new version when a page loads; an installed app can stay open for days. */
	function onVisibilityChange() {
		if (document.visibilityState !== 'visible') return;
		if (Date.now() - checkedAt >= CHECK_EVERY_MS) check();
	}

	/** Looks for a new version now. Offline it finds none, and the next look tries again. */
	function check() {
		checkedAt = Date.now();
		void container
			.getRegistration()
			.then((registration) => registration?.update())
			.catch(() => {});
	}

	container.addEventListener('controllerchange', onControllerChange);
	container.addEventListener('message', onMessage);
	document.addEventListener('visibilitychange', onVisibilityChange);

	return {
		canReload,
		check,
		stop() {
			container.removeEventListener('controllerchange', onControllerChange);
			container.removeEventListener('message', onMessage);
			document.removeEventListener('visibilitychange', onVisibilityChange);
		}
	};
}
