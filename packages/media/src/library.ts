import { createPhotoId } from './format';
import { readExifTakenAt } from './exif';
import { shrinkPhoto } from './shrink';

export type StoredPhoto = {
	id: string;
	blob: Blob;
	contentType: string;
	width: number;
	height: number;
	/** Local wall-clock time the camera recorded, `YYYY-MM-DDTHH:MM:SS`, or null. */
	takenAt: string | null;
	addedAt: string;
	uploadedAt: string | null;
};

/** How a library reaches the API; null while signed out, so photos wait on the device. */
export interface PhotoTransport {
	upload(id: string, blob: Blob, contentType: string): Promise<void>;
	download(id: string): Promise<Blob>;
	/** Moves the photo to the server's 30-day bin. */
	remove(id: string): Promise<void>;
}

export type AddedPhoto = { id: string; takenAt: string | null; width: number; height: number };

export interface PhotoLibrary {
	/**
	 * Shrinks and keeps a photo on this device, then tries to upload it. With `upload` false the
	 * host calls `uploadPending` itself, once it knows where the photo goes.
	 */
	add(file: Blob, options?: { upload?: boolean }): Promise<AddedPhoto>;
	/** An object URL for a photo id, from this device or downloaded once; null when unavailable. */
	url(id: string): Promise<string | null>;
	/**
	 * Uploads every photo still waiting; returns how many went up. One that fails doesn't hold
	 * back the others, and rejects once they are done.
	 */
	uploadPending(): Promise<number>;
	/**
	 * Marks photos as gone from the text they were in. Nothing leaves yet: `flushRemovals` sends
	 * them once the text that dropped them has synced, so the server sees the same text.
	 */
	remove(ids: string[]): Promise<void>;
	/**
	 * Bins every marked photo that `stillUsed` doesn't claim, on this device and on the server.
	 * A photo that never uploaded is simply dropped. Returns how many were binned.
	 */
	flushRemovals(stillUsed?: (id: string) => boolean | Promise<boolean>): Promise<number>;
}

const STORE = 'photos';
const REMOVALS = 'removals';

