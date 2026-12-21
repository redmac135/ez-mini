import test from 'node:test';
import assert from 'node:assert/strict';
import {
	AuthApiError,
	authFetch,
	configureAuth,
	createAuthClient,
	getAuthProviderLabel,
	getSession,
	isOAuthProvider,
	isUnauthorizedError,
	OAUTH_PROVIDERS
} from '../src/index.ts';

test('auth client sends credentials and normalizes API URL', async () => {
	const requests: Request[] = [];
	const client = createAuthClient({
		apiUrl: 'https://api.example.test/v1/',
		fetch: async (input, init) => {
			const request = new Request(input, init);
			requests.push(request);
			return Response.json({ sent: true });
		}
	});

	await client.login('a@example.com');

	assert.equal(requests[0]?.url, 'https://api.example.test/v1/auth/login');
	assert.equal(requests[0]?.credentials, 'include');
	assert.equal(requests[0]?.method, 'POST');
	assert.equal(requests[0]?.headers.get('content-type'), 'application/json');
});

test('public username endpoints exist only for clients that opt in', async () => {
	const requests: Request[] = [];
	const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		requests.push(new Request(input, init));
		return Response.json({ username: 'Bob Marley', usernameSlug: 'bob-marley' });
	};
	const defaultClient = createAuthClient({ apiUrl: 'https://api.example.test/v1', fetch });
	assert.equal(defaultClient.getUsername, undefined);
	assert.equal(defaultClient.updateUsername, undefined);

	const blankClient = createAuthClient({
		apiUrl: 'https://api.example.test/v1',
		fetch,
		publicUsername: true
	});
	await blankClient.getUsername?.();
	await blankClient.updateUsername?.('Bob Marley');
	assert.deepEqual(
		requests.map((request) => `${request.method} ${request.url}`),
		[
			'GET https://api.example.test/v1/auth/username',
			'PUT https://api.example.test/v1/auth/username'
		]
	);
	assert.deepEqual(await requests[1]?.json(), { username: 'Bob Marley' });
});

test('session lookup forwards an abort signal to fetch', async () => {
	let requestSignal: AbortSignal | null = null;
	const client = createAuthClient({
		apiUrl: 'https://api.example.test/v1',
		fetch: async (input, init) => {
			requestSignal = new Request(input, init).signal;
			return Response.json({ activeSession: null, sessions: [] });
		}
	});
	const controller = new AbortController();

	await client.getSession({ signal: controller.signal });

	assert.equal(requestSignal?.aborted, false);
	controller.abort();
	assert.equal(requestSignal?.aborted, true);
});

test('account listing requests the explicit account summary endpoint', async () => {
	let requestedUrl = '';
	const client = createAuthClient({
		apiUrl: 'https://api.example.test/v1',
		fetch: async (input) => {
			requestedUrl = String(input);
			return Response.json({ activeSession: null, sessions: [] });
		}
	});

	await client.getAccounts();

	assert.equal(requestedUrl, 'https://api.example.test/v1/auth/accounts');
});

test('auth client surfaces API error messages', async () => {
	const client = createAuthClient({
		apiUrl: 'https://api.example.test',
		fetch: async () => Response.json({ error: 'Invalid code.' }, { status: 400 })
	});

	await assert.rejects(() => client.verify('a@example.com', '12345678'), /Invalid code/);
	await assert.rejects(
		() => client.verify('a@example.com', '12345678'),
		(error) => error instanceof AuthApiError && error.status === 400
	);
});

test('auth client surfaces plain-text upstream failures without a JSON parse error', async () => {
	const client = createAuthClient({
		apiUrl: 'https://api.example.test',
		fetch: async () =>
			new Response('Supabase request failed with Cloudflare error 1016 (HTTP 530).', {
				status: 502,
				headers: { 'content-type': 'text/plain' }
			})
	});

	await assert.rejects(
		() => client.login('a@example.com'),
		(error) =>
			error instanceof AuthApiError &&
			error.status === 502 &&
			error.message.includes('Cloudflare error 1016') &&
			!error.message.includes('JSON')
	);
});

