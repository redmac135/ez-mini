/// <reference lib="webworker" />

import { reloadHiddenWindows, type OpenWindow } from './open-windows.ts';

export interface OfflineApp {
	/** The app's name, such as `journey`. The name of each of its caches starts with it. */
	app: string;
	/** From `$service-worker`: this build's version, and every file and page it has. */
	version: string;
	build: string[];
	files: string[];
	prerendered: string[];
	/** Files the app starts and works without. One that can't be stored doesn't hold back a version. */
	optional?: (path: string) => boolean;
}

/** The page every address opens. */
const SHELL = '/';
/** Files named after their content. One never changes, so a stored copy is never asked for again. */
const HASHED = '/_app/immutable/';

/**
 * The service worker of an ez-mini app: keeps the whole app on the device, so it opens with no
 * connection, and brings in a new version whole. docs/offline-and-updates.md says how.
 */
export function serveOffline({
	app,
	version,
	build,
	files,
	prerendered,
	optional = () => false
}: OfflineApp) {
	const worker = self as unknown as ServiceWorkerGlobalScope;
	const cacheName = `${app}-${version}`;
	const pages = new Set([SHELL, ...prerendered]);
	const assets = new Set([...build, ...files]);

	worker.addEventListener('install', () => void worker.skipWaiting());
	// The dev server has no build to keep: everything there comes from it, always current.
	if (build.length === 0) return;

	worker.addEventListener('install', (event) => event.waitUntil(install()));
	worker.addEventListener('activate', (event) => event.waitUntil(activate()));
	worker.addEventListener('fetch', (event) => {
		if (event.request.method !== 'GET') return;
		const url = new URL(event.request.url);
		if (url.origin !== worker.location.origin) return;
		if (event.request.mode === 'navigate') event.respondWith(answer(event, SHELL));
		else if (assets.has(url.pathname)) event.respondWith(answer(event, url.pathname));
	});

	/** Fails unless every needed file is stored. The version before then stays, whole, until a later try. */
	async function install() {
		const cache = await caches.open(cacheName);
		const paths = [...pages, ...assets];
		await Promise.all(paths.filter((path) => !optional(path)).map((path) => store(cache, path)));
		await Promise.allSettled(paths.filter(optional).map((path) => store(cache, path)));
	}

	/** Stores a file for this version, taking a hashed one the version before stored already. */
	async function store(cache: Cache, path: string) {
		const hashed = path.startsWith(HASHED);
		const kept = hashed ? await caches.match(path) : undefined;
		const response =
			kept && isWanted(path, kept)
				? kept
				: await fetch(path, { cache: hashed ? 'default' : 'no-cache' });
		if (!isWanted(path, response)) throw new Error(`${path} could not be stored`);
		await cache.put(path, response);
	}

	/** The host answers a file it does not have (yet) with the app's page, which is not the file. */
	function isWanted(path: string, response: Response) {
		return (
			response.ok &&
			(pages.has(path) || !response.headers.get('content-type')?.startsWith('text/html'))
		);
	}

	async function activate() {
		const older = (await caches.keys()).filter(
			(name) => name !== cacheName && name.startsWith(`${app}-`)
		);
		await Promise.all(older.map((name) => caches.delete(name)));
		await worker.clients.claim();
		// An older cache means tabs may still run the version this one replaces. Not part of
		// activation: it waits for tabs to be hidden, and a page load must not wait for it. If the
		// worker is stopped first, no tab is reloaded, which leaves everything as it was.
		if (older.length > 0) {
			void reloadHiddenWindows({
				app,
				listWindows: async () =>
					(await worker.clients.matchAll({ type: 'window' })) as unknown as OpenWindow[]
			}).catch(() => {});
		}
	}

	/** The stored copy. Within one version a file never changes, so the network isn't asked. */
	async function answer(event: FetchEvent, path: string) {
		const cache = await caches.open(cacheName);
		const stored = await cache.match(path);
		if (stored) return stored;
		const response = await fetch(event.request);
		if (assets.has(path) && isWanted(path, response)) {
			event.waitUntil(cache.put(path, response.clone()));
		}
		return response;
	}
}
