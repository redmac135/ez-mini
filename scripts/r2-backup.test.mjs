// Intent: the captain asked that backups cannot grow the R2 bucket past the free 10 GB
// (EZM-68): 5,000,000,000-byte pause budget, 90-day limit on how long they stay,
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
import { encryptFiles } from './db-export.mjs';
import { ACCOUNTS_DUMP, APP_DUMP, decryptBackup } from './db-restore.mjs';
import { join } from 'node:path';
import {
	BUDGET_BYTES,
	BudgetError,
	PHOTOS_BUDGET_BYTES,
	checkBudget,
	copyPhotos,
	listObjects,
	outdated,
	prune,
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
const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const state = () => read('seed.json');
const save = (list) => fs.writeFileSync(path.join(dir, 'seed.json'), JSON.stringify(list));
if (args[1] === 'list-objects-v2') {
	if (process.env.FAKE_LIST_FAIL) { process.stderr.write('denied'); process.exit(255); }
	const prefix = flag('--prefix') || '';
	const all = (flag('--bucket') === 'ph' ? read('photos.json') : state())
		.filter((o) => o.Key.startsWith(prefix));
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
} else if (args[1] === 'sync') {
	if (process.env.FAKE_SYNC_NOTHING) process.exit(0);
	const from = args[2].replace('s3://ph/', '');
	const to = args[3].replace('s3://bk/', '');
	const copies = read('photos.json')
		.filter((o) => o.Key.startsWith(from))
		.map((o) => ({ ...o, Key: to + o.Key.slice(from.length) }));
	save([...state().filter((o) => !copies.some((c) => c.Key === o.Key)), ...copies]);
} else if (args[1] === 'rm') {
	save(state().filter((o) => 's3://bk/' + o.Key !== args[2]));
} else if (args[1] === 'head-object') {
	const found = state().find((o) => o.Key === flag('--key'));
	if (!found) process.exit(254);
	process.stdout.write(JSON.stringify({ ContentLength: found.Size }));
}
`;

function fixture(seed, photos = []) {
	const root = mkdtempSync(join(tmpdir(), 'r2-backup-'));
	const bin = join(root, 'bin');
	mkdirSync(bin);
	writeFileSync(join(bin, 'aws'), FAKE_AWS);
	chmodSync(join(bin, 'aws'), 0o755);
	writeFileSync(join(root, 'seed.json'), JSON.stringify(seed));
	writeFileSync(join(root, 'photos.json'), JSON.stringify(photos));
	const backup = join(root, 'backup');
	mkdirSync(backup);
	for (const phase of ['expand', 'contract', 'nightly']) {
		writeFileSync(join(backup, `${phase}.cms`), 'x'.repeat(1000));
		writeFileSync(join(backup, `${phase}.manifest.json`), '{"a":1}');
	}
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		FAKE_DIR: root,
		R2_BUCKET: 'bk',
		PHOTOS_BUCKET: 'ph',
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

test('a backup stored by the storage path decrypts to the dumps that were exported', async () => {
	const f = fixture([]);
	const keyDir = mkdtempSync(join(tmpdir(), 'r2-key-'));
	const key = join(keyDir, 'k.pem');
	const cert = join(keyDir, 'c.pem');
	execFileSync(
		'openssl',
		[
			...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1'],
			...['-keyout', key, '-out', cert, '-subj', '/CN=disposable-backup-test']
		],
		{ stdio: 'ignore' }
	);
	const dumps = { [APP_DUMP]: 'DISPOSABLE_ROW '.repeat(50_000), [ACCOUNTS_DUMP]: 'accounts' };
	for (const [name, text] of Object.entries(dumps)) writeFileSync(join(keyDir, name), text);
	const sealed = join(f.backup, 'nightly.cms');
	await encryptFiles(keyDir, Object.keys(dumps), readFileSync(cert, 'utf8'), sealed);
	assert.equal(readFileSync(sealed).includes('DISPOSABLE_ROW'), false);
	assert.ok(readFileSync(sealed).length < 20_000, 'compressed before it is encrypted');

	const prefix = 'nightly-backups/2027-01-02/7-1';
	await store({ dir: f.backup, phase: 'nightly', prefix, env: f.env, log() {} });
	const downloaded = join(keyDir, 'downloaded.cms');
	writeFileSync(downloaded, f.bytesOf(`${prefix}/nightly.cms`));
	const opened = join(keyDir, 'opened');
	mkdirSync(opened);
	await decryptBackup(downloaded, { keyFile: key, workDir: opened });
	for (const [name, text] of Object.entries(dumps)) {
		assert.equal(readFileSync(join(opened, name), 'utf8'), text);
	}
	rmSync(keyDir, { recursive: true, force: true });
	f.done();
});

test('photos are copied into the month, only the new ones, and never the bin', async () => {
	const f = fixture([], [object('u/a/1', 10), object('u/a/2', 20), object('trash/u/a/3', 30)]);
	const lines = [];
	const options = { env: f.env, now: new Date('2027-01-15T08:00:00Z'), log: (x) => lines.push(x) };
	await copyPhotos(options);
	assert.deepEqual(
		f.stored().map((item) => item.Key),
		['photo-backups/2027-01/u/a/1', 'photo-backups/2027-01/u/a/2']
	);
	await copyPhotos(options);
	assert.match(lines[0], /2 in use, 2 new/);
	assert.match(lines[1], /2 in use, 0 new/);
	assert.equal(f.calls().filter((call) => call === 's3 sync').length, 1);
	f.done();
});

test('photos that would fill the bucket, or do not arrive, fail the copy', async () => {
	const full = fixture([object('x', PHOTOS_BUDGET_BYTES)], [object('u/a/1', 1)]);
	await assert.rejects(() => copyPhotos({ env: full.env, log() {} }), BudgetError);
	assert.ok(!full.calls().includes('s3 sync'));
	full.done();
	const lost = fixture([], [object('u/a/1', 1)]);
	await assert.rejects(
		() => copyPhotos({ env: { ...lost.env, FAKE_SYNC_NOTHING: '1' }, log() {} }),
		/1 of 1 new photos were not copied/
	);
	lost.done();
});

test('only replaced backups are outdated: old nights past the newest 14, and old photo months', () => {
	const now = new Date('2027-06-20T08:00:00Z');
	const night = (day) => object(`nightly-backups/${day}/1-1/nightly.cms`, 1);
	const keys = (objects) =>
		outdated(
			objects.map((item) => ({ key: item.Key, size: item.Size, lastModified: item.LastModified })),
			{ now }
		).map((item) => item.key);
	const recent = Array.from({ length: 14 }, (_, i) =>
		night(`2027-06-${String(i + 1).padStart(2, '0')}`)
	);
	const migration = {
		...object('migration-backups/1-1/expand.cms', 1),
		LastModified: '2027-01-01T20:00:00Z'
	};
	const newer = {
		...object('migration-backups/2-1/expand.cms', 1),
		LastModified: '2027-06-01T20:00:00Z'
	};
	const other = [migration, newer, object('unrelated', 1)];
	assert.deepEqual(keys([night('2027-01-02'), ...recent, ...other]), [
		'nightly-backups/2027-01-02/1-1/nightly.cms',
		'migration-backups/1-1/expand.cms'
	]);
	// Until two weeks of nights are stored, the backups made before releases stay.
	assert.deepEqual(keys([night('2027-06-19'), ...other]), []);
	// If the nightly backup stops for months, the last ones it made stay.
	assert.deepEqual(keys([night('2027-01-02'), night('2027-01-03')]), []);
	const photo = (folder) => object(`photo-backups/${folder}/u/a/1`, 1);
	assert.deepEqual(keys([photo('2027-04'), photo('2027-05'), photo('2027-06')]), [
		'photo-backups/2027-04/u/a/1'
	]);
	assert.deepEqual(keys([photo('2027-03')]), []);
});

test('prune deletes exactly the outdated objects', async () => {
	const f = fixture([
		object('photo-backups/2026-01/u/a/1', 5),
		object('photo-backups/2027-01/u/a/1', 5)
	]);
	await prune({ env: f.env, now: new Date('2027-01-15T08:00:00Z'), log() {} });
	assert.deepEqual(
		f.stored().map((item) => item.Key),
		['photo-backups/2027-01/u/a/1']
	);
	f.done();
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
