import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/index.ts';
import { logServerError } from '../src/http/error-log.ts';
import { ApiError } from '../src/http/errors.ts';
import type { Env } from '../src/types.ts';

const env = {
	API_PUBLIC_URL: 'https://api.example.test',
	SUPABASE_URL: 'https://auth.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key'
} as Env;

async function logged(run: () => unknown) {
	const original = console.error;
	const lines: string[] = [];
	console.error = (line: string) => void lines.push(line);
	try {
		await run();
	} finally {
		console.error = original;
	}
	return lines;
}

test('a request that fails on our side is logged once, without what the person sent', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async () => Response.json({ message: 'no connections' }, { status: 500 });
		const lines = await logged(() =>
			handleRequest(
				new Request('https://api.example.test/v1/auth/login?x=secret', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ email: 'reader@example.test' })
				}),
				env
			)
		);
		assert.deepEqual(
			lines.map((line) => JSON.parse(line)),
			[
				{
					event: 'request-failed',
					status: 502,
					method: 'POST',
					route: '/auth/login',
					message: 'no connections'
				}
			]
		);
	} finally {
		globalThis.fetch = original;
	}
});

test('an unexpected error keeps its type and place, and never its message or the ids', async () => {
	const [line] = await logged(() =>
		logServerError(
			new TypeError('Dear diary is not valid'),
			'PUT',
			'/pages/0b6e0c3e-9a4c-4c33-8f6e-1c1f4a1b2c3d/doc/my-secret-slug'
		)
	);
	assert.match(line, /"type":"TypeError"/);
	assert.match(line, /error-log\.test/);
	assert.match(line, /"route":"\/pages\/:id\/:id\/:id"/);
	assert.doesNotMatch(line, /diary|0b6e0c3e|secret/);
});

test('mistakes of the caller are not logged', async () => {
	assert.deepEqual(await logged(() => logServerError(new ApiError(404, 'x'), 'GET', '/pages')), []);
});
