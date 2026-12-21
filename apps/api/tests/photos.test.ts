import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, type Env } from '../src/index.ts';
import { putSession } from '../src/auth/session-store.ts';
import { hasImageSignature, photoKey } from '../src/photos/routes.ts';
import { deviceSessionsNamespace } from './device-sessions-fake.ts';

// Intent: photos in journey entries and Blank pages upload to R2 under the signed-in account's
// own prefix, only real images are accepted, and nobody without that session can read them.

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
		return {
			size: object.bytes.byteLength,
			httpMetadata: { contentType: object.contentType },
			body: new Blob([object.bytes as Uint8Array<ArrayBuffer>]).stream()
		};
	}
	async put(key: string, value: ArrayBuffer, options: { httpMetadata: { contentType: string } }) {
		this.objects.set(key, {
			bytes: new Uint8Array(value),
			contentType: options.httpMetadata.contentType
		});
	}
}

const PHOTO_ID = 'a1b2c3d4e5f6g7h8i9j0';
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
	init: { body?: Uint8Array; type?: string; cookie?: string; origin?: string } = {}
) {
	const headers = new Headers({
		cookie: init.cookie ?? 'ez_mini_device_id=device-a; ez_mini_active_session_id=session-a'
	});
	if (init.type) headers.set('content-type', init.type);
	headers.set('origin', init.origin ?? 'https://journey.ethanzhao.ca');
	return new Request(`https://mini.api.ethanzhao.ca/v1/photos/${PHOTO_ID}`, {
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

test('image signatures', () => {
	assert.ok(hasImageSignature(JPEG, 'image/jpeg'));
	assert.ok(!hasImageSignature(JPEG, 'image/png'));
	const webp = new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ');
	assert.ok(hasImageSignature(webp, 'image/webp'));
});
