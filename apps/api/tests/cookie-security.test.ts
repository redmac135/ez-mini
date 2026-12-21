import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/index.ts';
import { clearCookie, parseCookies, setCookie } from '../src/http/cookies.ts';
import type { Env } from '../src/types.ts';

const production = {
	API_PUBLIC_URL: 'https://api.example.test',
	CORS_ORIGINS: 'https://app.example.test'
} as Env;

test('security review: a malformed cookie does not break requests or hide valid cookies', async () => {
	const cookies = parseCookies('bad=%E0%A4%A; language=en; other=hello%20world');
	assert.equal(cookies.has('bad'), false);
	assert.equal(cookies.get('language'), 'en');
	assert.equal(cookies.get('other'), 'hello world');
	const response = await handleRequest(
		new Request('https://api.example.test/missing', {
			headers: { cookie: 'bad=%E0%A4%A; language=en' }
		}),
		production
	);
	assert.equal(response.status, 404);
});

test('security review: HTTPS cookies are Secure even when COOKIE_DOMAIN is absent', async () => {
	const response = await handleRequest(new Request('https://api.example.test/missing'), production);
	const cookie = response.headers.get('set-cookie') ?? '';
	assert.match(cookie, /(?:^|;\s*)Secure(?:;|$)/);
	assert.doesNotMatch(cookie, /(?:^|;\s*)Domain=/i);
});

test('security review: clearing an HTTPS cookie also uses Secure without COOKIE_DOMAIN', () => {
	const headers = new Headers();
	clearCookie(headers, 'device', production);
	assert.match(headers.get('set-cookie') ?? '', /(?:^|;\s*)Secure(?:;|$)/);
	assert.match(headers.get('set-cookie') ?? '', /Max-Age=0/);
});

test('security review: production never treats a loopback URL as insecure development', () => {
	const headers = new Headers();
	setCookie(headers, 'device', 'device-id', {
		...production,
		ENVIRONMENT: 'production',
		API_PUBLIC_URL: 'http://localhost:1350'
	});
	assert.match(headers.get('set-cookie') ?? '', /(?:^|;\s*)Secure(?:;|$)/);
});

test('security review: development cookies work over local HTTP', async () => {
	const response = await handleRequest(new Request('http://localhost:1350/missing'), {
		...production,
		API_PUBLIC_URL: 'http://localhost:1350'
	});
	assert.doesNotMatch(response.headers.get('set-cookie') ?? '', /(?:^|;\s*)Secure(?:;|$)/);
});
