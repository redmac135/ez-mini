import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, type Env } from '../src/index.ts';
import { putSession } from '../src/auth/session-store.ts';
import { normalizeConnectRecordPayload } from '../src/connect/routes.ts';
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
	CORS_ORIGINS: 'https://connect.ethanzhao.ca,http://localhost:1355',
	COOKIE_DOMAIN: '.ethanzhao.ca'
} as unknown as Env;

const COOKIE = 'ez_mini_device_id=device-a; ez_mini_active_session_id=session-a';
const CONTACT_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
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

function contactBody(overrides: Record<string, unknown> = {}) {
	return {
		id: CONTACT_ID,
		kind: 'contact',
		data: {
			firstName: 'Maya',
			lastName: 'Okafor',
			channels: [{ id: 'c1', type: 'whatsapp', value: '+351 912 000 000' }],
			pinnedChannelId: 'c1',
			checkInDays: 30,
			meetupDays: 365,
			birthday: '03-09',
			city: 'Lisbon, Portugal',
			timeZone: 'Europe/Lisbon',
			notes: '',
			snoozedUntil: null
		},
		created_at: '2026-12-20T10:00:00.000Z',
		updated_at: '2026-12-20T10:00:00.000Z',
		sync_updated_at: '',
		deleted_at: null,
		...overrides
	};
}

function stored(body: ReturnType<typeof contactBody>, syncUpdatedAt = '2026-12-20T10:00:01.000Z') {
	return { ...body, user_id: 'user-a', sync_updated_at: syncUpdatedAt };
}

function post(body: unknown) {
	return handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/connect/records', {
			method: 'POST',
			headers: { cookie: COOKIE, 'content-type': 'application/json' },
			body: JSON.stringify(body)
		}),
		env
	);
}

test('Connect record list uses the connect schema and pages by created_at and id', async () => {
	mockFetch(async (request) => {
		const url = new URL(request.url);
		assert.equal(url.pathname, '/rest/v1/records');
		assert.equal(request.headers.get('accept-profile'), 'connect');
		assert.equal(url.searchParams.get('limit'), '1');
		assert.equal(url.searchParams.get('order'), 'created_at.desc,id.desc');
		assert.equal(url.searchParams.get('sync_updated_at'), 'gte.2026-01-01T23:59:55.000Z');
		assert.equal(
			url.searchParams.get('or'),
			`(created_at.lt.2026-01-03T00:00:00.000Z,and(created_at.eq.2026-01-03T00:00:00.000Z,id.lt.${OTHER_ID}))`
		);
		return Response.json([stored(contactBody())]);
	});
	const params = new URLSearchParams({
		limit: '1',
		since: '2026-01-02T00:00:00.000Z',
		before_created_at: '2026-01-03T00:00:00.000Z',
		before_id: OTHER_ID
	});
	const response = await handleRequest(
		new Request(`https://mini.api.ethanzhao.ca/v1/connect/records?${params}`, {
			headers: { cookie: COOKIE }
		}),
		env
	);
	const body = (await response.json()) as {
		records: Array<{ id: string }>;
		nextCursor: { id: string } | null;
	};
	assert.equal(response.status, 200);
	assert.equal(body.records.length, 1);
	assert.equal(body.nextCursor?.id, CONTACT_ID);
});

test('Connect routes need a signed-in session', async () => {
	let remoteWasCalled = false;
	mockFetch(async () => {
		remoteWasCalled = true;
		return Response.json([]);
	});
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/connect/records'),
		env
	);
	assert.equal(response.status, 401);
	assert.equal(remoteWasCalled, false);
});

test('a new Connect record is inserted for the signed-in account only', async () => {
	let inserted: Record<string, unknown> | null = null;
	mockFetch(async (request) => {
		assert.equal(request.method, 'POST');
		assert.equal(request.headers.get('content-profile'), 'connect');
		inserted = (await request.json()) as Record<string, unknown>;
		return Response.json([{ ...inserted, sync_updated_at: '2026-12-20T10:00:01.000Z' }]);
	});
	const response = await post(
		contactBody({ user_id: 'someone-else', data: { ...contactBody().data, extra: 'dropped' } })
	);
	assert.equal(response.status, 200);
	assert.equal(inserted!.user_id, 'user-a');
	assert.equal('extra' in (inserted!.data as object), false);
	assert.equal('sync_updated_at' in inserted!, false);
});

