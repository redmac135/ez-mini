import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createTabCursors,
	tabIdentity,
	type TabChannel
} from '../src/lib/editor/collab/tab-cursors.ts';

/** Delivers a tab's messages to every other tab, as BroadcastChannel does. */
function network() {
	const channels: Array<TabChannel & { owner: number }> = [];
	return (owner: number): TabChannel => {
		const channel: TabChannel & { owner: number } = {
			owner,
			onmessage: null,
			postMessage(data) {
				for (const other of channels) {
					if (other.owner !== owner) other.onmessage?.({ data: structuredClone(data) });
				}
			},
			close() {}
		};
		channels.push(channel);
		return channel;
	};
}

const CURSOR = { start: 'AA==', end: 'AA==' };
const quiet = { heartbeatMs: 0, onChange: () => {} };

test('a tab sees the other tabs of its account on the same page, each as its own collaborator', () => {
	const connect = network();
	let changes = 0;
	const a = createTabCursors({
		tabId: 'tab-a',
		channel: connect(1),
		heartbeatMs: 0,
		onChange: () => changes++
	});
	const b = createTabCursors({ tabId: 'tab-b', channel: connect(2), ...quiet });
	b.setCursor('user-a', 'page-1', CURSOR);
	const peers = a.peers('user-a', 'page-1');
	assert.equal(peers.length, 1);
	assert.equal(peers[0]!.name, tabIdentity('tab-b').name);
	assert.equal(peers[0]!.id, 'tab:tab-b');
	assert.ok(changes > 0);
	assert.deepEqual(b.peers('user-a', 'page-1'), [], 'a tab does not see itself');
});

test('carets of another page or another account are not shown', () => {
	const connect = network();
	const a = createTabCursors({ tabId: 'tab-a', channel: connect(1), ...quiet });
	const b = createTabCursors({ tabId: 'tab-b', channel: connect(2), ...quiet });
	b.setCursor('user-b', 'page-1', CURSOR);
	assert.deepEqual(a.peers('user-a', 'page-1'), []);
	b.setCursor('user-a', 'page-2', CURSOR);
	assert.deepEqual(a.peers('user-a', 'page-1'), []);
});

test('a tab that leaves, or goes quiet, disappears', () => {
	const connect = network();
	let clock = 0;
	const a = createTabCursors({
		tabId: 'tab-a',
		channel: connect(1),
		...quiet,
		now: () => clock,
		ttlMs: 1000
	});
	const b = createTabCursors({ tabId: 'tab-b', channel: connect(2), ...quiet });
	b.setCursor('user-a', 'page-1', CURSOR);
	clock = 500;
	assert.equal(a.peers('user-a', 'page-1').length, 1);
	clock = 2000;
	assert.equal(a.peers('user-a', 'page-1').length, 0, 'expired without a goodbye');
	b.setCursor('user-a', 'page-1', CURSOR);
	b.close();
	assert.equal(a.peers('user-a', 'page-1').length, 0, 'left');
});

test('tabs get distinct identities and malformed messages are ignored', () => {
	const one = tabIdentity('one');
	const two = tabIdentity('two');
	assert.notEqual(`${one.name}${one.color}`, `${two.name}${two.color}`);
	assert.match(one.color, /^#[0-9a-f]{6}$/i);
	const channel: TabChannel = { onmessage: null, postMessage() {}, close() {} };
	const a = createTabCursors({ tabId: 'tab-a', channel, ...quiet });
	channel.onmessage?.({ data: null });
	channel.onmessage?.({ data: { type: 'cursor', tabId: 'x' } });
	assert.deepEqual(a.peers('user-a', 'p'), []);
});

test('a tab tells the others who the live room knows it as, so the room entry can be dropped', () => {
	const connect = network();
	const a = createTabCursors({ tabId: 'tab-a', channel: connect(1), ...quiet });
	const b = createTabCursors({ tabId: 'tab-b', channel: connect(2), ...quiet });
	b.setCursor('user-a', 'page-1', CURSOR, 'peer-7');
	assert.equal(a.peers('user-a', 'page-1')[0]!.roomPeerId, 'peer-7');
	b.setCursor('user-a', 'page-1', CURSOR);
	assert.equal(a.peers('user-a', 'page-1')[0]!.roomPeerId, null, 'not in a room any more');
});
