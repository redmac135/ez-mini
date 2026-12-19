#!/usr/bin/env node
// Read-only repeatable-read JSON export of the blank schema and migration ledger,
// encrypted with `openssl cms -encrypt` to the certificate in BACKUP_PUBLIC_CERT.
//
//   node scripts/db-export.mjs --out <file.cms> --manifest <manifest.json> [--ca-cert <path>]
//
// Prints counts and file names only; never prints row data or DATABASE_URL.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	connectDatabase,
	formatSafeDbError,
	quoteIdent,
	rejectDatabaseUrlArgs
} from './db-connect.mjs';
import { newestLedgerVersion } from './migrate.mjs';

export const EXPORT_SCHEMA_VERSION = 1;
// Shared ceiling for export and restore so an export that cannot be restored is refused up front.
export const MAX_EXPORT_PLAINTEXT_BYTES = 256 * 1024 * 1024;
export const EXPORT_LIMITS = [
	'Not a pg_dump: exports blank schema table rows, blank function definitions, and supabase_migrations.schema_migrations only (256 MiB plaintext snapshot cap).',
	'Excludes the auth schema; sign-in records are not backed up or restored.',
	'A fresh restore recreates blank tables with columns and primary keys only (no defaults, indexes, foreign keys, RLS, policies, triggers, or table/function grants), including blank.user_settings policies.'
];

const RAW_TEXT_TYPES = {
	getTypeParser: () => (value) => value
};

function parseExportArgs(args) {
	rejectDatabaseUrlArgs(args);
	const options = { out: null, manifest: null, caCertPath: undefined };
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === '--out') {
			if (index + 1 >= args.length) throw new Error('--out requires a value.');
			options.out = args[++index];
		} else if (arg === '--manifest') {
			if (index + 1 >= args.length) throw new Error('--manifest requires a value.');
			options.manifest = args[++index];
		} else if (arg === '--ca-cert') {
			if (index + 1 >= args.length) throw new Error('--ca-cert requires a value.');
			options.caCertPath = args[++index];
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	if (!options.out) throw new Error('--out <path> is required.');
	if (!options.manifest) throw new Error('--manifest <path> is required.');
	return options;
}

/**
 * Reads the blank schema tables, blank function definitions, and migration ledger
 * inside a single REPEATABLE READ READ ONLY transaction.
 */
export async function readBlankSnapshot(client, { now = () => Date.now() } = {}) {
	await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
	try {
		// Record timestamp immediately before the first query establishes the REPEATABLE READ snapshot.
		const createdAt = new Date(now()).toISOString();
		let ledgerResult;
		try {
			ledgerResult = await client.query({
				text: 'SELECT version, name, statements FROM supabase_migrations.schema_migrations ORDER BY version ASC',
				types: RAW_TEXT_TYPES
			});
		} catch (error) {
			if (error && error.code === '42P01') {
				throw new Error(
					'Migration ledger table supabase_migrations.schema_migrations does not exist.'
				);
			}
			throw error;
		}

		const tablesResult = await client.query(
			`SELECT c.oid, c.relname AS table_name
			 FROM pg_class c
			 JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE n.nspname = 'blank' AND c.relkind = 'r'
			 ORDER BY c.relname ASC`
		);

		const tables = [];
		for (const tableRow of tablesResult.rows) {
			const tableName = tableRow.table_name;
			const colsResult = await client.query(
				`SELECT
					a.attname AS name,
					format_type(a.atttypid, a.atttypmod) AS sql_type,
					t.typname AS udt_name,
					a.attnotnull AS not_null
				 FROM pg_attribute a
				 JOIN pg_type t ON t.oid = a.atttypid
				 WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped
				 ORDER BY a.attnum ASC`,
				[tableRow.oid]
			);

			const pkResult = await client.query(
				`SELECT a.attname AS name
				 FROM pg_index i
				 JOIN unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
				 JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
				 WHERE i.indrelid = $1 AND i.indisprimary
				 ORDER BY k.ord ASC`,
				[tableRow.oid]
			);

			const columns = colsResult.rows.map((col) => ({
				name: col.name,
				sqlType: col.sql_type,
				udtName: col.udt_name,
				notNull: Boolean(col.not_null)
			}));
			const primaryKey = pkResult.rows.map((row) => row.name);

			const colList = columns.map((col) => quoteIdent(col.name)).join(', ');
			const orderClause =
				primaryKey.length > 0 ? primaryKey.map((col) => quoteIdent(col)).join(', ') : 'ctid';

			const rowsResult = await client.query({
				text: `SELECT ${colList} FROM blank.${quoteIdent(tableName)} ORDER BY ${orderClause}`,
				types: RAW_TEXT_TYPES
			});

			const rows = rowsResult.rows.map((row) => columns.map((col) => row[col.name]));
			tables.push({
				name: tableName,
				columns,
				primaryKey,
				rows
			});
		}

		const functionsResult = await client.query(
			`SELECT
				p.proname AS name,
				pg_get_function_identity_arguments(p.oid) AS identity_args,
				pg_get_functiondef(p.oid) AS definition
			 FROM pg_proc p
			 JOIN pg_namespace n ON n.oid = p.pronamespace
			 WHERE n.nspname = 'blank' AND p.prokind IN ('f', 'p')
			 ORDER BY p.proname ASC, pg_get_function_identity_arguments(p.oid) ASC`
		);

		await client.query('COMMIT');

		const ledger = ledgerResult.rows.map((row) => ({
			version: row.version,
			name: row.name,
			statements: row.statements
		}));

		const functions = functionsResult.rows.map((row) => ({
			name: row.name,
			identityArgs: row.identity_args,
			definition: row.definition
		}));

		return {
			schemaVersion: EXPORT_SCHEMA_VERSION,
			createdAt,
			ledger,
			tables,
			functions,
			limits: EXPORT_LIMITS
		};
	} catch (error) {
		await client.query('ROLLBACK').catch(() => {});
		throw error;
	}
}

