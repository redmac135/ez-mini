import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { handleRequest, type Env } from '../src/index.ts';
import { legacySessionKey } from '../src/auth/device-sessions.ts';
import { deviceSessionsNamespace } from './device-sessions-fake.ts';

// Intent (approved plan, part yjs-client-ids): record which author first used each Yjs
// client id on a page; flag or refuse updates that use another author's ids or re-send a
// struct with different content; log only first; refuse with a status other than 403;
// keep honest multi-device flows working.

class MemoryKv {
	private values = new Map<string, string>();
	async get(key: string, type?: 'json') {
		const value = this.values.get(key) ?? null;
		return type === 'json' && value ? JSON.parse(value) : value;
	}
	async put(key: string, value: string) {
		this.values.set(key, value);
	}
	async delete(key: string) {
		this.values.delete(key);
	}
	async list({ prefix }: { prefix: string }) {
		return {
			keys: [...this.values.keys()]
				.filter((key) => key.startsWith(prefix))
				.map((name) => ({ name }))
		};
	}
}

const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable',
	CRDT_WORKER_KEY: 'worker-secret',
	CORS_ORIGINS: 'https://blank.ethanzhao.ca'
} as unknown as Env;
const API = 'https://mini.api.ethanzhao.ca/v1';
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const LINK_KEY = 'k7Zq3m9XcV2bN8wR5tY1uA4sD6fG0hJ_lPoIeWxQ';
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

async function signIn(device: string, session: string, userId: string) {
	await env.SESSIONS.put(
		legacySessionKey(device, session),
		JSON.stringify({
			sessionId: session,
			deviceId: device,
			userId,
			email: `${userId}@example.com`,
			supabaseAccessToken: `access-${userId}`,
			supabaseRefreshToken: `refresh-${userId}`,
			expiresAt: Math.floor(Date.now() / 1000) + 3600,
			createdAt: 1,
			lastUsedAt: 1
		})
	);
}

/** A stand-in for the database: the page's stored document and each id's first author. */
function fakeServer() {
	const server = {
		doc: new Y.Doc(),
		appends: 0,
		claims: [] as { page: string; author: string; ids: number[] }[],
		owners: new Map<string, string>(),
		claimStatus: 200,
		rpcs: [] as string[]
	};
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const rpc = new URL(request.url).pathname.replace('/rest/v1/rpc/', '');
		const body = (await request.json()) as Record<string, unknown>;
		server.rpcs.push(rpc);
		if (rpc === 'get_page_doc' || rpc === 'get_page_link_doc') {
			return Response.json({
				page_id: PAGE_ID,
				owner_id: ALICE,
				role: rpc === 'get_page_doc' ? 'owner' : 'edit',
				enabled: true,
				revision: 1,
				title: '',
				content: '',
				head_seq: String(server.appends),
				compacted_seq: '0',
				snapshot: b64(Y.encodeStateAsUpdate(server.doc)),
				updates: []
			});
		}
		if (rpc === 'claim_page_doc_client_ids') {
			if (server.claimStatus !== 200) return new Response('{}', { status: server.claimStatus });
			const page = String(body.p_page_id);
			const author = String(body.p_author_key);
			const ids = body.p_client_ids as number[];
			server.claims.push({ page, author, ids });
			const conflicts: number[] = [];
			for (const id of ids) {
				const holder = server.owners.get(`${page}:${id}`);
				if (holder === undefined) server.owners.set(`${page}:${id}`, author);
				else if (holder !== author) conflicts.push(id);
			}
			return Response.json({ conflicts });
		}
		if (rpc === 'append_page_update' || rpc === 'append_page_link_update') {
			server.appends += 1;
			Y.applyUpdate(server.doc, Buffer.from(String(body.p_update_base64), 'base64'));
			return Response.json({ seq: String(server.appends), revision: 2 });
		}
		return Response.json({ retry: false, head_seq: String(server.appends), revision: 3 });
	}) as typeof fetch;
	return server;
}

