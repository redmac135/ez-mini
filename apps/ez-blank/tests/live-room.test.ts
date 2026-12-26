import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import {
	createLiveRoom,
	type LiveRoomOptions,
	type LiveSocketLike
} from '../src/lib/blank/live-room.ts';

class FakeSocket implements LiveSocketLike {
	readyState = 1;
	onopen: ((event: unknown) => void) | null = null;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onclose: ((event: { code: number }) => void) | null = null;
	onerror: ((event: unknown) => void) | null = null;
	sent: string[] = [];
	closeCode: number | null = null;

	send(data: string) {
		this.sent.push(data);
	}

	close(code = 1000) {
		this.readyState = 3;
		this.closeCode = code;
		this.onclose?.({ code });
	}

	receive(message: unknown) {
		this.onmessage?.({ data: JSON.stringify(message) });
	}

	serverClose(code: number) {
		this.readyState = 3;
		this.closeCode = code;
		this.onclose?.({ code });
	}
}

function harness() {
	const sockets: FakeSocket[] = [];
	const offered: string[][] = [];
	const timers = new Map<number, { callback: () => void; delay: number }>();
	let nextTimer = 0;
	const joined: unknown[] = [];
	const peerLists: unknown[][] = [];
	const updates: Array<{ pageId: string; seq: string; bytes: number[] }> = [];
	const drafts: Array<{ pageId: string; update: Uint8Array }> = [];
	const notices: Array<{ pageId: string; seq: string }> = [];
	const accessChanged: string[] = [];
	const left: string[] = [];
	const options: LiveRoomOptions = {
		url: ({ pageId }) => `wss://api.example/pages/${pageId}/live`,
		createSocket: (_url, protocols) => {
			const socket = new FakeSocket();
			offered.push(protocols);
			sockets.push(socket);
			return socket;
		},
		onJoined: (pageId, data) => joined.push({ pageId, ...data }),
		onPeers: (pageId, peers) => peerLists.push([{ pageId }, ...peers]),
		onUpdate: (pageId, seq, update) => updates.push({ pageId, seq, bytes: [...update] }),
		onDraft: (pageId, update) => drafts.push({ pageId, update }),
		onNotice: (pageId, seq) => notices.push({ pageId, seq }),
		onAccessChanged: (pageId) => accessChanged.push(pageId),
		onLeft: (pageId) => left.push(pageId),
		setTimer: (callback, delay) => {
			const id = ++nextTimer;
			timers.set(id, { callback, delay });
			return id;
		},
		clearTimer: (handle) => timers.delete(handle as number),
		random: () => 0.5
	};
	const room = createLiveRoom(options);
	return {
		room,
		sockets,
		offered,
		timers,
		joined,
		peerLists,
		updates,
		drafts,
		notices,
		accessChanged,
		left,
		fireTimer(delay?: number) {
			const entry = [...timers.entries()].find(
				([, timer]) => delay === undefined || timer.delay === delay
			);
			assert.ok(entry, `expected a scheduled timer${delay === undefined ? '' : ` at ${delay}ms`}`);
			timers.delete(entry[0]);
			entry[1].callback();
		}
	};
}

const TARGET = { key: 'account-a:page-a', pageId: 'page-a' };
const PEER = {
	type: 'welcome',
	self: 'self-a',
	role: 'edit',
	ownerId: 'owner-a',
	head: '7',
	peers: [
		{ id: 'peer-b', name: 'Bea', color: '#2f7fd1', role: 'view', cursor: null },
		{
			id: 'peer-hidden',
			name: 'Not a color',
			color: 'javascript:alert(1)',
			role: 'edit',
			cursor: null
		}
	]
};

const flushTimers = (h: ReturnType<typeof harness>) => {
	while (h.timers.size) h.fireTimer();
};

test('a page opened by link says so, with its key beside the URL and never in it', () => {
	const h = harness();
	h.room.watch(TARGET);
	h.room.watch({ ...TARGET, key: 'b', link: { path: '/ann/notes', role: 'edit' } });
	h.room.watch({ ...TARGET, key: 'c', link: { path: '/share', role: 'edit', key: 'secret-key' } });
	assert.deepEqual(h.offered, [[], ['blank-link'], ['blank-link', 'key.secret-key']]);
});

