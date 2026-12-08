import test from 'node:test';
import assert from 'node:assert/strict';
import { createDoorbell, type DoorbellTransport } from '../src/lib/editor/collab/doorbell.ts';

function fakeTransport() {
	const joined = new Map<string, (payload: unknown) => void>();
	let connects = 0;
	let closed = false;
	const transport: DoorbellTransport = {
		join(topic, onRing) {
			joined.set(topic, onRing);
			return { unsubscribe: () => joined.delete(topic) };
		},
		close() {
			closed = true;
		}
	};
	return {
		joined,
		get connects() {
			return connects;
		},
		get closed() {
			return closed;
		},
		connect: async () => {
			connects += 1;
			return transport;
		}
	};
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test('the doorbell joins only the watched page topic and reports valid rings', async () => {
	const transport = fakeTransport();
	const rings: string[] = [];
	const doorbell = createDoorbell({
		getTopic: async (pageId) => `blank:p:${pageId}`,
		connect: transport.connect,
		onRing: (pageId, headSeq) => rings.push(`${pageId}@${headSeq}`)
	});
	doorbell.watch('a');
	await flush();
	assert.deepEqual([...transport.joined.keys()], ['blank:p:a']);
	transport.joined.get('blank:p:a')!({ payload: { page_id: 'a', head_seq: '4' } });
	transport.joined.get('blank:p:a')!({ payload: { page_id: 'b', head_seq: '5' } });
	transport.joined.get('blank:p:a')!({ payload: { page_id: 'a', head_seq: 'x' } });
	assert.deepEqual(rings, ['a@4']);

	doorbell.watch('b');
	await flush();
	assert.deepEqual([...transport.joined.keys()], ['blank:p:b']);
	doorbell.watch(null);
	assert.deepEqual([...transport.joined.keys()], []);
	assert.equal(transport.connects, 1, 'one socket is reused across pages');
	doorbell.close();
	await flush();
	assert.equal(transport.closed, true);
});

test('the doorbell never connects when live updates are unavailable or fail', async () => {
	const transport = fakeTransport();
	const doorbell = createDoorbell({
		getTopic: async (pageId) => {
			if (pageId === 'broken') throw new Error('offline');
			return null;
		},
		connect: transport.connect,
		onRing: () => assert.fail('No ring expected.')
	});
	doorbell.watch('a');
	await flush();
	doorbell.watch('broken');
	await flush();
	assert.equal(transport.connects, 0);
	doorbell.close();
});

test('switching pages before the topic arrives does not join the stale page', async () => {
	const transport = fakeTransport();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => (release = resolve));
	const doorbell = createDoorbell({
		getTopic: async (pageId, signal) => {
			if (pageId === 'slow') await gate;
			return signal.aborted ? null : `blank:p:${pageId}`;
		},
		connect: transport.connect,
		onRing: () => {}
	});
	doorbell.watch('slow');
	doorbell.watch('fast');
	release();
	await flush();
	await flush();
	assert.deepEqual([...transport.joined.keys()], ['blank:p:fast']);
	doorbell.close();
});