test('auth client exposes broadcast relay URL', () => {
	const client = createAuthClient({
		apiUrl: 'https://api.example.test/v1/',
		fetch: async () => Response.json({})
	});

	assert.equal(client.getBroadcastRelayUrl(), 'https://api.example.test/v1/auth/broadcast-frame');
});

test('auth client builds provider sign-in URL and sends authenticated identity-link requests', async () => {
	const requests: Request[] = [];
	const client = createAuthClient({
		apiUrl: 'https://api.example.test/v1',
		fetch: async (input, init) => {
			const request = new Request(input, init);
			requests.push(request);
			if (request.url.endsWith('/auth/identities')) {
				return Response.json({ identities: [] });
			}
			return Response.json({ authorizationUrl: 'https://github.com/login/oauth/authorize' });
		}
	});

	const signInUrl = new URL(
		client.getOAuthStartUrl?.('azure', 'https://blank.example.test/?from=login') ?? ''
	);
	assert.equal(signInUrl.origin, 'https://api.example.test');
	assert.equal(signInUrl.pathname, '/v1/auth/oauth/start');
	assert.equal(signInUrl.searchParams.get('provider'), 'azure');
	assert.equal(signInUrl.searchParams.get('return_to'), 'https://blank.example.test/?from=login');

	await client.beginOAuthLink?.('github', 'https://blank.example.test/');
	await client.getIdentities?.();
	await client.unlinkIdentity?.('identity/a');

	assert.equal(requests[0]?.method, 'POST');
	assert.deepEqual(await requests[0]?.json(), {
		provider: 'github',
		returnTo: 'https://blank.example.test/'
	});
	assert.equal(requests[0]?.credentials, 'include');
	assert.equal(requests[1]?.url, 'https://api.example.test/v1/auth/identities');
	assert.equal(requests[2]?.url, 'https://api.example.test/v1/auth/identities/identity%2Fa');
	assert.equal(requests[2]?.method, 'DELETE');
});

test('unauthorized helper recognizes expired session failures', () => {
	assert.equal(isUnauthorizedError(new AuthApiError(401, 'No active session.')), true);
	assert.equal(isUnauthorizedError(new Error('Session not found.')), true);
	assert.equal(isUnauthorizedError(new AuthApiError(500, 'No active session.')), false);
	assert.equal(isUnauthorizedError(new Error('Failed to fetch.')), false);
});

test('auth client appends logout query params and optional session body', async () => {
	const requests: Request[] = [];
	const client = createAuthClient({
		apiUrl: 'https://api.example.test/v1',
		fetch: async (input, init) => {
			const request = new Request(input, init);
			requests.push(request);
			return Response.json({ activeSession: null, sessions: [] });
		}
	});

	await client.logout({ all: true, sessionId: 'session-a' });

	assert.equal(requests[0]?.url, 'https://api.example.test/v1/auth/logout?all=true');
	assert.equal(requests[0]?.method, 'POST');
	assert.deepEqual(await requests[0]?.json(), { sessionId: 'session-a' });
});

test('auth client can return to anonymous mode without removing saved sessions', async () => {
	let request: Request | null = null;
	const client = createAuthClient({
		apiUrl: 'https://api.example.test/v1',
		fetch: async (input, init) => {
			request = new Request(input, init);
			return Response.json({ activeSession: null, sessions: [] });
		}
	});

	await client.useAnonymous();

	assert.equal(request?.url, 'https://api.example.test/v1/auth/anonymous');
	assert.equal(request?.method, 'POST');
	assert.equal(request?.credentials, 'include');
});

test('configured default client is used by package-level helpers', async () => {
	const requests: Request[] = [];
	configureAuth({
		apiUrl: 'https://api.example.test/v1',
		fetch: async (input, init) => {
			const request = new Request(input, init);
			requests.push(request);
			return Response.json({ activeSession: null, sessions: [] });
		}
	});

	await getSession();
	await authFetch('/pages');

	assert.equal(requests[0]?.url, 'https://api.example.test/v1/auth/session');
	assert.equal(requests[1]?.url, 'https://api.example.test/v1/pages');
	assert.equal(requests[1]?.credentials, 'include');
});