test('a seq notice asks the page to pull and carries no update', () => {
	const h = harness();
	h.room.watch(TARGET);
	h.sockets[0]!.receive({ type: 'notice', seq: '9' });
	assert.deepEqual(h.notices, [], 'ignored before the welcome');
	h.sockets[0]!.receive(PEER);
	h.sockets[0]!.receive({ type: 'notice', seq: '9' });
	h.sockets[0]!.receive({ type: 'notice', seq: 'x' });
	assert.deepEqual(h.notices, [{ pageId: 'page-a', seq: '9' }]);
	assert.deepEqual(h.updates, []);
});

test('live transport validates welcomes, relays document updates, and sends only the latest cursor', () => {
	const h = harness();
	h.room.watch(TARGET);
	assert.equal(h.sockets.length, 1);
	h.sockets[0]!.receive(PEER);
	h.sockets[0]!.sent = []; // Ignore the initial null cursor sent with the welcome.
	assert.deepEqual(h.joined, [
		{ pageId: 'page-a', self: 'self-a', role: 'edit', ownerId: 'owner-a', head: '7' }
	]);
	assert.equal(h.peerLists.length, 1);
	assert.deepEqual(h.peerLists[0], [
		{ pageId: 'page-a' },
		{ id: 'peer-b', name: 'Bea', color: '#2f7fd1', role: 'view', cursor: null }
	]);

	h.sockets[0]!.receive({
		type: 'update',
		seq: '8',
		update: Buffer.from([1, 2, 255]).toString('base64')
	});
	assert.deepEqual(h.updates, [{ pageId: 'page-a', seq: '8', bytes: [1, 2, 255] }]);
	h.room.sendCursor({ start: 'AQ==', end: 'Ag==' });
	h.room.sendCursor({ start: 'Aw==', end: 'BA==' });
	assert.equal(h.sockets[0]!.sent.length, 0, 'cursor updates are coalesced');
	h.fireTimer(50);
	assert.deepEqual(JSON.parse(h.sockets[0]!.sent[0]!), {
		type: 'cursor',
		cursor: { start: 'Aw==', end: 'BA==' }
	});

	h.sockets[0]!.receive({ type: 'cursor', id: 'peer-b', cursor: { start: 'BQ==', end: 'Bg==' } });
	assert.deepEqual(h.peerLists.at(-1), [
		{ pageId: 'page-a' },
		{
			id: 'peer-b',
			name: 'Bea',
			color: '#2f7fd1',
			role: 'view',
			cursor: { start: 'BQ==', end: 'Bg==' }
		}
	]);

	h.sockets[0]!.serverClose(1006);
	assert.deepEqual(h.left, ['page-a']);
	assert.deepEqual(h.peerLists.at(-1), [{ pageId: 'page-a' }]);
	assert.equal([...h.timers.values()][0]!.delay, 1000);
	h.fireTimer(1000);
	assert.equal(h.sockets.length, 2, 'an unexpected disconnect reconnects');
	h.room.close();
	assert.equal(h.sockets[1]!.closeCode, 1000);
	assert.equal(h.timers.size, 0);
});

