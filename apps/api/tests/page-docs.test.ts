import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { handleRequest, type Env } from '../src/index.ts';
import { sessionKey } from '../src/auth/session-store.ts';
import { customTitleFor, derivePageTitle, pageTopic, projectedTitle } from '../src/pages/crdt.ts';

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
}

const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable',
	CORS_ORIGINS: 'https://blank.ethanzhao.ca',
	COOKIE_DOMAIN: '.ethanzhao.ca'
} as unknown as Env;

const API = 'https://mini.api.ethanzhao.ca/v1';
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

test.beforeEach(async () => {
	env.SESSIONS = new MemoryKv() as unknown as KVNamespace;
	delete env.CRDT_TOPIC_SECRET;
	await env.SESSIONS.put(
		sessionKey('device-a', 'owner-session'),
		JSON.stringify({
			sessionId: 'owner-session',
			deviceId: 'device-a',
			userId: 'owner',
			email: 'owner@example.com',
			supabaseAccessToken: 'access-owner',
			supabaseRefreshToken: 'refresh-owner',
			expiresAt: Math.floor(Date.now() / 1000) + 3600,
			createdAt: 1,
			lastUsedAt: 1
		})
	);
});

function call(path: string, options: { method?: string; body?: unknown; session?: boolean } = {}) {
	const cookie =
		options.session === false
			? 'ez_mini_device_id=device-a'
			: 'ez_mini_device_id=device-a; ez_mini_active_session_id=owner-session';
	return handleRequest(
		new Request(`${API}${path}`, {
			method: options.method ?? 'GET',
			headers: { cookie, 'content-type': 'application/json' },
			body: options.body === undefined ? undefined : JSON.stringify(options.body)
		}),
		env
	);
}

type RpcCall = { rpc: string; token: string | null; body: Record<string, unknown> };

function mockSupabase(respond: (call: RpcCall) => unknown): RpcCall[] {
	const calls: RpcCall[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		assert.equal(request.headers.get('content-profile'), 'blank');
		const entry = {
			rpc: new URL(request.url).pathname.replace('/rest/v1/rpc/', ''),
			token: request.headers.get('authorization'),
			body: (await request.json()) as Record<string, unknown>
		};
		calls.push(entry);
		const result = respond(entry);
		return result instanceof Response ? result : Response.json(result);
	}) as typeof fetch;
	return calls;
}

function seedState(content: string, title = '') {
	const doc = new Y.Doc();
	doc.clientID = 0;
	doc.getText('content').insert(0, content);
	if (title) doc.getText('title').insert(0, title);
	return Y.encodeStateAsUpdate(doc);
}

function editOf(state: Uint8Array, edit: (doc: Y.Doc) => void) {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, state);
	const vector = Y.encodeStateVector(doc);
	edit(doc);
	return Y.encodeStateAsUpdate(doc, vector);
}

function pageDoc(overrides: Record<string, unknown> = {}) {
	return {
		page_id: PAGE_ID,
		owner_id: 'owner',
		role: 'owner',
		enabled: true,
		revision: 3,
		title: 'hello',
		content: 'hello',
		head_seq: '0',
		compacted_seq: '0',
		snapshot: b64(seedState('hello')),
		updates: [],
		...overrides
	};
}

test('reading a document returns its bytes as the session account, never the projection', async () => {
	const calls = mockSupabase(() => pageDoc({ head_seq: '4' }));
	const response = await call(`/pages/${PAGE_ID.toUpperCase()}/doc?since_seq=2`);
	assert.equal(response.status, 200);
	const body = (await response.json()) as Record<string, unknown>;
	assert.equal(body.content, undefined);
	assert.equal(body.title, undefined);
	assert.equal(body.head_seq, '4');
	assert.equal(body.snapshot, b64(seedState('hello')));
	assert.deepEqual(calls, [
		{
			rpc: 'get_page_doc',
			token: 'Bearer access-owner',
			body: { p_page_id: PAGE_ID, p_since_seq: '2' }
		}
	]);
});

