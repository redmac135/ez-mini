// Cloudflare KV is eventually consistent: a key can be missing from list(), or from get(),
// for a while after put(). Sessions live in the DEVICE_SESSIONS Durable Object, so a sign-in
// is visible to the next request whatever KV does. KV still holds sessions saved before it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { legacySessionKey } from '../src/auth/device-sessions.ts';
import { handleRequest, type Env } from '../src/index.ts';
import { deviceSessionsNamespace } from './device-sessions-fake.ts';

type Lag = 'none' | 'list' | 'get';

class LaggingKv {
	private values = new Map<string, string>();
	private hidden = new Set<string>();
	private readonly lag: Lag;
	/** How often `list()` was called, and whether it now fails, as it does past the daily limit. */
	lists = 0;
	failing = false;

	constructor(lag: Lag) {
		this.lag = lag;
	}

	async get(key: string, type?: 'json') {
		const value = this.lag === 'get' && this.hidden.has(key) ? null : this.values.get(key);
		if (value === undefined || value === null) return null;
		return type === 'json' ? JSON.parse(value) : value;
	}

	async put(key: string, value: string) {
		if (!this.values.has(key) && key.includes(':session:')) this.hidden.add(key);
		this.values.set(key, value);
	}

	async delete(key: string) {
		this.values.delete(key);
		this.hidden.delete(key);
	}

	async list({ prefix }: { prefix?: string }) {
		this.lists += 1;
		if (this.failing) throw new Error('KV list() limit exceeded for the day.');
		return {
			keys: [...this.values.keys()]
				.filter((key) => !prefix || key.startsWith(prefix))
				.filter((key) => !(this.lag === 'list' && this.hidden.has(key)))
				.map((name) => ({ name }))
		};
	}

	keys() {
		return [...this.values.keys()];
	}
}

const API = 'https://mini.api.ethanzhao.ca/v1';
const APP = 'https://blank.ethanzhao.ca';
const user = { id: 'user-1', email: 'person@example.test', user_metadata: {} };
const otherUser = { id: 'user-2', email: 'other@example.test', user_metadata: {} };
const supabaseSession = (signedIn: typeof user) => ({
	access_token: `access-${signedIn.id}`,
	refresh_token: 'refresh',
	expires_at: Math.floor(Date.now() / 1000) + 3600,
	user: signedIn
});