test('issue 72: typing goes out as drafts at once, merged, and only with someone to see it', () => {
	const h = harness();
	const doc = new Y.Doc();
	const edits: Uint8Array[] = [];
	doc.on('update', (update: Uint8Array) => edits.push(update));
	doc.getText('content').insert(0, 'h');
	doc.getText('content').insert(1, 'i');

	h.room.watch(TARGET);
	h.room.sendDraft(edits[0]!);
	assert.equal(h.timers.size, 0, 'nothing is queued before joining');
	h.sockets[0]!.receive({ ...PEER, peers: [] });
	h.sockets[0]!.sent = [];
	h.room.sendDraft(edits[0]!);
	assert.equal(h.timers.size, 1, 'only the heartbeat: nobody else is in the room');

	h.sockets[0]!.receive({
		type: 'join',
		peer: { id: 'peer-c', name: 'Cy', color: '#2e9c5b', role: 'edit', cursor: null }
	});
	h.room.sendDraft(edits[0]!);
	h.room.sendDraft(edits[1]!);
	assert.equal(h.sockets[0]!.sent.length, 0, 'keystrokes close together are merged');
	h.fireTimer(16);
	assert.equal(h.sockets[0]!.sent.length, 1);
	const sent = JSON.parse(h.sockets[0]!.sent[0]!) as { type: string; update: string };
	assert.equal(sent.type, 'draft');
	const merged = new Y.Doc();
	Y.applyUpdate(merged, new Uint8Array(Buffer.from(sent.update, 'base64')));
	assert.equal(merged.getText('content').toString(), 'hi');

	// A draft from a collaborator in the room is applied; one from a stranger is not.
	const update = Buffer.from(edits[0]!).toString('base64');
	h.sockets[0]!.receive({ type: 'draft', id: 'peer-c', update });
	h.sockets[0]!.receive({ type: 'draft', id: 'stranger', update });
	assert.equal(h.drafts.length, 1);
	assert.deepEqual([...h.drafts[0]!.update], [...edits[0]!]);

	// A large edit, such as a paste, waits for the stored update.
	const paste = new Y.Doc();
	const pasted: Uint8Array[] = [];
	paste.on('update', (value: Uint8Array) => pasted.push(value));
	paste.getText('content').insert(0, 'x'.repeat(20_000));
	h.sockets[0]!.sent = [];
	h.room.sendDraft(pasted[0]!);
	h.fireTimer(16);
	assert.equal(h.sockets[0]!.sent.length, 0);
});

test('issue 72: a view-only connection neither sends nor receives drafts', () => {
	const h = harness();
	h.room.watch(TARGET);
	h.sockets[0]!.receive({
		...PEER,
		role: 'view',
		peers: [{ id: 'peer-c', name: 'Cy', color: '#2e9c5b', role: 'edit', cursor: null }]
	});
	h.sockets[0]!.sent = [];
	const doc = new Y.Doc();
	const updates: Uint8Array[] = [];
	doc.on('update', (value: Uint8Array) => updates.push(value));
	doc.getText('content').insert(0, 'no');
	h.room.sendDraft(updates[0]!);
	h.sockets[0]!.receive({
		type: 'draft',
		id: 'peer-c',
		update: Buffer.from(updates[0]!).toString('base64')
	});
	assert.equal(h.sockets[0]!.sent.length, 0);
	assert.equal(h.drafts.length, 0);
});

test('authorization closes refresh access and reconnect with jitter; a deleted page stays closed', () => {
	const h = harness();
	h.room.watch(TARGET);
	h.sockets[0]!.receive(PEER);
	h.sockets[0]!.serverClose(4403);
	assert.deepEqual(h.accessChanged, ['page-a']);
	assert.equal([...h.timers.values()][0]!.delay, 625);
	h.fireTimer(625);
	assert.equal(h.sockets.length, 2);

	h.sockets[1]!.receive(PEER);
	h.sockets[1]!.serverClose(4404);
	assert.deepEqual(h.accessChanged, ['page-a', 'page-a']);
	assert.equal(h.timers.size, 0, 'a deleted page is never rejoined automatically');
	h.room.retry();
	assert.equal(h.sockets.length, 2, 'retry cannot reopen a gone page');
});

test('four failed handshakes stop retrying until an explicit retry, and old targets cannot leak', () => {
	const h = harness();
	h.room.watch(TARGET);
	const stale = h.sockets[0]!;
	stale.serverClose(1006);
	for (const delay of [2000, 5000, 10000]) {
		h.fireTimer(delay);
		h.sockets.at(-1)!.serverClose(1006);
	}
	assert.equal(h.sockets.length, 4);
	assert.equal(h.timers.size, 0, 'repeated handshake failures pause automatic retries');
	h.room.retry();
	assert.equal(h.sockets.length, 5);

	h.room.watch({ key: 'account-a:page-b', pageId: 'page-b' });
	assert.equal(stale.closeCode, 1006, 'the server already closed the stale socket');
	stale.receive(PEER);
	assert.equal(h.joined.length, 0, 'the superseded page cannot publish a late welcome');
	assert.equal(h.sockets.length, 6);
	flushTimers(h);
	h.room.close();
});
