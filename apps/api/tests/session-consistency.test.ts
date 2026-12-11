// Cloudflare KV is eventually consistent: a new session key can be missing from list(), or
// from get(), for a while after put(). Signing in must not look signed out because of it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest, type Env } from '../src/index.ts';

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

const API = 'https://mini.api.ethanzhao.ca/v1';
const APP = 'https://blank.ethanzhao.ca';
const user = { id: 'user-1', email: 'person@example.test', user_metadata: {} };
const supabaseSession = () => ({
	access_token: 'access',
	refresh_token: 'refresh',
	expires_at: Math.floor(Date.now() / 1000) + 3600,
	user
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
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		if (url.pathname === '/auth/v1/authorize') {
			return new Response(null, {
				status: 302,
				headers: { location: 'https://provider.example.test/' }
			});
		}
		if (url.pathname === '/auth/v1/user') return Response.json(user);
		return Response.json(supabaseSession());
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
		signedInCookie: () => cookies.has('ez_mini_active_session_id'),
		async session(path = '/auth/session') {
			return (await (await call(path)).json()) as SessionBody;
		},
		async signInWithCode() {
			const response = await call('/auth/verify', { email: user.email, token: '12345678' });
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
	activeSession: { userId: string } | null;
	sessions: { userId: string; active: boolean }[];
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