function post(
	update: Uint8Array,
	options: { path?: string; cookie?: string; linkKey?: boolean } = {}
) {
	return handleRequest(
		new Request(`${API}${options.path ?? `/pages/${PAGE_ID}/doc`}`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				origin: 'https://blank.ethanzhao.ca',
				cookie:
					options.cookie ?? 'ez_mini_device_id=dev-a; ez_mini_active_session_id=alice-session',
				...(options.linkKey ? { 'x-ez-link-key': LINK_KEY } : {})
			},
			body: JSON.stringify({ update: b64(update), client_id: 1 })
		}),
		env
	);
}

const bobCookie = 'ez_mini_device_id=dev-b; ez_mini_active_session_id=bob-session';
const visitorPath = `/links/${PAGE_ID}/doc`;
const visitor = (device: string) => ({
	path: visitorPath,
	cookie: `ez_mini_device_id=${device}`,
	linkKey: true
});

/** Text typed by the Yjs client `clientId` into a document that already holds `base`. */
function typed(base: Y.Doc, clientId: number, at: number, text: string) {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
	doc.clientID = clientId;
	const vector = Y.encodeStateVector(doc);
	doc.getText('content').insert(at, text);
	return { update: Y.encodeStateAsUpdate(doc, vector), doc };
}

function capture() {
	const warnings: Record<string, unknown>[] = [];
	const original = console.warn;
	console.warn = (message: unknown) => {
		try {
			warnings.push(JSON.parse(String(message)));
		} catch {
			// Not one of ours (e.g. a skipped stored update).
		}
	};
	return { warnings, restore: () => (console.warn = original) };
}

test.beforeEach(async () => {
	env.SESSIONS = new MemoryKv() as unknown as KVNamespace;
	env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
	delete env.CLIENT_ID_BINDING;
	await signIn('dev-a', 'alice-session', ALICE);
	await signIn('dev-b', 'bob-session', BOB);
});

test('log-only: another account using a recorded client id is accepted and logged', async () => {
	const server = fakeServer();
	const log = capture();
	try {
		const first = typed(server.doc, 7001, 0, 'alice');
		assert.equal((await post(first.update)).status, 200);
		const forged = typed(first.doc, 7001, 5, ' forged');
		const response = await post(forged.update, { cookie: bobCookie });
		assert.equal(response.status, 200);
		assert.equal(server.appends, 2);
		assert.deepEqual(log.warnings, [
			{
				event: 'page-update-foreign-client-ids',
				mode: 'log',
				pageId: PAGE_ID,
				clientIds: [7001]
			}
		]);
		assert.deepEqual(server.claims[0], { page: PAGE_ID, author: `user:${ALICE}`, ids: [7001] });
	} finally {
		log.restore();
	}
});

test('enforce: another account using a recorded client id gets 422, never 403, and nothing is stored', async () => {
	env.CLIENT_ID_BINDING = 'enforce';
	const server = fakeServer();
	const first = typed(server.doc, 7002, 0, 'alice');
	assert.equal((await post(first.update)).status, 200);
	const log = capture();
	try {
		const forged = typed(first.doc, 7002, 5, ' forged');
		const response = await post(forged.update, { cookie: bobCookie });
		assert.equal(response.status, 422);
		assert.equal(((await response.json()) as { code?: string }).code, 'client_id_conflict');
		assert.equal(server.appends, 1);
	} finally {
		log.restore();
	}
});

test('the same account on two devices and sessions keeps its ids and ids of its own devices', async () => {
	env.CLIENT_ID_BINDING = 'enforce';
	const server = fakeServer();
	await signIn('dev-c', 'alice-phone', ALICE);
	const log = capture();
	try {
		const laptop = typed(server.doc, 7010, 0, 'one');
		assert.equal((await post(laptop.update)).status, 200);
		// The phone pulled the page, then typed under its own client id.
		const phone = typed(laptop.doc, 7011, 3, ' two');
		const phoneCookie = 'ez_mini_device_id=dev-c; ez_mini_active_session_id=alice-phone';
		assert.equal((await post(phone.update, { cookie: phoneCookie })).status, 200);
		// A retry of the laptop's first push after a lost answer is an identical re-send.
		assert.equal((await post(laptop.update)).status, 200);
		const more = typed(phone.doc, 7010, 7, ' three');
		assert.equal((await post(more.update)).status, 200);
		assert.deepEqual(log.warnings, []);
		assert.equal(server.doc.getText('content').toString(), 'one two three');
	} finally {
		log.restore();
	}
});

