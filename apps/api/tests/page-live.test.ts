import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { handleRequest, type Env } from '../src/index.ts';
import { legacySessionKey } from '../src/auth/device-sessions.ts';
import {
	LIVE_AUTH_TTL_MS,
	LIVE_CLOSE,
	LiveRoomCore,
	MAX_ACCOUNT_CONNECTIONS,
	MAX_GUEST_CONNECTIONS,
	MAX_ROOM_CONNECTIONS,
	isPageDraft,
	liveColor,
	liveDisplayName,
	type LiveIdentity,
	type LiveSocket
} from '../src/pages/live.ts';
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

const API = 'https://mini.api.ethanzhao.ca/v1';
const ORIGIN = 'https://blank.ethanzhao.ca';
const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const OTHER_PAGE_ID = '0b6a3c1e-2f4d-4a8b-9c7d-5e6f7a8b9c0d';
const WORKER_KEY = 'test-worker-key-7f3a9c';
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

/** Stands in for the PAGE_LIVE namespace and records what each room is sent. */
class FakeRooms {
	requests: Array<{ room: string; url: string; headers: Headers; body: string | null }> = [];
	fail = false;

	idFromName(name: string) {
		return { name } as unknown as DurableObjectId;
	}

	get(id: DurableObjectId) {
		const room = (id as unknown as { name: string }).name;
		return {
			fetch: async (input: string, init: RequestInit = {}) => {
				if (this.fail) throw new Error('room unavailable');
				this.requests.push({
					room,
					url: input,
					headers: new Headers(init.headers),
					body: typeof init.body === 'string' ? init.body : null
				});
				// Node cannot build a 101; the Worker passes the room's response through as is.
				return new Response(null, { status: 204, headers: { 'x-room': room } });
			}
		};
	}

	commands() {
		return this.requests
			.filter((entry) => entry.url.endsWith('/command'))
			.map((entry) => ({ room: entry.room, ...JSON.parse(entry.body!) }));
	}
}

let rooms: FakeRooms;
const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable',
	CORS_ORIGINS: ORIGIN,
	COOKIE_DOMAIN: '.ethanzhao.ca'
} as unknown as Env;

test.beforeEach(async () => {
	rooms = new FakeRooms();
	env.SESSIONS = new MemoryKv() as unknown as KVNamespace;
	env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
	env.PAGE_LIVE = rooms as unknown as DurableObjectNamespace;
	env.CRDT_WORKER_KEY = WORKER_KEY;
	delete env.CRDT_TOPIC_SECRET;
	for (const [sessionId, userId, email, displayName] of [
		['owner-session', 'owner', 'owner@example.com', 'Olive Owner'],
		['editor-session', 'editor', 'editor@example.com', 'editor@example.com']
	] as const) {
		await env.SESSIONS.put(
			legacySessionKey('device-a', sessionId),
			JSON.stringify({
				sessionId,
				deviceId: 'device-a',
				userId,
				email,
				displayName,
				supabaseAccessToken: `access-${userId}`,
				supabaseRefreshToken: `refresh-${userId}`,
				expiresAt: Math.floor(Date.now() / 1000) + 3600,
				createdAt: 1,
				lastUsedAt: 1
			})
		);
	}
});

type RpcCall = { rpc: string; token: string | null; body: Record<string, unknown> };

