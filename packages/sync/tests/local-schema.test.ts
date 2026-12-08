import test from 'node:test';
import assert from 'node:assert/strict';
import { defineLocalSchema, getFailedSyncStatus, isUpdateRequiredError } from '../src/index.ts';

type FakeDb = { records: Map<string, { id: string; body: string; dirty?: boolean; v?: number }> };
type FakeTx = { log: string[] };

function step(version: number, run: (db: FakeDb, tx: FakeTx) => void = () => {}) {
	return {
		version,
		description: `step ${version}`,
		upgrade({ db, transaction }: { db: FakeDb; transaction: FakeTx; oldVersion: number }) {
			transaction.log.push(`v${version}`);
			run(db, transaction);
		}
	};
}

test('a local schema runs only the steps newer than the stored version, oldest first', () => {
	const schema = defineLocalSchema<FakeDb, FakeTx>([step(3), step(4), step(5)]);
	const fresh = { log: [] as string[] };
	const current = { log: [] as string[] };
	const behind = { log: [] as string[] };

	schema.upgrade({ records: new Map() }, fresh, 0);
	schema.upgrade({ records: new Map() }, behind, 3);
	schema.upgrade({ records: new Map() }, current, 5);

	assert.equal(schema.version, 5);
	assert.deepEqual(fresh.log, ['v3', 'v4', 'v5']);
	assert.deepEqual(behind.log, ['v4', 'v5']);
	assert.deepEqual(current.log, []);
});

test('the baseline step runs for any database older than it', () => {
	const schema = defineLocalSchema<FakeDb, FakeTx>([step(3)]);
	for (const oldVersion of [0, 1, 2]) {
		const tx = { log: [] as string[] };
		schema.upgrade({ records: new Map() }, tx, oldVersion);
		assert.deepEqual(tx.log, ['v3']);
	}
});

test('a failed step stops the upgrade without touching unsynced drafts', () => {
	const db: FakeDb = {
		records: new Map([
			['a', { id: 'a', body: 'synced' }],
			['b', { id: 'b', body: 'draft', dirty: true }]
		])
	};
	const schema = defineLocalSchema<FakeDb, FakeTx>([
		step(1),
		step(2, (target) => {
			for (const record of target.records.values()) record.v = 2;
		}),
		step(3, () => {
			throw new Error('disk full');
		})
	]);

	// IndexedDB aborts the whole versionchange transaction when a step throws, so the browser
	// discards step 2's writes as well; the runner only has to stop and surface the error.
	assert.throws(() => schema.upgrade(db, { log: [] }, 1), /disk full/);
	assert.equal(db.records.get('b')?.body, 'draft');
	assert.equal(db.records.get('b')?.dirty, true);
});

test('local schema steps must be sequential and described', () => {
	assert.throws(() => defineLocalSchema([]), /at least one step/);
	assert.throws(() => defineLocalSchema([step(1), step(3)]), /sequential: 1 is followed by 3/);
	assert.throws(() => defineLocalSchema([step(2), step(1)]), /sequential/);
	assert.throws(() => defineLocalSchema([step(0)]), /invalid version/);
	assert.throws(() => defineLocalSchema([{ ...step(1), description: ' ' }]), /needs a description/);
});

test('a database newer than the app is reported instead of silently skipped', () => {
	const schema = defineLocalSchema<FakeDb, FakeTx>([step(1)]);
	assert.throws(
		() => schema.upgrade({ records: new Map() }, { log: [] }, 2),
		/newer than this app/
	);
});

test('a 426 response marks the client as needing an update unless the browser is offline', () => {
	const unsupported = Object.assign(new Error('Reload the app to update.'), { status: 426 });
	const serverError = Object.assign(new Error('boom'), { status: 500 });

	assert.equal(isUpdateRequiredError(unsupported), true);
	assert.equal(isUpdateRequiredError(serverError), false);
	assert.equal(isUpdateRequiredError(null), false);
	assert.equal(getFailedSyncStatus(unsupported, true), 'update_required');
	assert.equal(getFailedSyncStatus(unsupported, false), 'offline');
	assert.equal(getFailedSyncStatus(serverError, true), 'error');
	assert.equal(getFailedSyncStatus(new TypeError('Failed to fetch'), false), 'offline');
});
