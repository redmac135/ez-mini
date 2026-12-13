import test from 'node:test';
import assert from 'node:assert/strict';
import { createSaveQueue, type SaveJob } from '../src/lib/editor/persistence/save-queue.ts';

const session = (label: string) => ({ pages: [], activePageId: label });
const job = (userId: string, label: string, extra: Partial<SaveJob> = {}): SaveJob => ({
	userId,
	snapshot: session(label),
	removedPageIds: [],
	adoptions: [],
	events: [],
	...extra
});

function gate() {
	let open!: () => void;
	const promise = new Promise<void>((resolve) => (open = resolve));
	return { promise, open };
}

test('saves that wait behind a running save fold into one that holds the newest snapshot', async () => {
	const written: string[] = [];
	const first = gate();
	const queue = createSaveQueue(async (entry) => {
		if (written.length === 0) await first.promise;
		written.push(entry.snapshot.activePageId);
	});
	const all = [1, 2, 3, 4, 5].map((n) => queue.enqueue(job('u', `s${n}`)));
	first.open();
	await Promise.all(all);
	assert.deepEqual(written, ['s1', 's5']);
});

test('removals and notices of folded saves are all kept', async () => {
	const jobs: SaveJob[] = [];
	const first = gate();
	const queue = createSaveQueue(async (entry) => {
		if (jobs.length === 0) await first.promise;
		jobs.push(entry);
	});
	const all = [
		queue.enqueue(job('u', 'a')),
		queue.enqueue(
			job('u', 'b', { removedPageIds: ['x'], events: [{ type: 'deleted-page', id: 'x' }] })
		),
		queue.enqueue(
			job('u', 'c', {
				removedPageIds: ['y'],
				events: [
					{ type: 'deleted-page', id: 'x' },
					{ type: 'new-page', id: 'z' }
				]
			})
		)
	];
	first.open();
	await Promise.all(all);
	assert.deepEqual(jobs[1]!.removedPageIds.sort(), ['x', 'y']);
	assert.deepEqual(jobs[1]!.events.map((event) => `${event.type}:${event.id}`).sort(), [
		'deleted-page:x',
		'new-page:z'
	]);
});

test('saves for different accounts never fold together', async () => {
	const written: string[] = [];
	const first = gate();
	const queue = createSaveQueue(async (entry) => {
		if (written.length === 0) await first.promise;
		written.push(`${entry.userId}:${entry.snapshot.activePageId}`);
	});
	const all = [
		queue.enqueue(job('a', '1')),
		queue.enqueue(job('b', '2')),
		queue.enqueue(job('a', '3'))
	];
	first.open();
	await Promise.all(all);
	assert.deepEqual(written.sort(), ['a:1', 'a:3', 'b:2']);
});

test('idle waits for every save, and a deleted account is not written back by waiting saves', async () => {
	const written: string[] = [];
	const first = gate();
	const queue = createSaveQueue(async (entry) => {
		if (written.length === 0) await first.promise;
		written.push(entry.snapshot.activePageId);
	});
	const running = queue.enqueue(job('u', 'running'));
	const waiting = queue.enqueue(job('u', 'waiting'));
	queue.discard('u');
	first.open();
	await running;
	await waiting;
	await queue.idle();
	await queue.enqueue(job('u', 'late'));
	assert.deepEqual(
		written,
		['running'],
		'the running save finished; nothing after the discard ran'
	);
	queue.allow('u');
	await queue.enqueue(job('u', 'again'));
	assert.deepEqual(written, ['running', 'again']);
});

test('a failed save rejects its callers and the queue keeps working', async () => {
	let calls = 0;
	const queue = createSaveQueue(async () => {
		calls += 1;
		if (calls === 1) throw new Error('disk full');
	});
	await assert.rejects(queue.enqueue(job('u', 'a')), /disk full/);
	assert.match(String(queue.lastFailure), /disk full/);
	await queue.enqueue(job('u', 'b'));
	assert.equal(calls, 2);
});
