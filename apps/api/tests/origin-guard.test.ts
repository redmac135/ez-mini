// Intent (EZM-9 fix 2): a cross-site page must not be able to make the API change state with
// the visitor's cookies, and must not make it create a device session either.
import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest, type Env } from '../src/index.ts';
import { deviceSessionsNamespace } from './device-sessions-fake.ts';

const API = 'https://mini.api.ethanzhao.ca/v1';
const APP = 'https://blank.ethanzhao.ca';
const PAGE = '57b177d2-4a84-42df-873d-dbb8e45def49';
const SHARE = '0b6a2d52-4a84-42df-873d-dbb8e45def49';

class MemoryKv {
	puts = 0;
	private values = new Map<string, string>();
	async get(key: string) {
		return this.values.get(key) ?? null;
	}
	async put(key: string, value: string) {
		this.puts += 1;
		this.values.set(key, value);
	}
	async delete(key: string) {
		this.values.delete(key);
	}
	async list() {
		return { keys: [] };
	}
}

const env = { CORS_ORIGINS: `${APP},http://localhost:1351` } as unknown as Env;
let fetchCalls = 0;

test.beforeEach(() => {
	env.SESSIONS = new MemoryKv() as unknown as KVNamespace;
	env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
	fetchCalls = 0;
	globalThis.fetch = (async () => {
		fetchCalls += 1;
		return Response.json({});
	}) as typeof fetch;
});

// Every state-changing route the Worker serves. `body` routes read a JSON body.
const ROUTES: { method: string; path: string; body: boolean }[] = [
	{ method: 'POST', path: '/auth/login', body: true },
	{ method: 'POST', path: '/auth/verify', body: true },
	{ method: 'POST', path: '/auth/switch', body: true },
	{ method: 'POST', path: '/auth/anonymous', body: false },
	{ method: 'POST', path: '/auth/logout', body: false },
	{ method: 'POST', path: '/auth/oauth/link', body: true },
	{ method: 'POST', path: '/auth/email/change', body: true },
	{ method: 'PUT', path: '/auth/profile', body: true },
	{ method: 'PUT', path: '/auth/username', body: true },
	{ method: 'DELETE', path: '/auth/identities/identity-a', body: false },
	{ method: 'POST', path: '/pages', body: true },
	{ method: 'POST', path: '/pages/sync', body: true },
	{ method: 'DELETE', path: `/pages/${PAGE}`, body: false },
	{ method: 'POST', path: `/pages/${PAGE}/doc`, body: true },
	{ method: 'POST', path: `/pages/${PAGE}/links`, body: true },
	{ method: 'DELETE', path: `/pages/${PAGE}/links/view`, body: false },
	{ method: 'DELETE', path: `/pages/${PAGE}/links/edit`, body: false },
	{ method: 'PUT', path: `/pages/${PAGE}/slug`, body: true },
	{ method: 'POST', path: `/pages/${PAGE}/shares`, body: true },
	{ method: 'PUT', path: `/pages/${PAGE}/shares/${SHARE}`, body: true },
	{ method: 'DELETE', path: `/pages/${PAGE}/shares/${SHARE}`, body: false },
	{ method: 'POST', path: `/pages/${PAGE}/invitations`, body: true },
	{ method: 'POST', path: '/pages/shares/lookup', body: true },
	{ method: 'POST', path: '/links/some-user.some-page/doc', body: true },
	{ method: 'PATCH', path: '/settings', body: true },
	{ method: 'POST', path: '/journey/entries', body: true },
	{ method: 'POST', path: '/repeat/habits', body: true },
	{ method: 'POST', path: '/repeat/completions', body: true }
];

function call(
	route: { method: string; path: string },
	headers: Record<string, string>,
	body?: string
) {
	return handleRequest(
		new Request(`${API}${route.path}`, { method: route.method, headers, body }),
		env
	);
}

function assertNothingRan(response: Response) {
	assert.equal(response.headers.get('set-cookie'), null, 'no device session cookie');
	assert.equal((env.SESSIONS as unknown as MemoryKv).puts, 0);
	assert.equal(fetchCalls, 0, 'no upstream call');
	assert.equal(response.headers.get('access-control-allow-origin'), null);
}

for (const route of ROUTES) {
	const name = `${route.method} ${route.path.replaceAll(PAGE, ':page').replaceAll(SHARE, ':share')}`;

	test(`${name} refuses a foreign Origin before any session is created`, async () => {
		const response = await call(
			route,
			{ origin: 'https://evil.example.test', 'content-type': 'application/json' },
			route.body ? '{}' : undefined
		);
		assert.equal(response.status, 403);
		assertNothingRan(response);
	});

	test(`${name} refuses a request the browser marks as cross-site when Origin is absent`, async () => {
		const response = await call(
			route,
			{ 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
			route.body ? '{}' : undefined
		);
		assert.equal(response.status, 403);
		assertNothingRan(response);
	});

	if (route.body) {
		test(`${name} refuses a form-style body from the app's own origin`, async () => {
			const response = await call(
				route,
				{ origin: APP, 'content-type': 'text/plain;charset=UTF-8' },
				'{}'
			);
			assert.equal(response.status, 415);
			assert.equal(response.headers.get('set-cookie'), null);
			assert.equal(fetchCalls, 0);
		});
	}

	test(`${name} passes the guard from the app's origin with JSON`, async () => {
		const response = await call(
			route,
			{ origin: APP, 'content-type': 'application/json' },
			route.body ? '{}' : undefined
		);
		assert.notEqual(response.status, 403);
		assert.notEqual(response.status, 415);
	});
}

test('reads are not guarded, so link and OAuth redirects keep working from any origin', async () => {
	const response = await handleRequest(
		new Request(`${API}/auth/session`, { headers: { origin: 'https://evil.example.test' } }),
		env
	);
	assert.equal(response.status, 200);
});

test('a same-origin or user-initiated request without Origin is allowed', async () => {
	for (const site of ['same-origin', 'none']) {
		const response = await handleRequest(
			new Request(`${API}/auth/anonymous`, { method: 'POST', headers: { 'sec-fetch-site': site } }),
			env
		);
		assert.equal(response.status, 200, site);
	}
});
