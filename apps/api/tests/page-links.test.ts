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
		linkKey?: string;
		session?: boolean;
	} = {}
) {
	return handleRequest(
		new Request(`${API}${path}`, {
			method: options.method ?? 'GET',
			headers: {
				...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
				...(options.author ? { 'x-ez-author-label': options.author } : {}),
				...(options.linkKey ? { 'x-ez-link-key': options.linkKey } : {}),
				...(options.session
					? { cookie: 'ez_mini_device_id=link-device; ez_mini_active_session_id=link-session' }
					: {}),
				...(options.method && options.method !== 'GET'
					? { origin: 'https://blank.ethanzhao.ca' }
					: {})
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
		const result = call.rpc === 'claim_page_doc_client_ids' ? { conflicts: [] } : handler(call);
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

const KEY = 'k7Zq3m9XcV2bN8wR5tY1uA4sD6fG0hJ_lPoIeWxQ'; // 40 base64url characters
const sha256Hex = async (value: string) =>
	[...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('');

async function signInOwner() {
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
}

test('owner link management requires an active session', async () => {
	globalThis.fetch = (async () => {
		throw new Error('unexpected Supabase request');
	}) as typeof fetch;
	assert.equal((await request(`/pages/${PAGE_ID}/links`)).status, 401);
	assert.equal(
		(await request(`/pages/${PAGE_ID}/links/public`, { method: 'PUT', body: { level: 'view' } }))
			.status,
		401
	);
});

test('creating an unlisted link makes a 128-bit-plus key and hands it to the owner-only function', async () => {
	await signInOwner();
	const calls = mockSupabase(() => ({
		id: 'b5e2d6f0-3c2a-4a43-9d8e-0c3f2a1b7e11',
		role: 'edit',
		label: 'Team',
		key: 'echoed-by-database',
		created_at: '2026-12-15T00:00:00Z'
	}));
	const response = await request(`/pages/${PAGE_ID}/links`, {
		method: 'POST',
		body: { role: 'edit', label: 'Team' },
		session: true
	});
	assert.equal(response.status, 200);
	const created = (await response.json()) as { role: string };
	assert.equal(created.role, 'edit');
	assert.equal(calls[0]?.rpc, 'create_page_link_key');
	assert.equal(calls[0]?.authorization, 'Bearer owner-access');
	assert.deepEqual(calls[0]?.body, {
		p_page_id: PAGE_ID,
		p_role: 'edit',
		p_label: 'Team',
		p_key: calls[0]?.body.p_key
	});
	assert.match(String(calls[0]?.body.p_key), /^[A-Za-z0-9_-]{32}$/); // 24 bytes = 192 bits

	const second = await request(`/pages/${PAGE_ID}/links`, {
		method: 'POST',
		body: { role: 'view' },
		session: true
	});
	assert.equal(second.status, 200);
	assert.notEqual(calls[1]?.body.p_key, calls[0]?.body.p_key);

	for (const body of [
		{ role: 'owner' },
		{ role: 'view', label: 'x'.repeat(49) },
		{ role: 'view', label: 4 }
	]) {
		const bad = await request(`/pages/${PAGE_ID}/links`, { method: 'POST', body, session: true });
		assert.equal(bad.status, 400);
	}
});

test('changing an unlisted link between view and edit goes to the owner-only function', async () => {
	await signInOwner();
	const calls = mockSupabase(() => ({ changed: true, role: 'view' }));
	const keyId = 'b5e2d6f0-3c2a-4a43-9d8e-0c3f2a1b7e11';
	const changed = await request(`/pages/${PAGE_ID}/links/${keyId}`, {
		method: 'PATCH',
		body: { role: 'view' },
		session: true
	});
	assert.equal(changed.status, 200);
	assert.equal(calls[0]?.rpc, 'set_page_link_key_role');
	assert.deepEqual(calls[0]?.body, { p_page_id: PAGE_ID, p_key_id: keyId, p_role: 'view' });
	const invalid = await request(`/pages/${PAGE_ID}/links/${keyId}`, {
		method: 'PATCH',
		body: { role: 'owner' },
		session: true
	});
	assert.equal(invalid.status, 400);
});

test('an unlisted link opens with its key alone, naming neither account nor page', async () => {
	const calls = mockSupabase(() => documentRecord('view'));
	const resolved = await request('/links/resolve', { linkKey: KEY });
	assert.equal(resolved.status, 200);
	const doc = await request(`/links/${PAGE_ID}/doc`, { linkKey: KEY });
	assert.equal(doc.status, 200);
	const hash = await sha256Hex(KEY);
	for (const call of calls) {
		assert.equal(call.body.p_username_slug, null);
		assert.equal(call.body.p_page_slug, null);
		assert.equal(call.body.p_key_hash, hash);
	}
});

test('a half-named vanity route is refused even with a key', async () => {
	const calls = mockSupabase(() => documentRecord('view'));
	assert.equal((await request('/links/resolve?username=bob-marley', { linkKey: KEY })).status, 404);
	assert.equal(
		(await request(`/links/${PAGE_ID}/doc?page=trip-plans`, { linkKey: KEY })).status,
		404
	);
	assert.equal(calls.length, 0);
});

test('public level and revoke go to the owner-only functions', async () => {
	await signInOwner();
	const calls = mockSupabase(() => ({ public: 'view', removed: true }));
	const set = await request(`/pages/${PAGE_ID}/links/public`, {
		method: 'PUT',
		body: { level: 'edit' },
		session: true
	});
	assert.equal(set.status, 200);
	assert.equal(calls[0]?.rpc, 'set_page_public_level');
	assert.deepEqual(calls[0]?.body, { p_page_id: PAGE_ID, p_level: 'edit' });
	const invalid = await request(`/pages/${PAGE_ID}/links/public`, {
		method: 'PUT',
		body: { level: 'everyone' },
		session: true
	});
	assert.equal(invalid.status, 400);
	const keyId = 'b5e2d6f0-3c2a-4a43-9d8e-0c3f2a1b7e11';
	const revoked = await request(`/pages/${PAGE_ID}/links/${keyId}`, {
		method: 'DELETE',
		session: true
	});
	assert.equal(revoked.status, 200);
	assert.equal(calls[1]?.rpc, 'revoke_page_link_key');
	assert.deepEqual(calls[1]?.body, { p_page_id: PAGE_ID, p_key_id: keyId });
	assert.equal(calls[1]?.authorization, 'Bearer owner-access');
});

test('resolution sends the hash of the header key, ignores a role in the URL, and uses anonymous access', async () => {
	const calls = mockSupabase(() => ({
		page_id: PAGE_ID,
		role: 'view',
		crdt_enabled: true,
		username_slug: 'bob-marley',
		page_slug: 'trip-plans'
	}));
	const response = await request('/links/resolve?username=bob-marley&page=trip-plans&role=edit', {
		linkKey: KEY
	});
	assert.equal(response.status, 200);
	const resolved = (await response.json()) as Record<string, unknown>;
	assert.equal(resolved.role, 'view');
	assert.equal('owner_id' in resolved, false);
	assert.equal(calls[0]?.rpc, 'resolve_page_link');
	assert.equal(calls[0]?.authorization, 'Bearer publishable');
	assert.deepEqual(calls[0]?.body, {
		p_username_slug: 'bob-marley',
		p_page_slug: 'trip-plans',
		p_key_hash: await sha256Hex(KEY)
	});
	assert.equal(JSON.stringify(calls[0]?.body).includes(KEY), false);

	await request('/links/resolve?username=bob-marley&page=trip-plans');
	assert.equal(calls[1]?.body.p_key_hash, null);
	await request('/links/resolve?username=bob-marley&page=trip-plans', { linkKey: 'short' });
	assert.equal(calls[2]?.body.p_key_hash, null, 'a malformed key counts as no key');
});

test('a query-string key is never read', async () => {
	const calls = mockSupabase(() => ({ page_id: PAGE_ID, role: 'view' }));
	await request(`/links/resolve?username=bob-marley&page=trip-plans&key=${KEY}&k=${KEY}`);
	assert.equal(calls[0]?.body.p_key_hash, null);
});

test('malformed or incomplete vanity URLs fail before Supabase is contacted', async () => {
	globalThis.fetch = (async () => {
		throw new Error('unexpected Supabase request');
	}) as typeof fetch;
	for (const path of [
		'/links/resolve',
		'/links/resolve?username=ab&page=trip-plans',
		'/links/resolve?username=bob%2Fmarley&page=trip-plans'
	]) {
		const response = await request(path);
		assert.equal(response.status, 404);
	}
});

test('a view grant reads its page but cannot append changes, whatever the URL asks for', async () => {
	const calls = mockSupabase(() => documentRecord('view'));
	const read = await request(`/links/${PAGE_ID}/doc?username=bob-marley&page=trip-plans`, {
		linkKey: KEY
	});
	assert.equal(read.status, 200);
	assert.equal(((await read.json()) as { role: string }).role, 'view');
	assert.deepEqual(
		calls.map(({ rpc }) => rpc),
		['get_page_link_doc']
	);
	assert.equal(calls[0]?.authorization, 'Bearer publishable');
	assert.equal(calls[0]?.body.p_page_id, PAGE_ID);
	assert.equal(calls[0]?.body.p_key_hash, await sha256Hex(KEY));
	assert.equal('p_role' in (calls[0]?.body ?? {}), false);
	const write = await request(
		`/links/${PAGE_ID}/doc?role=edit&username=bob-marley&page=trip-plans`,
		{
			method: 'POST',
			author: 'Mango',
			linkKey: KEY,
			body: { update: 'AAAA', client_id: 1 }
		}
	);
	assert.equal(write.status, 403);
	assert.equal(calls.length, 2);
});

test('an edit grant is validated, appended and projected with the key hash and fruit label', async () => {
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
		response = await request(`/links/${PAGE_ID}/doc?username=bob-marley&page=trip-plans`, {
			method: 'POST',
			author: 'Mango',
			linkKey: KEY,
			body: { update, client_id: 55 }
		});
	} finally {
		delete env.PAGE_LIVE;
	}
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { seq: '1', revision: 3 });
	assert.deepEqual(roomCommands, [{ room: PAGE_ID, body: { type: 'update', seq: '1', update } }]);
	assert.deepEqual(
		calls.map(({ rpc }) => rpc),
		[
			'get_page_link_doc',
			'claim_page_doc_client_ids',
			'append_page_link_update',
			'project_page_link_doc'
		]
	);
	assert.equal(calls[2]?.authorization, 'Bearer publishable');
	assert.equal(calls[2]?.body.p_author_label, 'Anonymous Mango');
	assert.equal(calls[2]?.body.p_worker_key, 'worker-secret');
	assert.equal('p_token' in (calls[2]?.body ?? {}), false);
	assert.equal(calls[3]?.body.p_worker_key, 'worker-secret');
	const hash = await sha256Hex(KEY);
	for (const call of calls.filter(({ rpc }) => rpc !== 'claim_page_doc_client_ids')) {
		assert.equal(call.body.p_username_slug, 'bob-marley');
		assert.equal(call.body.p_page_slug, 'trip-plans');
		assert.equal(call.body.p_key_hash, hash);
	}
});

test('security review: a signed-in visitor can edit a link without claiming an arbitrary author name', async () => {
	await signInOwner();
	const calls = mockSupabase(({ rpc }) => {
		if (rpc === 'get_page_link_doc') return documentRecord('edit');
		return { seq: '1', revision: 2 };
	});
	const response = await request(`/links/${PAGE_ID}/doc?username=bob-marley&page=trip-plans`, {
		method: 'POST',
		author: 'Account user',
		linkKey: KEY,
		session: true,
		body: { update: editUpdate(), client_id: 55 }
	});
	assert.equal(response.status, 200);
	assert.equal(
		calls.find(({ rpc }) => rpc === 'append_page_link_update')?.body.p_author_label,
		'Anonymous'
	);
});

test('security review: anonymous link edits cannot claim an arbitrary author name', async () => {
	const calls = mockSupabase(({ rpc }) => {
		if (rpc === 'get_page_link_doc') return documentRecord('edit');
		return { seq: '1', revision: 2 };
	});
	const response = await request(`/links/${PAGE_ID}/doc?username=bob-marley&page=trip-plans`, {
		method: 'POST',
		author: 'Bob Marley',
		linkKey: KEY,
		body: { update: editUpdate(), client_id: 55 }
	});
	assert.equal(response.status, 400);
	assert.deepEqual(await response.json(), { error: 'Invalid anonymous author name.' });
	assert.equal(
		calls.some(({ rpc }) => rpc === 'append_page_link_update'),
		false
	);
});

test('a revoked or wrong key gets the database not-found answer, the same as no access', async () => {
	mockSupabase(
		() =>
			new Response(JSON.stringify({ code: 'PT404', message: 'page link not found' }), {
				status: 404,
				headers: { 'content-type': 'application/json' }
			})
	);
	const withKey = await request(`/links/${PAGE_ID}/doc?username=bob-marley&page=trip-plans`, {
		linkKey: KEY
	});
	const without = await request(`/links/${PAGE_ID}/doc?username=bob-marley&page=trip-plans`);
	assert.equal(withKey.status, 404);
	assert.equal(without.status, 404);
	assert.deepEqual(await withKey.json(), await without.json());
});

test('document access without the resolved public path is rejected before any database call', async () => {
	const calls = mockSupabase(() => documentRecord('view'));
	for (const query of [
		'',
		'username=bob-marley',
		'page=trip-plans',
		'username=bob%2Fmarley&page=trip-plans'
	]) {
		const response = await request(`/links/${PAGE_ID}/doc?${query}`);
		assert.equal(response.status, 404);
	}
	assert.equal(calls.length, 0);
});

test('CORS permits the link key header, and the retired capability header stays refused', async () => {
	const response = await handleRequest(
		new Request(`${API}/links/resolve`, {
			method: 'OPTIONS',
			headers: {
				origin: 'https://blank.ethanzhao.ca',
				'access-control-request-headers': 'x-ez-page-link,x-ez-author-label,x-ez-link-key'
			}
		}),
		env
	);
	assert.equal(response.status, 204);
	const allowed = response.headers.get('access-control-allow-headers')?.toLowerCase() ?? '';
	assert.doesNotMatch(allowed, /x-ez-page-link/);
	assert.match(allowed, /x-ez-author-label/);
	assert.match(allowed, /x-ez-link-key/);
});
