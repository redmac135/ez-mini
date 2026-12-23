import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { handleRequest, type Env } from '../src/index.ts';
import { legacySessionKey } from '../src/auth/device-sessions.ts';
import { derivePageTitle, pageTopic, projectedTitle } from '../src/pages/crdt.ts';
import { deviceSessionsNamespace } from './device-sessions-fake.ts';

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
	CORS_ORIGINS: 'https://blank.ethanzhao.ca',
	COOKIE_DOMAIN: '.ethanzhao.ca'
} as unknown as Env;

const API = 'https://mini.api.ethanzhao.ca/v1';
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const WORKER_KEY = 'test-worker-key-7f3a9c';
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

test.beforeEach(async () => {
	env.SESSIONS = new MemoryKv() as unknown as KVNamespace;
	env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
	delete env.CRDT_TOPIC_SECRET;
	env.CRDT_WORKER_KEY = WORKER_KEY;
	await env.SESSIONS.put(
		legacySessionKey('device-a', 'owner-session'),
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
		const result = entry.rpc === 'claim_page_doc_client_ids' ? { conflicts: [] } : respond(entry);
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
			body: { p_page_id: PAGE_ID, p_since_seq: '2', p_worker_key: WORKER_KEY }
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
		[`/pages/${PAGE_ID}/doc/seed`, { method: 'POST', body: { expected_revision: 3 } }, 404],
		[
			`/pages/${PAGE_ID}/doc`,
			{ method: 'POST', body: { update: 'AAAA', client_id: 1, create: true } },
			400
		],
		[`/pages/${PAGE_ID}/doc`, { method: 'POST', body: { update: '***', client_id: 1 } }, 400],
		[`/pages/${PAGE_ID}/doc`, { method: 'POST', body: { update: 'AAAA', client_id: -1 } }, 400],
		[
			`/pages/${PAGE_ID}/doc`,
			{ method: 'POST', body: { update: 'A'.repeat(5_600_000), client_id: 1 } },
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
		for (const path of [`/pages/${PAGE_ID}/doc`]) {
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

test('a page without a document, written before documents existed, is missing', async () => {
	for (const role of ['owner', 'edit', 'view']) {
		const calls = mockSupabase(() =>
			pageDoc({ role, enabled: false, snapshot: null, title: 'Pinned', content: 'body' })
		);
		const update = b64(editOf(seedState('hello'), (doc) => doc.getText('content').insert(0, 'x')));
		assert.equal((await call(`/pages/${PAGE_ID}/doc`)).status, 404, role);
		const response = await call(`/pages/${PAGE_ID}/doc`, {
			method: 'POST',
			body: { update, client_id: 1 }
		});
		assert.equal(response.status, 404, role);
		assert.deepEqual(
			calls.map((entry) => entry.rpc),
			['get_page_doc', 'get_page_doc']
		);
	}
});

test('a first push creates the page as the session account, then appends its update', async () => {
	const update = b64(
		editOf(new Uint8Array([0, 0]), (doc) => doc.getText('content').insert(0, 'new page'))
	);
	const calls = mockSupabase(({ rpc }) => {
		if (rpc === 'create_page_doc') return { created: true, enabled: true };
		if (rpc === 'get_page_doc') {
			return pageDoc({ snapshot: null, head_seq: '0', title: 'Untitled', content: '' });
		}
		if (rpc === 'append_page_update') return { seq: '1', revision: 2 };
		return { retry: false, head_seq: '1', revision: 3 };
	});
	const response = await call(`/pages/${PAGE_ID}/doc`, {
		method: 'POST',
		body: { update, client_id: 5, create: true, created_at: '2030-01-01T00:00:00.000Z' }
	});
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { seq: '1', revision: 3 });
	assert.deepEqual(
		calls.map((entry) => entry.rpc),
		[
			'create_page_doc',
			'get_page_doc',
			'claim_page_doc_client_ids',
			'append_page_update',
			'project_page_doc'
		]
	);
	assert.deepEqual(calls[0]!.body, {
		p_page_id: PAGE_ID,
		p_created_at: '2030-01-01T00:00:00.000Z',
		p_worker_key: WORKER_KEY
	});
	assert.equal(calls[0]!.token, 'Bearer access-owner');
	assert.equal(calls[4]!.body.p_content, 'new page');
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
		['get_page_doc', 'claim_page_doc_client_ids', 'append_page_update', 'project_page_doc']
	);
	assert.deepEqual(calls[2]!.body, {
		p_page_id: PAGE_ID,
		p_update_base64: b64(update),
		p_client_id: 42,
		p_topic: await pageTopic('test-secret', PAGE_ID),
		p_worker_key: WORKER_KEY
	});
	assert.match(String(calls[2]!.body.p_topic), /^blank:p:[A-Za-z0-9_-]{16,64}$/);
	assert.deepEqual(calls[3]!.body, {
		p_page_id: PAGE_ID,
		p_expected_head: '8',
		p_content: 'hello world',
		p_title: 'hello world',
		p_worker_key: WORKER_KEY
	});
	assert.equal(calls[0]!.body.p_worker_key, WORKER_KEY);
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
			'claim_page_doc_client_ids',
			'append_page_update',
			'project_page_doc',
			'get_page_doc',
			'project_page_doc',
			'compact_page_doc'
		]
	);
	assert.equal(calls[5]!.body.p_content, '>hello!');
	assert.equal(calls[6]!.body.p_expected_head, '300');
	for (const entry of calls) assert.equal(entry.body.p_worker_key, WORKER_KEY);
	const compacted = new Y.Doc();
	Y.applyUpdate(compacted, Buffer.from(String(calls[6]!.body.p_state_base64), 'base64'));
	assert.equal(compacted.getText('content').toString(), '>hello!');
});

test('view-only access, unseeded pages and malformed updates never append', async () => {
	const update = b64(editOf(seedState('hello'), (doc) => doc.getText('content').insert(0, 'x')));
	for (const [doc, status, body] of [
		[pageDoc({ role: 'view' }), 403, { update, client_id: 1 }],
		[pageDoc({ role: 'view', enabled: false, snapshot: null }), 404, { update, client_id: 1 }],
		[pageDoc(), 400, { update: b64(new Uint8Array([255, 255, 255, 255])), client_id: 1 }]
	] as const) {
		const calls = mockSupabase(() => doc);
		const response = await call(`/pages/${PAGE_ID}/doc`, { method: 'POST', body });
		assert.equal(response.status, status);
		assert.ok(!calls.some((entry) => entry.rpc === 'append_page_update'));
	}
});

test('without CRDT_WORKER_KEY, document writes fail closed and reads still work', async () => {
	delete env.CRDT_WORKER_KEY;
	globalThis.fetch = (async () => {
		throw new Error('Supabase must not be called.');
	}) as typeof fetch;
	const update = b64(editOf(seedState('hello'), (doc) => doc.getText('content').insert(0, 'x')));
	for (const [path, body] of [
		[`/pages/${PAGE_ID}/doc`, { update, client_id: 1 }],
		[
			`/pages/${PAGE_ID}/doc`,
			{ update, client_id: 1, create: true, created_at: '2030-01-01T00:00:00.000Z' }
		]
	] as const) {
		const response = await call(path, { method: 'POST', body });
		assert.equal(response.status, 503, path);
		assert.equal(
			((await response.json()) as { error?: string }).error,
			'Page documents are not configured.'
		);
	}
	const calls = mockSupabase(() => pageDoc());
	assert.equal((await call(`/pages/${PAGE_ID}/doc`)).status, 200);
	assert.deepEqual(
		calls.map((entry) => entry.rpc),
		['get_page_doc']
	);
});

test('the worker key never appears in a response, even when Supabase refuses it', async () => {
	const update = b64(editOf(seedState('hello'), (doc) => doc.getText('content').insert(0, 'x')));
	for (const refusal of [
		{ code: '42501', message: 'page documents are written only through the API' },
		{ code: '42501', message: 'page is shared view only' }
	]) {
		for (const [label, options, doc, keyCall] of [
			['append', { method: 'POST', body: { update, client_id: 1 } }, pageDoc(), 1],
			[
				'create',
				{
					method: 'POST',
					body: { update, client_id: 1, create: true, created_at: '2030-01-01T00:00:00.000Z' }
				},
				pageDoc(),
				0
			]
		] as const) {
			const calls = mockSupabase(({ rpc }) =>
				rpc === 'get_page_doc' ? doc : Response.json(refusal, { status: 403 })
			);
			const response = await call(`/pages/${PAGE_ID}/doc`, options);
			assert.equal(response.status, 403, label);
			assert.equal(calls[keyCall]!.body.p_worker_key, WORKER_KEY);
			const text = await response.text();
			assert.ok(!text.includes(WORKER_KEY), `${label} leaked the key`);
		}
	}
	mockSupabase(({ rpc }) =>
		rpc === 'get_page_doc'
			? pageDoc({ head_seq: '1' })
			: rpc === 'append_page_update'
				? { seq: '2', revision: 4 }
				: { retry: false, head_seq: '2', revision: 5 }
	);
	const ok = await call(`/pages/${PAGE_ID}/doc`, {
		method: 'POST',
		body: { update, client_id: 1 }
	});
	assert.equal(ok.status, 200);
	assert.ok(!(await ok.text()).includes(WORKER_KEY));
});

test('updates that add anything but plain content and title text are rejected', async () => {
	const updates = [
		editOf(seedState('hello'), (doc) => doc.getMap('extra').set('x', 1)),
		editOf(seedState('hello'), (doc) => doc.getText('content').format(0, 2, { bold: true })),
		editOf(seedState('hello'), (doc) => doc.getText('content').insertEmbed(0, { image: 'x' })),
		editOf(seedState('hello'), (doc) => doc.getText('title').insertEmbed(0, new Y.Map()))
	];
	for (const update of updates) {
		const calls = mockSupabase(() => pageDoc());
		const response = await call(`/pages/${PAGE_ID}/doc`, {
			method: 'POST',
			body: { update: b64(update), client_id: 1 }
		});
		assert.equal(response.status, 400);
		assert.deepEqual(
			calls.map((entry) => entry.rpc),
			['get_page_doc']
		);
	}
});

test('one undecodable stored update is skipped instead of blocking every append', async () => {
	const earlier = editOf(seedState('hello'), (doc) => doc.getText('content').insert(5, '!'));
	const update = editOf(seedState('hello'), (doc) => doc.getText('content').insert(0, '>'));
	const calls = mockSupabase(({ rpc }) => {
		if (rpc === 'get_page_doc') {
			return pageDoc({
				head_seq: '2',
				updates: [
					{ seq: '1', update: b64(new Uint8Array([255, 255, 255, 255])) },
					{ seq: '2', update: b64(earlier) }
				]
			});
		}
		if (rpc === 'append_page_update') return { seq: '3', revision: 6 };
		return { retry: false, head_seq: '3', revision: 7 };
	});
	const warn = console.warn;
	console.warn = () => {};
	try {
		const response = await call(`/pages/${PAGE_ID}/doc`, {
			method: 'POST',
			body: { update: b64(update), client_id: 1 }
		});
		assert.equal(response.status, 200);
	} finally {
		console.warn = warn;
	}
	assert.equal(calls.find((entry) => entry.rpc === 'project_page_doc')!.body.p_content, '>hello!');

	mockSupabase(() => pageDoc({ snapshot: b64(new Uint8Array([255, 255, 255, 255])) }));
	const broken = await call(`/pages/${PAGE_ID}/doc`, {
		method: 'POST',
		body: { update: b64(update), client_id: 1 }
	});
	assert.equal(broken.status, 400, 'an undecodable snapshot still fails closed');
});

test('oversized page text is rejected before append', async () => {
	const update = editOf(seedState('hello'), (doc) =>
		doc.getText('title').insert(0, 'x'.repeat(4_097))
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

test('issue 69: two people renaming a page at once still sync, with the title clipped', async () => {
	// Each rename replaces the title text, so concurrent renames merge side by side.
	const base = seedState('hello');
	const first = editOf(base, (doc) => {
		doc.clientID = 1;
		doc.getText('title').insert(0, 'Quarterly planning notes for the team');
	});
	const second = editOf(base, (doc) => {
		doc.clientID = 2;
		doc.getText('title').insert(0, 'Planning, second draft from Sam');
	});
	const merged = new Y.Doc();
	Y.applyUpdate(merged, base);
	Y.applyUpdate(merged, first);
	const calls = mockSupabase(({ rpc }) => {
		if (rpc === 'get_page_doc') {
			return pageDoc({ head_seq: '1', snapshot: b64(Y.encodeStateAsUpdate(merged)) });
		}
		if (rpc === 'append_page_update') return { seq: '2', revision: 4 };
		return { retry: false, head_seq: '2', revision: 5 };
	});
	const response = await call(`/pages/${PAGE_ID}/doc`, {
		method: 'POST',
		body: { update: b64(second), client_id: 2 }
	});
	assert.equal(response.status, 200);
	const projection = calls.find((entry) => entry.rpc === 'project_page_doc')!;
	assert.ok(String(projection.body.p_title).length <= 48);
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

test('issue 56 projects formatted and custom titles consistently', () => {
	assert.equal(derivePageTitle('\n  # Hello   there \nbody'), 'Hello there');
	assert.equal(derivePageTitle(''), 'Untitled');
	assert.equal(projectedTitle('', 'snake_case_name'), 'snake_case_name');
	assert.equal(projectedTitle('', 'a*b*c'), 'a*b*c');
	assert.equal(projectedTitle('', '```\nthis is a title\n```'), 'this is a title');
	assert.equal(projectedTitle(' Pinned ', '# first'), 'Pinned');
});

test('issue 56 writes readable titles through the page document route', async () => {
	for (const [content, custom, expected] of [
		['\n# **Hello world**', '', 'Hello world'],
		['snake_case_name', '', 'snake_case_name'],
		['# Heading', 'Pinned title', 'Pinned title']
	]) {
		const state = seedState(content, custom);
		const update = editOf(state, (doc) => doc.getText('content').insert(content.length, '\nMore'));
		const calls = mockSupabase(({ rpc }) => {
			if (rpc === 'get_page_doc') return pageDoc({ snapshot: b64(state), head_seq: '7' });
			if (rpc === 'append_page_update') return { seq: '8', revision: 4 };
			return { retry: false, head_seq: '8', revision: 5 };
		});
		const response = await call(`/pages/${PAGE_ID}/doc`, {
			method: 'POST',
			body: { update: b64(update), client_id: 42 }
		});
		assert.equal(response.status, 200);
		assert.equal(calls.find((entry) => entry.rpc === 'project_page_doc')?.body.p_title, expected);
	}
});

// ---------------------------------------------------------------------------------------------
// POST /pages/docs: many pages in one round trip

const SECOND_PAGE = '7c1f3d2e-5b6a-4c8d-9e0f-1a2b3c4d5e6f';

function contentOf(updates: Uint8Array[]) {
	const doc = new Y.Doc();
	for (const update of updates) Y.applyUpdate(doc, update);
	return doc.getText('content').toString();
}

test('a batch read merges each page into one update, without the projection', async () => {
	const snapshot = seedState('hello');
	const first = editOf(snapshot, (doc) => doc.getText('content').insert(5, ' world'));
	const second = editOf(Y.mergeUpdates([snapshot, first]), (doc) =>
		doc.getText('content').insert(11, '!')
	);
	const calls = mockSupabase(() => ({
		pages: [
			{
				page_id: PAGE_ID,
				role: 'owner',
				head_seq: '5',
				compacted_seq: '3',
				snapshot: b64(snapshot),
				updates: [
					{ seq: '4', update: b64(first) },
					{ seq: '5', update: b64(second) }
				]
			},
			{ page_id: SECOND_PAGE, missing: true }
		]
	}));
	const response = await call('/pages/docs', {
		method: 'POST',
		body: { pages: [{ id: PAGE_ID.toUpperCase(), since_seq: '0' }, { id: SECOND_PAGE }] }
	});
	assert.equal(response.status, 200);
	const body = (await response.json()) as { pages: Array<Record<string, unknown>> };
	assert.equal(body.pages.length, 2);
	assert.deepEqual(Object.keys(body.pages[0]!).sort(), ['head_seq', 'id', 'role', 'update']);
	assert.equal(body.pages[0]!.head_seq, '5');
	assert.equal(contentOf([Buffer.from(body.pages[0]!.update as string, 'base64')]), 'hello world!');
	assert.deepEqual(body.pages[1], { id: SECOND_PAGE, missing: true });
	assert.deepEqual(calls, [
		{
			rpc: 'get_page_docs',
			token: 'Bearer access-owner',
			body: {
				p_pages: [
					{ id: PAGE_ID, since_seq: '0' },
					{ id: SECOND_PAGE, since_seq: '0' }
				],
				p_worker_key: WORKER_KEY,
				p_max_bytes: 4 * 1024 * 1024
			}
		}
	]);
});

test('a state vector cuts a re-sent snapshot down to what the device is missing', async () => {
	// The device holds a long page; the server compacted past its cursor meanwhile.
	const long = seedState('x'.repeat(50_000));
	const edit = editOf(long, (doc) => doc.getText('content').insert(0, 'new '));
	const device = new Y.Doc();
	Y.applyUpdate(device, long);
	mockSupabase(() => ({
		pages: [
			{
				page_id: PAGE_ID,
				role: 'owner',
				head_seq: '9',
				compacted_seq: '9',
				snapshot: b64(Y.mergeUpdates([long, edit])),
				updates: []
			}
		]
	}));
	const response = await call('/pages/docs', {
		method: 'POST',
		body: {
			pages: [{ id: PAGE_ID, since_seq: '2', state_vector: b64(Y.encodeStateVector(device)) }]
		}
	});
	const [page] = ((await response.json()) as { pages: Array<{ update: string }> }).pages;
	const update = Buffer.from(page!.update, 'base64');
	assert.ok(update.byteLength < 200, `expected a small diff, got ${update.byteLength} bytes`);
	Y.applyUpdate(device, update);
	assert.equal(device.getText('content').toString(), `new ${'x'.repeat(50_000)}`);
});

test('a recipient in a batch gets the current state, never deleted text', async () => {
	const state = seedState('keep secret');
	const removal = editOf(state, (doc) => doc.getText('content').delete(4, 7));
	mockSupabase(() => ({
		pages: [
			{
				page_id: PAGE_ID,
				role: 'view',
				head_seq: '2',
				compacted_seq: '0',
				snapshot: b64(state),
				updates: [{ seq: '2', update: b64(removal) }]
			}
		]
	}));
	const response = await call('/pages/docs', {
		method: 'POST',
		body: { pages: [{ id: PAGE_ID }] }
	});
	const [page] = ((await response.json()) as { pages: Array<{ update: string; role: string }> })
		.pages;
	assert.equal(page!.role, 'view');
	const bytes = Buffer.from(page!.update, 'base64');
	assert.equal(contentOf([bytes]), 'keep');
	assert.equal(bytes.toString('latin1').includes('secret'), false);
});

test('a batch passes deferred, ahead and empty pages through', async () => {
	mockSupabase(() => ({
		pages: [
			{
				page_id: PAGE_ID,
				role: 'owner',
				head_seq: '0',
				compacted_seq: '0',
				snapshot: null,
				updates: []
			},
			{ page_id: SECOND_PAGE, deferred: true }
		]
	}));
	let response = await call('/pages/docs', {
		method: 'POST',
		body: { pages: [{ id: PAGE_ID }, { id: SECOND_PAGE }] }
	});
	assert.deepEqual(((await response.json()) as { pages: unknown[] }).pages, [
		{ id: PAGE_ID, role: 'owner', head_seq: '0', update: null },
		{ id: SECOND_PAGE, deferred: true }
	]);
	mockSupabase(() => ({
		pages: [{ page_id: PAGE_ID, role: 'owner', head_seq: '1', ahead: true }]
	}));
	response = await call('/pages/docs', {
		method: 'POST',
		body: { pages: [{ id: PAGE_ID, since_seq: '7' }] }
	});
	assert.deepEqual(((await response.json()) as { pages: unknown[] }).pages, [
		{ id: PAGE_ID, ahead: true }
	]);
});

test('a page whose stored updates cannot be merged is read on its own', async () => {
	mockSupabase(() => ({
		pages: [
			{
				page_id: PAGE_ID,
				role: 'owner',
				head_seq: '2',
				compacted_seq: '0',
				snapshot: b64(seedState('hello')),
				updates: [{ seq: '2', update: b64(new Uint8Array([9, 9, 9, 9])) }]
			}
		]
	}));
	const response = await call('/pages/docs', {
		method: 'POST',
		body: { pages: [{ id: PAGE_ID }] }
	});
	assert.deepEqual(((await response.json()) as { pages: unknown[] }).pages, [
		{ id: PAGE_ID, single: true }
	]);
});

test('a batch read refuses bad input or a missing session before contacting Supabase', async () => {
	globalThis.fetch = (async () => {
		throw new Error('Supabase must not be called.');
	}) as typeof fetch;
	const tooMany = Array.from({ length: 51 }, () => ({ id: PAGE_ID }));
	for (const [options, status] of [
		[{ method: 'POST', body: { pages: [{ id: PAGE_ID }] }, session: false }, 401],
		[{ method: 'GET' }, 405],
		[{ method: 'POST', body: { pages: 'all' } }, 400],
		[{ method: 'POST', body: { pages: tooMany } }, 400],
		[{ method: 'POST', body: { pages: [{ id: 'nope' }] } }, 400],
		[{ method: 'POST', body: { pages: [{ id: PAGE_ID, since_seq: '-1' }] } }, 400],
		[{ method: 'POST', body: { pages: [{ id: PAGE_ID, state_vector: '***' }] } }, 400]
	] as const) {
		const response = await call('/pages/docs', options);
		assert.equal(response.status, status, JSON.stringify(options).slice(0, 80));
	}
	const empty = await call('/pages/docs', { method: 'POST', body: { pages: [] } });
	assert.deepEqual(await empty.json(), { pages: [] });
});
