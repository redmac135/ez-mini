#!/usr/bin/env node
// Backs up every app's tables and the accounts they belong to with pg_dump, then compresses the
// dumps and encrypts them with `openssl cms` to the certificate in BACKUP_PUBLIC_CERT.
//
//   node scripts/db-export.mjs --out <file.cms> --manifest <manifest.json> [--verify] [--ca-cert <path>]
//
// --verify first restores the dumps into a throwaway Postgres with no network, and compares the
// number of rows in every table. Only the private key opens the encrypted file, so this is the last
// moment a backup can be tried without it.
//
// Prints counts and file names only; never prints row data or DATABASE_URL.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectDatabase, formatSafeDbError, rejectDatabaseUrlArgs } from './db-connect.mjs';
import {
	ACCOUNTS_DUMP,
	ACCOUNT_TABLES,
	APP_DUMP,
	APP_SCHEMAS,
	COUNTS_SQL,
	LEDGER_SCHEMA,
	parseCounts,
	restoreDumps
} from './db-restore.mjs';
import { newestLedgerVersion } from './migrate.mjs';
import { remoteTools, throwawayTools } from './pg-tools.mjs';

/** 1 was a JSON export of blank's rows. */
export const EXPORT_SCHEMA_VERSION = 2;

// Schemas that belong to Supabase or Postgres. Any other one must be in APP_SCHEMAS, so a new app
// can't go without a backup unnoticed.
const OTHER_SCHEMAS = [
	...['auth', 'extensions', 'graphql', 'graphql_public', 'information_schema', 'net', 'pgbouncer'],
	...['public', 'realtime', 'storage', 'vault', LEDGER_SCHEMA]
];

function parseExportArgs(args) {
	rejectDatabaseUrlArgs(args);
	const options = { verify: false };
	const names = { '--out': 'outPath', '--manifest': 'manifestPath', '--ca-cert': 'caCertPath' };
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === '--verify') options.verify = true;
		else if (names[arg]) {
			if (index + 1 >= args.length) throw new Error(`${arg} requires a value.`);
			options[names[arg]] = args[++index];
		} else throw new Error(`Unknown argument: ${arg}`);
	}
	if (!options.outPath) throw new Error('--out <path> is required.');
	if (!options.manifestPath) throw new Error('--manifest <path> is required.');
	return options;
}

/**
 * Writes both dumps to `workDir` from one snapshot of the database, and returns when it was taken,
 * the migrations it holds and the rows in each table.
 */
