import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, type Env } from '../src/index.ts';
import { putSession } from '../src/auth/session-store.ts';
import { hasImageSignature, photoKey, trashKey } from '../src/photos/routes.ts';
import { deviceSessionsNamespace } from './device-sessions-fake.ts';

// Intent: photos in journey entries and Blank pages upload to R2 under the signed-in account's
// own prefix, only real images are accepted, and nobody without that session can read them. A
// shared page's photos are its owner's, read and added by whoever the page lets in.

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

class MemoryBucket {
	objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
	async head(key: string) {
		const object = this.objects.get(key);
		return object ? { size: object.bytes.byteLength } : null;
	}
	async get(key: string) {
		const object = this.objects.get(key);
		if (!object) return null;
		const bytes = object.bytes as Uint8Array<ArrayBuffer>;
		return {
			size: object.bytes.byteLength,
			httpMetadata: { contentType: object.contentType },
			body: new Blob([bytes]).stream(),
			arrayBuffer: async () => bytes.slice().buffer
		};
	}
	async put(key: string, value: ArrayBuffer, options: { httpMetadata?: { contentType?: string } }) {
		this.objects.set(key, {
			bytes: new Uint8Array(value),
			contentType: options.httpMetadata?.contentType ?? 'application/octet-stream'
		});
	}
	async delete(key: string) {
		this.objects.delete(key);
	}
}

/** Journey entries the server checks before binning a photo. */
let journeyTexts: string[] = [];
/** What the database says the caller may do with the page; null is no access. */
let access: { role: 'owner' | 'edit' | 'view'; shows: boolean } | null = null;
let accessCalls: Array<{ token: string | null; body: Record<string, unknown> }> = [];
const realFetch = globalThis.fetch;
test.after(() => {
	globalThis.fetch = realFetch;
});

const PHOTO_ID = 'a1b2c3d4e5f6g7h8i9j0';
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const LINK_KEY = 'k7Zq3m9XcV2bN8wR5tY1uA4sD6fG0hJ_lPoIeWxQ';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
let bucket: MemoryBucket;

const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable',
	CORS_ORIGINS: 'https://journey.ethanzhao.ca',
	COOKIE_DOMAIN: '.ethanzhao.ca'
} as unknown as Env;

test.beforeEach(async () => {
	journeyTexts = [];
	access = null;
	accessCalls = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.pathname.endsWith('/rpc/get_page_access')) {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			accessCalls.push({ token: new Headers(init?.headers).get('authorization'), body });
			if (!access) return Response.json({ code: 'PT404', message: 'no' }, { status: 404 });
			return Response.json({
				page_id: PAGE_ID,
				owner_id: 'user-owner',
				role: access.role,
				enabled: true,
				head_seq: '3',
				shows_photo: access.shows
			});
		}
		if (url.pathname.endsWith('/rest/v1/entries')) {
			const pattern = (url.searchParams.get('text') ?? '').replace(/^like\.\*|\*$/g, '');
			const rows = journeyTexts
				.filter((text) => text.includes(pattern))
				.map((_, i) => ({ id: `e${i}` }));
			return Response.json(rows);
		}
		return Response.json({});
	}) as typeof fetch;
	bucket = new MemoryBucket();
	env.PHOTOS = bucket as unknown as R2Bucket;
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

function photoRequest(
	method: string,
	init: {
		body?: Uint8Array;
		type?: string;
		cookie?: string;
		origin?: string;
		at?: string;
		linkKey?: string;
	} = {}
) {
	const headers = new Headers({
		cookie: init.cookie ?? 'ez_mini_device_id=device-a; ez_mini_active_session_id=session-a'
	});
	if (init.type) headers.set('content-type', init.type);
	headers.set('origin', init.origin ?? 'https://journey.ethanzhao.ca');
	headers.set('x-ez-client', 'blank@0.2.0');
	headers.set('x-ez-sync-protocol', '4');
	if (init.linkKey) headers.set('x-ez-link-key', init.linkKey);
	return new Request(`https://mini.api.ethanzhao.ca/v1${init.at ?? ''}/photos/${PHOTO_ID}`, {
		method,
		headers,
		body: init.body as Uint8Array<ArrayBuffer> | undefined
	});
}

