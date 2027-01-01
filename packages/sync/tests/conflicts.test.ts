import assert from 'node:assert/strict';
import test from 'node:test';
import { createPushLog, keepBoth } from '../src/index.ts';

const at = (minute: number) => `2027-01-01T10:${String(minute).padStart(2, '0')}:00.000Z`;

function record(text: string, minute: number, deletedAt: string | null = null) {
	return { id: 'a', text, updatedAt: at(minute), deletedAt, lastSyncedAt: null };
}
type Note = ReturnType<typeof record>;

function store() {
	const values = new Map<string, string>();
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => void values.set(key, value)
	};
}

async function settle(local: Note, remote: Note, pushes = createPushLog('p', store())) {
	const pushed: Note[] = [];
	const kept = await keepBoth(local, remote, {
		push: async (item) => {
			pushed.push(item);
			return item;
		},
		pushes,
		sameContent: (a, b) => a.text === b.text,
		markCopy: (item) => ({ ...item, text: `copy: ${item.text}` })
	});
	return { kept, pushed };
}

test('the newer edit keeps the record and the older one becomes a marked copy', async () => {
	const phone = record('phone', 1);
	const laptop = record('laptop', 2);
	const newerHere = await settle(laptop, phone);
	assert.deepEqual(
		newerHere.kept.map(({ text }) => text),
		['laptop', 'copy: phone']
	);
	// The copy is sent before the version that replaces it, so a sync that stops loses neither.
	assert.deepEqual(
		newerHere.pushed.map(({ text }) => text),
		['copy: phone', 'laptop']
	);
	const newerThere = await settle(phone, laptop);
	assert.deepEqual(
		newerThere.kept.map(({ text }) => text),
		['laptop', 'copy: phone']
	);
	assert.deepEqual(
		newerThere.pushed.map(({ text }) => text),
		['copy: phone']
	);
});

test('a retry, or the other device, makes the same copy rather than another one', async () => {
	const first = await settle(record('laptop', 2), record('phone', 1));
	const serverFormat = { ...record('phone', 1), updatedAt: '2027-01-01T10:01:00+00:00' };
	const again = await settle(record('laptop', 2), serverFormat);
	assert.equal(first.kept[1].id, again.kept[1].id);
	assert.match(first.kept[1].id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-/);
	assert.notEqual(first.kept[1].id, 'a');
});

test('no copy when a side was deleted or both wrote the same', async () => {
	assert.equal((await settle(record('x', 2, at(2)), record('y', 1))).kept.length, 1);
	assert.equal((await settle(record('x', 1), record('y', 2, at(2)))).kept.length, 1);
	assert.equal((await settle(record('same', 2), record('same', 1))).kept.length, 1);
});

test('a version this device sent itself is not a second edit', async () => {
	const storage = store();
	createPushLog('p', storage).add('a', at(1));
	const pushes = createPushLog('p', storage);
	const { kept } = await settle(record('typed on', 2), record('typed', 1), pushes);
	assert.deepEqual(
		kept.map(({ text }) => text),
		['typed on']
	);
});

test('the log keeps the newest 200 versions and survives a broken store', () => {
	const storage = store();
	const pushes = createPushLog('p', storage);
	for (let index = 0; index < 205; index += 1) pushes.add(`id-${index}`, at(1));
	assert.equal(pushes.has('id-4', at(1)), false);
	assert.equal(pushes.has('id-5', at(1)), true);
	storage.setItem('p', '{broken');
	assert.equal(pushes.has('id-5', at(1)), false);
	const blocked = createPushLog('p', {
		getItem: () => null,
		setItem: () => {
			throw new Error('full');
		}
	});
	blocked.add('a', at(1));
});
