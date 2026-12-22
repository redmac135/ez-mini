import { env } from '$env/dynamic/public';
import { createApiError, createAuthClient, type AuthClient } from '@ez/auth';
import { clientVersionHeaders } from '@ez/version';
import { readPlace } from '@ez/places';
import { setCitySearch, type CitySearch } from './connect/places.ts';
import type { ConnectApi, RemoteConnectRecord } from './connect/sync.ts';

const API_FETCH_TIMEOUT_MS = 8000;
const apiUrl = env.PUBLIC_EZ_API_URL?.trim() ?? '';

export const auth: AuthClient | null = apiUrl
	? createAuthClient({ apiUrl, fetch: fetchWithTimeout, headers: clientVersionHeaders('connect') })
	: null;

export const connectApi: ConnectApi | null = auth
	? {
			async listRecords(options = {}) {
				const records: RemoteConnectRecord[] = [];
				let cursor: { created_at: string; id: string } | null = null;
				do {
					const params = new URLSearchParams({ limit: '200' });
					if (options.since) params.set('since', options.since);
					if (cursor) {
						params.set('before_created_at', cursor.created_at);
						params.set('before_id', cursor.id);
					}
					const page = await readJson<{
						records: RemoteConnectRecord[];
						nextCursor: { created_at: string; id: string } | null;
					}>(await auth.authFetch(`/connect/records?${params}`, { signal: options.signal }));
					records.push(...page.records);
					cursor = page.nextCursor;
				} while (cursor);
				return records;
			},
			async upsertRecord(record, options = {}) {
				return readJson(
					await auth.authFetch('/connect/records', {
						method: 'POST',
						body: JSON.stringify(record),
						signal: options.signal
					})
				);
			}
		}
	: null;

/**
 * Searches the API's fuller city list, which has towns the list on this device lacks. It needs no
 * account. Offline, or with no API set up, the city field uses the device's list alone.
 */
export const citySearch: CitySearch | null = apiUrl
	? async (query, signal) => {
			const params = new URLSearchParams({ q: query });
			// A plain GET with no extra headers, so the browser needs no preflight for it.
			const body = await readJson<{ places?: unknown[] }>(
				await fetchWithTimeout(`${apiUrl.replace(/\/$/, '')}/places/cities?${params}`, {
					signal
				})
			);
			return (body.places ?? []).flatMap((value) => readPlace(value) ?? []);
		}
	: null;

setCitySearch(citySearch);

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
