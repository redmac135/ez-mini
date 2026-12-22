import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, type Env } from '../src/index.ts';
import { putSession } from '../src/auth/session-store.ts';
import { normalizeDistancePagePayload } from '../src/distance/routes.ts';
import { ApiError } from '../src/http/errors.ts';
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

const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable',
	CORS_ORIGINS: 'https://distance.ethanzhao.ca,http://localhost:1357',
	COOKIE_DOMAIN: '.ethanzhao.ca'
} as unknown as Env;

const COOKIE = 'ez_mini_device_id=device-a; ez_mini_active_session_id=session-a';
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const OTHER_ID = '6c7a1c3e-6c5d-4a8b-9f3e-2d1b0a9c8e7f';

test.beforeEach(async () => {
	env.SESSIONS = new MemoryKv() as unknown as KVNamespace;
	env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
	await putSession(env, {
		sessionId: 'session-a',
		deviceId: 'device-a',
		userId: 'user-a',
		email: 'a@example.com',
		supabaseAccessToken: 'access-session-a',
		supabaseRefreshToken: 'refresh-session-a',
		expiresAt: Math.floor(Date.now() / 1000) + 3600,
		createdAt: 1,
		lastUsedAt: 1
	});
});

function mockFetch(handler: (request: Request) => Promise<Response> | Response) {
	globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
		handler(new Request(input, init))) as typeof fetch;
}

function pageBody(overrides: Record<string, unknown> = {}) {
	return {
		id: PAGE_ID,
		data: {
			name: 'Class 10B',
			text: 'Maya --- Ben\n#Robotics: Maya*, Ben\n',
			positions: { maya: { x: 10.4, y: -20 }, ben: { x: 80, y: 3.6 } }
		},
		created_at: '2026-12-22T10:00:00.000Z',
		updated_at: '2026-12-22T10:00:00.000Z',
		sync_updated_at: '',
		deleted_at: null,
		...overrides
	};
}

function stored(body: ReturnType<typeof pageBody>, syncUpdatedAt = '2026-12-22T10:00:01.000Z') {
	return { ...body, user_id: 'user-a', sync_updated_at: syncUpdatedAt };
}

function post(body: unknown) {
	return handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/distance/pages', {
			method: 'POST',
			headers: { cookie: COOKIE, 'content-type': 'application/json' },
			body: JSON.stringify(body)
		}),
		env
	);
}

test('the page list uses the distance schema and pages by created_at and id', async () => {
	mockFetch(async (request) => {
		const url = new URL(request.url);
		assert.equal(url.pathname, '/rest/v1/pages');
		assert.equal(request.headers.get('accept-profile'), 'distance');
		assert.equal(url.searchParams.get('limit'), '1');
		assert.equal(url.searchParams.get('order'), 'created_at.desc,id.desc');
		assert.equal(url.searchParams.get('sync_updated_at'), 'gte.2026-01-01T23:59:55.000Z');
		assert.equal(
			url.searchParams.get('or'),
			`(created_at.lt.2026-01-03T00:00:00.000Z,and(created_at.eq.2026-01-03T00:00:00.000Z,id.lt.${OTHER_ID}))`
		);
		return Response.json([stored(pageBody())]);
	});
	const params = new URLSearchParams({
		limit: '1',
		since: '2026-01-02T00:00:00.000Z',
		before_created_at: '2026-01-03T00:00:00.000Z',
		before_id: OTHER_ID
	});
	const response = await handleRequest(
		new Request(`https://mini.api.ethanzhao.ca/v1/distance/pages?${params}`, {
			headers: { cookie: COOKIE }
		}),
		env
	);
	const body = (await response.json()) as {
		pages: Array<{ id: string }>;
		nextCursor: { id: string } | null;
	};
	assert.equal(response.status, 200);
	assert.equal(body.pages.length, 1);
	assert.equal(body.nextCursor?.id, PAGE_ID);
});

test('distance routes need a signed-in session', async () => {
	let remoteWasCalled = false;
	mockFetch(async () => {
		remoteWasCalled = true;
		return Response.json([]);
	});
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/distance/pages'),
		env
	);
	assert.equal(response.status, 401);
	assert.equal(remoteWasCalled, false);
});

test('a new page is inserted for the signed-in account only, with whole-px positions', async () => {
	let inserted: Record<string, unknown> | null = null;
	mockFetch(async (request) => {
		assert.equal(request.method, 'POST');
		assert.equal(request.headers.get('content-profile'), 'distance');
		inserted = (await request.json()) as Record<string, unknown>;
		return Response.json([{ ...inserted, sync_updated_at: '2026-12-22T10:00:01.000Z' }]);
	});
	const response = await post(
		pageBody({ user_id: 'someone-else', data: { ...pageBody().data, extra: 'dropped' } })
	);
	assert.equal(response.status, 200);
	assert.equal(inserted!.user_id, 'user-a');
	const data = inserted!.data as Record<string, unknown>;
	assert.equal('extra' in data, false);
	assert.deepEqual(data.positions, { maya: { x: 10, y: -20 }, ben: { x: 80, y: 4 } });
	assert.equal('sync_updated_at' in inserted!, false);
});

test('an older write returns the newer server page unchanged', async () => {
	const newer = stored(pageBody({ updated_at: '2026-12-23T10:00:00.000Z' }));
	let patched = false;
	mockFetch(async (request) => {
		if (request.method === 'GET') return Response.json([newer]);
		if (request.method === 'PATCH') patched = true;
		return Response.json([]);
	});
	const response = await post(pageBody({ sync_updated_at: '2026-12-22T10:00:01.000Z' }));
	const body = (await response.json()) as { updated_at: string };
	assert.equal(response.status, 200);
	assert.equal(body.updated_at, '2026-12-23T10:00:00.000Z');
	assert.equal(patched, false);
});

test('a newer write patches the row it last saw', async () => {
	const current = stored(pageBody(), '2026-12-22T10:00:01.000Z');
	mockFetch(async (request) => {
		const url = new URL(request.url);
		if (request.method === 'GET') return Response.json([current]);
		assert.equal(request.method, 'PATCH');
		assert.equal(url.searchParams.get('sync_updated_at'), 'eq.2026-12-22T10:00:01.000Z');
		const body = (await request.json()) as Record<string, unknown>;
		return Response.json([{ ...body, sync_updated_at: '2026-12-23T10:00:01.000Z' }]);
	});
	const response = await post(
		pageBody({
			updated_at: '2026-12-23T10:00:00.000Z',
			sync_updated_at: '2026-12-22T10:00:01.000Z',
			data: { ...pageBody().data, text: 'Maya ---- Ben\n' }
		})
	);
	const body = (await response.json()) as { data: { text: string } };
	assert.equal(response.status, 200);
	assert.equal(body.data.text, 'Maya ---- Ben\n');
});

test('page payloads are checked', () => {
	const bad = (body: unknown) => {
		try {
			normalizeDistancePagePayload(body, 'user-a');
			return null;
		} catch (error) {
			assert.ok(error instanceof ApiError);
			return error.status;
		}
	};
	assert.equal(bad(pageBody({ id: 'not-a-uuid' })), 400);
	assert.equal(bad(pageBody({ data: { name: 'x', text: 'a'.repeat(16_001) } })), 400);
	assert.equal(
		bad(pageBody({ data: { name: 'x', text: '', positions: { a: { x: 'one', y: 0 } } } })),
		400
	);
	assert.equal(bad(pageBody({ data: 'text' })), 400);
	assert.equal(bad(pageBody({ deleted_at: 'yesterday' })), 400);
	assert.equal(bad(pageBody()), null);
});
