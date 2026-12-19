// Intent: the captain asked that backups cannot grow the R2 bucket past the free 10 GB
// (EZM-68): 5,000,000,000-byte pause budget, 90-day expiry rule scoped to migration-backups,
// and no migration without successful uploads.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	chmodSync,
	mkdtempSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
	existsSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { EXPORT_SCHEMA_VERSION, encryptCmsToFile } from './db-export.mjs';
import { decryptCmsFile } from './db-restore.mjs';
import { join } from 'node:path';
import {
	BUDGET_BYTES,
	BudgetError,
	buildLifecycle,
	checkBudget,
	inspect,
	listObjects,
	store
} from './r2-backup.mjs';

// A stand-in `aws` executable backed by a folder: seed.json holds the stored objects, calls.log
// records each call, and FAKE_* variables choose failures. Pages hold two objects.
const FAKE_AWS = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FAKE_DIR;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.log'), args.slice(0, 2).join(' ') + '\\n');
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const state = () => JSON.parse(fs.readFileSync(path.join(dir, 'seed.json'), 'utf8'));
if (args[1] === 'list-objects-v2') {
	if (process.env.FAKE_LIST_FAIL) { process.stderr.write('denied'); process.exit(255); }
	const prefix = flag('--prefix') || '';
	const all = state().filter((o) => o.Key.startsWith(prefix));
	const start = flag('--continuation-token') ? Number(flag('--continuation-token')) : 0;
	const page = all.slice(start, start + 2);
	const more = start + 2 < all.length;
	const body = { Contents: page, IsTruncated: more };
	if (more && !process.env.FAKE_NO_TOKEN) body.NextContinuationToken = String(start + 2);
	process.stdout.write(JSON.stringify(body));
} else if (args[1] === 'cp') {
	if (process.env.FAKE_CP_FAIL && args[3].endsWith(process.env.FAKE_CP_FAIL)) process.exit(1);
	const data = fs.readFileSync(args[2]);
	const key = args[3].replace(/^s3:\\/\\/[^/]+\\//, '');
	const stored = process.env.FAKE_SHORT ? data.length - 1 : data.length;
	const seed = state(); seed.push({ Key: key, Size: stored, LastModified: new Date().toISOString() });
	fs.writeFileSync(path.join(dir, 'seed.json'), JSON.stringify(seed));
	fs.mkdirSync(path.join(dir, 'objects'), { recursive: true });
	fs.writeFileSync(path.join(dir, 'objects', key.replace(/\\//g, '__')), data);
} else if (args[1] === 'head-object') {
	const found = state().find((o) => o.Key === flag('--key'));
	if (!found) process.exit(254);
	process.stdout.write(JSON.stringify({ ContentLength: found.Size }));
}
`;

function fixture(seed) {
	const root = mkdtempSync(join(tmpdir(), 'r2-backup-'));
	const bin = join(root, 'bin');
	mkdirSync(bin);
	writeFileSync(join(bin, 'aws'), FAKE_AWS);
	chmodSync(join(bin, 'aws'), 0o755);
	writeFileSync(join(root, 'seed.json'), JSON.stringify(seed));
	const backup = join(root, 'backup');
	mkdirSync(backup);
	for (const phase of ['expand', 'contract']) {
		writeFileSync(join(backup, `${phase}.cms`), 'x'.repeat(1000));
		writeFileSync(join(backup, `${phase}.manifest.json`), '{"a":1}');
	}
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		FAKE_DIR: root,
		R2_BUCKET: 'bk',
		CLOUDFLARE_ACCOUNT_ID: 'acct'
	};
	const calls = () =>
		existsSync(join(root, 'calls.log'))
			? readFileSync(join(root, 'calls.log'), 'utf8').trim().split('\n')
			: [];
	const bytesOf = (key) => readFileSync(join(root, 'objects', key.replaceAll('/', '__')));
	const stored = () => JSON.parse(readFileSync(join(root, 'seed.json'), 'utf8'));
	return {
		root,
		bytesOf,
		backup,
		env,
		calls,
		stored,
		done: () => rmSync(root, { recursive: true, force: true })
	};
}

const object = (key, size, lastModified = '2026-12-01T00:00:00Z') => ({
	Key: key,
	Size: size,
	LastModified: lastModified
});
const PREFIX = 'migration-backups/42-1';

test('the listing follows every continuation page across the whole bucket', async () => {
	const f = fixture([
		object('a', 1),
		object('b', 2),
		object('c', 4),
		object('migration-backups/d', 8),
		object('e', 16)
	]);
	const objects = await listObjects({ env: f.env });
	assert.equal(objects.length, 5);
	assert.equal(
		objects.reduce((sum, o) => sum + o.size, 0),
		31
	);
	assert.equal(f.calls().length, 3);
	f.done();
});

test('a truncated listing without a token is an error, not a short total', async () => {
	const f = fixture([object('a', 1), object('b', 2), object('c', 4)]);
	await assert.rejects(
		listObjects({ env: { ...f.env, FAKE_NO_TOKEN: '1' } }),
		/without a continuation token/
	);
	f.done();
});

test('the budget allows exactly 5,000,000,000 bytes and pauses at one more', () => {
	assert.equal(BUDGET_BYTES, 5_000_000_000);
	assert.equal(checkBudget({ existingBytes: 4_999_999_000, newBytes: 1000 }), 5_000_000_000);
	assert.throws(() => checkBudget({ existingBytes: 4_999_999_000, newBytes: 1001 }), BudgetError);
});

test('store uploads the export then the manifest and confirms their stored sizes', async () => {
	const f = fixture([object('migration-backups/1-1/expand.cms', 10)]);
	const lines = [];
	await store({
		dir: f.backup,
		phase: 'expand',
		prefix: PREFIX,
		env: f.env,
		log: (line) => lines.push(line)
	});
	assert.deepEqual(
		f
			.stored()
			.map((o) => [o.Key, o.Size])
			.slice(1),
		[
			[`${PREFIX}/expand.cms`, 1000],
			[`${PREFIX}/expand.manifest.json`, 7]
		]
	);
	assert.match(lines[0], /1 objects, 10 bytes; adding 1007; total 1017/);
	assert.deepEqual(
		f.calls().filter((c) => c === 's3 cp'),
		['s3 cp', 's3 cp']
	);
	f.done();
});

test('store pauses before uploading when the bucket plus the new files exceeds the budget', async () => {
	const f = fixture([object('big', 4_999_999_000)]);
	await assert.rejects(
		store({ dir: f.backup, phase: 'expand', prefix: PREFIX, env: f.env, log() {} }),
		BudgetError
	);
	assert.ok(!f.calls().includes('s3 cp'));
	f.done();
});

test('store pauses, uploading nothing, when the bucket cannot be listed', async () => {
	const f = fixture([]);
	await assert.rejects(
		store({
			dir: f.backup,
			phase: 'expand',
			prefix: PREFIX,
			env: { ...f.env, FAKE_LIST_FAIL: '1' },
			log() {}
		}),
		(error) =>
			error instanceof BudgetError &&
			/could not be measured/.test(error.message) &&
			!/denied/.test(error.message)
	);
	assert.ok(!f.calls().includes('s3 cp'));
	f.done();
});

test('store fails when the manifest upload fails after the export succeeded', async () => {
	const f = fixture([]);
	await assert.rejects(
		store({
			dir: f.backup,
			phase: 'expand',
			prefix: PREFIX,
			env: { ...f.env, FAKE_CP_FAIL: 'manifest.json' },
			log() {}
		}),
		/aws s3 cp failed/
	);
	f.done();
});

test('store fails when the stored size differs from the local file', async () => {
	const f = fixture([]);
	await assert.rejects(
		store({
			dir: f.backup,
			phase: 'expand',
			prefix: PREFIX,
			env: { ...f.env, FAKE_SHORT: '1' },
			log() {}
		}),
		/stored 999 bytes, expected 1000/
	);
	f.done();
});

test('store refuses a prefix outside migration-backups and a missing export', async () => {
	const f = fixture([]);
	await assert.rejects(
		store({ dir: f.backup, phase: 'expand', prefix: 'other/1', env: f.env }),
		/must start with/
	);
	rmSync(join(f.backup, 'contract.cms'));
	await assert.rejects(
		store({ dir: f.backup, phase: 'contract', prefix: PREFIX, env: f.env }),
		/ENOENT/
	);
	assert.deepEqual(f.calls(), []);
	f.done();
});

test('the expiry rule is scoped to migration-backups and keeps the incomplete-upload and unrelated rules', () => {
	const current = {
		Rules: [
			{
				ID: 'abort-incomplete',
				Status: 'Enabled',
				Filter: { Prefix: '' },
				AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 }
			},
			{
				ID: 'other-prefix',
				Status: 'Enabled',
				Filter: { Prefix: 'logs/' },
				Expiration: { Days: 3 }
			},
			{
				ID: 'expire-migration-backups',
				Status: 'Enabled',
				Filter: { Prefix: 'migration-backups/' },
				Expiration: { Days: 30 }
			}
		]
	};
	const next = buildLifecycle(current, 90);
	assert.deepEqual(next.Rules.slice(0, 2), current.Rules.slice(0, 2));
	assert.deepEqual(next.Rules.slice(2), [
		{
			ID: 'expire-migration-backups',
			Status: 'Enabled',
			Filter: { Prefix: 'migration-backups/' },
			Expiration: { Days: 90 }
		}
	]);
	assert.deepEqual(buildLifecycle({ Rules: [] }).Rules[0].Expiration, { Days: 90 });
	assert.throws(() => buildLifecycle(current, 0), /positive whole number/);
});

test('inspect counts only backup objects at least 90 days old', async () => {
	const f = fixture([
		object('migration-backups/1-1/expand.cms', 100, '2026-08-01T00:00:00Z'),
		object('migration-backups/1-1/expand.manifest.json', 5, '2026-08-01T00:00:00Z'),
		object('migration-backups/2-1/expand.cms', 200, '2026-12-01T00:00:00Z'),
		object('unrelated/old', 999, '2020-01-01T00:00:00Z')
	]);
	const result = await inspect({ days: 90, now: new Date('2026-12-19T00:00:00Z'), env: f.env });
	assert.equal(result.objects, 3);
	assert.equal(result.eligibleObjects, 2);
	assert.equal(result.eligibleBytes, 105);
	assert.ok(!result.eligibleKeys.includes('unrelated/old'));
	f.done();
});

test('the contract phase stores, pauses on the budget and fails on upload like expand', async () => {
	const ok = fixture([]);
	await store({ dir: ok.backup, phase: 'contract', prefix: PREFIX, env: ok.env, log() {} });
	assert.deepEqual(
		ok.stored().map((o) => o.Key),
		[`${PREFIX}/contract.cms`, `${PREFIX}/contract.manifest.json`]
	);
	ok.done();
	const full = fixture([object('big', 5_000_000_000)]);
	await assert.rejects(
		store({ dir: full.backup, phase: 'contract', prefix: PREFIX, env: full.env, log() {} }),
		BudgetError
	);
	assert.ok(!full.calls().includes('s3 cp'));
	full.done();
	const broken = fixture([]);
	await assert.rejects(
		store({
			dir: broken.backup,
			phase: 'contract',
			prefix: PREFIX,
			env: { ...broken.env, FAKE_CP_FAIL: 'contract.cms' },
			log() {}
		}),
		/aws s3 cp failed/
	);
	broken.done();
});

test('an unrelated rule that reuses the expiry ID, or a missing Rules list, is refused rather than dropped', () => {
	const unrelated = {
		ID: 'expire-migration-backups',
		Status: 'Enabled',
		Filter: { Prefix: 'logs/' },
		Expiration: { Days: 3 }
	};
	assert.throws(() => buildLifecycle({ Rules: [unrelated] }), /not the backup expiry/);
	assert.throws(() => buildLifecycle({}), /must have a Rules list/);
	assert.throws(() => buildLifecycle(null), /must have a Rules list/);
});

test('inspect rejects ages that are not positive whole numbers', async () => {
	const f = fixture([]);
	for (const days of [Number.NaN, 0, -5, 1.5]) {
		await assert.rejects(inspect({ days, env: f.env }), /positive whole number/);
	}
	assert.deepEqual(f.calls(), []);
	f.done();
});

test('a backup stored by the storage path decrypts to the rows that were exported', async () => {
	const f = fixture([]);
	const keyDir = mkdtempSync(join(tmpdir(), 'r2-key-'));
	const key = join(keyDir, 'k.pem');
	const cert = join(keyDir, 'c.pem');
	execFileSync(
		'openssl',
		[
			'req',
			'-x509',
			'-newkey',
			'rsa:2048',
			'-nodes',
			'-keyout',
			key,
			'-out',
			cert,
			'-days',
			'1',
			'-subj',
			'/CN=disposable-backup-test'
		],
		{ stdio: 'ignore' }
	);
	const snapshot = {
		schemaVersion: EXPORT_SCHEMA_VERSION,
		tables: [{ schema: 'blank', name: 'pages', rows: [{ id: 'p1', title: 'DISPOSABLE_ROW' }] }],
		functions: [],
		ledger: [{ version: '20261209000000' }]
	};
	await encryptCmsToFile(
		Buffer.from(JSON.stringify(snapshot)),
		readFileSync(cert, 'utf8'),
		join(f.backup, 'expand.cms')
	);
	await store({ dir: f.backup, phase: 'expand', prefix: PREFIX, env: f.env, log() {} });
	const downloaded = join(keyDir, 'expand.cms');
	writeFileSync(downloaded, f.bytesOf(`${PREFIX}/expand.cms`));
	assert.deepEqual(await decryptCmsFile(downloaded, { keyFile: key }), snapshot);
	rmSync(keyDir, { recursive: true, force: true });
	f.done();
});

test('an existing backup expiry keeps its other actions and takes the new age', () => {
	const existing = {
		ID: 'expire-migration-backups',
		Status: 'Enabled',
		Filter: { Prefix: 'migration-backups/' },
		Expiration: { Days: 30 },
		AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 }
	};
	assert.deepEqual(buildLifecycle({ Rules: [existing] }, 90).Rules, [
		{ ...existing, Expiration: { Days: 90 } }
	]);
});

test('a disabled backup expiry holding other actions is refused, not switched on', () => {
	const disabled = {
		ID: 'expire-migration-backups',
		Status: 'Disabled',
		Filter: { Prefix: 'migration-backups/' },
		Expiration: { Days: 30 },
		AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 }
	};
	assert.throws(() => buildLifecycle({ Rules: [disabled] }), /would activate them/);
	const plain = { ...disabled };
	delete plain.AbortIncompleteMultipartUpload;
	assert.equal(buildLifecycle({ Rules: [plain] }).Rules[0].Status, 'Enabled');
});

test('both phases count every page of a paginated bucket and pause when the listing fails', async () => {
	for (const phase of ['expand', 'contract']) {
		// Five objects span three pages of two; the last page alone pushes the total over the budget.
		const over = fixture([
			object('a', 1),
			object('b', 1),
			object('c', 1),
			object('d', 1),
			object('migration-backups/late', 4_999_999_000)
		]);
		const lines = [];
		await assert.rejects(
			store({ dir: over.backup, phase, prefix: PREFIX, env: over.env, log: (l) => lines.push(l) }),
			(error) =>
				error instanceof BudgetError && /above the 5000000000-byte budget/.test(error.message)
		);
		assert.equal(over.calls().filter((c) => c === 's3api list-objects-v2').length, 3);
		assert.ok(!over.calls().includes('s3 cp'));
		over.done();

		const failing = fixture([]);
		await assert.rejects(
			store({
				dir: failing.backup,
				phase,
				prefix: PREFIX,
				env: { ...failing.env, FAKE_LIST_FAIL: '1' },
				log() {}
			}),
			(error) => error instanceof BudgetError && /could not be measured/.test(error.message)
		);
		assert.ok(!failing.calls().includes('s3 cp'));
		failing.done();
	}
});
