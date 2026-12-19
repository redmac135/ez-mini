import test from 'node:test';
import assert from 'node:assert/strict';
import {
	APP_SYNC_PROTOCOLS,
	API_MIN_PROTOCOL_HEADER,
	API_PROTOCOL_HEADER,
	API_VERSION_HEADER,
	CLIENT_HEADER,
	CLIENT_PROTOCOL_HEADER,
	DATABASE_MIGRATION,
	LATEST_CLIENT_HEADER,
	MIN_SYNC_PROTOCOL_VERSION,
	RELEASE_VERSION,
	SYNC_PROTOCOL_VERSION,
	clientVersionHeaders
} from '@ez/version';
import { handleRequest, type Env } from '../src/index.ts';
import { ApiError } from '../src/http/errors.ts';
import { assertCompatibleClient } from '../src/http/versioning.ts';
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
	async list() {
		return { keys: [] };
	}
}

function createEnv() {
	const env = {
		SESSIONS: new MemoryKv(),
		SUPABASE_URL: 'https://supabase.example.test',
		SUPABASE_PUBLISHABLE_KEY: 'publishable',
		CORS_ORIGINS: 'https://blank.ethanzhao.ca'
	} as unknown as Env;
	env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
	return env;
}

function failOnNetwork(t: { after(fn: () => void): void }) {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async () => {
		throw new Error('The version gate must not reach Supabase.');
	}) as typeof fetch;
	t.after(() => {
		globalThis.fetch = originalFetch;
	});
}

test('GET /version reports the Worker release, protocol range, and database migration', async (t) => {
	failOnNetwork(t);
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/version'),
		createEnv()
	);

	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		worker: RELEASE_VERSION,
		syncProtocol: { current: SYNC_PROTOCOL_VERSION, minimum: MIN_SYNC_PROTOCOL_VERSION },
		appSyncProtocols: APP_SYNC_PROTOCOLS,
		latestClient: RELEASE_VERSION,
		databaseMigration: DATABASE_MIGRATION
	});
	assert.equal(response.headers.get('set-cookie'), null);
});

test('every API response names the Worker version and the latest client', async () => {
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/auth/session'),
		createEnv()
	);

	assert.equal(response.headers.get(API_VERSION_HEADER), RELEASE_VERSION);
	assert.equal(response.headers.get(API_PROTOCOL_HEADER), String(SYNC_PROTOCOL_VERSION));
	assert.equal(response.headers.get(API_MIN_PROTOCOL_HEADER), String(MIN_SYNC_PROTOCOL_VERSION));
	assert.equal(response.headers.get(LATEST_CLIENT_HEADER), RELEASE_VERSION);
});

test('CORS lets app origins send version headers and read the API version headers', async () => {
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/pages/sync', {
			method: 'OPTIONS',
			headers: {
				origin: 'https://blank.ethanzhao.ca',
				'access-control-request-headers': `${CLIENT_HEADER},${CLIENT_PROTOCOL_HEADER}`
			}
		}),
		createEnv()
	);

	const allowed = (response.headers.get('access-control-allow-headers') ?? '').split(',');
	const exposed = (response.headers.get('access-control-expose-headers') ?? '').split(',');
	assert.equal(response.status, 204);
	assert.ok(allowed.includes(CLIENT_HEADER));
	assert.ok(allowed.includes(CLIENT_PROTOCOL_HEADER));
	assert.ok(allowed.includes('content-type'));
	assert.ok(exposed.includes(API_VERSION_HEADER));
	assert.ok(exposed.includes(LATEST_CLIENT_HEADER));
	assert.ok(Number(response.headers.get('access-control-max-age')) > 0);
});

test('current clients pass the version gate and still need a session', async (t) => {
	failOnNetwork(t);
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/pages/feed', {
			headers: clientVersionHeaders('blank')
		}),
		createEnv()
	);

	assert.equal(response.status, 401);
});

test('clients without version headers keep the legacy protocol and still need a session', async (t) => {
	failOnNetwork(t);
	for (const path of ['/v1/pages/feed', '/v1/repeat/habits', '/v1/journey/entries']) {
		const response = await handleRequest(
			new Request(`https://mini.api.ethanzhao.ca${path}`),
			createEnv()
		);
		assert.equal(response.status, 401, path);
	}
});

