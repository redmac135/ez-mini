import test from 'node:test';
import assert from 'node:assert/strict';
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

	async list({ prefix }: { prefix?: string }) {
		return {
			keys: [...this.values.keys()]
				.filter((key) => !prefix || key.startsWith(prefix))
				.map((name) => ({ name }))
		};
	}
}

const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable',
	CORS_ORIGINS: 'https://blank.ethanzhao.ca',
	COOKIE_DOMAIN: '.ethanzhao.ca'
} as unknown as Env;

const API = 'https://mini.api.ethanzhao.ca/v1';
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';

test.beforeEach(async () => {
	env.SESSIONS = new MemoryKv() as unknown as KVNamespace;
	for (const [sessionId, userId] of [
		['owner-session', 'owner'],
		['viewer-session', 'viewer'],
		['editor-session', 'editor'],
		['outsider-session', 'outsider']
	]) {
		await env.SESSIONS.put(
			sessionKey('device-a', sessionId),
			JSON.stringify({
				sessionId,
				deviceId: 'device-a',
				userId,
				email: `${userId}@example.com`,
				supabaseAccessToken: `access-${userId}`,
				supabaseRefreshToken: `refresh-${userId}`,
				expiresAt: Math.floor(Date.now() / 1000) + 3600,
				createdAt: 1,
				lastUsedAt: 1
			})
		);
	}
});

function call(
	path: string,
	options: { session?: string; method?: string; body?: unknown } = {}
): Promise<Response> {
	const cookie = options.session
		? `ez_mini_device_id=device-a; ez_mini_active_session_id=${options.session}`
		: 'ez_mini_device_id=device-a';
	return handleRequest(
		new Request(`${API}${path}`, {
			method: options.method ?? 'GET',
			headers: { cookie, 'content-type': 'application/json' },
			body: options.body === undefined ? undefined : JSON.stringify(options.body)
		}),
		env
	);
}

interface RpcCall {
	rpc: string;
	token: string | null;
	body: unknown;
}

/** Records RPC calls and answers them like PostgREST, as the given account. */
function mockSupabase(respond: (call: RpcCall) => Response): RpcCall[] {
	const calls: RpcCall[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		assert.equal(url.origin, 'https://supabase.example.test');
		assert.equal(request.method, 'POST');
		assert.equal(request.headers.get('accept-profile'), 'blank');
		assert.equal(request.headers.get('content-profile'), 'blank');
		const rpc = url.pathname.replace('/rest/v1/rpc/', '');
		const entry = {
			rpc,
			token: request.headers.get('authorization'),
			body: await request.json()
		};
		calls.push(entry);
		return respond(entry);
	}) as typeof fetch;
	return calls;
}

function failOnSupabase() {
	globalThis.fetch = (async () => {
		throw new Error('Supabase must not be called.');
	}) as typeof fetch;
}

function postgrestError(status: number, code: string, message: string) {
	return Response.json({ code, message, details: null, hint: null }, { status });
}

test('owner shares a page by normalized email with a view or edit role', async () => {
	const calls = mockSupabase(({ body }) => {
		const { p_email, p_role } = body as { p_email: string; p_role: string };
		return Response.json({ share: { page_id: PAGE_ID, email: p_email, role: p_role } });
	});

	for (const role of ['view', 'edit']) {
		const response = await call(`/pages/${PAGE_ID}/shares`, {
			session: 'owner-session',
			method: 'PUT',
			body: { email: '  Friend@Example.COM ', role }
		});
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), {
			share: { page_id: PAGE_ID, email: 'friend@example.com', role }
		});
	}
	assert.deepEqual(calls, [
		{
			rpc: 'share_existing_page',
			token: 'Bearer access-owner',
			body: { p_page_id: PAGE_ID, p_email: 'friend@example.com', p_role: 'view' }
		},
		{
			rpc: 'share_existing_page',
			token: 'Bearer access-owner',
			body: { p_page_id: PAGE_ID, p_email: 'friend@example.com', p_role: 'edit' }
		}
	]);
});

