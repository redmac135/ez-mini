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

const deviceId = 'header-device';
const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable'
} as unknown as Env;

async function addSession(sessionId: string, userId: string, token: string, device = deviceId) {
	await env.SESSIONS.put(
		legacySessionKey(device, sessionId),
		JSON.stringify({
			sessionId,
			deviceId: device,
			userId,
			email: `${userId}@example.test`,
			username: userId,
			supabaseAccessToken: token,
			supabaseRefreshToken: `refresh-${token}`,
			expiresAt: Math.floor(Date.now() / 1000) + 3600,
			createdAt: 1,
			lastUsedAt: 1
		})
	);
}

test.beforeEach(async () => {
	env.SESSIONS = new MemoryKv() as unknown as KVNamespace;
	env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
	await addSession('session-a', 'user-a', 'access-a');
	await addSession('session-b', 'user-b', 'access-b');
});

function settingsRequest(headers: Record<string, string>, path = '/v1/settings') {
	return handleRequest(
		new Request(`https://mini.api.ethanzhao.ca${path}`, {
			headers: {
				cookie: `ez_mini_device_id=${deviceId}; ez_mini_active_session_id=session-a`,
				...headers
			}
		}),
		env
	);
}

function recordAuthorization() {
	const seen: Array<string | null> = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		seen.push(request.headers.get('authorization'));
		return Response.json([]);
	}) as typeof fetch;
	return seen;
}

test('a data request acts as the active session unless it names another of the device', async () => {
	const seen = recordAuthorization();
	await settingsRequest({});
	await settingsRequest({ 'x-ez-session': 'session-b' });
	assert.deepEqual(seen, ['Bearer access-a', 'Bearer access-b']);
});

test('a request cannot act as a session that is not on its device', async () => {
	await addSession('session-other', 'user-other', 'access-other', 'another-device');
	const seen = recordAuthorization();
	const response = await settingsRequest({ 'x-ez-session': 'session-other' });
	assert.equal(response.status, 401);
	assert.deepEqual(seen, []);
});

test('account routes ignore the header and always act as the active session', async () => {
	const seen: Array<string | null> = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		seen.push(request.headers.get('authorization'));
		return Response.json({
			id: 'user-a',
			email: 'user-a@example.test',
			identities: [],
			user_metadata: {}
		});
	}) as typeof fetch;
	await settingsRequest({ 'x-ez-session': 'session-b' }, '/v1/auth/profile');
	assert.ok(seen.length > 0);
	assert.ok(
		seen.every((value) => value === 'Bearer access-a'),
		'never the named session'
	);
});

test('preflight allows the session header from an allowed origin', async () => {
	const response = await handleRequest(
		new Request('https://mini.api.ethanzhao.ca/v1/settings', {
			method: 'OPTIONS',
			headers: { origin: 'https://blank.example.test', 'access-control-request-method': 'GET' }
		}),
		{ ...env, CORS_ORIGINS: 'https://blank.example.test' } as Env
	);
	assert.match(response.headers.get('access-control-allow-headers') ?? '', /x-ez-session/);
});
