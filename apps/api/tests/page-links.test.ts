import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import { handleRequest, type Env } from '../src/index.ts';
import { sessionKey } from '../src/auth/session-store.ts';

class MemoryKv {
	private values = new Map<string, string>();
	async get(key: string, type?: 'json') {
		const value = this.values.get(key) ?? null;
		return type === 'json' && value ? JSON.parse(value) : value;
	}
	async put(key: string, value: string) {
		this.values.set(key, value);
	}
	async delete(key: string) {
		this.values.delete(key);
	}
}

const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable',
	CRDT_WORKER_KEY: 'worker-secret',
	CORS_ORIGINS: 'https://blank.ethanzhao.ca'
} as unknown as Env;
const API = 'https://mini.api.ethanzhao.ca/v1';
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const LINK = 'a'.repeat(64);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

function request(
	path: string,
	options: {
		method?: string;
		body?: unknown;
		token?: string;
		author?: string;
		session?: boolean;
	} = {}
) {
	return handleRequest(
		new Request(`${API}${path}`, {
			method: options.method ?? 'GET',
			headers: {
				...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
				...(options.token ? { 'x-ez-page-link': options.token } : {}),
				...(options.author ? { 'x-ez-author-label': options.author } : {}),
				...(options.session
					? { cookie: 'ez_mini_device_id=link-device; ez_mini_active_session_id=link-session' }
					: {}),
				...(options.method === 'POST' ? { origin: 'https://blank.ethanzhao.ca' } : {})
			},
			body: options.body === undefined ? undefined : JSON.stringify(options.body)
		}),
		env
	);
}

type RpcCall = { rpc: string; authorization: string | null; body: Record<string, unknown> };
function mockSupabase(handler: (call: RpcCall) => unknown) {
	const calls: RpcCall[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const call = {
			rpc: new URL(request.url).pathname.replace('/rest/v1/rpc/', ''),
			authorization: request.headers.get('authorization'),
			body: (await request.json()) as Record<string, unknown>
		};
		calls.push(call);
		const result = handler(call);
		return result instanceof Response ? result : Response.json(result);
	}) as typeof fetch;
	return calls;
}

function documentRecord(role: 'view' | 'edit' = 'edit') {
	const doc = new Y.Doc();
	doc.clientID = 0;
	doc.getText('content').insert(0, 'hello');
	return {
		page_id: PAGE_ID,
		owner_id: 'owner',
		role,
		enabled: true,
		revision: 1,
		title: 'hello',
		content: 'hello',
		head_seq: '0',
		compacted_seq: '0',
		snapshot: b64(Y.encodeStateAsUpdate(doc)),
		updates: []
	};
}

function editUpdate() {
	const doc = new Y.Doc();
	doc.clientID = 55;
	const vector = Y.encodeStateVector(doc);
	doc.getText('content').insert(0, 'X');
	return b64(Y.encodeStateAsUpdate(doc, vector));
}

test('owner link management requires an active session and uses the caller account token', async () => {
	globalThis.fetch = (async () => {
		throw new Error('unexpected Supabase request');
	}) as typeof fetch;
	const anonymous = await request(`/pages/${PAGE_ID}/links`);
	assert.equal(anonymous.status, 401);

	await env.SESSIONS.put(
		sessionKey('link-device', 'link-session'),
		JSON.stringify({
			sessionId: 'link-session',
			deviceId: 'link-device',
			userId: 'owner',
			email: 'owner@example.com',
			supabaseAccessToken: 'owner-access',
			supabaseRefreshToken: 'owner-refresh',
			expiresAt: Math.floor(Date.now() / 1000) + 3600,
			createdAt: Date.now(),
			lastUsedAt: Date.now()
		})
	);
	const calls = mockSupabase(({ rpc }) =>
		rpc === 'create_page_link'
			? { role: 'edit', token: LINK, username_slug: 'bob-marley', page_slug: 'trip-plans' }
			: {}
	);
	const response = await request(`/pages/${PAGE_ID}/links`, {
		method: 'POST',
		body: { role: 'edit' },
		session: true
	});
	assert.equal(response.status, 200);
	assert.equal(calls[0]?.rpc, 'create_page_link');
	assert.equal(calls[0]?.authorization, 'Bearer owner-access');
	assert.deepEqual(calls[0]?.body, { p_page_id: PAGE_ID, p_role: 'edit' });
});

