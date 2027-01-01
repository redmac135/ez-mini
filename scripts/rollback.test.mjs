import assert from 'node:assert/strict';
import test from 'node:test';
import { blockers, pickTarget } from './rollback.mjs';

const tags = ['v0.2.10', 'v0.2.9', 'v0.2.8'];

test('the release before the live one is put back, or an older one by name', () => {
	assert.equal(pickTarget({ live: '0.2.10', tags }), 'v0.2.9');
	assert.equal(pickTarget({ live: '0.2.10', to: '0.2.8', tags }), 'v0.2.8');
	assert.equal(pickTarget({ live: '0.2.10', to: 'v0.2.8', tags }), 'v0.2.8');
});

test('nothing is put back that is unknown, already live or newer', () => {
	assert.throws(() => pickTarget({ live: '0.2.8', tags }), /no release/);
	assert.throws(() => pickTarget({ live: '0.2.10', to: '0.1.0', tags }), /no release v0\.1\.0/);
	assert.throws(() => pickTarget({ live: '0.2.9', to: '0.2.9', tags }), /not older/);
	assert.throws(() => pickTarget({ live: '0.2.9', to: '0.2.10', tags }), /not older/);
	assert.throws(() => pickTarget({ live: '0.3.0', tags }), /no release has that tag/);
});

function release({ migrations = {}, journey = 3, objects = ['v1'] } = {}) {
	return {
		migrations: new Map(Object.entries(migrations)),
		localData: new Map([['Journey', journey]]),
		worker: objects.map((tag) => `[[migrations]]\ntag = "${tag}"\n`).join('\n')
	};
}

test('an additive migration is no obstacle, and each thing that can’t go back is', () => {
	const target = release();
	const expand = { '20270101000000_add.sql': '-- ez-phase: expand\nselect 1;' };
	assert.deepEqual(blockers(release({ migrations: expand }), target), []);

	const contract = { '20270101000001_drop.sql': '-- ez-phase: contract\nselect 1;' };
	assert.match(blockers(release({ migrations: contract }), target)[0], /20270101000001_drop/);
	// One that the older release already had changes nothing.
	assert.deepEqual(
		blockers(release({ migrations: contract }), release({ migrations: contract })),
		[]
	);
	assert.match(blockers(release({ journey: 4 }), target)[0], /^Journey can't open/);
	assert.match(blockers(release({ objects: ['v1', 'v2'] }), target)[0], /objects v2$/);
});