function mockSupabase(respond: (call: RpcCall) => unknown): RpcCall[] {
	const calls: RpcCall[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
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

function access(overrides: Record<string, unknown> = {}) {
	return {
		page_id: PAGE_ID,
		owner_id: 'owner',
		role: 'owner',
		enabled: true,
		revision: 3,
		title: 'secret title',
		content: 'secret text',
		head_seq: '12',
		compacted_seq: '0',
		snapshot: null,
		updates: [],
		...overrides
	};
}

function connect(
	options: {
		pageId?: string;
		session?: string | null;
		headers?: Record<string, string>;
		query?: string;
	} = {}
) {
	const session = options.session === undefined ? 'owner-session' : options.session;
	return handleRequest(
		new Request(
			`${API}/pages/${options.pageId ?? PAGE_ID}/live${options.query ?? '?client=blank@0.2.0&protocol=4'}`,
			{
				headers: {
					cookie: session
						? `ez_mini_device_id=device-a; ez_mini_active_session_id=${session}`
						: 'ez_mini_device_id=device-a',
					origin: ORIGIN,
					upgrade: 'websocket',
					...options.headers
				}
			}
		),
		env
	);
}

test('an authorized connection reaches only its page room with a server-made identity', async () => {
	const calls = mockSupabase(() => access({ role: 'edit' }));
	const response = await connect({
		session: 'editor-session',
		headers: { 'x-ez-live-identity': '{"role":"owner","userId":"owner"}' }
	});
	assert.equal(response.headers.get('x-room'), PAGE_ID);
	assert.deepEqual(calls, [
		{
			rpc: 'get_page_doc',
			token: 'Bearer access-editor',
			body: { p_page_id: PAGE_ID, p_since_seq: '9007199254740991', p_worker_key: WORKER_KEY }
		}
	]);
	const [forwarded] = rooms.requests;
	assert.equal(forwarded!.url, 'https://page-live/connect');
	assert.equal(forwarded!.headers.get('upgrade'), 'websocket');
	assert.equal(forwarded!.headers.get('cookie'), null, 'no browser headers reach the room');
	const identity = JSON.parse(forwarded!.headers.get('x-ez-live-identity')!) as LiveIdentity;
	assert.equal(identity.userId, 'editor', 'the identity comes from the session, not the client');
	assert.equal(identity.role, 'edit');
	assert.equal(identity.ownerId, 'owner');
	assert.equal(identity.head, '12');
	assert.equal(identity.name, 'editor', 'an email-shaped name shows only its local part');
	assert.equal(identity.color, liveColor('editor'));
	assert.ok(identity.expiresAt > Date.now() && identity.expiresAt <= Date.now() + LIVE_AUTH_TTL_MS);
	assert.equal(JSON.stringify(identity).includes('secret'), false, 'no page text reaches the room');
});

test('live connections are refused before reaching a room', async () => {
	const cases: Array<[string, Parameters<typeof connect>[0], number, unknown]> = [
		['plain request', { headers: { upgrade: '' } }, 426, access()],
		['other site', { headers: { origin: 'https://evil.example' } }, 403, access()],
		['no origin', { headers: { origin: '' } }, 403, access()],
		['signed out', { session: null }, 401, access()],
		['bad page id', { pageId: 'not-a-uuid' }, 400, access()],
		['newer protocol', { query: '?client=blank@0.1.0&protocol=99' }, 503, access()],
		['bad version', { query: '?client=blank@x&protocol=4' }, 400, access()],
		['retired protocol', { query: '?client=blank@0.1.0&protocol=3' }, 426, access()],
		[
			'no access',
			{},
			404,
			Response.json({ message: 'page not found', code: 'PT404' }, { status: 404 })
		],
		['not seeded', {}, 409, access({ enabled: false })],
		['other page answer', {}, 502, access({ page_id: OTHER_PAGE_ID })]
	];
	for (const [name, options, status, answer] of cases) {
		rooms.requests = [];
		mockSupabase(() => answer);
		const response = await connect(options);
		assert.equal(response.status, status, name);
		assert.equal(rooms.requests.length, 0, name);
	}

	delete env.PAGE_LIVE;
	mockSupabase(() => access());
	assert.equal((await connect()).status, 404, 'no binding turns live editing off');
});

test('a stored update is broadcast to the page room as the validated bytes', async () => {
	const seed = new Y.Doc();
	seed.clientID = 0;
	seed.getText('content').insert(0, 'hello');
	const state = Y.encodeStateAsUpdate(seed);
	const doc = new Y.Doc();
	Y.applyUpdate(doc, state);
	const vector = Y.encodeStateVector(doc);
	doc.getText('content').insert(5, ' world');
	const update = Y.encodeStateAsUpdate(doc, vector);
	mockSupabase(({ rpc }) => {
		if (rpc === 'get_page_doc') return access({ head_seq: '7', snapshot: b64(state) });
		if (rpc === 'append_page_update') return { seq: '8', revision: 4 };
		return { retry: false, head_seq: '8', revision: 5 };
	});
	const post = () =>
		handleRequest(
			new Request(`${API}/pages/${PAGE_ID}/doc`, {
				method: 'POST',
				headers: {
					cookie: 'ez_mini_device_id=device-a; ez_mini_active_session_id=owner-session',
					'content-type': 'application/json'
				},
				body: JSON.stringify({ update: b64(update), client_id: 9 })
			}),
			env
		);
	assert.equal((await post()).status, 200);
	assert.deepEqual(rooms.commands(), [
		{ room: PAGE_ID, type: 'update', seq: '8', update: b64(update) }
	]);

	// The room is an optimization: the write still succeeds without it.
	rooms.fail = true;
	assert.equal((await post()).status, 200);
});

test('rejected updates are never broadcast', async () => {
	mockSupabase(() => access({ role: 'view' }));
	const response = await handleRequest(
		new Request(`${API}/pages/${PAGE_ID}/doc`, {
			method: 'POST',
			headers: {
				cookie: 'ez_mini_device_id=device-a; ez_mini_active_session_id=editor-session',
				'content-type': 'application/json'
			},
			body: JSON.stringify({ update: 'AAAA', client_id: 9 })
		}),
		env
	);
	assert.equal(response.status, 403);
	assert.deepEqual(rooms.commands(), []);
});

test('changing sharing or deleting the page makes the room check access again', async () => {
	const owner = 'ez_mini_device_id=device-a; ez_mini_active_session_id=owner-session';
	const send = (path: string, method: string, body?: unknown) =>
		handleRequest(
			new Request(`${API}${path}`, {
				method,
				headers: { cookie: owner, 'content-type': 'application/json' },
				body: body === undefined ? undefined : JSON.stringify(body)
			}),
			env
		);

	mockSupabase(() => ({ share: { email: 'editor@example.com', role: 'view' } }));
	await send(`/pages/${PAGE_ID}/shares`, 'PUT', { email: 'editor@example.com', role: 'view' });
	mockSupabase(() => ({ removed: true }));
	await send(`/pages/${PAGE_ID}/shares/editor%40example.com`, 'DELETE');
	assert.deepEqual(rooms.commands(), [
		{ room: PAGE_ID, type: 'reauthorize', scope: 'shared' },
		{ room: PAGE_ID, type: 'reauthorize', scope: 'shared' }
	]);

	rooms.requests = [];
	mockSupabase(() => ({ deleted: false }));
	await send(`/pages/${PAGE_ID}`, 'DELETE');
	assert.deepEqual(rooms.commands(), [], 'a page that was not deleted keeps its room open');
	mockSupabase(() => ({ deleted: true }));
	await send(`/pages/${PAGE_ID}`, 'DELETE');
	assert.deepEqual(rooms.commands(), [{ room: PAGE_ID, type: 'reauthorize', scope: 'all' }]);
});

test('cursor names never show an email address', () => {
	assert.equal(liveDisplayName({ displayName: 'Ada Lovelace', username: 'ada' }), 'Ada Lovelace');
	assert.equal(liveDisplayName({ displayName: 'ada@example.com', username: null }), 'ada');
	assert.equal(liveDisplayName({ displayName: '  ', username: 'gh-ada' }), 'gh-ada');
	assert.equal(liveDisplayName({ displayName: null, username: null }), 'Collaborator');
	assert.equal(liveDisplayName({ displayName: 'x'.repeat(100), username: null }).length, 40);
	assert.match(liveColor('someone'), /^#[0-9a-f]{6}$/);
});

// ---------------------------------------------------------------------------------------
// Room behavior

class FakeSocket implements LiveSocket {
	sent: unknown[] = [];
	closed: { code?: number; reason?: string } | null = null;
	private attachment: unknown = null;

	send(message: string) {
		if (this.closed) throw new Error('closed');
		this.sent.push(JSON.parse(message));
	}

	close(code?: number, reason?: string) {
		this.closed = { code, reason };
	}

	serializeAttachment(value: unknown) {
		this.attachment = structuredClone(value);
	}

	deserializeAttachment() {
		return this.attachment;
	}

	take() {
		const sent = this.sent;
		this.sent = [];
		return sent as Array<Record<string, unknown>>;
	}
}

function closeCode(socket: FakeSocket) {
	return socket.closed?.code ?? null;
}

function room() {
	const sockets: FakeSocket[] = [];
	const state = { now: 1_000_000, alarm: null as number | null };
	const core = new LiveRoomCore({
		sockets: () => sockets.filter((socket) => !socket.closed),
		now: () => state.now,
		getAlarm: () => state.alarm,
		setAlarm: (at) => {
			state.alarm = at;
		}
	});
	async function join(identity: Partial<LiveIdentity> = {}) {
		const socket = new FakeSocket();
		sockets.push(socket);
		await core.connect(socket, {
			pageId: PAGE_ID,
			ownerId: 'owner',
			userId: 'owner',
			role: 'owner',
			name: 'Owner',
			color: '#2f7fd1',
			head: '3',
			expiresAt: state.now + LIVE_AUTH_TTL_MS,
			...identity
		});
		return socket;
	}
	return { core, state, join, sockets };
}

const cursor = { start: 'AQIDBA==', end: 'BQYHCA==' };

test('collaborators see who is on the page and where their cursors are', async () => {
	const { core, join } = room();
	const owner = await join();
	const [welcome] = owner.take();
	assert.equal(welcome!.type, 'welcome');
	assert.equal(welcome!.role, 'owner');
	assert.equal(welcome!.ownerId, 'owner');
	assert.equal(welcome!.head, '3');
	assert.deepEqual(welcome!.peers, []);

	const editor = await join({ userId: 'editor', role: 'edit', name: 'Eddie', color: '#d94f45' });
	const editorWelcome = editor.take()[0]!;
	const [ownerPeer] = editorWelcome.peers as Array<Record<string, unknown>>;
	assert.deepEqual(ownerPeer, {
		id: welcome!.self,
		name: 'Owner',
		color: '#2f7fd1',
		role: 'owner',
		cursor: null
	});
	assert.equal(
		JSON.stringify(editorWelcome).includes('"userId"'),
		false,
		'account ids stay private'
	);
	const [join_] = owner.take();
	assert.equal(join_!.type, 'join');
	assert.equal((join_!.peer as { name: string }).name, 'Eddie');

	await core.message(editor, JSON.stringify({ type: 'cursor', cursor }));
	assert.deepEqual(owner.take(), [{ type: 'cursor', id: editorWelcome.self, cursor }]);
	assert.deepEqual(editor.take(), [], 'a cursor is not echoed back');

	// A late joiner sees the cursor already placed.
	const late = await join({ userId: 'late', role: 'edit', name: 'Late' });
	const latePeers = late.take()[0]!.peers as Array<{ name: string; cursor: unknown }>;
	assert.deepEqual(latePeers.find((peer) => peer.name === 'Eddie')!.cursor, cursor);

	editor.close(1000);
	core.closed(editor);
	assert.deepEqual(owner.take().at(-1), { type: 'leave', id: editorWelcome.self });
});

test('view-only collaborators follow along without placing a cursor', async () => {
	const { core, join } = room();
	const owner = await join();
	const viewer = await join({ userId: 'viewer', role: 'view', name: 'Vee' });
	owner.take();
	viewer.take();
	await core.message(viewer, JSON.stringify({ type: 'cursor', cursor }));
	assert.deepEqual(owner.take(), []);
	await core.command({ type: 'update', seq: '4', update: 'AAAA' });
	assert.deepEqual(
		viewer.take(),
		[{ type: 'notice', seq: '4' }],
		'view-only sockets learn the position and pull; no document bytes'
	);
	assert.deepEqual(owner.take(), [{ type: 'update', seq: '4', update: 'AAAA' }]);
});

test('an account holds at most five sockets in a room; a sixth closes the oldest', async () => {
	const { state, join } = room();
	const owner = await join();
	const tabs = [];
	for (let index = 0; index < MAX_ACCOUNT_CONNECTIONS; index += 1) {
		state.now += 1000;
		tabs.push(await join({ userId: 'editor', role: 'edit' }));
	}
	owner.take();
	assert.deepEqual(tabs.map(closeCode), [null, null, null, null, null]);

	state.now += 1000;
	const sixth = await join({ userId: 'editor', role: 'edit' });
	assert.equal(tabs[0]!.closed?.code, LIVE_CLOSE.full, 'the oldest socket is closed');
	assert.deepEqual(tabs.slice(1).map(closeCode), [null, null, null, null]);
	assert.equal(closeCode(sixth), null);
	assert.equal(closeCode(owner), null, 'other accounts are not affected');
	const [leave] = owner.take();
	assert.equal(leave!.type, 'leave');
	assert.equal(
		(sixth.take()[0]!.peers as unknown[]).length,
		5,
		'the welcome lists the owner and the four sockets that stayed'
	);
});

test('protocol abuse closes the connection and cursor floods are throttled', async () => {
	const { core, join } = room();
	const owner = await join();
	for (const bad of [
		'not json',
		'x'.repeat(2000),
		JSON.stringify({ type: 'cursor', cursor: { start: '<script>', end: 'AAAA' } }),
		JSON.stringify({ type: 'cursor', cursor: { start: 'A'.repeat(400), end: 'AAAA' } })
	]) {
		const socket = await join({ userId: 'editor', role: 'edit' });
		await core.message(socket, bad);
		assert.equal(socket.closed?.code, LIVE_CLOSE.invalid, bad.slice(0, 20));
	}
	// Unknown message types, including document bytes, are ignored rather than relayed.
	const editor = await join({ userId: 'editor', role: 'edit' });
	owner.take();
	await core.message(editor, JSON.stringify({ type: 'update', seq: '9', update: 'AAAA' }));
	assert.deepEqual(owner.take(), []);

	for (let index = 0; index < 100; index += 1) {
		await core.message(editor, JSON.stringify({ type: 'cursor', cursor }));
	}
	const relayed = owner.take().filter((message) => message.type === 'cursor').length;
	assert.ok(relayed >= 30 && relayed <= 40, `relayed ${relayed}`);
});

/** A typed edit, as an editor's tab sends it while typing. */
function typedDraft(text: string) {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, text);
	return b64(Y.encodeStateAsUpdate(doc));
}

test('issue 72: an editor draft reaches the other editors at once, never viewers', async () => {
	const { core, join } = room();
	const owner = await join();
	const editor = await join({ userId: 'editor', role: 'edit', name: 'Eddie' });
	const viewer = await join({ userId: 'viewer', role: 'view', name: 'Vee' });
	const editorId = editor.take()[0]!.self;
	owner.take();
	viewer.take();

	const update = typedDraft('hello');
	await core.message(editor, JSON.stringify({ type: 'draft', update }));
	assert.deepEqual(owner.take(), [{ type: 'draft', id: editorId, update }]);
	assert.deepEqual(viewer.take(), [], 'view-only sockets get no document bytes');
	assert.deepEqual(editor.take(), [], 'a draft is not echoed back');

	// A viewer cannot draft.
	await core.message(viewer, JSON.stringify({ type: 'draft', update }));
	assert.deepEqual(owner.take(), []);
	assert.equal(closeCode(viewer), null);
});

test('issue 72: a draft that is not a plain text edit closes the connection', async () => {
	const map = new Y.Doc();
	map.getMap('content').set('x', 1);
	const formatted = new Y.Doc();
	formatted.getText('content').insert(0, 'bold', { bold: true });
	const other = new Y.Doc();
	other.getText('secret').insert(0, 'x');
	for (const bad of [
		b64(Y.encodeStateAsUpdate(map)),
		b64(Y.encodeStateAsUpdate(formatted)),
		b64(Y.encodeStateAsUpdate(other)),
		'not base64!',
		''
	]) {
		assert.equal(isPageDraft(bad), false, bad);
	}
	assert.equal(isPageDraft(typedDraft('fine')), true);

	const { core, join } = room();
	const owner = await join();
	const editor = await join({ userId: 'editor', role: 'edit' });
	owner.take();
	await core.message(
		editor,
		JSON.stringify({ type: 'draft', update: b64(Y.encodeStateAsUpdate(map)) })
	);
	assert.equal(closeCode(editor), LIVE_CLOSE.invalid);
	assert.ok(owner.take().every((message) => message.type !== 'draft'));

	// A large message is refused unless it is a draft, and a draft has its own cap.
	const big = await join({ userId: 'big', role: 'edit' });
	await core.message(big, JSON.stringify({ type: 'draft', update: 'A'.repeat(20_000) }));
	assert.equal(closeCode(big), LIVE_CLOSE.invalid);
});

test('issue 72: a draft flood is throttled, not relayed without limit', async () => {
	const { core, join } = room();
	const owner = await join();
	const editor = await join({ userId: 'editor', role: 'edit' });
	owner.take();
	const update = typedDraft('a');
	for (let index = 0; index < 200; index += 1) {
		await core.message(editor, JSON.stringify({ type: 'draft', update }));
	}
	const relayed = owner.take().filter((message) => message.type === 'draft').length;
	assert.ok(relayed >= 60 && relayed <= 70, `relayed ${relayed}`);
	assert.equal(closeCode(editor), null);
});

test('authorization expires, and sharing changes make collaborators reconnect', async () => {
	const { core, state, join } = room();
	const owner = await join();
	const editor = await join({
		userId: 'editor',
		role: 'edit',
		expiresAt: state.now + 60_000
	});
	assert.equal(state.alarm, state.now + 60_000, 'the alarm follows the soonest expiry');
	owner.take();
	editor.take();

	state.now += 61_000;
	await core.command({ type: 'update', seq: '4', update: 'AAAA' });
	assert.equal(editor.closed?.code, LIVE_CLOSE.reauthorize);
	assert.deepEqual(editor.take(), [], 'an expired connection gets no more updates');
	assert.equal(owner.take()[0]!.type, 'leave');
	await core.alarm();
	assert.equal(state.alarm, 1_000_000 + LIVE_AUTH_TTL_MS);

	const viewer = await join({ userId: 'viewer', role: 'view' });
	const ownerTab = await join();
	await core.command({ type: 'reauthorize', scope: 'shared' });
	assert.equal(viewer.closed?.code, LIVE_CLOSE.accessChanged);
	assert.equal(closeCode(owner), null, "the owner's access does not depend on sharing");
	assert.equal(closeCode(ownerTab), null);

	await core.command({ type: 'reauthorize', scope: 'all' });
	assert.equal(closeCode(owner), LIVE_CLOSE.gone);
	assert.equal(closeCode(ownerTab), LIVE_CLOSE.gone);
});

test('a full room turns new connections away', async () => {
	const { join } = room();
	for (let index = 0; index < MAX_ROOM_CONNECTIONS; index += 1) {
		await join({ userId: `user-${index}`, role: 'edit' });
	}
	const extra = await join({ userId: 'extra', role: 'edit' });
	assert.equal(extra.closed?.code, LIVE_CLOSE.full);
});

test('rooms are isolated: one page never hears another page', async () => {
	const first = room();
	const second = room();
	const a = await first.join();
	const b = await second.join({ pageId: OTHER_PAGE_ID });
	a.take();
	b.take();
	await first.join({ userId: 'editor', role: 'edit' });
	await first.core.command({ type: 'update', seq: '4', update: 'AAAA' });
	assert.deepEqual(b.take(), []);
});

const LINK_KEY = 'k7Zq3m9XcV2bN8wR5tY1uA4sD6fG0hJ_lPoIeWxQ';
const VERSION_QUERY = 'client=blank@0.2.0&protocol=4';

function connectByLink(options: { query?: string; protocols?: string; session?: string } = {}) {
	return handleRequest(
		new Request(`${API}/links/${PAGE_ID}/live?${VERSION_QUERY}${options.query ?? ''}`, {
			headers: {
				cookie: options.session
					? `ez_mini_device_id=device-a; ez_mini_active_session_id=${options.session}`
					: 'ez_mini_device_id=device-friend',
				origin: ORIGIN,
				upgrade: 'websocket',
				'sec-websocket-protocol': options.protocols ?? `blank-link, key.${LINK_KEY}`
			}
		}),
		env
	);
}

const linkAccess = (role: 'owner' | 'edit' | 'view') => ({
	page_id: PAGE_ID,
	owner_id: 'owner',
	role,
	enabled: true,
	head_seq: '12',
	shows_photo: false
});

test('someone with an edit link and no account joins the room as a guest under a fruit name', async () => {
	const calls = mockSupabase(() => linkAccess('edit'));
	const response = await connectByLink({ query: '&name=Mango' });
	assert.equal(response.headers.get('x-room'), PAGE_ID);
	assert.equal(calls.length, 1);
	assert.equal(calls[0]!.rpc, 'get_page_access');
	assert.equal(calls[0]!.token, 'Bearer publishable');
	assert.equal(calls[0]!.body.p_key_hash?.toString().length, 64);
	assert.equal(calls[0]!.body.p_worker_key, WORKER_KEY);
	const identity = JSON.parse(rooms.requests[0]!.headers.get('x-ez-live-identity')!);
	assert.equal(identity.name, 'Anonymous Mango');
	assert.equal(identity.role, 'edit');
	assert.equal(identity.guest, true);
	assert.doesNotMatch(identity.userId, /device-friend/, 'the device cookie stays with the Worker');

	// A made-up name is not shown to anyone, and an account that came by link is not named either.
	await connectByLink({ query: '&name=Ethan' });
	await connectByLink({ query: '&name=Kiwi', session: 'editor-session' });
	const names = rooms.requests
		.slice(1)
		.map((entry) => JSON.parse(entry.headers.get('x-ez-live-identity')!).name);
	assert.deepEqual(names, ['Anonymous', 'Anonymous Kiwi']);
});

test('a link without edit access, or none at all, never reaches the room', async () => {
	mockSupabase(() => linkAccess('view'));
	assert.equal((await connectByLink()).status, 403);
	mockSupabase(() => Response.json({ message: 'no', code: 'PT404' }, { status: 404 }));
	assert.equal((await connectByLink()).status, 404);
	const calls = mockSupabase(() => linkAccess('edit'));
	assert.equal((await connectByLink({ protocols: 'chat' })).status, 400);
	assert.equal(calls.length, 0);
	assert.equal(rooms.requests.length, 0);
});

test('a guest’s cursor reaches the owner, and a guest learns nobody’s name or account', async () => {
	const { join, core } = room();
	const owner = await join({ name: 'Olive Owner' });
	await join({ userId: 'editor', role: 'edit', name: 'Eddie' });
	owner.take();
	const guest = await join({
		userId: 'device:1',
		role: 'edit',
		name: 'Anonymous Mango',
		guest: true
	});
	const [welcome] = guest.take();
	assert.equal(welcome!.ownerId, '');
	assert.deepEqual(
		(welcome!.peers as Array<{ name: string }>).map((peer) => peer.name),
		['Page owner', 'Collaborator']
	);
	const [joined] = owner.take();
	assert.equal((joined!.peer as { name: string }).name, 'Anonymous Mango');

	await core.message(guest, JSON.stringify({ type: 'cursor', cursor }));
	assert.deepEqual(owner.take(), [{ type: 'cursor', id: welcome!.self, cursor }]);

	// Another guest is known by their fruit name; someone new with an account is not named to guests.
	const other = await join({
		userId: 'device:2',
		role: 'edit',
		name: 'Anonymous Kiwi',
		guest: true
	});
	assert.equal((guest.take()[0]!.peer as { name: string }).name, 'Anonymous Kiwi');
	assert.equal((other.take()[0]!.peers as unknown[]).length, 3);
	await join({ userId: 'late', role: 'edit', name: 'Lena' });
	assert.equal((guest.take()[0]!.peer as { name: string }).name, 'Collaborator');
});

test('guests fill only their own seats, so the owner still gets in', async () => {
	const { join } = room();
	for (let index = 0; index < MAX_GUEST_CONNECTIONS; index += 1) {
		await join({ userId: `device:${index}`, role: 'edit', guest: true });
	}
	const extra = await join({ userId: 'device:extra', role: 'edit', guest: true });
	assert.equal(extra.closed?.code, LIVE_CLOSE.full);
	assert.equal((await join()).closed, null);
});

test('changing or revoking a page’s links makes its guests reconnect; a new link disturbs nobody', async () => {
	mockSupabase(() => ({}));
	const change = (method: string, path: string, body?: unknown) =>
		handleRequest(
			new Request(`${API}/pages/${PAGE_ID}/${path}`, {
				method,
				headers: {
					cookie: 'ez_mini_device_id=device-a; ez_mini_active_session_id=owner-session',
					origin: ORIGIN,
					'x-ez-client': 'blank@0.2.0',
					'x-ez-sync-protocol': '4',
					...(body ? { 'content-type': 'application/json' } : {})
				},
				body: body ? JSON.stringify(body) : undefined
			}),
			env
		);
	const keyId = 'b5e2d6f0-3c2a-4a43-9d8e-0c3f2a1b7e11';
	await change('POST', 'links', { role: 'edit' });
	await change('GET', 'links');
	assert.deepEqual(rooms.commands(), []);
	for (const [method, path, body] of [
		['PUT', 'links/public', { level: 'private' }],
		['PATCH', `links/${keyId}`, { role: 'view' }],
		['DELETE', `links/${keyId}`, undefined],
		['PUT', 'slug', { slug: 'new-name' }]
	] as const) {
		rooms.requests = [];
		assert.equal((await change(method, path, body)).status, 200, `${method} ${path}`);
		assert.deepEqual(rooms.commands(), [{ room: PAGE_ID, type: 'reauthorize', scope: 'shared' }]);
	}
});