test('recipient lookup returns only an authenticated exact-email match', async () => {
	const calls = mockSupabase(({ body }) =>
		Response.json({ exists: (body as { p_email: string }).p_email === 'friend@example.com' })
	);
	for (const [email, exists] of [
		[' Friend@Example.COM ', true],
		['missing@example.com', false]
	] as const) {
		const response = await call('/pages/shares/lookup', {
			method: 'POST',
			session: 'owner-session',
			body: { email }
		});
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { exists });
	}
	assert.deepEqual(calls, [
		{
			rpc: 'lookup_share_recipient',
			token: 'Bearer access-owner',
			body: { p_email: 'friend@example.com' }
		},
		{
			rpc: 'lookup_share_recipient',
			token: 'Bearer access-owner',
			body: { p_email: 'missing@example.com' }
		}
	]);
});

test('rate-limited lookup reports a retryable error, not a missing account', async () => {
	const message = 'Too many account checks. Wait a moment and try again.';
	mockSupabase(() => postgrestError(429, 'PT429', message));
	const response = await call('/pages/shares/lookup', {
		method: 'POST',
		session: 'owner-session',
		body: { email: 'friend@example.com' }
	});
	assert.equal(response.status, 429);
	assert.deepEqual(await response.json(), { error: message });
});

test('grant reports a recipient who is no longer registered', async () => {
	mockSupabase(() => Response.json({ no_account: true }));
	const response = await call(`/pages/${PAGE_ID}/shares`, {
		method: 'PUT',
		session: 'owner-session',
		body: { email: 'missing@example.com', role: 'view' }
	});
	assert.equal(response.status, 422);
	assert.deepEqual(await response.json(), { error: 'No ez account' });
});

test('owner lists and revokes shares for a page', async () => {
	const calls = mockSupabase(({ rpc }) =>
		rpc === 'list_page_shares'
			? Response.json({ shares: [{ page_id: PAGE_ID, email: 'friend@example.com', role: 'view' }] })
			: Response.json({ removed: true })
	);

	const listed = await call(`/pages/${PAGE_ID}/shares`, { session: 'owner-session' });
	assert.equal(listed.status, 200);
	assert.equal(((await listed.json()) as { shares: unknown[] }).shares.length, 1);

	const removed = await call(
		`/pages/${PAGE_ID}/shares/${encodeURIComponent('Friend@Example.com')}`,
		{
			session: 'owner-session',
			method: 'DELETE'
		}
	);
	assert.equal(removed.status, 200);
	assert.deepEqual(await removed.json(), { removed: true });
	assert.deepEqual(calls, [
		{ rpc: 'list_page_shares', token: 'Bearer access-owner', body: { p_page_id: PAGE_ID } },
		{
			rpc: 'unshare_page',
			token: 'Bearer access-owner',
			body: { p_page_id: PAGE_ID, p_email: 'friend@example.com' }
		}
	]);
});

test('viewer lists pages shared with their account', async () => {
	const sharedPage = {
		id: PAGE_ID,
		user_id: 'owner',
		title: 'Plan',
		content: 'Body',
		revision: 3,
		role: 'view',
		owner_email: 'owner@example.com'
	};
	const calls = mockSupabase(() => Response.json({ pages: [sharedPage] }));

	const listed = await call('/pages/shared', { session: 'viewer-session' });
	assert.equal(listed.status, 200);
	assert.deepEqual(await listed.json(), { pages: [sharedPage] });
	assert.deepEqual(calls, [{ rpc: 'shared_pages', token: 'Bearer access-viewer', body: {} }]);
});

test('editor writes only title and content with the expected revision', async () => {
	const calls = mockSupabase(() =>
		Response.json({ conflict: false, page: { id: PAGE_ID, revision: 4, role: 'edit' } })
	);

	const response = await call('/pages/shared', {
		session: 'editor-session',
		method: 'POST',
		body: {
			id: PAGE_ID.toUpperCase(),
			user_id: 'editor',
			title: 'Plan',
			content: 'Edited',
			created_at: '2000-01-01T00:00:00.000Z',
			updated_at: '2026-01-02T00:00:00.000Z',
			deleted_at: '2026-01-02T00:00:00.000Z',
			expected_revision: 3
		}
	});

	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		conflict: false,
		page: { id: PAGE_ID, revision: 4, role: 'edit' }
	});
	assert.deepEqual(calls, [
		{
			rpc: 'write_shared_page',
			token: 'Bearer access-editor',
			body: {
				p_page: {
					id: PAGE_ID,
					title: 'Plan',
					content: 'Edited',
					updated_at: '2026-01-02T00:00:00.000Z'
				},
				p_expected_revision: 3
			}
		}
	]);
});