test('document routes reject bad input or a missing session before contacting Supabase', async () => {
	globalThis.fetch = (async () => {
		throw new Error('Supabase must not be called.');
	}) as typeof fetch;
	for (const [path, options, status] of [
		[`/pages/${PAGE_ID}/doc`, { session: false }, 401],
		[`/pages/not-a-uuid/doc`, {}, 400],
		[`/pages/${PAGE_ID}/doc?since_seq=-1`, {}, 400],
		[`/pages/${PAGE_ID}/doc?since_seq=01`, {}, 400],
		[`/pages/${PAGE_ID}/doc/seed`, { method: 'POST', body: { expected_revision: 0 } }, 400],
		[`/pages/${PAGE_ID}/doc`, { method: 'POST', body: { update: '***', client_id: 1 } }, 400],
		[`/pages/${PAGE_ID}/doc`, { method: 'POST', body: { update: 'AAAA', client_id: -1 } }, 400],
		[
			`/pages/${PAGE_ID}/doc`,
			{ method: 'POST', body: { update: 'A'.repeat(400_000), client_id: 1 } },
			413
		],
		[`/pages/${PAGE_ID}/doc`, { method: 'DELETE' }, 405]
	] as const) {
		const response = await call(path, options);
		assert.equal(response.status, status, path);
	}
});

test('document writes require an allowed app origin and a JSON body', async () => {
	globalThis.fetch = (async () => {
		throw new Error('Supabase must not be called.');
	}) as typeof fetch;
	for (const [headers, status] of [
		[{ origin: 'https://evil.ethanzhao.ca', 'content-type': 'application/json' }, 403],
		[{ origin: 'https://blank.ethanzhao.ca', 'content-type': 'text/plain' }, 415]
	] as const) {
		for (const path of [`/pages/${PAGE_ID}/doc`, `/pages/${PAGE_ID}/doc/seed`]) {
			const response = await handleRequest(
				new Request(`${API}${path}`, {
					method: 'POST',
					headers: {
						cookie: 'ez_mini_device_id=device-a; ez_mini_active_session_id=owner-session',
						...headers
					},
					body: JSON.stringify({ expected_revision: 1, update: 'AAAA', client_id: 1 })
				}),
				env
			);
			assert.equal(response.status, status, `${path} ${JSON.stringify(headers)}`);
		}
	}
});

test('a cursor ahead of the server fails closed', async () => {
	mockSupabase(() => pageDoc({ head_seq: '1' }));
	const response = await call(`/pages/${PAGE_ID}/doc?since_seq=5`);
	assert.equal(response.status, 409);
});

test('seeding builds the deterministic base from server text at the expected revision', async () => {
	const calls = mockSupabase(({ rpc }) =>
		rpc === 'get_page_doc'
			? pageDoc({ enabled: false, snapshot: null, title: 'Pinned', content: 'body' })
			: { conflict: false, enabled: true, revision: 3 }
	);
	const response = await call(`/pages/${PAGE_ID}/doc/seed`, {
		method: 'POST',
		body: { expected_revision: 3 }
	});
	assert.deepEqual(await response.json(), { conflict: false, enabled: true, revision: 3 });
	assert.equal(calls[1]!.rpc, 'seed_page_doc');
	assert.equal(calls[1]!.body.p_expected_revision, 3);
	assert.equal(calls[1]!.body.p_state_base64, b64(seedState('body', 'Pinned')));

	// Automatic titles stay empty in the document so they follow the merged text.
	const seeded = mockSupabase(({ rpc }) =>
		rpc === 'get_page_doc'
			? pageDoc({ enabled: false, snapshot: null, title: 'body', content: 'body' })
			: { conflict: false, enabled: true, revision: 3 }
	);
	await call(`/pages/${PAGE_ID}/doc/seed`, { method: 'POST', body: { expected_revision: 3 } });
	assert.equal(seeded[1]!.body.p_state_base64, b64(seedState('body')));
});

