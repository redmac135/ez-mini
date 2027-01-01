import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeFetch } from '../src/fetch.ts';
import { phoneLocation } from '../src/location.ts';
import { createBrowserOAuth } from '../src/oauth.ts';
import { asGesture } from '../src/page.ts';
import { decodeMessage, encodeMessage, type Message } from '../src/wire.ts';

const API = 'https://api.example.test/v1';
type Sent = { command: string; head: Record<string, unknown>; blobs: Uint8Array[] };

function fakeApp(answer: (sent: Sent) => Message<unknown> | Promise<Message<unknown>>) {
	const sent: Sent[] = [];
	const send = (async (command: string, head: unknown, blobs: Uint8Array[] = []) => {
		const message = { command, head: head as Record<string, unknown>, blobs };
		sent.push(message);
		return answer(message);
	}) as unknown as Parameters<typeof createNativeFetch>[1];
	return { sent, send };
}

const ok = (body = '{}', status = 200): Message<unknown> => ({
	head: { status, headers: { 'content-type': 'application/json' } },
	blobs: [new TextEncoder().encode(body)]
});

test('a message reads back as it was written, each byte string in memory of its own', () => {
	const blobs = [new Uint8Array([1, 2, 3]), new Uint8Array(), new Uint8Array([0, 255])];
	const message = encodeMessage({ text: 'héllo' }, blobs);
	const read = decodeMessage<{ text: string }>(message.buffer as ArrayBuffer);
	assert.deepEqual(read, { head: { text: 'héllo' }, blobs });
	assert.equal(read.blobs[0]!.buffer.byteLength, 3);
});

test('a request reaches the app with its path, headers and body, and answers like fetch', async () => {
	const { sent, send } = fakeApp(() => ok('{"sent":true}', 201));
	const response = await createNativeFetch(API, send)(`${API}/auth/login?a=1`, {
		method: 'POST',
		credentials: 'include',
		headers: new Headers({ 'X-Ez-Client': 'blank' }),
		body: '{"email":"a@b.c"}'
	});
	assert.equal(response.status, 201);
	assert.equal(response.ok, true);
	assert.equal(response.headers.get('content-type'), 'application/json');
	assert.deepEqual(await response.json(), { sent: true });
	assert.equal(sent[0]!.command, 'api');
	assert.deepEqual(sent[0]!.head, {
		method: 'POST',
		path: '/auth/login?a=1',
		headers: { 'x-ez-client': 'blank' }
	});
	assert.equal(new TextDecoder().decode(sent[0]!.blobs[0]), '{"email":"a@b.c"}');
});

test('a photo goes up as its bytes, and an answer without a body has none', async () => {
	const { sent, send } = fakeApp(() => ok('', 204));
	const bytes = new Uint8Array([137, 80, 78, 71]);
	const response = await createNativeFetch(API, send)(`${API}/photos/1`, {
		method: 'PUT',
		body: new Blob([bytes])
	});
	assert.equal(response.status, 204);
	assert.equal(response.body, null);
	assert.deepEqual(sent[0]!.blobs, [bytes]);
});

test('no answer is the TypeError fetch throws, and an abort ends the wait', async () => {
	const failing = createNativeFetch(API, fakeApp(() => Promise.reject('no route to host')).send);
	await assert.rejects(failing(`${API}/x`), TypeError);

	const waiting = createNativeFetch(API, fakeApp(() => new Promise(() => {})).send);
	const controller = new AbortController();
	const request = waiting(`${API}/x`, { signal: controller.signal });
	controller.abort();
	await assert.rejects(request, { name: 'AbortError' });
	await assert.rejects(waiting(`${API}/x`, { signal: AbortSignal.abort() }), {
		name: 'AbortError'
	});
	await assert.rejects(waiting('https://elsewhere.test/v1/x'), TypeError);
});

