import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import { handleRequest, type Env } from '../src/index.ts';
import { legacySessionKey } from '../src/auth/device-sessions.ts';
import { deviceSessionsNamespace } from './device-sessions-fake.ts';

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
	async list({ prefix }: { prefix: string }) {
		return {
			keys: [...this.values.keys()]
				.filter((key) => key.startsWith(prefix))
				.map((name) => ({ name }))
		};
	}
}

const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable',
	CRDT_WORKER_KEY: 'worker-secret',
	CORS_ORIGINS: 'https://blank.ethanzhao.ca'
} as unknown as Env;
env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
const API = 'https://mini.api.ethanzhao.ca/v1';
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

function request(
	path: string,
	options: {
		method?: string;
		body?: unknown;
		author?: string;
		session?: boolean;
	} = {}
) {
	return handleRequest(
		new Request(`${API}${path}`, {
			method: options.method ?? 'GET',
			headers: {
				...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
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
		legacySessionKey('link-device', 'link-session'),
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
	const calls = mockSupabase(() => ({
		role: 'edit',
		username_slug: 'bob-marley',
		page_slug: 'trip-plans'
	}));
	const response = await request(`/pages/${PAGE_ID}/links`, {
		method: 'POST',
		body: { role: 'edit' },
		session: true
	});
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		role: 'edit',
		username_slug: 'bob-marley',
		page_slug: 'trip-plans'
	});
	assert.equal(calls[0]?.rpc, 'create_page_link');
	assert.equal(calls[0]?.authorization, 'Bearer owner-access');
	assert.deepEqual(calls[0]?.body, { p_page_id: PAGE_ID, p_role: 'edit' });
});

test('tokenless vanity resolution uses the requested role and anonymous Supabase access', async () => {
	const calls = mockSupabase(() => ({
		page_id: PAGE_ID,
		role: 'edit',
		crdt_enabled: true,
		username_slug: 'bob-marley',
		page_slug: 'trip-plans'
	}));
	const response = await request('/links/resolve?username=bob-marley&page=trip-plans&role=edit');
	assert.equal(response.status, 200);
	const resolved = await response.json();
	assert.deepEqual(resolved, {
		page_id: PAGE_ID,
		role: 'edit',
		crdt_enabled: true,
		username_slug: 'bob-marley',
		page_slug: 'trip-plans'
	});
	assert.equal('owner_id' in (resolved as object), false);
	assert.equal(calls[0]?.rpc, 'resolve_page_link');
	assert.equal(calls[0]?.authorization, 'Bearer publishable');
	assert.deepEqual(calls[0]?.body, {
		p_username_slug: 'bob-marley',
		p_page_slug: 'trip-plans',
		p_role: 'edit'
	});
});

test('malformed or incomplete vanity URLs fail before Supabase is contacted', async () => {
	globalThis.fetch = (async () => {
		throw new Error('unexpected Supabase request');
	}) as typeof fetch;
	for (const path of [
		'/links/resolve',
		'/links/resolve?username=ab&page=trip-plans',
		'/links/resolve?username=bob-marley&page=trip-plans&role=owner',
		'/links/resolve?username=bob%2Fmarley&page=trip-plans'
	]) {
		const response = await request(path);
		assert.equal(response.status, 404);
	}
});

test('view URL reads its page but cannot append changes', async () => {
	const calls = mockSupabase(() => documentRecord('view'));
	const read = await request(`/links/${PAGE_ID}/doc?role=view&username=bob-marley&page=trip-plans`);
	assert.equal(read.status, 200);
	assert.deepEqual(
		calls.map(({ rpc }) => rpc),
		['get_page_link_doc']
	);
	assert.equal(calls[0]?.authorization, 'Bearer publishable');
	assert.equal(calls[0]?.body.p_page_id, PAGE_ID);
	assert.equal(calls[0]?.body.p_role, 'view');
	assert.equal(calls[0]?.body.p_username_slug, 'bob-marley');
	assert.equal(calls[0]?.body.p_page_slug, 'trip-plans');
	const write = await request(
		`/links/${PAGE_ID}/doc?role=view&username=bob-marley&page=trip-plans`,
		{
			method: 'POST',
			author: 'Mango',
			body: { update: 'AAAA', client_id: 1 }
		}
	);
	assert.equal(write.status, 403);
	assert.equal(calls.length, 1);
});

test('edit URL is validated, appended and projected with the anonymous fruit label', async () => {
	const update = editUpdate();
	const calls = mockSupabase(({ rpc }) => {
		if (rpc === 'get_page_link_doc') return documentRecord('edit');
		if (rpc === 'append_page_link_update') return { seq: '1', revision: 2 };
		return { retry: false, head_seq: '1', revision: 3 };
	});
	// Live-room members do not poll, so an accepted link edit must reach the page room.
	const roomCommands: Array<{ room: string; body: unknown }> = [];
	env.PAGE_LIVE = {
		idFromName: (name: string) => ({ name }),
		get: ({ name }: { name: string }) => ({
			fetch: async (_url: string, init: RequestInit = {}) => {
				roomCommands.push({ room: name, body: JSON.parse(String(init.body)) });
				return new Response(null, { status: 204 });
			}
		})
	} as unknown as DurableObjectNamespace;
	let response: Response;
	try {
		response = await request(
			`/links/${PAGE_ID}/doc?role=edit&username=bob-marley&page=trip-plans`,
			{
				method: 'POST',
				author: 'Mango',
				body: { update, client_id: 55 }
			}
		);
	} finally {
		delete env.PAGE_LIVE;
	}
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { seq: '1', revision: 3 });
	assert.deepEqual(roomCommands, [{ room: PAGE_ID, body: { type: 'update', seq: '1', update } }]);
	assert.deepEqual(
		calls.map(({ rpc }) => rpc),
		['get_page_link_doc', 'append_page_link_update', 'project_page_link_doc']
	);
	assert.equal(calls[1]?.authorization, 'Bearer publishable');
	assert.equal(calls[1]?.body.p_author_label, 'Mango');
	assert.equal(calls[1]?.body.p_worker_key, 'worker-secret');
	assert.equal(calls[1]?.body.p_role, 'edit');
	assert.equal('p_token' in (calls[1]?.body ?? {}), false);
	assert.equal(calls[2]?.body.p_worker_key, 'worker-secret');
	for (const call of calls) {
		assert.equal(call.body.p_username_slug, 'bob-marley');
		assert.equal(call.body.p_page_slug, 'trip-plans');
	}
});

test('document access without the resolved public path is rejected before any database call', async () => {
	const calls = mockSupabase(() => documentRecord('view'));
	for (const query of [
		'role=view',
		'role=view&username=bob-marley',
		'role=view&page=trip-plans',
		'role=view&username=bob%2Fmarley&page=trip-plans'
	]) {
		const response = await request(`/links/${PAGE_ID}/doc?${query}`);
		assert.equal(response.status, 404);
	}
	assert.equal(calls.length, 0);
});

test('CORS permits the anonymous author label but no longer accepts a capability header', async () => {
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
	assert.doesNotMatch(allowed, /x-ez-page-link/);
	assert.match(allowed, /x-ez-author-label/);
});
