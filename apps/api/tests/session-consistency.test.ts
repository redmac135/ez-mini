// Cloudflare KV is eventually consistent: a new session key can be missing from list(), or
// from get(), for a while after put(). Signing in must not look signed out because of it.
// With the DEVICE_SESSIONS Durable Object, sessions are read from it and KV's lag does not show.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DeviceSessions, handleRequest, type Env } from '../src/index.ts';

type Lag = 'none' | 'list' | 'get';

class LaggingKv {
	private values = new Map<string, string>();
	private hidden = new Set<string>();
	private readonly lag: Lag;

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

	/** The write has now reached this location. */
	settle() {
		this.hidden.clear();
	}
}

/** Durable Object storage kept in memory, one object per name, as the runtime does. */
function deviceSessionsNamespace(env: Env) {
	const objects = new Map<string, DeviceSessions>();
	return {
		idFromName: (name: string) => name,
		get(id: string) {
			let object = objects.get(id);
			if (!object) {
				const values = new Map<string, unknown>();
				const storage = {
					get: async (key: string) => structuredClone(values.get(key)),
					put: async (key: string, value: unknown) => void values.set(key, structuredClone(value)),
					delete: async (key: string) => values.delete(key),
					list: async ({ prefix }: { prefix: string }) =>
						new Map(
							[...values]
								.filter(([key]) => key.startsWith(prefix))
								.map(([key, value]) => [key, structuredClone(value)])
						)
				};
				const state = { storage, blockConcurrencyWhile: (run: () => Promise<void>) => run() };
				object = new DeviceSessions(state as unknown as DurableObjectState, env);
				objects.set(id, object);
			}
			return { fetch: (request: Request) => object!.fetch(request) };
		}
	} as unknown as DurableObjectNamespace;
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
function browser(lag: Lag, { durable = false } = {}) {
	const kv = new LaggingKv(lag);
	const env = {
		SESSIONS: kv,
		SUPABASE_URL: 'https://supabase.example.test',
		SUPABASE_PUBLISHABLE_KEY: 'publishable',
		CORS_ORIGINS: APP,
		COOKIE_DOMAIN: '.ethanzhao.ca'
	} as unknown as Env;
	if (durable) env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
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
		/** A Worker version with device session storage takes over this KV and cookie jar. */
		deploySessionStorage: () => {
			env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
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

for (const lag of ['none', 'list'] as const) {
	const label = lag === 'none' ? 'consistent KV' : 'KV list() lagging';

	test(`email-code sign-in reports the new session with ${label}`, async () => {
		const client = browser(lag);
		assertSignedIn(await client.signInWithCode());
		assertSignedIn(await client.session());
		assertSignedIn(await client.session('/auth/accounts'));
		assert.equal(client.signedInCookie(), true);
	});

	test(`provider sign-in reports the new session with ${label}`, async () => {
		const client = browser(lag);
		await client.signInWithProvider();
		assertSignedIn(await client.session());
		assertSignedIn(await client.session('/auth/accounts'));
	});
}

test('a session KV cannot read yet keeps its cookie and appears once KV catches up', async () => {
	const client = browser('get');
	await client.signInWithProvider();
	assert.equal((await client.session()).activeSession, null);
	assert.equal((await client.session('/auth/accounts')).activeSession, null);
	assert.equal(client.signedInCookie(), true);

	client.kv.settle();
	assertSignedIn(await client.session());
});

for (const lag of ['list', 'get'] as const) {
	const label = `KV ${lag}() lagging`;

	test(`with device session storage, email-code sign-in is visible at once with ${label}`, async () => {
		const client = browser(lag, { durable: true });
		assertSignedIn(await client.signInWithCode());
		assertSignedIn(await client.session());
		assertSignedIn(await client.session('/auth/accounts'));
	});

	test(`with device session storage, provider sign-in is visible at once with ${label}`, async () => {
		const client = browser(lag, { durable: true });
		await client.signInWithProvider();
		assertSignedIn(await client.session());
		assertSignedIn(await client.session('/auth/accounts'));
	});

	test(`with device session storage, switching accounts works at once with ${label}`, async () => {
		const client = browser(lag, { durable: true });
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

	test(`with device session storage, signing out ends the session at once with ${label}`, async () => {
		const client = browser(lag, { durable: true });
		await client.signInWithCode();
		const body = (await (await client.call('/auth/logout', {})).json()) as SessionBody;
		assert.equal(body.activeSession, null);
		assert.deepEqual(body.sessions, []);
		assert.equal(client.signedInCookie(), false);
		assert.deepEqual(client.signedOut, [`access-${user.id}`]);
		client.kv.settle();
		assert.deepEqual((await client.session()).sessions, []);
	});
}

test('signing out while KV list() lags ends the session that list() does not show yet', async () => {
	const client = browser('list');
	await client.signInWithCode();
	const body = (await (await client.call('/auth/logout', {})).json()) as SessionBody;
	assert.equal(body.activeSession, null);
	assert.equal(client.signedInCookie(), false);
	assert.deepEqual(client.signedOut, [`access-${user.id}`]);
	client.kv.settle();
	assert.deepEqual((await client.session()).sessions, []);
});

test('sessions saved to KV before device session storage existed stay signed in', async () => {
	const client = browser('none');
	await client.signInWithCode();
	await client.signInWithCode(otherUser.email);
	client.deploySessionStorage();

	const body = await client.session();
	assert.equal(body.activeSession?.userId, otherUser.id);
	assert.deepEqual(body.sessions.map((session) => session.userId).sort(), [user.id, otherUser.id]);
	await client.call('/auth/logout', {});
	assert.deepEqual(
		(await client.session()).sessions.map((session) => session.userId),
		[user.id]
	);
});