/** One browser talking to the API: it keeps the cookies the API sets and clears. */
function browser(lag: Lag) {
	const kv = new LaggingKv(lag);
	const env = {
		SESSIONS: kv,
		SUPABASE_URL: 'https://supabase.example.test',
		SUPABASE_PUBLISHABLE_KEY: 'publishable',
		CORS_ORIGINS: APP,
		COOKIE_DOMAIN: '.ethanzhao.ca'
	} as unknown as Env;
	const deviceSessions = deviceSessionsNamespace(env);
	env.DEVICE_SESSIONS = deviceSessions;
	const signedOut: string[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		if (url.pathname === '/auth/v1/authorize') {
			return new Response(null, {
				status: 302,
				headers: { location: 'https://provider.example.test/' }
			});
		}
		const token = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '');
		if (url.pathname === '/auth/v1/user')
			return Response.json(token === `access-${otherUser.id}` ? otherUser : user);
		if (url.pathname === '/auth/v1/logout') {
			signedOut.push(token ?? '');
			return new Response(null, { status: 204 });
		}
		if (url.pathname === '/auth/v1/verify') {
			const { email } = JSON.parse(String(init?.body)) as { email: string };
			return Response.json(supabaseSession(email === otherUser.email ? otherUser : user));
		}
		return Response.json(supabaseSession(user));
	}) as typeof fetch;

	const cookies = new Map<string, string>();
	async function call(path: string, body?: unknown) {
		const response = await handleRequest(
			new Request(`${API}${path}`, {
				method: body === undefined ? 'GET' : 'POST',
				headers: {
					origin: APP,
					cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
					...(body === undefined ? {} : { 'content-type': 'application/json' })
				},
				body: body === undefined ? undefined : JSON.stringify(body)
			}),
			env
		);
		for (const header of response.headers.getSetCookie()) {
			const [name = '', value = ''] = header.split(';')[0]!.split('=');
			if (/Max-Age=0/.test(header)) cookies.delete(name);
			else cookies.set(name, value);
		}
		return response;
	}

	return {
		kv,
		call,
		signedOut,
		deviceSessions,
		deviceId: () => cookies.get('ez_mini_device_id')!,
		/** A sign-in the previous Worker saved to KV only. */
		async savedByPreviousWorker(signedIn: typeof user) {
			const deviceId = cookies.get('ez_mini_device_id') ?? crypto.randomUUID();
			cookies.set('ez_mini_device_id', deviceId);
			const sessionId = `legacy-${signedIn.id}`;
			await kv.put(
				legacySessionKey(deviceId, sessionId),
				JSON.stringify({
					sessionId,
					deviceId,
					userId: signedIn.id,
					email: signedIn.email,
					supabaseAccessToken: `access-${signedIn.id}`,
					supabaseRefreshToken: 'refresh',
					expiresAt: Math.floor(Date.now() / 1000) + 3600,
					createdAt: 1,
					lastUsedAt: 1
				})
			);
			cookies.set('ez_mini_active_session_id', sessionId);
			return sessionId;
		},
		signedInCookie: () => cookies.has('ez_mini_active_session_id'),
		async session(path = '/auth/session') {
			return (await (await call(path)).json()) as SessionBody;
		},
		async signInWithCode(email = user.email) {
			const response = await call('/auth/verify', { email, token: '12345678' });
			return (await response.json()) as SessionBody;
		},
		async signInWithProvider() {
			await call(`/auth/oauth/start?provider=github&return_to=${encodeURIComponent(APP)}`);
			const flowKey = kv.keys().find((key) => key.startsWith('oauth-flow:'))!;
			const flow = flowKey.slice('oauth-flow:'.length);
			const callback = await call(`/auth/oauth/callback?flow=${flow}&code=synthetic`);
			assert.equal(new URL(callback.headers.get('location')!).searchParams.get('oauth'), 'success');
		}
	};
}

type SessionBody = {
	activeSession: { userId: string; sessionId: string } | null;
	sessions: { userId: string; sessionId: string; active: boolean }[];
};

function assertSignedIn(body: SessionBody) {
	assert.equal(body.activeSession?.userId, user.id);
	assert.deepEqual(
		body.sessions.map((session) => [session.userId, session.active]),
		[[user.id, true]]
	);
}

const DAY = 24 * 60 * 60 * 1000;

/** Runs a step with the clock moved forward. */
async function later<T>(ms: number, step: () => Promise<T>) {
	const now = Date.now;
	const at = now() + ms;
	Date.now = () => at;
	try {
		return await step();
	} finally {
		Date.now = now;
	}
}

for (const lag of ['none', 'list', 'get'] as const) {
	const label = lag === 'none' ? 'consistent KV' : `KV ${lag}() lagging`;

	test(`email-code sign-in is visible at once with ${label}`, async () => {
		const client = browser(lag);
		assertSignedIn(await client.signInWithCode());
		assertSignedIn(await client.session());
		assertSignedIn(await client.session('/auth/accounts'));
		assert.equal(client.signedInCookie(), true);
	});

	test(`provider sign-in is visible at once with ${label}`, async () => {
		const client = browser(lag);
		await client.signInWithProvider();
		assertSignedIn(await client.session());
		assertSignedIn(await client.session('/auth/accounts'));
	});

	test(`switching accounts works at once with ${label}`, async () => {
		const client = browser(lag);
		const first = (await client.signInWithCode()).activeSession!;
		const second = await client.signInWithCode(otherUser.email);
		assert.equal(second.activeSession?.userId, otherUser.id);
		assert.deepEqual(second.sessions.map((session) => session.userId).sort(), [
			user.id,
			otherUser.id
		]);

		const switched = (await (
			await client.call('/auth/switch', { sessionId: first.sessionId })
		).json()) as SessionBody;
		assert.equal(switched.activeSession?.userId, user.id);
		assert.equal((await client.session()).activeSession?.userId, user.id);
	});

	test(`signing out ends the session at once with ${label}`, async () => {
		const client = browser(lag);
		await client.signInWithCode();
		const body = (await (await client.call('/auth/logout', {})).json()) as SessionBody;
		assert.equal(body.activeSession, null);
		assert.deepEqual(body.sessions, []);
		assert.equal(client.signedInCookie(), false);
		assert.deepEqual(client.signedOut, [`access-${user.id}`]);
		assert.deepEqual((await client.session()).sessions, []);
	});
}

