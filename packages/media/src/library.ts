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
}

export type AddedPhoto = { id: string; takenAt: string | null; width: number; height: number };

export interface PhotoLibrary {
	/** Shrinks and keeps a photo on this device, then tries to upload it. */
	add(file: Blob): Promise<AddedPhoto>;
	/** An object URL for a photo id, from this device or downloaded once; null when unavailable. */
	url(id: string): Promise<string | null>;
	/** Uploads every photo still waiting; returns how many went up. */
	uploadPending(): Promise<number>;
}

const STORE = 'photos';

export function createPhotoLibrary(options: {
	dbName?: string;
	transport: () => PhotoTransport | null;
}): PhotoLibrary {
	const dbName = options.dbName ?? 'ez-photos';
	const urls = new Map<string, Promise<string | null>>();
	let database: Promise<IDBDatabase> | null = null;
	let uploading: Promise<number> | null = null;

	function open() {
		database ??= new Promise((resolve, reject) => {
			const request = indexedDB.open(dbName, 1);
			request.onupgradeneeded = () => {
				if (!request.result.objectStoreNames.contains(STORE)) {
					request.result.createObjectStore(STORE, { keyPath: 'id' });
				}
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		return database;
	}

	async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>) {
		const db = await open();
		return new Promise<T>((resolve, reject) => {
			const request = work(db.transaction(STORE, mode).objectStore(STORE));
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	}

	const read = (id: string) => run<StoredPhoto | undefined>('readonly', (store) => store.get(id));
	const write = (photo: StoredPhoto) => run('readwrite', (store) => store.put(photo));

	async function uploadPending() {
		uploading ??= (async () => {
			const transport = options.transport();
			if (!transport) return 0;
			const all = await run<StoredPhoto[]>('readonly', (store) => store.getAll());
			let sent = 0;
			for (const photo of all.filter((item) => !item.uploadedAt)) {
				await transport.upload(photo.id, photo.blob, photo.contentType);
				await write({ ...photo, uploadedAt: new Date().toISOString() });
				sent += 1;
			}
			return sent;
		})().finally(() => (uploading = null));
		return uploading;
	}

	return {
		async add(file) {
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
			void uploadPending().catch(() => {});
			return { id: photo.id, takenAt, width: photo.width, height: photo.height };
		},
		url(id) {
			let cached = urls.get(id);
			if (!cached) {
				cached = (async () => {
					const local = await read(id).catch(() => undefined);
					if (local) return URL.createObjectURL(local.blob);
					const transport = options.transport();
					if (!transport) return null;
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
		uploadPending
	};
}

/** The API side of a library: `PUT` and `GET /photos/<id>` through an app's signed-in fetch. */
export function createApiPhotoTransport(
	authFetch: (path: string, init?: RequestInit) => Promise<Response>,
	extraHeaders: () => Record<string, string> = () => ({})
): PhotoTransport {
	async function check(response: Response) {
		if (response.ok) return response;
		const body = (await response.json().catch(() => null)) as { error?: string } | null;
		throw new Error(body?.error ?? `Photo request failed (${response.status}).`);
	}
	return {
		async upload(id, blob, contentType) {
			await check(
				await authFetch(`/photos/${id}`, {
					method: 'PUT',
					headers: { 'content-type': contentType, ...extraHeaders() },
					body: blob
				})
			);
		},
		async download(id) {
			return (await check(await authFetch(`/photos/${id}`, { headers: extraHeaders() }))).blob();
		}
	};
}