test('a signed-in upload stores the photo under the account and reads back', async () => {
	const put = await handleRequest(photoRequest('PUT', { body: JPEG, type: 'image/jpeg' }), env);
	assert.equal(put.status, 201);
	assert.deepEqual(await put.json(), {
		id: PHOTO_ID,
		size: JPEG.byteLength,
		contentType: 'image/jpeg'
	});
	assert.ok(bucket.objects.has(photoKey('user-a', PHOTO_ID)));

	const get = await handleRequest(photoRequest('GET'), env);
	assert.equal(get.status, 200);
	assert.equal(get.headers.get('content-type'), 'image/jpeg');
	assert.match(get.headers.get('cache-control') ?? '', /private/);
	assert.deepEqual(new Uint8Array(await get.arrayBuffer()), JPEG);
});

test('uploading the same photo twice keeps the first copy', async () => {
	await handleRequest(photoRequest('PUT', { body: JPEG, type: 'image/jpeg' }), env);
	const again = await handleRequest(photoRequest('PUT', { body: JPEG, type: 'image/jpeg' }), env);
	assert.equal(again.status, 200);
});

test('bytes that are not the declared image type are refused', async () => {
	const response = await handleRequest(
		photoRequest('PUT', { body: new TextEncoder().encode('<script>'), type: 'image/jpeg' }),
		env
	);
	assert.equal(response.status, 415);
	assert.equal(bucket.objects.size, 0);
});

test('a non-image body still meets the JSON-only guard', async () => {
	const response = await handleRequest(
		photoRequest('PUT', { body: JPEG, type: 'text/plain' }),
		env
	);
	assert.equal(response.status, 415);
});

test('a foreign site cannot upload', async () => {
	const response = await handleRequest(
		photoRequest('PUT', { body: JPEG, type: 'image/jpeg', origin: 'https://evil.example' }),
		env
	);
	assert.equal(response.status, 403);
});

test('another account cannot read the photo', async () => {
	await handleRequest(photoRequest('PUT', { body: JPEG, type: 'image/jpeg' }), env);
	const response = await handleRequest(
		photoRequest('GET', { cookie: 'ez_mini_device_id=device-b' }),
		env
	);
	assert.notEqual(response.status, 200);
});

test('without the bucket binding, uploads say storage is not set up', async () => {
	env.PHOTOS = undefined;
	const response = await handleRequest(
		photoRequest('PUT', { body: JPEG, type: 'image/jpeg' }),
		env
	);
	assert.equal(response.status, 503);
});

test('deleting a photo moves it to the bin, where the lifecycle rule erases it', async () => {
	await handleRequest(photoRequest('PUT', { body: JPEG, type: 'image/jpeg' }), env);
	const response = await handleRequest(photoRequest('DELETE'), env);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { id: PHOTO_ID, trashed: true });
	assert.ok(!bucket.objects.has(photoKey('user-a', PHOTO_ID)));
	assert.ok(bucket.objects.has(trashKey('user-a', PHOTO_ID)));
	assert.match(trashKey('user-a', PHOTO_ID), /^trash\//);
});

test('a photo another journey entry still shows stays put', async () => {
	await handleRequest(photoRequest('PUT', { body: JPEG, type: 'image/jpeg' }), env);
	journeyTexts = [`Lunch\n![](photo:${PHOTO_ID})`];
	const response = await handleRequest(photoRequest('DELETE'), env);
	assert.deepEqual(await response.json(), { id: PHOTO_ID, trashed: false, inUse: true });
	assert.ok(bucket.objects.has(photoKey('user-a', PHOTO_ID)));
});

test('reading a binned photo takes it back out of the bin', async () => {
	await handleRequest(photoRequest('PUT', { body: JPEG, type: 'image/jpeg' }), env);
	await handleRequest(photoRequest('DELETE'), env);
	const get = await handleRequest(photoRequest('GET'), env);
	assert.equal(get.status, 200);
	assert.deepEqual(new Uint8Array(await get.arrayBuffer()), JPEG);
	assert.ok(bucket.objects.has(photoKey('user-a', PHOTO_ID)));
	assert.ok(!bucket.objects.has(trashKey('user-a', PHOTO_ID)));
});

test('uploading again empties the bin copy', async () => {
	await handleRequest(photoRequest('PUT', { body: JPEG, type: 'image/jpeg' }), env);
	await handleRequest(photoRequest('DELETE'), env);
	const put = await handleRequest(photoRequest('PUT', { body: JPEG, type: 'image/jpeg' }), env);
	assert.equal(put.status, 201);
	assert.ok(!bucket.objects.has(trashKey('user-a', PHOTO_ID)));
});