test('seeding a moved or already seeded page does not write a seed', async () => {
	for (const [doc, expected] of [
		[pageDoc({ enabled: false, revision: 4 }), { conflict: true, enabled: false, revision: 4 }],
		[pageDoc({ enabled: true, revision: 9 }), { conflict: false, enabled: true, revision: 9 }]
	] as const) {
		const calls = mockSupabase(() => doc);
		const response = await call(`/pages/${PAGE_ID}/doc/seed`, {
			method: 'POST',
			body: { expected_revision: 3 }
		});
		assert.deepEqual(await response.json(), expected);
		assert.deepEqual(
			calls.map((entry) => entry.rpc),
			['get_page_doc']
		);
	}
});

test('an update is validated, appended with the doorbell topic, and projected', async () => {
	env.CRDT_TOPIC_SECRET = 'test-secret';
	const update = editOf(seedState('hello'), (doc) => doc.getText('content').insert(5, ' world'));
	const calls = mockSupabase(({ rpc }) => {
		if (rpc === 'get_page_doc') return pageDoc({ head_seq: '7' });
		if (rpc === 'append_page_update') return { seq: '8', revision: 4 };
		return { retry: false, head_seq: '8', revision: 5 };
	});
	const response = await call(`/pages/${PAGE_ID}/doc`, {
		method: 'POST',
		body: { update: b64(update), client_id: 42 }
	});
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { seq: '8', revision: 5 });
	assert.deepEqual(
		calls.map((entry) => entry.rpc),
		['get_page_doc', 'append_page_update', 'project_page_doc']
	);
	assert.deepEqual(calls[1]!.body, {
		p_page_id: PAGE_ID,
		p_update_base64: b64(update),
		p_client_id: 42,
		p_topic: await pageTopic('test-secret', PAGE_ID)
	});
	assert.match(String(calls[1]!.body.p_topic), /^blank:p:[A-Za-z0-9_-]{16,64}$/);
	assert.deepEqual(calls[2]!.body, {
		p_page_id: PAGE_ID,
		p_expected_head: '8',
		p_content: 'hello world',
		p_title: 'hello world'
	});
});

test('a projection that raced another append reloads and compacts a long log', async () => {
	const update = editOf(seedState('hello'), (doc) => doc.getText('content').insert(0, '>'));
	const other = editOf(seedState('hello'), (doc) => doc.getText('content').insert(5, '!'));
	let loads = 0;
	const calls = mockSupabase(({ rpc }) => {
		if (rpc === 'get_page_doc') {
			loads += 1;
			return loads === 1
				? pageDoc({ head_seq: '1' })
				: pageDoc({
						head_seq: '300',
						updates: [
							{ seq: '299', update: b64(update) },
							{ seq: '300', update: b64(other) }
						]
					});
		}
		if (rpc === 'append_page_update') return { seq: '2', revision: 4 };
		if (rpc === 'project_page_doc') {
			return calls.filter((entry) => entry.rpc === rpc).length === 1
				? { retry: true, head_seq: '300', revision: 5 }
				: { retry: false, head_seq: '300', revision: 6 };
		}
		return { retry: false, compacted_seq: '300' };
	});
	const response = await call(`/pages/${PAGE_ID}/doc`, {
		method: 'POST',
		body: { update: b64(update), client_id: 7 }
	});
	assert.deepEqual(await response.json(), { seq: '2', revision: 6 });
	assert.deepEqual(
		calls.map((entry) => entry.rpc),
		[
			'get_page_doc',
			'append_page_update',
			'project_page_doc',
			'get_page_doc',
			'project_page_doc',
			'compact_page_doc'
		]
	);
	assert.equal(calls[4]!.body.p_content, '>hello!');
	assert.equal(calls[5]!.body.p_expected_head, '300');
	const compacted = new Y.Doc();
	Y.applyUpdate(compacted, Buffer.from(String(calls[5]!.body.p_state_base64), 'base64'));
	assert.equal(compacted.getText('content').toString(), '>hello!');
});