test('a session the previous Worker saved to KV stays signed in, and signing out removes it from KV', async () => {
	const client = browser('none');
	await client.savedByPreviousWorker(user);
	assertSignedIn(await client.session());

	await client.call('/auth/logout', {});
	assert.deepEqual(
		client.kv.keys().filter((key) => key.includes(':session:')),
		[],
		'it cannot be copied in again'
	);
	assert.deepEqual((await client.session()).sessions, []);
});

test('KV is listed once for a device, signed in or not', async () => {
	const visitor = browser('none');
	await visitor.session();
	await visitor.session();
	await visitor.session('/auth/accounts');
	assert.equal(visitor.kv.lists, 1);
	assertSignedIn(await visitor.signInWithCode());
	assert.equal(visitor.kv.lists, 1);

	const returning = browser('none');
	await returning.savedByPreviousWorker(user);
	assertSignedIn(await returning.session());
	assertSignedIn(await returning.session());
	assert.equal(returning.kv.lists, 1);
});

test('a KV list that fails is tried again, and the session it holds stays signed in', async () => {
	const client = browser('none');
	await client.savedByPreviousWorker(user);
	client.kv.failing = true;
	await client.call('/auth/session').catch(() => {});
	assert.equal(client.signedInCookie(), true);

	client.kv.failing = false;
	assertSignedIn(await client.session());
});

test('a session expires 90 days after its last use and its object is then deleted', async () => {
	const client = browser('none');
	await client.signInWithCode();
	const storage = () => client.deviceSessions.storage(client.deviceId())!;

	await later(89 * DAY, () => client.deviceSessions.runDueAlarms());
	assert.ok(storage().values.size > 0, 'still kept the day before');

	await later(90 * DAY + 1000, async () => {
		await client.deviceSessions.runDueAlarms();
		assert.equal(storage().values.size, 0);
		assert.equal(storage().alarm, null);
		assert.equal((await client.session()).activeSession, null);
	});
	assert.equal(client.signedInCookie(), false);
});

test('signing in again keeps a session past its first 90 days', async () => {
	const client = browser('none');
	await client.signInWithCode();
	await later(60 * DAY, () => client.signInWithCode());

	await later(91 * DAY, async () => {
		await client.deviceSessions.runDueAlarms();
		assertSignedIn(await client.session());
	});
});

test('a signed-out device keeps nothing once its alarm runs', async () => {
	const client = browser('none');
	await client.signInWithCode();
	await client.call('/auth/logout', {});

	await later(90 * DAY + 1000, () => client.deviceSessions.runDueAlarms());
	assert.equal(client.deviceSessions.storage(client.deviceId())!.values.size, 0);
});

test('a visitor without a session keeps nothing once the alarm runs', async () => {
	const client = browser('none');
	assert.deepEqual((await client.session()).sessions, []);
	const storage = client.deviceSessions.storage(client.deviceId())!;
	assert.deepEqual([...storage.values.keys()], ['imported-kv']);

	await later(90 * DAY + 1000, () => client.deviceSessions.runDueAlarms());
	assert.equal(storage.values.size, 0);
	assert.equal(storage.alarm, null);
});
