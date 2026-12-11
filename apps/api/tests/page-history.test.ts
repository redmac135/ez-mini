// The update log keeps text that was typed and then deleted until it is compacted. Only
// the page's owner may receive it: share recipients and link visitors get current state.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import { handleRequest, type Env } from '../src/index.ts';
import { putSession } from '../src/auth/session-store.ts';
import { deviceSessionsNamespace } from './device-sessions-fake.ts';

const API = 'https://mini.api.ethanzhao.ca/v1';
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const WORKER_KEY = 'history-test-worker-key';
const SECRET = 'deleted-secret-text';
const KEPT = 'Public note. ';
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const bytes = (value: string) => Uint8Array.from(Buffer.from(value, 'base64'));

/** A seeded page whose owner then typed a secret and deleted it again. */
function history() {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, KEPT);
	const seed = Y.encodeStateAsUpdate(doc);
	const updates: Uint8Array[] = [];
	doc.on('update', (update: Uint8Array) => updates.push(update));
	doc.getText('content').insert(KEPT.length, SECRET);
	doc.getText('content').delete(KEPT.length, SECRET.length);
	return { seed, updates };
}

type Role = 'owner' | 'edit' | 'view';
type Rpc = { rpc: string; body: Record<string, unknown> };

function mockDocument(role: Role) {
	const { seed, updates } = history();
	const calls: Rpc[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const body = (await request.json()) as Record<string, unknown>;
		calls.push({ rpc: new URL(request.url).pathname.replace('/rest/v1/rpc/', ''), body });
		const since = Number(body.p_since_seq);
		return Response.json({
			page_id: PAGE_ID,
			...(role === 'owner' ? { owner_id: 'owner' } : {}),
			role,
			enabled: true,
			revision: 3,
			title: KEPT.trim(),
			content: KEPT,
			head_seq: String(updates.length),
			compacted_seq: '0',
			snapshot: since === 0 ? b64(seed) : null,
			updates: updates
				.map((update, index) => ({ seq: String(index + 1), update: b64(update) }))
				.filter((entry) => Number(entry.seq) > since)
		});
	}) as typeof fetch;
	return { calls, seed, updates };
}

async function environment(workerKey: string | undefined = WORKER_KEY) {
	const values = new Map<string, string>();
	const env = {
		SESSIONS: {
			get: async (key: string, type?: 'json') => {
				const value = values.get(key) ?? null;
				return type === 'json' && value ? JSON.parse(value) : value;
			},
			put: async (key: string, value: string) => void values.set(key, value),
			list: async () => ({ keys: [] })
		},
		SUPABASE_URL: 'https://supabase.example.test',
		SUPABASE_PUBLISHABLE_KEY: 'publishable',
		CORS_ORIGINS: 'https://blank.ethanzhao.ca',
		CRDT_WORKER_KEY: workerKey
	} as unknown as Env;
	env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
	await putSession(env, {
		sessionId: 'session',
		deviceId: 'device',
		userId: 'reader',
		email: 'reader@example.test',
		supabaseAccessToken: 'access',
		supabaseRefreshToken: 'refresh',
		expiresAt: Math.floor(Date.now() / 1000) + 3600,
		createdAt: 1,
		lastUsedAt: 1
	});
	return env;
}

type ClientDoc = {
	snapshot: string | null;
	updates: { seq: string; update: string }[];
	head_seq: string;
};

async function read(env: Env, path: string) {
	const response = await handleRequest(
		new Request(`${API}${path}`, {
			headers: { cookie: 'ez_mini_device_id=device; ez_mini_active_session_id=session' }
		}),
		env
	);
	assert.equal(response.status, 200);
	return (await response.json()) as ClientDoc;
}

const received = (body: ClientDoc) => [
	...(body.snapshot ? [bytes(body.snapshot)] : []),
	...body.updates.map((entry) => bytes(entry.update))
];
const containsSecret = (body: ClientDoc) =>
	received(body).some((update) => Buffer.from(update).includes(SECRET));

function apply(doc: Y.Doc, updates: Uint8Array[]) {
	for (const update of updates) Y.applyUpdate(doc, update);
	return doc.getText('content').toString();
}

const accountPath = (since: string) => `/pages/${PAGE_ID}/doc?since_seq=${since}`;
const linkPath = (role: 'view' | 'edit', since: string) =>
	`/links/${PAGE_ID}/doc?username=some-user&page=some-page&role=${role}&since_seq=${since}`;

const recipients = [
	{ name: 'a view share', role: 'view', path: accountPath },
	{ name: 'an edit share', role: 'edit', path: accountPath },
	{ name: 'a view link', role: 'view', path: (since: string) => linkPath('view', since) },
	{ name: 'an edit link', role: 'edit', path: (since: string) => linkPath('edit', since) }
] as const;

for (const { name, role, path } of recipients) {
	test(`${name} receives the current document without deleted text`, async () => {
		const env = await environment();
		const { calls, seed, updates } = mockDocument(role);

		const first = await read(env, path('0'));
		assert.equal(containsSecret(first), false);
		assert.equal(first.head_seq, '2');
		assert.equal(apply(new Y.Doc(), received(first)), KEPT);

		// A reader who saw the secret while it was there still converges on its removal.
		const behind = new Y.Doc();
		assert.equal(apply(behind, [seed, updates[0]!]), KEPT + SECRET);
		const later = await read(env, path('1'));
		assert.equal(containsSecret(later), false);
		assert.equal(apply(behind, received(later)), KEPT);

		assert.ok(calls.length > 0);
		assert.ok(calls.every((call) => call.body.p_worker_key === WORKER_KEY));
	});
}

test('the owner still receives the stored updates after the cursor', async () => {
	const env = await environment();
	const { updates } = mockDocument('owner');
	const body = await read(env, accountPath('1'));
	assert.deepEqual(body.updates, [{ seq: '2', update: b64(updates[1]!) }]);
	assert.equal(body.snapshot, null);
});

test('without a configured Worker key, document reads send none', async () => {
	const env = await environment('');
	delete env.CRDT_WORKER_KEY;
	const { calls } = mockDocument('owner');
	await read(env, accountPath('0'));
	assert.deepEqual(calls[0]!.body, { p_page_id: PAGE_ID, p_since_seq: '0' });
});