test('clients newer than the Worker get a retryable outdated-API error before any data access', async (t) => {
	failOnNetwork(t);
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/repeat/habits', {
			headers: { [CLIENT_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION + 1) }
		}),
		createEnv()
	);
	const body = (await response.json()) as { code: string; error: string };

	assert.equal(response.status, 503);
	assert.equal(body.code, 'api_outdated');
	assert.match(body.error, /saved on this device/);
});

test('malformed version headers are rejected before any data access', async (t) => {
	failOnNetwork(t);
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/journey/entries', {
			headers: { [CLIENT_HEADER]: 'journey@latest' }
		}),
		createEnv()
	);

	assert.equal(response.status, 400);
});

test('account routes ignore the sync protocol so unsupported clients can still sign out', async () => {
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/auth/session', {
			headers: { [CLIENT_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION + 1) }
		}),
		createEnv()
	);

	assert.equal(response.status, 200);
});

test('unsupported clients get a 426 that names the latest client and keeps drafts local', () => {
	const request = new Request('https://mini.api.ethanzhao.ca/v1/pages/sync', {
		headers: { [CLIENT_HEADER]: 'blank@0.0.1', [CLIENT_PROTOCOL_HEADER]: '1' }
	});

	assert.throws(
		() => assertCompatibleClient(request, { current: 3, minimum: 2 }),
		(error: unknown) =>
			error instanceof ApiError &&
			error.status === 426 &&
			/Reload the app to update/.test(error.message) &&
			/saved on this device/.test(error.message) &&
			error.details?.code === 'client_unsupported' &&
			error.details?.minimumSyncProtocol === 2 &&
			error.details?.latestClient === RELEASE_VERSION
	);
});

test("responses to a Blank request carry Blank's protocol range, not the default one", async () => {
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/auth/session', {
			headers: clientVersionHeaders('blank')
		}),
		createEnv()
	);
	assert.equal(response.headers.get(API_PROTOCOL_HEADER), String(APP_SYNC_PROTOCOLS.blank.current));
	assert.equal(
		response.headers.get(API_MIN_PROTOCOL_HEADER),
		String(APP_SYNC_PROTOCOLS.blank.minimum)
	);
});

test('the current Blank passes the gate; Blank before protocol 4 gets an update-required 426', async (t) => {
	failOnNetwork(t);
	const current = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/pages/feed', {
			headers: clientVersionHeaders('blank')
		}),
		createEnv()
	);
	assert.equal(current.status, 401);
	for (const protocol of ['2', '3']) {
		const response = await handleRequest(
			new Request('https://mini.api.ethanzhao.ca/v1/pages/feed', {
				headers: { [CLIENT_HEADER]: 'blank@0.2.0', [CLIENT_PROTOCOL_HEADER]: protocol }
			}),
			createEnv()
		);
		assert.equal(response.status, 426, protocol);
	}
});

test('a protocol one app speaks is not served to another app that does not', async (t) => {
	failOnNetwork(t);
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/repeat/habits', {
			headers: {
				[CLIENT_HEADER]: 'repeat@0.2.0',
				[CLIENT_PROTOCOL_HEADER]: String(APP_SYNC_PROTOCOLS.blank.current)
			}
		}),
		createEnv()
	);
	assert.equal(response.status, 503);
});

test('a Blank-only minimum refuses the released Blank with a 426 and leaves the other apps alone', () => {
	const blank = new Request('https://mini.api.ethanzhao.ca/v1/pages/sync', {
		headers: { [CLIENT_HEADER]: 'blank@0.2.0', [CLIENT_PROTOCOL_HEADER]: '2' }
	});
	assert.throws(
		() => assertCompatibleClient(blank, { current: 3, minimum: 3 }),
		(error: unknown) =>
			error instanceof ApiError &&
			error.status === 426 &&
			error.details?.code === 'client_unsupported' &&
			error.details?.minimumSyncProtocol === 3
	);
	const repeat = new Request('https://mini.api.ethanzhao.ca/v1/repeat/habits', {
		headers: { [CLIENT_HEADER]: 'repeat@0.2.0', [CLIENT_PROTOCOL_HEADER]: '2' }
	});
	assert.equal(assertCompatibleClient(repeat).status, 'compatible');
});