test('view-only access, unseeded pages and malformed updates never append', async () => {
	const update = b64(editOf(seedState('hello'), (doc) => doc.getText('content').insert(0, 'x')));
	for (const [doc, status, body] of [
		[pageDoc({ role: 'view' }), 403, { update, client_id: 1 }],
		[pageDoc({ enabled: false, snapshot: null }), 409, { update, client_id: 1 }],
		[pageDoc(), 400, { update: b64(new Uint8Array([255, 255, 255, 255])), client_id: 1 }]
	] as const) {
		const calls = mockSupabase(() => doc);
		const response = await call(`/pages/${PAGE_ID}/doc`, { method: 'POST', body });
		assert.equal(response.status, status);
		assert.ok(!calls.some((entry) => entry.rpc === 'append_page_update'));
	}
});

test('oversized page text is rejected before append', async () => {
	const update = editOf(seedState('hello'), (doc) =>
		doc.getText('title').insert(0, 'x'.repeat(49))
	);
	const calls = mockSupabase(() => pageDoc());
	const response = await call(`/pages/${PAGE_ID}/doc`, {
		method: 'POST',
		body: { update: b64(update), client_id: 1 }
	});
	assert.equal(response.status, 413);
	assert.deepEqual(
		calls.map((entry) => entry.rpc),
		['get_page_doc']
	);
});

test('the doorbell topic needs a configured secret and read access', async () => {
	mockSupabase(() => assert.fail('Supabase must not be called without a secret.'));
	assert.equal((await call(`/pages/${PAGE_ID}/doc/topic`)).status, 404);

	env.CRDT_TOPIC_SECRET = 'test-secret';
	const calls = mockSupabase(() => pageDoc());
	const response = await call(`/pages/${PAGE_ID}/doc/topic`);
	assert.deepEqual(await response.json(), { topic: await pageTopic('test-secret', PAGE_ID) });
	assert.deepEqual(
		calls.map((entry) => entry.rpc),
		['get_page_doc']
	);
	assert.notEqual(
		await pageTopic('test-secret', PAGE_ID),
		await pageTopic('other-secret', PAGE_ID)
	);

	mockSupabase(() => Response.json({ code: 'PT404', message: 'page not found' }, { status: 404 }));
	assert.equal((await call(`/pages/${PAGE_ID}/doc/topic`)).status, 404);
});

test('metadata-only page writes never carry title or content', async () => {
	const calls = mockSupabase(() => ({ conflict: false, page: null }));
	await call('/pages/sync', {
		method: 'POST',
		body: {
			id: PAGE_ID,
			title: 'ignored',
			content: 'ignored',
			created_at: '2026-01-01T00:00:00.000Z',
			updated_at: '2026-01-02T00:00:00.000Z',
			deleted_at: '2026-01-02T00:00:00.000Z',
			metadata_only: true,
			expected_revision: 4
		}
	});
	assert.deepEqual(calls[0]!.body, {
		p_page: {
			id: PAGE_ID,
			user_id: 'owner',
			created_at: '2026-01-01T00:00:00.000Z',
			updated_at: '2026-01-02T00:00:00.000Z',
			deleted_at: '2026-01-02T00:00:00.000Z'
		},
		p_expected_revision: 4
	});
});

test('server and client agree on automatic and custom titles', () => {
	assert.equal(derivePageTitle('\n  # Hello   there \nbody'), '# Hello there');
	assert.equal(derivePageTitle(''), 'Untitled');
	assert.equal(customTitleFor('# Hello there', '# Hello there\n'), '');
	assert.equal(customTitleFor('Pinned', 'body'), 'Pinned');
	assert.equal(projectedTitle('', 'first\nsecond'), 'first');
	assert.equal(projectedTitle(' Pinned ', 'first'), 'Pinned');
});