export async function dumpDatabase(client, tools, { workDir, now = () => Date.now() }) {
	await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
	try {
		// Before the first query, which is what takes the snapshot.
		const createdAt = new Date(now()).toISOString();
		const snapshot = (await client.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
		const unknown = await client.query(
			`SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> ALL ($1::text[])
			 AND EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = pg_namespace.oid AND relkind IN ('r', 'p'))`,
			[[...OTHER_SCHEMAS, ...APP_SCHEMAS]]
		);
		if (unknown.rows.length) {
			const names = unknown.rows.map((row) => row.nspname).join(', ');
			throw new Error(`No backup covers ${names}. Add it to APP_SCHEMAS in db-restore.mjs.`);
		}
		const ledger = await client.query(
			`SELECT version FROM ${LEDGER_SCHEMA}.schema_migrations ORDER BY version ASC`
		);
		const counted = await client.query({ text: COUNTS_SQL, rowMode: 'array' });
		const counts = parseCounts(counted.rows.map(([line]) => line).join('\n'));

		// Uncompressed here: packing compresses the whole dump, its table definitions included.
		const common = [`--snapshot=${snapshot}`, '--format=custom', '--compress=none'];
		const schemas = [...APP_SCHEMAS, LEDGER_SCHEMA, 'public'].map((name) => `--schema=${name}`);
		await tools.run('pg_dump', [...common, ...schemas], { outFile: join(workDir, APP_DUMP) });
		await tools.run('pg_dump', [...common, ...ACCOUNT_TABLES.map((name) => `--table=${name}`)], {
			outFile: join(workDir, ACCOUNTS_DUMP)
		});
		await client.query('COMMIT');
		return { createdAt, ledgerVersions: ledger.rows.map((row) => String(row.version)), counts };
	} catch (error) {
		await client.query('ROLLBACK').catch(() => {});
		throw error;
	}
}

/** Throws unless every table holds as many rows after a restore as it did in the database. */
export function assertSameCounts(expected, restored) {
	const names = [...new Set([...Object.keys(expected), ...Object.keys(restored)])].sort();
	const wrong = names.filter((name) => expected[name] !== restored[name]);
	if (wrong.length) {
		throw new Error(
			`The backup did not restore whole: ${wrong
				.map((name) => `${name} ${restored[name] ?? 'missing'} of ${expected[name] ?? 0} rows`)
				.join(', ')}.`
		);
	}
}

/** Packs and compresses `files` from `workDir`, and encrypts the result to the certificate. */
export async function encryptFiles(workDir, files, publicCertPem, outPath) {
	if (!publicCertPem?.includes('-----BEGIN CERTIFICATE-----')) {
		throw new Error('BACKUP_PUBLIC_CERT must contain a PEM-encoded X.509 certificate.');
	}
	await mkdir(dirname(outPath), { recursive: true });
	const certPath = join(workDir, 'backup-public.pem');
	await writeFile(certPath, publicCertPem, { encoding: 'utf8', mode: 0o600 });
	const tar = spawn('tar', ['-czf', '-', '-C', workDir, ...files], {
		stdio: ['ignore', 'pipe', 'ignore']
	});
	const openssl = spawn(
		'openssl',
		[
			...['cms', '-encrypt', '-aes256', '-binary', '-stream'],
			...['-outform', 'DER', '-out', outPath, certPath]
		],
		{ stdio: [tar.stdout, 'ignore', 'pipe'] }
	);
	let stderr = '';
	openssl.stderr.on('data', (chunk) => (stderr += chunk));
	const ended = (child, name) =>
		new Promise((done, fail) => {
			child.on('error', (error) => fail(new Error(`Could not run ${name}: ${error.code}`)));
			// 'exit', because 'close' would wait for the pipe that the other program reads.
			child.on('exit', done);
		});
	const [packed, encrypted] = await Promise.all([ended(tar, 'tar'), ended(openssl, 'openssl')]);
	tar.stdout.destroy();
	if (packed !== 0) throw new Error(`tar failed (exit ${packed}).`);
	if (encrypted !== 0) throw new Error(`openssl cms -encrypt failed: ${stderr.trim()}`);
}

export async function exportDatabase({
	outPath,
	manifestPath,
	verify = false,
	caCertPath,
	env = process.env
}) {
	const publicCertPem = env.BACKUP_PUBLIC_CERT?.trim();
	if (!publicCertPem) throw new Error('BACKUP_PUBLIC_CERT environment variable is required.');

	const workDir = await mkdtemp(join(tmpdir(), 'ez-backup-'));
	try {
		const client = await connectDatabase({ env, caCertPath, applicationName: 'ez-mini-db-export' });
		let dump;
		try {
			dump = await dumpDatabase(client, remoteTools({ workDir, env, caCertPath }), { workDir });
		} finally {
			await client.end().catch(() => {});
		}

		if (verify) {
			// The container's Postgres is another user, and may read nothing else.
			await chmod(workDir, 0o755);
			for (const file of [APP_DUMP, ACCOUNTS_DUMP]) await chmod(join(workDir, file), 0o644);
			const throwaway = await throwawayTools({ workDir });
			try {
				assertSameCounts(dump.counts, await restoreDumps(throwaway, { workDir, disposable: true }));
			} finally {
				await throwaway.stop();
			}
		}

		await encryptFiles(workDir, [APP_DUMP, ACCOUNTS_DUMP], publicCertPem, outPath);
		const encrypted = await readFile(outPath);
		const exportRelativePath = relative(dirname(resolve(manifestPath)), resolve(outPath));
		const manifest = {
			schemaVersion: EXPORT_SCHEMA_VERSION,
			format: 'pg_dump',
			createdAt: dump.createdAt,
			newestLedgerVersion: newestLedgerVersion(dump.ledgerVersions),
			ledgerVersions: dump.ledgerVersions,
			ledgerCount: dump.ledgerVersions.length,
			exportFile: basename(outPath),
			...(exportRelativePath !== basename(outPath) ? { exportRelativePath } : {}),
			exportSha256: createHash('sha256').update(encrypted).digest('hex'),
			exportBytes: encrypted.length,
			restoreVerified: verify,
			tableCounts: dump.counts
		};
		await mkdir(dirname(manifestPath), { recursive: true });
		await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
		return manifest;
	} finally {
		await rm(workDir, { recursive: true, force: true });
	}
}

async function main(argv) {
	let options;
	try {
		options = parseExportArgs(argv);
	} catch (error) {
		console.error(`db-export: ${error.message}`);
		console.error(
			'Usage: db-export.mjs --out <file.cms> --manifest <manifest.json> [--verify] [--ca-cert <path>]'
		);
		return 2;
	}
	try {
		const manifest = await exportDatabase(options);
		const counts = Object.values(manifest.tableCounts);
		console.log(
			`db-export: wrote ${manifest.exportFile} (${manifest.exportBytes} bytes) and ${basename(options.manifestPath)}`
		);
		console.log(
			`db-export: ${counts.length} tables, ${counts.reduce((sum, count) => sum + count, 0)} rows, newest migration ${manifest.newestLedgerVersion ?? 'none'}${manifest.restoreVerified ? ', restored whole in a throwaway database' : ''}`
		);
		return 0;
	} catch (error) {
		console.error(`db-export: ${formatSafeDbError(error, process.env.DATABASE_URL)}`);
		return 1;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await main(process.argv.slice(2));
}