/** The app's side and the API's of one sign-in; `answer` is what the browser comes back with. */
function fakeSignIn({ start, answer }: { start: string; answer: Promise<string> }) {
	const steps: string[] = [];
	const run = createBrowserOAuth(
		{
			getOAuthStartUrl: (provider, returnTo) => `${API}/auth/oauth/start?${provider} ${returnTo}`,
			beginOAuthLink: async (provider, returnTo) => {
				steps.push(`link ${provider} ${returnTo}`);
				return { authorizationUrl: 'https://provider.test/link' };
			},
			authFetch: async (path) => {
				steps.push(path);
				const location = path.includes('/start')
					? start
					: 'http://127.0.0.1:9/key?oauth=success&oauth_reason=sign-in';
				return new Response(null, { status: 302, headers: { location } });
			}
		},
		async (command, args) => {
			steps.push(command === 'sign_in_open' ? `open ${String(args!.address)}` : command);
			if (command === 'sign_in_listen') return 'http://127.0.0.1:9/key';
			if (command === 'sign_in_open') return answer;
		}
	);
	return { run, steps };
}

test('a provider opens in the browser, and the app finishes what comes back', async () => {
	const { run, steps } = fakeSignIn({
		start: 'https://provider.test/sign-in',
		answer: Promise.resolve('?flow=1&code=2')
	});
	let opened = 0;
	const options = { signal: new AbortController().signal, onOpened: () => (opened += 1) };
	const answer = await run('google', 'sign-in', options);
	assert.equal(answer.searchParams.get('oauth_reason'), 'sign-in');
	assert.deepEqual(steps, [
		'sign_in_listen',
		`${API}/auth/oauth/start?google http://127.0.0.1:9/key`,
		'open https://provider.test/sign-in',
		'/auth/oauth/callback?flow=1&code=2'
	]);
	await run('google', 'link', options);
	assert.deepEqual(steps.slice(5, 7), [
		'link google http://127.0.0.1:9/key',
		'open https://provider.test/link'
	]);
	assert.equal(opened, 2);
});

test('a sign-in the API refuses opens nothing, and one given up on stops the wait', async () => {
	const refused = fakeSignIn({
		start: 'http://127.0.0.1:9/key?oauth=error&oauth_reason=provider_start_failed',
		answer: Promise.resolve('')
	});
	const none = { signal: new AbortController().signal, onOpened: () => assert.fail('opened') };
	const answer = await refused.run('github', 'sign-in', none);
	assert.equal(answer.searchParams.get('oauth_reason'), 'provider_start_failed');

	let stop!: (error: Error) => void;
	const waiting = fakeSignIn({
		start: 'https://provider.test/',
		answer: new Promise((_, reject) => (stop = reject))
	});
	const controller = new AbortController();
	const run = waiting.run('github', 'sign-in', {
		signal: controller.signal,
		onOpened: () => controller.abort()
	});
	setTimeout(() => stop(new Error('Stopped.')));
	await assert.rejects(run, /Stopped/);
	assert.equal(waiting.steps.at(-1), 'sign_in_stop');
});

/** The page inside the app, where `invoke` reaches `answer`. */
function insideApp(answer: (command: string) => unknown) {
	const page = Object.assign(new EventTarget(), {
		__TAURI_INTERNALS__: { invoke: async (command: string) => answer(command) }
	});
	Object.assign(globalThis, { window: page });
	return page;
}

test("the phone's location comes in the shape of the browser's, refusals included", async () => {
	const ask = () =>
		new Promise((resolve) => {
			phoneLocation.getCurrentPosition(
				({ coords }) => resolve([coords.latitude, coords.longitude]),
				({ code }) => resolve(code)
			);
		});
	insideApp((command) => command === 'locate' && { lat: 43.65, lng: -79.38 });
	assert.deepEqual(await ask(), [43.65, -79.38]);
	insideApp(() => null);
	assert.equal(await ask(), 1);
	insideApp(() => Promise.reject('no signal'));
	assert.equal(await ask(), 2);
});

test('what needs a tap runs once, when the app calls for it', async () => {
	let runs = 0;
	const page = insideApp((command) => {
		assert.equal(command, 'as_gesture');
		page.dispatchEvent(new Event('ez:gesture'));
	});
	asGesture(() => (runs += 1));
	await Promise.resolve();
	page.dispatchEvent(new Event('ez:gesture'));
	assert.equal(runs, 1);
});
