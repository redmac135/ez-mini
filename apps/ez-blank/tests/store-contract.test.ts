import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../src/lib/blank/local-store';
import { storeContract } from './support/store-contract';

for (const [name, run] of Object.entries(storeContract)) {
	test(`memory store: ${name}`, () => run(createMemoryStore(), crypto.randomUUID()));
}

test('the contract notices a store that gets it wrong', async () => {
	const store = { ...createMemoryStore(), compact: async () => {} };
	await assert.rejects(
		storeContract['a merged log reads the same, and keeps sent and unsent apart']!(store, 'scope'),
		/expected \[false,true\]/
	);
});