export function createPhotoLibrary(options: {
	dbName?: string;
	/** How this photo reaches the API for `use`, or null while it can't. */
	transport: (id: string, use: 'upload' | 'download' | 'remove') => PhotoTransport | null;
}): PhotoLibrary {
	const dbName = options.dbName ?? 'ez-photos';
	const urls = new Map<string, Promise<string | null>>();
	let database: Promise<IDBDatabase> | null = null;
	let uploading: Promise<number> | null = null;
	let uploadAgain = false;

	function open() {
		database ??= new Promise((resolve, reject) => {
			const request = indexedDB.open(dbName, 2);
			request.onupgradeneeded = () => {
				if (!request.result.objectStoreNames.contains(STORE)) {
					request.result.createObjectStore(STORE, { keyPath: 'id' });
				}
				if (!request.result.objectStoreNames.contains(REMOVALS)) {
					request.result.createObjectStore(REMOVALS, { keyPath: 'id' });
				}
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		return database;
	}

	async function run<T>(
		mode: IDBTransactionMode,
		work: (store: IDBObjectStore) => IDBRequest<T>,
		storeName = STORE
	) {
		const db = await open();
		return new Promise<T>((resolve, reject) => {
			const request = work(db.transaction(storeName, mode).objectStore(storeName));
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	}

	/** As stored: `blob` holds its bytes where the browser refused the photo itself. */
	type Kept = Omit<StoredPhoto, 'blob'> & { blob: Blob | ArrayBuffer };
	const asPhoto = (kept: Kept): StoredPhoto =>
		kept.blob instanceof Blob
			? (kept as StoredPhoto)
			: { ...kept, blob: new Blob([kept.blob], { type: kept.contentType }) };
	const put = (kept: Kept) => run('readwrite', (store) => store.put(kept));

	async function read(id: string) {
		const kept = await run<Kept | undefined>('readonly', (store) => store.get(id));
		return kept && asPhoto(kept);
	}
	async function write(photo: StoredPhoto) {
		try {
			await put(photo);
		} catch {
			// Safari keeps no Blob in a private window, but keeps its bytes.
			await put({ ...photo, blob: await photo.blob.arrayBuffer() });
		}
	}
	const forget = (id: string) => run('readwrite', (store) => store.delete(id));
	let flushing: Promise<number> | null = null;

	async function flushRemovals(stillUsed?: (id: string) => boolean | Promise<boolean>) {
		flushing ??= (async () => {
			const marked = await run<Array<{ id: string }>>(
				'readonly',
				(store) => store.getAll(),
				REMOVALS
			);
			let binned = 0;
			for (const { id } of marked) {
				const unmark = () => run('readwrite', (store) => store.delete(id), REMOVALS);
				if (stillUsed && (await stillUsed(id))) {
					await unmark();
					continue;
				}
				const local = await read(id).catch(() => undefined);
				if (local && !local.uploadedAt) {
					await forget(id);
					await unmark();
					binned += 1;
					continue;
				}
				const transport = options.transport(id, 'remove');
				if (!transport) continue;
				await transport.remove(id);
				await forget(id).catch(() => {});
				await unmark();
				urls.delete(id);
				binned += 1;
			}
			return binned;
		})().finally(() => (flushing = null));
		return flushing;
	}

	async function uploadPending() {
		// A photo added while others upload goes in one more pass.
		if (uploading) uploadAgain = true;
		uploading ??= (async () => {
			let sent = 0;
			do {
				uploadAgain = false;
				sent += await uploadWaiting();
			} while (uploadAgain);
			return sent;
		})().finally(() => (uploading = null));
		return uploading;
	}

	async function uploadWaiting() {
		const all = (await run<Kept[]>('readonly', (store) => store.getAll())).map(asPhoto);
		const failures: unknown[] = [];
		let sent = 0;
		for (const photo of all.filter((item) => !item.uploadedAt)) {
			const transport = options.transport(photo.id, 'upload');
			if (!transport) continue;
			try {
				await transport.upload(photo.id, photo.blob, photo.contentType);
				await write({ ...photo, uploadedAt: new Date().toISOString() });
				sent += 1;
			} catch (error) {
				failures.push(error);
			}
		}
		if (failures.length > 0) throw failures[0];
		return sent;
	}

	return {
		async add(file, { upload = true } = {}) {
			const takenAt =
				file.type === 'image/jpeg' || file.type === ''
					? readExifTakenAt(new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()))
					: null;
			const shrunk = await shrinkPhoto(file);
			const photo: StoredPhoto = {
				id: createPhotoId(),
				blob: shrunk.blob,
				contentType: shrunk.contentType,
				width: shrunk.width,
				height: shrunk.height,
				takenAt,
				addedAt: new Date().toISOString(),
				uploadedAt: null
			};
			await write(photo);
			urls.set(photo.id, Promise.resolve(URL.createObjectURL(photo.blob)));
			if (upload) void uploadPending().catch(() => {});
			return { id: photo.id, takenAt, width: photo.width, height: photo.height };
		},
		url(id) {
			let cached = urls.get(id);
			if (!cached) {
				cached = (async () => {
					const local = await read(id).catch(() => undefined);
					if (local) return URL.createObjectURL(local.blob);
					const transport = options.transport(id, 'download');
					if (!transport) throw new Error('This photo is not on this device.');
					const blob = await transport.download(id);
					await write({
						id,
						blob,
						contentType: blob.type || 'image/jpeg',
						width: 0,
						height: 0,
						takenAt: null,
						addedAt: new Date().toISOString(),
						uploadedAt: new Date().toISOString()
					}).catch(() => {});
					return URL.createObjectURL(blob);
				})().catch(() => {
					urls.delete(id);
					return null;
				});
				urls.set(id, cached);
			}
			return cached;
		},
		uploadPending,
		async remove(ids) {
			for (const id of new Set(ids)) {
				await run(
					'readwrite',
					(store) => store.put({ id, markedAt: new Date().toISOString() }),
					REMOVALS
				);
			}
		},
		flushRemovals
	};
}

/**
 * The API side of a library: `PUT`, `GET` and `DELETE /photos/<id>` through an app's signed-in
 * fetch, or another address of the photo from `path`.
 */
export function createApiPhotoTransport(
	authFetch: (path: string, init?: RequestInit) => Promise<Response>,
	extraHeaders: () => Record<string, string> = () => ({}),
	path: (id: string) => string = (id) => `/photos/${id}`
): PhotoTransport {
	async function check(response: Response) {
		if (response.ok) return response;
		const body = (await response.json().catch(() => null)) as { error?: string } | null;
		throw new Error(body?.error ?? `Photo request failed (${response.status}).`);
	}
	return {
		async upload(id, blob, contentType) {
			await check(
				await authFetch(path(id), {
					method: 'PUT',
					headers: { 'content-type': contentType, ...extraHeaders() },
					body: blob
				})
			);
		},
		async download(id) {
			return (await check(await authFetch(path(id), { headers: extraHeaders() }))).blob();
		},
		async remove(id) {
			await check(await authFetch(path(id), { method: 'DELETE', headers: extraHeaders() }));
		}
	};
}