test('re-sending text the page has since deleted or merged into a larger struct is honest', async () => {
	env.CLIENT_ID_BINDING = 'enforce';
	const server = fakeServer();
	const log = capture();
	try {
		const first = typed(server.doc, 7020, 0, 'abc');
		assert.equal((await post(first.update)).status, 200);
		const second = typed(first.doc, 7020, 3, 'def');
		assert.equal((await post(second.update)).status, 200);
		// The page now holds 'abcdef' as one struct; the first push arrives again.
		assert.equal((await post(first.update)).status, 200);
		second.doc.getText('content').delete(0, 6);
		const deletion = Y.encodeStateAsUpdate(second.doc, Y.encodeStateVector(first.doc));
		assert.equal((await post(deletion)).status, 200);
		// The deleted text is collected on the page, and an old copy of it arrives again.
		assert.equal((await post(first.update)).status, 200);
		assert.deepEqual(log.warnings, []);
	} finally {
		log.restore();
	}
});

test('a re-sent struct with different text is flagged in log-only mode and refused when enforced', async () => {
	const server = fakeServer();
	const first = typed(server.doc, 7030, 0, 'abc');
	assert.equal((await post(first.update)).status, 200);
	const rewritten = typed(new Y.Doc(), 7030, 0, 'xyz').update;
	const log = capture();
	try {
		assert.equal((await post(rewritten)).status, 200);
		assert.deepEqual(log.warnings, [
			{
				event: 'page-update-altered-structs',
				mode: 'log',
				pageId: PAGE_ID,
				structs: [{ client: 7030, clock: 0 }]
			}
		]);
		env.CLIENT_ID_BINDING = 'enforce';
		const appends = server.appends;
		const response = await post(rewritten);
		assert.equal(response.status, 422);
		assert.equal(server.appends, appends);
		assert.equal(server.doc.getText('content').toString(), 'abc');
	} finally {
		log.restore();
	}
});

test('a re-sent struct moved to another position is flagged', async () => {
	env.CLIENT_ID_BINDING = 'enforce';
	const server = fakeServer();
	const base = typed(server.doc, 7040, 0, 'hello');
	assert.equal((await post(base.update)).status, 200);
	const real = typed(base.doc, 7041, 5, '!');
	assert.equal((await post(real.update)).status, 200);
	// The same (client, clock) as `real`, but attached before 'h' instead of after 'o'.
	const moved = typed(base.doc, 7041, 0, '!').update;
	assert.equal((await post(moved)).status, 422);
});

test('link visitors are bound by device: the same device keeps its id, another device cannot take it', async () => {
	env.CLIENT_ID_BINDING = 'enforce';
	const server = fakeServer();
	const first = typed(server.doc, 7050, 0, 'visitor');
	assert.equal((await post(first.update, visitor('anon-1'))).status, 200);
	const again = typed(first.doc, 7050, 7, ' again');
	assert.equal((await post(again.update, visitor('anon-1'))).status, 200);
	const stolen = typed(again.doc, 7050, 13, ' stolen');
	assert.equal((await post(stolen.update, visitor('anon-2'))).status, 422);
	// A signed-in account is a different author from an anonymous device.
	assert.equal(
		(
			await post(stolen.update, {
				...visitor('dev-a'),
				cookie: 'ez_mini_device_id=dev-a; ez_mini_active_session_id=alice-session'
			})
		).status,
		422
	);
	assert.match(server.claims[0]!.author, /^device:[0-9a-f]{64}$/);
	assert.ok(!server.claims.some((claim) => claim.author.includes('anon-1')));
});

test('if recording an id fails, log-only mode still stores the edit and enforce mode does not', async () => {
	const server = fakeServer();
	server.claimStatus = 404;
	const log = capture();
	try {
		const edit = typed(server.doc, 7060, 0, 'x');
		assert.equal((await post(edit.update)).status, 200);
		assert.equal(server.appends, 1);
		env.CLIENT_ID_BINDING = 'enforce';
		const next = typed(edit.doc, 7061, 1, 'y');
		assert.equal((await post(next.update)).status, 404);
		assert.equal(server.appends, 1);
	} finally {
		log.restore();
	}
});