test('anonymous capability resolution uses the anonymous RPC and does not require a session', async () => {
	const calls = mockSupabase(({ rpc }) =>
		rpc === 'resolve_page_link'
			? { page_id: PAGE_ID, owner_id: 'owner', role: 'edit', crdt_enabled: true }
			: {}
	);
	const response = await request('/links/resolve', { method: 'GET', token: LINK });
	assert.equal(response.status, 200);
	assert.equal(calls[0]?.rpc, 'resolve_page_link');
	assert.equal(calls[0]?.authorization, 'Bearer publishable');
	assert.deepEqual(calls[0]?.body, { p_token: LINK });
});

test('malformed and missing capability tokens fail before Supabase is contacted', async () => {
	globalThis.fetch = (async () => {
		throw new Error('unexpected Supabase request');
	}) as typeof fetch;
	for (const token of [undefined, 'short', 'g'.repeat(64)]) {
		const response = await request('/links/resolve', token ? { token } : {});
		assert.equal(response.status, 404);
	}
});

test('view capability reads only its linked page and cannot append changes', async () => {
	const calls = mockSupabase(() => documentRecord('view'));
	const response = await request(`/links/${PAGE_ID}/doc`, {
		method: 'POST',
		token: LINK,
		author: 'Mango',
		body: { update: 'AAAA', client_id: 1 }
	});
	assert.equal(response.status, 403);
	assert.deepEqual(
		calls.map(({ rpc }) => rpc),
		['get_page_link_doc']
	);
	assert.equal(calls[0]?.authorization, 'Bearer publishable');
	assert.equal(calls[0]?.body.p_page_id, PAGE_ID);
	assert.equal(calls[0]?.body.p_token, LINK);
});

test('edit capability is validated, appended and projected with the anonymous fruit label', async () => {
	const update = editUpdate();
	const calls = mockSupabase(({ rpc }) => {
		if (rpc === 'get_page_link_doc') return documentRecord('edit');
		if (rpc === 'append_page_link_update') return { seq: '1', revision: 2 };
		return { retry: false, head_seq: '1', revision: 3 };
	});
	const response = await request(`/links/${PAGE_ID}/doc`, {
		method: 'POST',
		token: LINK,
		author: 'Mango',
		body: { update, client_id: 55 }
	});
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { seq: '1', revision: 3 });
	assert.deepEqual(
		calls.map(({ rpc }) => rpc),
		['get_page_link_doc', 'append_page_link_update', 'project_page_link_doc']
	);
	assert.equal(calls[1]?.authorization, 'Bearer publishable');
	assert.equal(calls[1]?.body.p_author_label, 'Mango');
	assert.equal(calls[1]?.body.p_worker_key, 'worker-secret');
	assert.equal(calls[1]?.body.p_token, LINK);
	assert.equal(calls[2]?.body.p_worker_key, 'worker-secret');
	assert.equal(calls[2]?.body.p_token, LINK);
});

test('link capability headers are allowed through CORS preflight', async () => {
	const response = await handleRequest(
		new Request(`${API}/links/resolve`, {
			method: 'OPTIONS',
			headers: {
				origin: 'https://blank.ethanzhao.ca',
				'access-control-request-headers': 'x-ez-page-link,x-ez-author-label'
			}
		}),
		env
	);
	assert.equal(response.status, 204);
	const allowed = response.headers.get('access-control-allow-headers')?.toLowerCase() ?? '';
	assert.match(allowed, /x-ez-page-link/);
	assert.match(allowed, /x-ez-author-label/);
});
