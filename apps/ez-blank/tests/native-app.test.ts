import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeStore } from '../src/lib/native/store';

test('the store sends one operation at a time, and a failed one does not hold up the next', async () => {
	let running = 0;
	const order: string[] = [];
	const store = createNativeStore(async (operation) => {
		const { key } = operation as { key: string };
		running += 1;
		assert.equal(running, 1);
		await new Promise((resolve) => setTimeout(resolve, 3 - order.length));
		running -= 1;
		order.push(key);
		if (key === 'b') throw new Error('disk full');
		return { head: null as never, blobs: [] };
	});
	const results = await Promise.allSettled(
		['a', 'b', 'c'].map((key) => store.putSetting('s', key, 1))
	);
	assert.deepEqual(order, ['a', 'b', 'c']);
	assert.deepEqual(
		results.map(({ status }) => status),
		['fulfilled', 'rejected', 'fulfilled']
	);
});