test('share RPC errors keep the PostgREST status and message as { error }', async () => {
	const edit = {
		id: PAGE_ID,
		title: '',
		content: 'Body',
		updated_at: '2026-01-02T00:00:00.000Z',
		expected_revision: 1
	};
	const requests: Array<[string, { method?: string; body?: unknown }]> = [
		['/pages/shared', {}],
		['/pages/shared', { method: 'POST', body: edit }],
		[`/pages/${PAGE_ID}/shares`, {}],
		[`/pages/${PAGE_ID}/shares`, { method: 'PUT', body: { email: 'x@example.com', role: 'edit' } }],
		[`/pages/${PAGE_ID}/shares/x%40example.com`, { method: 'DELETE' }]
	];
	for (const [status, code, message] of [
		[404, 'PT404', 'page not found'],
		[403, '42501', 'page is shared view only']
	] as const) {
		mockSupabase(() => postgrestError(status, code, message));
		for (const [path, options] of requests) {
			const response = await call(path, { ...options, session: 'outsider-session' });
			assert.equal(response.status, status, `${options.method ?? 'GET'} ${path}`);
			assert.deepEqual(await response.json(), { error: message });
		}
	}
});

test('share routes require an active session before contacting Supabase', async () => {
	failOnSupabase();
	for (const [path, method] of [
		['/pages/shared', 'GET'],
		['/pages/shared', 'POST'],
		['/pages/shares/lookup', 'POST'],
		[`/pages/${PAGE_ID}/shares`, 'GET'],
		[`/pages/${PAGE_ID}/shares`, 'PUT'],
		[`/pages/${PAGE_ID}/shares/a%40example.com`, 'DELETE']
	]) {
		const response = await call(path, { method, body: method === 'GET' ? undefined : {} });
		assert.equal(response.status, 401, `${method} ${path}`);
	}
});

test('invalid share input is rejected before contacting Supabase', async () => {
	failOnSupabase();
	const valid = {
		id: PAGE_ID,
		title: '',
		content: '',
		updated_at: '2026-01-02T00:00:00.000Z',
		expected_revision: 1
	};
	const cases: Array<[string, string, unknown]> = [
		['/pages/page-a/shares', 'GET', undefined],
		['/pages/shares/lookup', 'POST', { email: '%@' }],
		['/pages/shares/lookup', 'POST', null],
		[`/pages/${PAGE_ID}/shares`, 'PUT', null],
		[`/pages/${PAGE_ID}/shares`, 'PUT', { email: 'not-an-email', role: 'view' }],
		[`/pages/${PAGE_ID}/shares`, 'PUT', { email: `${'a'.repeat(250)}@example.com`, role: 'view' }],
		[`/pages/${PAGE_ID}/shares`, 'PUT', { email: 'friend@example.com', role: 'owner' }],
		[`/pages/${PAGE_ID}/shares`, 'PUT', { email: 'friend@example.com' }],
		[`/pages/${PAGE_ID}/shares/%E0%A4%A`, 'DELETE', undefined],
		['/pages/shared', 'POST', { ...valid, expected_revision: null }],
		['/pages/shared', 'POST', { ...valid, expected_revision: 0 }],
		['/pages/shared', 'POST', { ...valid, id: 'page-a' }],
		['/pages/shared', 'POST', { ...valid, content: undefined }],
		['/pages/shared', 'POST', { ...valid, updated_at: 'yesterday' }]
	];
	for (const [path, method, body] of cases) {
		const response = await call(path, { session: 'owner-session', method, body });
		assert.equal(response.status, 400, `${method} ${path} ${JSON.stringify(body)}`);
	}
	for (const [path, method] of [
		['/pages/shared', 'DELETE'],
		[`/pages/${PAGE_ID}/shares`, 'POST'],
		[`/pages/${PAGE_ID}/shares/a%40example.com`, 'PUT']
	]) {
		const response = await call(path, { session: 'owner-session', method, body: {} });
		assert.equal(response.status, 405, `${method} ${path}`);
	}
});
