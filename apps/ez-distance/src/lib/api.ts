import { PUBLIC_EZ_API_URL } from '$env/static/public';
import { createApiError, createAuthClient, type AuthClient } from '@ez/auth';
import { clientVersionHeaders } from '@ez/version';
import type { DistanceApi, RemotePage } from './distance/sync.ts';

const API_FETCH_TIMEOUT_MS = 8000;
const apiUrl = PUBLIC_EZ_API_URL.trim();

export const auth: AuthClient | null = apiUrl
	? createAuthClient({ apiUrl, fetch: fetchWithTimeout, headers: clientVersionHeaders('distance') })
	: null;

export const distanceApi: DistanceApi | null = auth
	? {
			async listPages(options = {}) {
				const pages: RemotePage[] = [];
				let cursor: { created_at: string; id: string } | null = null;
				do {
					const params = new URLSearchParams({ limit: '200' });
					if (options.since) params.set('since', options.since);
					if (cursor) {
						params.set('before_created_at', cursor.created_at);
						params.set('before_id', cursor.id);
					}
					const page = await readJson<{
						pages: RemotePage[];
						nextCursor: { created_at: string; id: string } | null;
					}>(await auth.authFetch(`/distance/pages?${params}`, { signal: options.signal }));
					pages.push(...page.pages);
					cursor = page.nextCursor;
				} while (cursor);
				return pages;
			},
			async upsertPage(page, options = {}) {
				return readJson(
					await auth.authFetch('/distance/pages', {
						method: 'POST',
						body: JSON.stringify(page),
						signal: options.signal
					})
				);
			}
		}
	: null;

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