test('an older Connect write returns the newer server row unchanged', async () => {
	const newer = stored(contactBody({ updated_at: '2026-12-21T10:00:00.000Z' }));
	let patched = false;
	mockFetch(async (request) => {
		if (request.method === 'GET') return Response.json([newer]);
		if (request.method === 'PATCH') patched = true;
		return Response.json([]);
	});
	const response = await post(contactBody({ sync_updated_at: '2026-12-20T10:00:01.000Z' }));
	const body = (await response.json()) as { updated_at: string };
	assert.equal(response.status, 200);
	assert.equal(body.updated_at, '2026-12-21T10:00:00.000Z');
	assert.equal(patched, false);
});

test('a newer Connect write patches the row it last saw', async () => {
	const current = stored(contactBody(), '2026-12-20T10:00:01.000Z');
	mockFetch(async (request) => {
		const url = new URL(request.url);
		if (request.method === 'GET') return Response.json([current]);
		assert.equal(request.method, 'PATCH');
		assert.equal(url.searchParams.get('sync_updated_at'), 'eq.2026-12-20T10:00:01.000Z');
		const body = (await request.json()) as Record<string, unknown>;
		return Response.json([{ ...body, sync_updated_at: '2026-12-21T10:00:01.000Z' }]);
	});
	const response = await post(
		contactBody({
			updated_at: '2026-12-21T10:00:00.000Z',
			sync_updated_at: '2026-12-20T10:00:01.000Z',
			data: { ...contactBody().data, city: 'Porto' }
		})
	);
	const body = (await response.json()) as { data: { city: string } };
	assert.equal(response.status, 200, JSON.stringify(body));
	assert.equal(body.data.city, 'Porto');
});

test('a record id another account holds is refused instead of retried forever', async () => {
	let reads = 0;
	mockFetch(async (request) => {
		if (request.method === 'GET') reads += 1;
		return Response.json([]);
	});
	const response = await post(contactBody());
	assert.equal(response.status, 409);
	assert.equal(reads, 1);
});

test('a Connect record cannot change its kind', async () => {
	mockFetch(async (request) => {
		if (request.method === 'GET') return Response.json([stored(contactBody())]);
		return Response.json([]);
	});
	const response = await post({
		...contactBody({ kind: 'interaction', updated_at: '2026-12-21T10:00:00.000Z' }),
		data: {
			type: 'checkin',
			contactIds: [CONTACT_ID],
			date: '2026-12-20',
			channel: 'whatsapp',
			place: '',
			note: ''
		},
		sync_updated_at: '2026-12-20T10:00:01.000Z'
	});
	assert.equal(response.status, 409);
});