test('auth client requires a non-empty API URL', () => {
	assert.throws(() => createAuthClient({ apiUrl: '   ' }), /apiUrl is required/);
});

test('auth client adds its default headers to every request without overriding callers', async () => {
	const requests: Request[] = [];
	const client = createAuthClient({
		apiUrl: 'https://api.example.test/v1',
		headers: { 'x-ez-client': 'blank@1.2.3', 'x-ez-sync-protocol': '2' },
		fetch: async (input, init) => {
			requests.push(new Request(input, init));
			return Response.json({ sent: true });
		}
	});

	await client.login('a@example.com');
	await client.authFetch('/pages/sync', { headers: { 'x-ez-sync-protocol': '9' } });

	assert.equal(requests[0]?.headers.get('x-ez-client'), 'blank@1.2.3');
	assert.equal(requests[0]?.headers.get('x-ez-sync-protocol'), '2');
	assert.equal(requests[0]?.headers.get('content-type'), 'application/json');
	assert.equal(requests[1]?.headers.get('x-ez-client'), 'blank@1.2.3');
	assert.equal(requests[1]?.headers.get('x-ez-sync-protocol'), '9');
});

test('shared provider list offers Google, GitHub and Microsoft with their labels', () => {
	assert.deepEqual(
		OAUTH_PROVIDERS.map(({ id, label }) => [id, label]),
		[
			['google', 'Google'],
			['github', 'GitHub'],
			['azure', 'Microsoft']
		]
	);
	assert.equal(isOAuthProvider('google'), true);
	assert.equal(isOAuthProvider('azure'), true);
	assert.equal(isOAuthProvider('Google'), false);
	assert.equal(isOAuthProvider('facebook'), false);
	assert.equal(isOAuthProvider(undefined), false);
	assert.equal(getAuthProviderLabel('google'), 'Google');
	assert.equal(getAuthProviderLabel('azure'), 'Microsoft');
	assert.equal(getAuthProviderLabel('email'), 'Email');
	assert.equal(getAuthProviderLabel('apple'), 'Apple');
});

test('auth client starts and links Google through the API', async () => {
	const requests: Request[] = [];
	const client = createAuthClient({
		apiUrl: 'https://api.example.test/v1',
		fetch: async (input, init) => {
			const request = new Request(input, init);
			requests.push(request);
			return Response.json({ authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth' });
		}
	});

	const signInUrl = new URL(
		client.getOAuthStartUrl?.('google', 'https://blank.example.test/') ?? ''
	);
	assert.equal(signInUrl.searchParams.get('provider'), 'google');
	const link = await client.beginOAuthLink?.('google', 'https://blank.example.test/');
	assert.equal(link?.authorizationUrl, 'https://accounts.google.com/o/oauth2/v2/auth');
	assert.deepEqual(await requests[0]?.json(), {
		provider: 'google',
		returnTo: 'https://blank.example.test/'
	});
});

test('authFetch sends a JSON string body as application/json unless the caller set a type', async () => {
	// Connect, Journey and Repeat post JSON.stringify(...) through authFetch with no headers.
	// Without a type the browser labels the body text/plain and the API answers 415.
	const requests: Request[] = [];
	const client = createAuthClient({
		apiUrl: 'https://api.example.test/v1',
		fetch: async (input, init) => {
			requests.push(new Request(input, init));
			return Response.json({ sent: true });
		}
	});

	await client.authFetch('/connect/records', { method: 'POST', body: JSON.stringify({ id: 'a' }) });
	await client.authFetch('/pages/sync', {
		method: 'POST',
		headers: { 'content-type': 'application/octet-stream' },
		body: 'raw'
	});
	await client.authFetch('/connect/records');

	assert.equal(requests[0]?.headers.get('content-type'), 'application/json');
	assert.equal(requests[1]?.headers.get('content-type'), 'application/octet-stream');
	assert.equal(requests[2]?.headers.get('content-type'), null);
});
