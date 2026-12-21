import { clientVersionHeaders } from '../../version/src/index.ts';
import type { PendingCheckInPayload, RemoteRecord } from './types.ts';

/**
 * A small client for the connect sync API (`/v1/connect/records`). The API signs requests
 * in with a browser device's cookies, so for now it needs that device's id and one of its
 * signed-in session ids. A tracker running on its own would want its own credential; see
 * the README's wiring plan.
 */
export type ConnectApiOptions = {
	/** Such as `https://mini.api.ethanzhao.ca`. */
	baseUrl: string;
	deviceId: string;
	sessionId: string;
	fetch?: typeof fetch;
};

export function createConnectApi(options: ConnectApiOptions) {
	const doFetch = options.fetch ?? fetch;
	const base = options.baseUrl.replace(/\/+$/, '');
	const headers = {
		...clientVersionHeaders('connect'),
		cookie: `ez_mini_device_id=${options.deviceId}`,
		'x-ez-session': options.sessionId
	};

	async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
		const response = await doFetch(`${base}/v1${path}`, {
			...init,
			headers: { ...headers, ...(init.body ? { 'content-type': 'application/json' } : {}) }
		});
		if (!response.ok) {
			const body = (await response.json().catch(() => ({}))) as { error?: string };
			throw new Error(`connect API ${response.status}: ${body.error ?? response.statusText}`);
		}
		return (await response.json()) as T;
	}

	return {
		/** Every record on the account, newest first, page by page. */
		async listRecords(): Promise<RemoteRecord[]> {
			const records: RemoteRecord[] = [];
			let cursor: { created_at: string; id: string } | null = null;
			do {
				const params = new URLSearchParams({ limit: '200' });
				if (cursor) {
					params.set('before_created_at', cursor.created_at);
					params.set('before_id', cursor.id);
				}
				const page: {
					records: RemoteRecord[];
					nextCursor: { created_at: string; id: string } | null;
				} = await request(`/connect/records?${params}`);
				records.push(...page.records);
				cursor = page.nextCursor;
			} while (cursor);
			return records;
		},
		async postRecord(record: PendingCheckInPayload): Promise<RemoteRecord> {
			return request('/connect/records', { method: 'POST', body: JSON.stringify(record) });
		}
	};
}

/**
 * Sends new proposals. `track` leaves out every id already on the account; that matters,
 * because the API keeps whichever write has the newest `updated_at`, so re-sending a
 * proposal you had confirmed or dismissed would turn it back into a pending one. List the
 * records and send in the same run.
 */
export async function pushPending(
	api: ReturnType<typeof createConnectApi>,
	records: PendingCheckInPayload[]
) {
	const sent: string[] = [];
	for (const record of records) {
		await api.postRecord(record);
		sent.push(record.id);
	}
	return sent;
}
