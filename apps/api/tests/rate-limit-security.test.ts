import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { build } from 'esbuild';
import { Miniflare, Response, type Request } from 'miniflare';
import { handleRequest } from '../src/index.ts';
import type { Env } from '../src/types.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
let bundle: Promise<{ script: string; compatibilityDate: string }> | undefined;

function loadWorker() {
	bundle ??= (async () => {
		const built = await build({
			entryPoints: ['src/index.ts'],
			absWorkingDir: root,
			bundle: true,
			write: false,
			format: 'esm',
			platform: 'neutral',
			mainFields: ['module', 'main'],
			conditions: ['workerd', 'import'],
			external: ['cloudflare:*'],
			logLevel: 'silent'
		});
		const config = await readFile(new URL('../wrangler.toml', import.meta.url), 'utf8');
		return {
			script: built.outputFiles[0]!.text,
			compatibilityDate: /^compatibility_date = "([^"]+)"/m.exec(config)![1]!
		};
	})();
	return bundle;
}

async function worker(
	limits: { device?: number; login?: number; email?: number; write?: number } = {}
) {
	// Miniflare starts every count again when the minute turns, so a test must not run across that.
	const left = 60_000 - (Date.now() % 60_000);
	if (left < 5_000) await setTimeout(left);
	const sent: string[] = [];
	const mf = new Miniflare({
		modules: true,
		...(await loadWorker()),
		cf: false,
		kvNamespaces: ['SESSIONS'],
		durableObjects: { DEVICE_SESSIONS: { className: 'DeviceSessions', useSQLite: true } },
		bindings: {
			ENVIRONMENT: 'production',
			API_PUBLIC_URL: 'https://api.example.test',
			CORS_ORIGINS: 'https://blank.example.test',
			SUPABASE_URL: 'https://auth.example.test',
			SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key'
		},
		ratelimits: {
			DEVICE_REQUEST_LIMIT: { simple: { limit: limits.device ?? 100, period: 60 } },
			LOGIN_REQUEST_LIMIT: { simple: { limit: limits.login ?? 100, period: 60 } },
			LOGIN_EMAIL_LIMIT: { simple: { limit: limits.email ?? 100, period: 60 } },
			LINK_WRITE_LIMIT: { simple: { limit: limits.write ?? 100, period: 60 } }
		},
		outboundService: async (request: Request) => {
			if (new URL(request.url).pathname === '/auth/v1/otp') {
				const body = (await request.json()) as { email: string };
				sent.push(body.email);
				return Response.json({});
			}
			return new Response(null, { status: 404 });
		}
	});
	return { mf, sent };
}

function headers(address: string, cookie?: string) {
	return {
		'cf-connecting-ip': address,
		...(cookie ? { cookie } : {})
	};
}

test('security review: production refuses requests when a rate-limit binding is missing', async () => {
	const response = await handleRequest(
		new globalThis.Request('https://api.example.test/auth/session', {
			headers: { 'cf-connecting-ip': '192.0.2.10' }
		}),
		{ ENVIRONMENT: 'production' } as Env
	);
	assert.equal(response.status, 503);
	assert.deepEqual(await response.json(), {
		error: 'Request limiting is unavailable. Please try again.'
	});
});

test('security review: production refuses requests without a trusted source address', async () => {
	const response = await handleRequest(
		new globalThis.Request('https://api.example.test/auth/session'),
		{
			ENVIRONMENT: 'production',
			DEVICE_REQUEST_LIMIT: { limit: async () => ({ success: true }) }
		} as unknown as Env
	);
	assert.equal(response.status, 503);
	assert.deepEqual(await response.json(), {
		error: 'Request limiting is unavailable. Please try again.'
	});
});

test('security review: a Worker with missing environment configuration fails closed', async () => {
	const mf = new Miniflare({
		modules: true,
		...(await loadWorker()),
		cf: false,
		bindings: { API_PUBLIC_URL: 'https://api.example.test' }
	});
	try {
		const response = await mf.dispatchFetch('https://api.example.test/missing', {
			headers: headers('192.0.2.10')
		});
		assert.equal(response.status, 503);
	} finally {
		await mf.dispose();
	}
});

test('security review: rotating device cookies cannot evade a source request limit', async () => {
	const { mf } = await worker({ device: 2 });
	try {
		for (const cookie of ['device-one', 'device-two']) {
			const response = await mf.dispatchFetch('https://api.example.test/auth/session', {
				headers: headers('192.0.2.10', `ez_mini_device_id=${cookie}`)
			});
			assert.equal(response.status, 200);
		}
		const blocked = await mf.dispatchFetch('https://api.example.test/auth/session', {
			headers: {
				...headers('192.0.2.10', 'ez_mini_device_id=device-three'),
				origin: 'https://blank.example.test'
			}
		});
		assert.equal(blocked.status, 429);
		assert.equal(blocked.headers.get('retry-after'), '60');
		assert.equal(blocked.headers.get('access-control-allow-origin'), 'https://blank.example.test');
		assert.match(blocked.headers.get('access-control-expose-headers') ?? '', /retry-after/i);
		const other = await mf.dispatchFetch('https://api.example.test/auth/session', {
			headers: headers('192.0.2.11', 'ez_mini_device_id=device-four')
		});
		assert.equal(other.status, 200);
	} finally {
		await mf.dispose();
	}
});

test('security review: email requests are limited by both source and normalized address', async () => {
	const { mf, sent } = await worker({ login: 2, email: 2 });
	async function login(address: string, email: string) {
		return mf.dispatchFetch('https://api.example.test/auth/login', {
			method: 'POST',
			headers: { ...headers(address), 'content-type': 'application/json' },
			body: JSON.stringify({ email })
		});
	}
	try {
		assert.equal((await login('192.0.2.10', ' reader@example.test ')).status, 200);
		assert.equal((await login('192.0.2.11', 'READER@example.test')).status, 200);
		assert.equal((await login('192.0.2.12', 'reader@example.test')).status, 429);
		assert.equal((await login('192.0.2.10', 'another@example.test')).status, 200);
		assert.equal((await login('192.0.2.10', 'third@example.test')).status, 429);
		assert.deepEqual(sent, ['reader@example.test', 'reader@example.test', 'another@example.test']);
	} finally {
		await mf.dispose();
	}
});

test('security review: anonymous link writes are limited before document access', async () => {
	const { mf } = await worker({ write: 2 });
	async function write(address: string) {
		return mf.dispatchFetch(
			'https://api.example.test/links/57b177d2-4a84-42df-873d-dbb8e45def49/doc',
			{
				method: 'POST',
				headers: { ...headers(address), 'content-type': 'application/json' },
				body: JSON.stringify({ update: 'AA==' })
			}
		);
	}
	try {
		assert.equal((await write('192.0.2.10')).status, 404);
		assert.equal((await write('192.0.2.10')).status, 404);
		assert.equal((await write('192.0.2.10')).status, 429);
		assert.equal((await write('192.0.2.11')).status, 404);
		const photo = await mf.dispatchFetch(
			'https://api.example.test/links/57b177d2-4a84-42df-873d-dbb8e45def49/photos/a1b2c3d4e5f6g7h8i9j0',
			{
				method: 'PUT',
				headers: { ...headers('192.0.2.10'), 'content-type': 'image/jpeg' },
				body: new Uint8Array([0xff, 0xd8, 0xff])
			}
		);
		assert.equal(photo.status, 429, 'photos count as link writes');
	} finally {
		await mf.dispose();
	}
});
