// A page's owner and a friend who only has its link, in Cloudflare's local runtime (workerd):
// real WebSockets, the real room and a real bucket. Node can't build the Worker's 101 answer,
// and a browser drops a connection whose subprotocol the Worker doesn't accept, so a mocked
// Node test cannot cover either. The database is answered here: nothing leaves the machine.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { Miniflare, Response, type Request } from 'miniflare';

const API_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ORIGIN = 'https://blank.ethanzhao.ca';
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const PHOTO_ID = 'a1b2c3d4e5f6g7h8i9j0';
const LINK_KEY = 'k7Zq3m9XcV2bN8wR5tY1uA4sD6fG0hJ_lPoIeWxQ';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const VERSION = { 'x-ez-client': 'blank@0.2.0', 'x-ez-sync-protocol': '4' };
const OWNER = 'ez_mini_device_id=device-owner; ez_mini_active_session_id=session-owner';
const FRIEND = 'ez_mini_device_id=device-friend';

async function start() {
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
	const mf = new Miniflare({
		modules: true,
		script: built.outputFiles[0]!.text,
		compatibilityDate: /^compatibility_date = "([^"]+)"/m.exec(config)![1]!,
		cf: false,
		kvNamespaces: ['SESSIONS'],
		r2Buckets: ['PHOTOS'],
		durableObjects: {
			PAGE_LIVE: { className: 'PageLiveRoom', useSQLite: true },
			DEVICE_SESSIONS: { className: 'DeviceSessions', useSQLite: true },
			IDENTITY_UNLINKER: { className: 'IdentityUnlinkCoordinator', useSQLite: true }
		},
		bindings: {
			ENVIRONMENT: 'test',
			SUPABASE_URL: 'https://supabase.example.test',
			SUPABASE_PUBLISHABLE_KEY: 'publishable',
			CRDT_WORKER_KEY: 'worker-key',
			CORS_ORIGINS: ORIGIN
		},
		outboundService: async (request: Request) => {
			const rpc = new URL(request.url).pathname.split('/').at(-1);
			const page = { page_id: PAGE_ID, owner_id: 'owner', enabled: true, head_seq: '3' };
			if (rpc === 'get_page_doc') return Response.json({ ...page, role: 'owner' });
			if (rpc === 'set_page_public_level') return Response.json({ public: 'private' });
			if (rpc === 'get_page_access') {
				const body = (await request.json()) as { p_key_hash: string | null };
				return body.p_key_hash
					? Response.json({ ...page, role: 'edit', shows_photo: true })
					: Response.json({ code: 'PT404', message: 'page not found' }, { status: 404 });
			}
			return new Response(null, { status: 500 });
		}
	});
	const sessions = await mf.getKVNamespace('SESSIONS');
	await sessions.put(
		'device:device-owner:session:session-owner',
		JSON.stringify({
			sessionId: 'session-owner',
			deviceId: 'device-owner',
			userId: 'owner',
			email: 'owner@example.test',
			displayName: 'Olive Owner',
			supabaseAccessToken: 'access',
			supabaseRefreshToken: 'refresh',
			expiresAt: Math.floor(Date.now() / 1000) + 3600,
			createdAt: 1,
			lastUsedAt: 1
		})
	);
	return mf;
}

type Message = Record<string, unknown>;

/** Joins the page's room as a browser does, and hands out what it hears in order. */
async function join(mf: Miniflare, path: string, cookie: string, protocols: string[] = []) {
	const url = new URL(`/v1/${path}/${PAGE_ID}/live`, await mf.ready);
	url.protocol = 'ws:';
	url.search = new URLSearchParams({
		client: 'blank@0.2.0',
		protocol: '4',
		name: 'Mango'
	}).toString();
	const Socket = WebSocket as unknown as new (
		url: URL,
		options: { protocols: string[]; headers: Record<string, string> }
	) => WebSocket;
	const socket = new Socket(url, { protocols, headers: { origin: ORIGIN, cookie } });
	const heard: Message[] = [];
	const waiting: Array<(message: Message) => void> = [];
	socket.addEventListener('message', (event) => {
		const message = JSON.parse(String(event.data)) as Message;
		const next = waiting.shift();
		if (next) next(message);
		else heard.push(message);
	});
	const closed = new Promise<number>((resolve) =>
		socket.addEventListener('close', (event) => resolve(event.code))
	);
	await new Promise<void>((resolve, reject) => {
		socket.addEventListener('open', () => resolve());
		socket.addEventListener('error', () => reject(new Error(`Could not join by ${path}.`)));
	});
	const next = () =>
		new Promise<Message>((resolve) => {
			const message = heard.shift();
			if (message) resolve(message);
			else waiting.push(resolve);
		});
	return { socket, next, closed };
}

test('a friend with only the link shares their cursor and photo with the page’s owner', async () => {
	const mf = await start();
	try {
		const owner = await join(mf, 'pages', OWNER);
		assert.equal((await owner.next()).type, 'welcome');
		const friend = await join(mf, 'links', FRIEND, ['blank-link', `key.${LINK_KEY}`]);
		assert.equal(friend.socket.protocol, 'blank-link');
		const welcome = await friend.next();
		assert.equal(welcome.role, 'edit');
		assert.deepEqual(
			(welcome.peers as Array<{ name: string }>).map((peer) => peer.name),
			['Page owner']
		);
		const joined = await owner.next();
		assert.equal((joined.peer as { name: string }).name, 'Anonymous Mango');

		const cursor = { start: 'AQIDBA==', end: 'BQYHCA==' };
		friend.socket.send(JSON.stringify({ type: 'cursor', cursor }));
		assert.deepEqual(await owner.next(), { type: 'cursor', id: welcome.self, cursor });

		const api = 'https://mini.api.ethanzhao.ca/v1';
		const put = await mf.dispatchFetch(`${api}/links/${PAGE_ID}/photos/${PHOTO_ID}`, {
			method: 'PUT',
			headers: {
				...VERSION,
				origin: ORIGIN,
				cookie: FRIEND,
				'content-type': 'image/jpeg',
				'x-ez-link-key': LINK_KEY
			},
			body: JPEG
		});
		assert.equal(put.status, 201);
		const get = await mf.dispatchFetch(`${api}/photos/${PHOTO_ID}`, { headers: { cookie: OWNER } });
		assert.equal(get.status, 200);
		assert.deepEqual(new Uint8Array(await get.arrayBuffer()), JPEG);

		// The owner makes the page private: the friend is out at once.
		const level = await mf.dispatchFetch(`${api}/pages/${PAGE_ID}/links/public`, {
			method: 'PUT',
			headers: { ...VERSION, origin: ORIGIN, cookie: OWNER, 'content-type': 'application/json' },
			body: JSON.stringify({ level: 'private' })
		});
		assert.equal(level.status, 200);
		assert.equal(await friend.closed, 4403);
		assert.equal((await owner.next()).type, 'leave');
		owner.socket.close();

		await assert.rejects(join(mf, 'links', FRIEND, ['blank-link']), 'no key, no seat');
	} finally {
		await mf.dispose();
	}
});