test('deleting a photo that is not there is fine', async () => {
	const response = await handleRequest(photoRequest('DELETE'), env);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { id: PHOTO_ID, trashed: false });
});

test('image signatures', () => {
	assert.ok(hasImageSignature(JPEG, 'image/jpeg'));
	assert.ok(!hasImageSignature(JPEG, 'image/png'));
	const webp = new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ');
	assert.ok(hasImageSignature(webp, 'image/webp'));
});

/** Someone who only has the link: a device with no session. */
const FRIEND = {
	at: `/links/${PAGE_ID}`,
	cookie: 'ez_mini_device_id=device-friend',
	linkKey: LINK_KEY
};

test('a friend with an edit link adds a photo that the page’s owner reads as their own', async () => {
	access = { role: 'edit', shows: false };
	const put = await handleRequest(
		photoRequest('PUT', { ...FRIEND, body: JPEG, type: 'image/jpeg' }),
		env
	);
	assert.equal(put.status, 201);
	assert.ok(bucket.objects.has(photoKey('user-owner', PHOTO_ID)));
	assert.equal(accessCalls[0]!.token, 'Bearer publishable');
	assert.equal(accessCalls[0]!.body.p_photo_id, PHOTO_ID);
	assert.match(String(accessCalls[0]!.body.p_key_hash), /^[0-9a-f]{64}$/);

	await putSession(env, {
		sessionId: 'session-owner',
		deviceId: 'device-owner',
		userId: 'user-owner',
		email: 'owner@example.com',
		supabaseAccessToken: 'access-session-owner',
		supabaseRefreshToken: 'refresh-session-owner',
		expiresAt: Math.floor(Date.now() / 1000) + 3600,
		createdAt: 1,
		lastUsedAt: 1
	});
	const get = await handleRequest(
		photoRequest('GET', {
			cookie: 'ez_mini_device_id=device-owner; ez_mini_active_session_id=session-owner'
		}),
		env
	);
	assert.equal(get.status, 200);
	assert.deepEqual(new Uint8Array(await get.arrayBuffer()), JPEG);
});

test('whoever may read a page reads the photos it shows, and no other photo of its owner', async () => {
	bucket.objects.set(photoKey('user-owner', PHOTO_ID), { bytes: JPEG, contentType: 'image/jpeg' });
	for (const how of [FRIEND, { at: `/pages/${PAGE_ID}` }]) {
		access = { role: 'view', shows: true };
		const shown = await handleRequest(photoRequest('GET', how), env);
		assert.equal(shown.status, 200, how.at);
		assert.deepEqual(new Uint8Array(await shown.arrayBuffer()), JPEG);
		assert.equal(shown.headers.get('cache-control'), 'private, no-store');

		access = { role: 'edit', shows: false };
		assert.equal((await handleRequest(photoRequest('GET', how), env)).status, 404, how.at);

		access = null;
		assert.equal((await handleRequest(photoRequest('GET', how), env)).status, 404, how.at);
	}
});

test('reading a page adds no photo, and nobody but the owner bins or replaces one', async () => {
	access = { role: 'view', shows: true };
	const viewer = { ...FRIEND, body: JPEG, type: 'image/jpeg' };
	assert.equal((await handleRequest(photoRequest('PUT', viewer), env)).status, 403);
	assert.equal(bucket.objects.size, 0);

	access = { role: 'edit', shows: true };
	bucket.objects.set(photoKey('user-owner', PHOTO_ID), { bytes: JPEG, contentType: 'image/jpeg' });
	const other = new Uint8Array([...JPEG, 9, 9]);
	assert.equal(
		(await handleRequest(photoRequest('PUT', { ...FRIEND, body: other, type: 'image/jpeg' }), env))
			.status,
		200
	);
	assert.equal((await handleRequest(photoRequest('DELETE', FRIEND), env)).status, 405);
	assert.deepEqual(bucket.objects.get(photoKey('user-owner', PHOTO_ID))!.bytes, JPEG);
});

test('a page’s photos need the page’s link or an account', async () => {
	access = { role: 'edit', shows: true };
	const noLink = { at: `/links/${PAGE_ID}`, cookie: 'ez_mini_device_id=device-friend' };
	const signedOut = { at: `/pages/${PAGE_ID}`, cookie: 'ez_mini_device_id=device-friend' };
	assert.equal((await handleRequest(photoRequest('GET', noLink), env)).status, 404);
	assert.equal((await handleRequest(photoRequest('GET', signedOut), env)).status, 401);
	assert.equal(accessCalls.length, 0);
});