test('record payloads are checked before anything reaches the database', () => {
	const bad = (body: unknown, pattern: RegExp) =>
		assert.throws(
			() => normalizeConnectRecordPayload(body, 'user-a'),
			(error: unknown) => error instanceof ApiError && pattern.test(error.message)
		);
	bad(null, /must be an object/);
	bad(contactBody({ id: 'not-a-uuid' }), /UUID/);
	bad(contactBody({ kind: 'group' }), /contact or interaction/);
	bad(contactBody({ deleted_at: { malformed: true } }), /deleted_at/);
	bad(contactBody({ data: { ...contactBody().data, checkInDays: 0 } }), /checkInDays/);
	bad(contactBody({ data: { ...contactBody().data, birthday: 'March 9' } }), /birthday/);
	bad(contactBody({ data: { ...contactBody().data, location: { lat: 95, lon: 0 } } }), /location/);
	bad(contactBody({ data: { ...contactBody().data, location: 'Lisbon' } }), /location/);
	bad(contactBody({ data: { ...contactBody().data, company: 7 } }), /Company must be text/);
	bad(
		contactBody({
			data: { ...contactBody().data, channels: [{ id: 'x', type: 'fax', value: '1' }] }
		}),
		/channel type/
	);
	bad(
		{
			...contactBody({ kind: 'interaction' }),
			data: { type: 'call', contactIds: [], date: '2026-12-20' }
		},
		/checkin or meetup/
	);
	bad(
		{
			...contactBody({ kind: 'interaction' }),
			data: { type: 'meetup', contactIds: ['nope'], date: '2026-12-20' }
		},
		/contactIds/
	);
	bad(
		{
			...contactBody({ kind: 'interaction' }),
			data: { type: 'meetup', contactIds: [CONTACT_ID], date: '2026-12-20', status: 'maybe' }
		},
		/status/
	);
	assert.throws(
		() =>
			normalizeConnectRecordPayload(
				contactBody({ data: { ...contactBody().data, notes: 'x'.repeat(5001) } }),
				'user-a'
			),
		/Notes is longer/
	);
});

test('contacts keep their company, how you met and city location', () => {
	const payload = normalizeConnectRecordPayload(
		contactBody({
			data: {
				...contactBody().data,
				company: 'Studio Norte',
				howWeMet: 'HBA, 2024',
				location: { lat: 38.725, lon: -9.147 }
			}
		}),
		'user-a'
	);
	assert.equal(payload.data.company, 'Studio Norte');
	assert.equal(payload.data.howWeMet, 'HBA, 2024');
	assert.deepEqual(payload.data.location, { lat: 38.725, lon: -9.147 });
	// Records saved before round 3 have none of these.
	const older = normalizeConnectRecordPayload(contactBody(), 'user-a');
	assert.equal(older.data.company, '');
	assert.equal(older.data.location, null);
});

test('contacts keep their tags, without repeats or blanks', () => {
	const payload = normalizeConnectRecordPayload(
		contactBody({
			data: { ...contactBody().data, tags: ['hba', ' close   friends ', 'HBA', ''] }
		}),
		'user-a'
	);
	assert.deepEqual(payload.data.tags, ['hba', 'close friends']);
	assert.deepEqual(normalizeConnectRecordPayload(contactBody(), 'user-a').data.tags, []);
	assert.throws(
		() =>
			normalizeConnectRecordPayload(
				contactBody({ data: { ...contactBody().data, tags: 'hba' } }),
				'user-a'
			),
		/tags must be a list/
	);
});

test('contacts keep LinkedIn and website channels and whether you meet regularly', () => {
	const payload = normalizeConnectRecordPayload(
		contactBody({
			data: {
				...contactBody().data,
				meetsRegularly: true,
				channels: [
					{ id: 'c1', type: 'linkedin', value: 'mayaokafor' },
					{ id: 'c2', type: 'website', value: 'mayaokafor.com' }
				]
			}
		}),
		'user-a'
	);
	assert.equal(payload.data.meetsRegularly, true);
	const channels = payload.data.channels as Array<{ type: string }>;
	assert.deepEqual(
		channels.map((channel) => channel.type),
		['linkedin', 'website']
	);
	assert.equal(normalizeConnectRecordPayload(contactBody(), 'user-a').data.meetsRegularly, false);
});

test('auto-detected interactions keep their source and status for a later confirm', () => {
	const payload = normalizeConnectRecordPayload(
		{
			...contactBody({ kind: 'interaction' }),
			data: {
				type: 'checkin',
				contactIds: [CONTACT_ID, CONTACT_ID],
				date: '2026-12-20',
				channel: 'whatsapp',
				place: '',
				note: 'Talked about her new job',
				source: 'auto',
				status: 'pending'
			}
		},
		'user-a'
	);
	assert.deepEqual(payload.data, {
		type: 'checkin',
		contactIds: [CONTACT_ID],
		date: '2026-12-20',
		channel: 'whatsapp',
		place: '',
		note: 'Talked about her new job',
		source: 'auto',
		status: 'pending'
	});
});
