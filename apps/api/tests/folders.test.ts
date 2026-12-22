import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, type Env } from '../src/index.ts';
import { putSession } from '../src/auth/session-store.ts';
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
	CORS_ORIGINS: 'https://blank.ethanzhao.ca,http://localhost:1350',
	COOKIE_DOMAIN: '.ethanzhao.ca'
} as unknown as Env;

const COOKIE = 'ez_mini_device_id=device-a; ez_mini_active_session_id=session-a';
const FOLDER_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const PAGE_ID = '6c7a1c3e-6c5d-4a8b-9f3e-2d1b0a9c8e7f';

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

function call(path: string, init: RequestInit = {}) {
	return handleRequest(
		new Request(`https://mini.api.ethanzhao.ca/v1${path}`, {
			...init,
			headers: { cookie: COOKIE, 'content-type': 'application/json', ...init.headers }
		}),
		env
	);
}

const folder = (overrides: Record<string, unknown> = {}) => ({
	kind: 'folder',
	id: FOLDER_ID,
	parent_id: null,
	name: '  Work   notes ',
	created_at: '2026-12-22T10:00:00.000Z',
	updated_at: '2026-12-22T10:00:00.000Z',
	deleted_at: null,
	...overrides
});

// Issue #52: folders and where pages are filed are each account's own.
test('folders and placements are listed for the signed-in account, since a time', async () => {
	const paths: string[] = [];
	mockFetch((request) => {
		const url = new URL(request.url);
		assert.equal(request.headers.get('accept-profile'), 'blank');
		assert.equal(url.searchParams.get('user_id'), 'eq.user-a');
		assert.equal(url.searchParams.get('sync_updated_at'), 'gte.2026-12-21T23:59:55.000Z');
		paths.push(url.pathname);
		return Response.json([]);
	});
	const response = await call('/folders?since=2026-12-22T00:00:00.000Z');
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { folders: [], placements: [] });
	assert.deepEqual(paths.sort(), ['/rest/v1/folders', '/rest/v1/page_placements']);
});

test('a folder is written for this account, with a clean name, unless a newer one is stored', async () => {
	let written: Record<string, unknown> | null = null;
	mockFetch(async (request) => {
		if (request.method === 'GET') return Response.json([]);
		written = (await request.json()) as Record<string, unknown>;
		return Response.json([{ ...written, sync_updated_at: '2026-12-22T10:00:01.000Z' }]);
	});
	const response = await call('/folders', {
		method: 'POST',
		body: JSON.stringify({ ...folder(), user_id: 'someone-else' })
	});
	assert.equal(response.status, 200);
	assert.equal(written!.user_id, 'user-a');
	assert.equal(written!.name, 'Work notes');
	assert.equal('kind' in written!, false);

	const newer = { ...folder({ name: 'Newer', updated_at: '2026-12-23T00:00:00.000Z' }) };
	mockFetch((request) => {
		assert.equal(request.method, 'GET', 'an older write changes nothing');
		return Response.json([{ ...newer, sync_updated_at: '2026-12-23T00:00:01.000Z' }]);
	});
	const older = await call('/folders', { method: 'POST', body: JSON.stringify(folder()) });
	assert.equal(((await older.json()) as { name: string }).name, 'Newer');
});

test('a page is filed in a folder, or taken back to the top level', async () => {
	const bodies: Array<Record<string, unknown>> = [];
	mockFetch(async (request) => {
		if (request.method === 'GET') return Response.json([]);
		const body = (await request.json()) as Record<string, unknown>;
		bodies.push(body);
		return Response.json([{ ...body, sync_updated_at: '2026-12-22T10:00:01.000Z' }]);
	});
	for (const folderId of [FOLDER_ID, null]) {
		const response = await call('/folders', {
			method: 'POST',
			body: JSON.stringify({
				kind: 'placement',
				page_id: PAGE_ID,
				folder_id: folderId,
				updated_at: '2026-12-22T10:00:00.000Z'
			})
		});
		assert.equal(response.status, 200);
	}
	assert.deepEqual(
		bodies.map((body) => [body.user_id, body.page_id, body.folder_id]),
		[
			['user-a', PAGE_ID, FOLDER_ID],
			['user-a', PAGE_ID, null]
		]
	);
});

test('bad folders and placements are refused before the database', async () => {
	mockFetch(() => assert.fail('The database must not be called.'));
	for (const body of [
		folder({ name: '   ' }),
		folder({ name: 'x'.repeat(81) }),
		folder({ id: 'not-a-uuid' }),
		folder({ parent_id: FOLDER_ID }),
		folder({ updated_at: 'yesterday' }),
		{ kind: 'placement', page_id: PAGE_ID, folder_id: 'nope', updated_at: '2026-12-22T10:00:00Z' },
		{ kind: 'something' }
	]) {
		const response = await call('/folders', { method: 'POST', body: JSON.stringify(body) });
		assert.equal(response.status, 400, JSON.stringify(body));
	}
	const signedOut = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/folders'),
		env
	);
	assert.equal(signedOut.status, 401);
});
