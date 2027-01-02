import { PUBLIC_EZ_API_URL } from '$env/static/public';
import { createApiError, createAuthClient, type AuthClient } from '@ez/auth';
import { createApiPhotoTransport } from '@ez/media';
import { createNativeFetch, NATIVE, phoneLocation } from '@ez/native';
import { photoLibrary, setPhotoTransport } from '$lib/journey/photos';
import { createCitySearch, readPlace } from '@ez/places';
import {
	setCityLookup,
	CITIES_SHOWN,
	setCitySearch,
	setGeolocation,
	setPlaceSearch,
	type NearbyPlace,
	type PlaceSuggestion,
	type Position
} from '$lib/journey/places';
import { clientVersionHeaders } from '@ez/version';
import type { JourneyApi, RemoteJourneyEntry } from '$lib/journey/sync';
import type {
	LifeLogSnapshot,
	RemoteCompletion,
	RemoteConnectRecord,
	RemoteHabit
} from '$lib/journey/life-log';

const API_FETCH_TIMEOUT_MS = 8000;
const apiUrl = PUBLIC_EZ_API_URL.trim();
/** The installed app sends its requests itself, and asks the phone where it is. */
const send = NATIVE ? createNativeFetch(apiUrl.replace(/\/+$/, '')) : fetch;
if (NATIVE) setGeolocation(phoneLocation);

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

/**
 * Photos upload only for a signed-in account; signed out, they wait on this device. Place search
 * also needs an account, since it spends the app's Google quota.
 */
export function setPhotoUploadsAllowed(allowed: boolean) {
	photoUploadsAllowed = allowed;
	if (allowed) void photoLibrary.uploadPending().catch(() => {});
	setPlaceSearch(allowed && auth ? apiPlaceSearch(auth) : null);
}

function positionParams(position: Position | null): Record<string, string> {
	return position ? { lat: position.lat.toFixed(5), lng: position.lng.toFixed(5) } : {};
}

function apiPlaceSearch(client: AuthClient) {
	return {
		async autocomplete(query: string, position: Position | null) {
			const params = new URLSearchParams({ q: query, ...positionParams(position) });
			const body = await readJson<{ suggestions: PlaceSuggestion[] }>(
				await client.authFetch(`/places/autocomplete?${params}`)
			);
			return body.suggestions;
		},
		async nearby(position: Position) {
			const params = new URLSearchParams(positionParams(position));
			const body = await readJson<{ places: NearbyPlace[] }>(
				await client.authFetch(`/places/nearby?${params}`)
			);
			return body.places;
		}
	};
}

const CITY_LOOKUP_TIMEOUT_MS = 3000;

// The city at a position, from the API's fuller list. It needs no account, so it works signed
// out. The position goes rounded to about a kilometre, which is plenty to name a city.
setCityLookup(
	apiUrl
		? async (position) => {
				const params = new URLSearchParams({
					lat: position.lat.toFixed(2),
					lon: position.lng.toFixed(2)
				});
				const body = await readJson<{ place?: unknown }>(
					await send(`${apiUrl.replace(/\/$/, '')}/places/cities/nearest?${params}`, {
						signal: AbortSignal.timeout(CITY_LOOKUP_TIMEOUT_MS)
					})
				);
				return readPlace(body.place);
			}
		: null
);

setCitySearch(
	apiUrl
		? createCitySearch(
				apiUrl,
				async (url, signal) => readJson<unknown>(await fetchWithTimeout(url, { signal })),
				CITIES_SHOWN
			)
		: null
);

setPhotoTransport(() =>
	auth && photoUploadsAllowed && typeof navigator !== 'undefined' && navigator.onLine
		? createApiPhotoTransport(auth.authFetch)
		: null
);

export { addJourneyPhotos, photoLibrary, resolveJourneyImage } from '$lib/journey/photos';

/** What repeat and connect recorded, for the timeline's rows. Read-only. */
export async function fetchLifeLog(signal?: AbortSignal): Promise<LifeLogSnapshot | null> {
	if (!auth) return null;
	// Without an await in between, so the reads run side by side.
	const [habits, completions, records] = await Promise.all([
		auth.authFetch('/repeat/habits', { signal }).then(readJson<RemoteHabit[]>),
		auth.authFetch('/repeat/completions', { signal }).then(readJson<RemoteCompletion[]>),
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
	return send(input, { ...init, signal });
}

export type { RemoteJourneyEntry };
