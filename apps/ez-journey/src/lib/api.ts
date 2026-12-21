import { env } from '$env/dynamic/public';
import { createApiError, createAuthClient, type AuthClient } from '@ez/auth';
import {
	createApiPhotoTransport,
	createPhotoLibrary,
	PHOTO_SCHEME,
	photoMarkdown
} from '@ez/media';
import { clientVersionHeaders } from '@ez/version';
import type { JourneyApi, RemoteJourneyEntry } from '$lib/journey/sync';
import type {
	LifeLogSnapshot,
	RemoteCompletion,
	RemoteConnectRecord,
	RemoteHabit
} from '$lib/journey/life-log';

const API_FETCH_TIMEOUT_MS = 8000;
const apiUrl = env.PUBLIC_EZ_API_URL?.trim() ?? '';

export const auth: AuthClient | null = apiUrl
	? createAuthClient({ apiUrl, fetch: fetchWithTimeout, headers: clientVersionHeaders('journey') })
	: null;

export const journeyApi: JourneyApi | null = auth
	? {
			async listEntries(options = {}) {
				const entries: RemoteJourneyEntry[] = [];
				let cursor: { created_at: string; id: string } | null = null;
				do {
					const params = new URLSearchParams({ limit: '100' });
					if (options.since) params.set('since', options.since);
					if (cursor) {
						params.set('before_created_at', cursor.created_at);
						params.set('before_id', cursor.id);
					}
					const page = await readJson<{
						entries: RemoteJourneyEntry[];
						nextCursor: { created_at: string; id: string } | null;
					}>(await auth.authFetch(`/journey/entries?${params}`, { signal: options.signal }));
					entries.push(...page.entries);
					cursor = page.nextCursor;
				} while (cursor);
				return entries;
			},
			async upsertEntry(entry, options = {}) {
				return readJson(
					await auth.authFetch('/journey/entries', {
						method: 'POST',
						body: JSON.stringify(entry),
						signal: options.signal
					})
				);
			}
		}
	: null;

let photoUploadsAllowed = false;

/** Photos upload only for a signed-in account; signed out, they wait on this device. */
export function setPhotoUploadsAllowed(allowed: boolean) {
	photoUploadsAllowed = allowed;
	if (allowed) void photoLibrary.uploadPending().catch(() => {});
}

export const photoLibrary = createPhotoLibrary({
	dbName: 'ez-journey-photos',
	transport: () =>
		auth && photoUploadsAllowed && typeof navigator !== 'undefined' && navigator.onLine
			? createApiPhotoTransport(auth.authFetch)
			: null
});

/** What repeat and connect recorded, for the timeline's rows. Read-only. */
export async function fetchLifeLog(signal?: AbortSignal): Promise<LifeLogSnapshot | null> {
	if (!auth) return null;
	const [habits, completions, records] = await Promise.all([
		readJson<RemoteHabit[]>(await auth.authFetch('/repeat/habits', { signal })),
		readJson<RemoteCompletion[]>(await auth.authFetch('/repeat/completions', { signal })),
		listConnectRecords(signal)
	]);
	return { habits, completions, records, fetchedAt: new Date().toISOString() };
}

async function listConnectRecords(signal?: AbortSignal) {
	if (!auth) return [];
	const records: RemoteConnectRecord[] = [];
	let cursor: { created_at: string; id: string } | null = null;
	do {
		const params = new URLSearchParams({ limit: '200' });
		if (cursor) {
			params.set('before_created_at', cursor.created_at);
			params.set('before_id', cursor.id);
		}
		const page = await readJson<{
			records: RemoteConnectRecord[];
			nextCursor: { created_at: string; id: string } | null;
		}>(await auth.authFetch(`/connect/records?${params}`, { signal }));
		records.push(...page.records);
		cursor = page.nextCursor;
	} while (cursor);
	return records;
}

async function readJson<T>(response: Response): Promise<T> {
	const body = (await response.json().catch(() => null)) as unknown;
	if (!response.ok) throw createApiError(response.status, body);
	return body as T;
}

async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit = {}) {
	const timeoutSignal = AbortSignal.timeout(API_FETCH_TIMEOUT_MS);
	const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
	return fetch(input, { ...init, signal });
}

export type { RemoteJourneyEntry };

/** Gives the editor a URL for `photo:<id>`; other image sources are not loaded. */
export function resolveJourneyImage(src: string) {
	return src.startsWith(PHOTO_SCHEME) ? photoLibrary.url(src.slice(PHOTO_SCHEME.length)) : null;
}

/** Stores picked photos and returns their Markdown lines, in order. */
export async function addJourneyPhotos(files: File[]) {
	const lines: string[] = [];
	for (const file of files) lines.push(photoMarkdown((await photoLibrary.add(file)).id));
	return lines;
}
