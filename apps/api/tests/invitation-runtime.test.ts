// Runs the invitation route inside Cloudflare's local runtime (workerd). Node accepts fetch
// options that workerd rejects, so a mocked Node test cannot cover the outbound request.
// Every outbound request is answered here: nothing leaves the machine.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { Miniflare, Response, type Request } from 'miniflare';

const API_ROOT = fileURLToPath(new URL('..', import.meta.url));
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const INVITEE = 'invitee@example.test';

let bundle: Promise<{ script: string; compatibilityDate: string }> | undefined;

function loadWorker() {
	bundle ??= (async () => {
		const built = await build({
			entryPoints: ['src/index.ts'],
			absWorkingDir: API_ROOT,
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

async function invite(
	provider: () => Response,
	development = false,
	mailbox = 'http://127.0.0.1:1354/emails'
) {
	const outbound: string[] = [];
	const mf = new Miniflare({
		modules: true,
		...(await loadWorker()),
		cf: false,
		kvNamespaces: ['SESSIONS'],
		durableObjects: {
			PAGE_LIVE: { className: 'PageLiveRoom', useSQLite: true },
			DEVICE_SESSIONS: { className: 'DeviceSessions', useSQLite: true },
			IDENTITY_UNLINKER: { className: 'IdentityUnlinkCoordinator', useSQLite: true }
		},
		bindings: {
			ENVIRONMENT: 'test',
			SUPABASE_URL: 'https://supabase.example.test',
			SUPABASE_PUBLISHABLE_KEY: 'publishable',
			CORS_ORIGINS: 'https://blank.ethanzhao.ca',
			RESEND_API_KEY: 'fake-send-only-key',
			...(development && { ENVIRONMENT: 'development', DEV_MAILBOX_URL: mailbox })
		},
		outboundService: (request: Request) => {
			const { host, pathname } = new URL(request.url);
			outbound.push(`${host}${pathname}`);
			if (host === 'api.resend.com' || host === '127.0.0.1:1354') return provider();
			if (pathname.endsWith('/reserve_page_invitation')) {
				return Response.json({ delivery_id: 'delivery-1', lease_id: 'lease-1' });
			}
			if (pathname.endsWith('/finish_page_invitation')) {
				return Response.json({ share: { email: INVITEE, role: 'view', pending: true } });
			}
			return new Response(null, { status: 500 });
		}
	});
	try {
		const sessions = await mf.getKVNamespace('SESSIONS');
		await sessions.put(
			'device:device-1:session:session-1',
			JSON.stringify({
				sessionId: 'session-1',
				deviceId: 'device-1',
				userId: 'owner',
				email: 'owner@example.test',
				supabaseAccessToken: 'access',
				supabaseRefreshToken: 'refresh',
				expiresAt: Math.floor(Date.now() / 1000) + 3600,
				createdAt: 1,
				lastUsedAt: 1
			})
		);
		const response = await mf.dispatchFetch(
			`https://mini.api.ethanzhao.ca/v1/pages/${PAGE_ID}/invitations`,
			{
				method: 'POST',
				headers: {
					origin: 'https://blank.ethanzhao.ca',
					'content-type': 'application/json',
					cookie: 'ez_mini_device_id=device-1; ez_mini_active_session_id=session-1'
				},
				body: JSON.stringify({ email: INVITEE, role: 'view' })
			}
		);
		return { status: response.status, body: await response.json(), outbound };
	} finally {
		await mf.dispose();
	}
}

const RESERVE = 'supabase.example.test/rest/v1/rpc/reserve_page_invitation';
const SEND = 'api.resend.com/emails';
const FINISH = 'supabase.example.test/rest/v1/rpc/finish_page_invitation';

test('workerd sends the invitation to the provider and only then records access', async () => {
	const result = await invite(() => Response.json({ id: 'provider-accepted' }));
	assert.deepEqual(result.outbound, [RESERVE, SEND, FINISH]);
	assert.equal(result.status, 200);
	assert.deepEqual(result.body, { share: { email: INVITEE, role: 'view', pending: true } });
});

test('workerd does not follow a provider redirect or record access for it', async () => {
	const result = await invite(
		() => new Response(null, { status: 307, headers: { location: 'https://other.example.test/' } })
	);
	assert.deepEqual(result.outbound, [RESERVE, SEND]);
	assert.equal(result.status, 502);
});

test('development invitations go only to the loopback mailbox', async () => {
	const result = await invite(() => Response.json({ id: 'captured' }), true);
	assert.deepEqual(result.outbound, [RESERVE, '127.0.0.1:1354/emails', FINISH]);
	assert.equal(result.status, 200);
});

test('development rejects a non-loopback mailbox before reserving an invitation', async () => {
	const result = await invite(
		() => Response.json({ id: 'never' }),
		true,
		'https://api.resend.com/emails'
	);
	assert.deepEqual(result.outbound, []);
	assert.equal(result.status, 503);
});