/**
 * Encrypts plaintext bytes using `openssl cms -encrypt` to the given PEM certificate.
 * Plaintext is piped over stdin so unencrypted user rows never touch disk.
 */
export async function encryptCmsToFile(plaintextBuffer, publicCertPem, outPath) {
	if (!publicCertPem || !publicCertPem.includes('-----BEGIN CERTIFICATE-----')) {
		throw new Error('BACKUP_PUBLIC_CERT must contain a PEM-encoded X.509 certificate.');
	}

	await mkdir(dirname(outPath), { recursive: true });
	const workDir = await mkdtemp(join(tmpdir(), 'ez-backup-cert-'));
	const certPath = join(workDir, 'backup-public.pem');
	try {
		await writeFile(certPath, publicCertPem, { encoding: 'utf8', mode: 0o600 });
		const result = spawnSync(
			'openssl',
			['cms', '-encrypt', '-aes256', '-binary', '-outform', 'DER', '-out', outPath, certPath],
			{
				input: plaintextBuffer,
				stdio: ['pipe', 'ignore', 'pipe']
			}
		);
		if (result.error) {
			throw new Error(`Failed to run openssl: ${result.error.message}`);
		}
		if (result.status !== 0) {
			const stderr = result.stderr?.toString('utf8').trim() || `exit code ${result.status}`;
			throw new Error(`openssl cms -encrypt failed: ${stderr}`);
		}
	} finally {
		await rm(workDir, { recursive: true, force: true });
	}
}

/**
 * Exports the blank schema and migration ledger, encrypts it with openssl cms, and writes its manifest.
 */
export async function exportDatabase({
	outPath,
	manifestPath,
	caCertPath,
	env = process.env,
	maxPlaintextBytes = MAX_EXPORT_PLAINTEXT_BYTES
}) {
	const publicCertPem = env.BACKUP_PUBLIC_CERT?.trim();
	if (!publicCertPem) {
		throw new Error('BACKUP_PUBLIC_CERT environment variable is required.');
	}

	const client = await connectDatabase({
		env,
		caCertPath,
		applicationName: 'ez-mini-db-export'
	});

	let snapshot;
	try {
		snapshot = await readBlankSnapshot(client);
	} finally {
		await client.end().catch(() => {});
	}

	const plaintext = Buffer.from(JSON.stringify(snapshot), 'utf8');
	if (plaintext.byteLength > maxPlaintextBytes) {
		throw new Error(
			`Export snapshot size (${plaintext.byteLength} bytes) exceeds the ${maxPlaintextBytes}-byte restore limit.`
		);
	}
	await encryptCmsToFile(plaintext, publicCertPem, outPath);

	const encryptedBytes = await readFile(outPath);
	const exportSha256 = createHash('sha256').update(encryptedBytes).digest('hex');

	const ledgerVersions = snapshot.ledger.map((row) => String(row.version).trim());
	const tableCounts = Object.fromEntries(
		snapshot.tables.map((table) => [table.name, table.rows.length])
	);
	const totalRows = snapshot.tables.reduce((sum, table) => sum + table.rows.length, 0);

	const exportRelativePath = relative(dirname(resolve(manifestPath)), resolve(outPath));
	const manifest = {
		schemaVersion: EXPORT_SCHEMA_VERSION,
		createdAt: snapshot.createdAt,
		newestLedgerVersion: newestLedgerVersion(ledgerVersions),
		ledgerVersions,
		ledgerCount: ledgerVersions.length,
		exportFile: basename(outPath),
		...(exportRelativePath !== basename(outPath) ? { exportRelativePath } : {}),
		exportSha256,
		exportBytes: encryptedBytes.length,
		tableCounts,
		functionCount: snapshot.functions.length,
		limits: EXPORT_LIMITS
	};

	await mkdir(dirname(manifestPath), { recursive: true });
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

	return {
		outPath,
		manifestPath,
		manifest,
		totalRows
	};
}

async function main(argv) {
	let options;
	try {
		options = parseExportArgs(argv);
	} catch (error) {
		console.error(`db-export: ${error.message}`);
		console.error(
			'Usage: db-export.mjs --out <file.cms> --manifest <manifest.json> [--ca-cert <path>]'
		);
		return 2;
	}

	try {
		const result = await exportDatabase({
			outPath: options.out,
			manifestPath: options.manifest,
			caCertPath: options.caCertPath,
			env: process.env
		});
		const tableCount = Object.keys(result.manifest.tableCounts).length;
		console.log(
			`db-export: wrote ${basename(result.outPath)} (${result.manifest.exportBytes} bytes) and ${basename(result.manifestPath)}`
		);
		console.log(
			`db-export: ${tableCount} tables (${result.totalRows} rows), ${result.manifest.functionCount} functions, ${result.manifest.ledgerCount} ledger rows (newest: ${result.manifest.newestLedgerVersion ?? 'none'})`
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
