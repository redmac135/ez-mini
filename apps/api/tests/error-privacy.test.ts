import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/index.ts';
import type { Env } from '../src/types.ts';

const env = {
	API_PUBLIC_URL: 'https://api.example.test',
	SUPABASE_URL: 'https://auth.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key'
} as Env;

function loginRequest() {
	return new Request('https://api.example.test/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'reader@example.test' })
	});
}

test('security review: upstream errors do not expose raw database or auth messages', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async () =>
			Response.json({ message: 'database detail: private_table' }, { status: 500 });
		const response = await handleRequest(loginRequest(), env);
		assert.equal(response.status, 502);
		assert.deepEqual(await response.json(), {
			error: 'The service is temporarily unavailable. Please try again.'
		});
	} finally {
		globalThis.fetch = original;
	}
});

test('security review: upstream client errors do not disclose raw messages', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async () =>
			Response.json({ message: 'validation failed at private_auth_table' }, { status: 400 });
		const response = await handleRequest(loginRequest(), env);
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), {
			error: 'The request could not be completed. Check your information and try again.'
		});
	} finally {
		globalThis.fetch = original;
	}
});

test('security review: upstream network failures do not expose raw internal messages', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async () => {
			throw new Error('connection detail: private_host');
		};
		const response = await handleRequest(loginRequest(), env);
		assert.equal(response.status, 500);
		assert.deepEqual(await response.json(), { error: 'Supabase network unavailable.' });
	} finally {
		globalThis.fetch = original;
	}
});

test('security review: unexpected errors do not expose internal messages', async () => {
	const response = await handleRequest(
		new Request('https://api.example.test/auth/identities/%E0%A4%A', { method: 'DELETE' }),
		env
	);
	assert.equal(response.status, 500);
	assert.deepEqual(await response.json(), {
		error: 'An unexpected error occurred. Please try again.'
	});
});
