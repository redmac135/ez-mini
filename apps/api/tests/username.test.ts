import assert from 'node:assert/strict';
import test from 'node:test';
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

	async list({ prefix }: { prefix?: string }) {
		return {
			keys: [...this.values.keys()]
				.filter((key) => !prefix || key.startsWith(prefix))
				.map((name) => ({ name }))
		};
	}
}

const deviceId = 'username-device';
const sessionId = 'username-session';
const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable'
} as unknown as Env;

test.beforeEach(async () => {
	env.SESSIONS = new MemoryKv() as unknown as KVNamespace;
	env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
	await env.SESSIONS.put(
		legacySessionKey(deviceId, sessionId),
		JSON.stringify({
			sessionId,
			deviceId,
			userId: 'user-username',
			email: 'person@example.com',
			username: 'person',
			supabaseAccessToken: 'access-username',
			supabaseRefreshToken: 'refresh-username',
			expiresAt: Math.floor(Date.now() / 1000) + 3600,
			createdAt: 1,
			lastUsedAt: 1
		})
	);
});

test('username routes read and claim a global public username independently of display name', async () => {
	const calls: Array<{ path: string; body: unknown }> = [];
	mockFetch(async (request) => {
		const path = new URL(request.url).pathname;
		calls.push({ path, body: request.method === 'POST' ? await request.json() : null });
		if (path.endsWith('/rpc/get_username'))
			return Response.json({ username: 'Alice Example', slug: 'alice-example' });
		if (path.endsWith('/rpc/claim_username'))
			return Response.json({ claimed: true, username: 'Bob Marley', slug: 'bob-marley' });
		return new Response(null, { status: 404 });
	});

	const current = await requestUsername('GET');
	assert.equal(current.status, 200);
	assert.deepEqual(await current.json(), {
		username: 'Alice Example',
		usernameSlug: 'alice-example'
	});
	const saved = await requestUsername('PUT', { username: '  Bob Marley  ' });
	assert.equal(saved.status, 200);
	assert.deepEqual(await saved.json(), { username: 'Bob Marley', usernameSlug: 'bob-marley' });
	assert.deepEqual(calls, [
		{ path: '/rest/v1/rpc/get_username', body: {} },
		{ path: '/rest/v1/rpc/claim_username', body: { p_username: 'Bob Marley' } }
	]);
});

test('reading an unclaimed username never claims a provider or display name', async () => {
	const calls: string[] = [];
	mockFetch(async (request) => {
		const path = new URL(request.url).pathname;
		calls.push(path);
		if (path.endsWith('/rpc/get_username')) return Response.json({});
		if (path === '/auth/v1/user') {
			return Response.json({
				id: 'user-username',
				email: 'person@example.com',
				user_metadata: { full_name: 'Taylor Chen' },
				identities: [{ identity_data: { user_name: 'Taylor.Dev', full_name: 'Taylor Chen' } }]
			});
		}
		if (path.endsWith('/rpc/claim_username')) {
			return Response.json({ claimed: true, username: 'Taylor Chen', slug: 'taylor-chen' });
		}
		return new Response(null, { status: 404 });
	});
	const response = await requestUsername('GET');
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { username: null, usernameSlug: null });
	assert.deepEqual(calls, ['/rest/v1/rpc/get_username']);
});

test('username collisions return conflict without changing account display metadata', async () => {
	let calls = 0;
	mockFetch(async (request) => {
		calls += 1;
		assert.equal(new URL(request.url).pathname, '/rest/v1/rpc/claim_username');
		assert.equal(request.headers.get('authorization'), 'Bearer access-username');
		return Response.json({ claimed: false, slug: 'bob-marley' });
	});
	const response = await requestUsername('PUT', { username: 'BOB-MARLEY' });
	assert.equal(response.status, 409);
	assert.deepEqual(await response.json(), {
		error: 'That username is already taken. Choose another.'
	});
	assert.equal(calls, 1);
});

test('username routes require an active account and reject empty claims', async () => {
	const unauthenticated = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/auth/username'),
		env
	);
	assert.equal(unauthenticated.status, 401);
	const empty = await requestUsername('PUT', { username: '  ' });
	assert.equal(empty.status, 400);
});

async function requestUsername(method: 'GET' | 'PUT', body?: unknown) {
	return handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/auth/username', {
			method,
			headers: {
				cookie: `ez_mini_device_id=${deviceId}; ez_mini_active_session_id=${sessionId}`,
				...(body ? { 'content-type': 'application/json' } : {})
			},
			body: body ? JSON.stringify(body) : undefined
		}),
		env
	);
}

function mockFetch(handler: (request: Request) => Promise<Response> | Response) {
	globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
		handler(new Request(input, init))) as typeof fetch;
}
