#!/usr/bin/env node
// Decrypts a CMS-encrypted blank schema export and loads it into an empty disposable database.
//
//   node scripts/db-restore.mjs --input <file.cms> [--key-file <private.key>] [--ca-cert <path>]
//
// Prints counts and file names only; never prints row data, private keys, or DATABASE_URL.
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	connectDatabase,
	formatSafeDbError,
	quoteIdent,
	rejectDatabaseUrlArgs
} from './db-connect.mjs';
import { EXPORT_SCHEMA_VERSION, MAX_EXPORT_PLAINTEXT_BYTES } from './db-export.mjs';

const INSERT_BATCH_SIZE = 100;

function parseRestoreArgs(args) {
	rejectDatabaseUrlArgs(args);
	const options = { input: null, keyFile: null, caCertPath: undefined };
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === '--input') {
			if (index + 1 >= args.length) throw new Error('--input requires a value.');
			options.input = args[++index];
		} else if (arg === '--key-file') {
			if (index + 1 >= args.length) throw new Error('--key-file requires a value.');
			options.keyFile = args[++index];
		} else if (arg === '--ca-cert') {
			if (index + 1 >= args.length) throw new Error('--ca-cert requires a value.');
			options.caCertPath = args[++index];
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	if (!options.input) throw new Error('--input <path> is required.');
	return options;
}

/**
 * Decrypts a CMS DER export file using `openssl cms -decrypt` and returns the parsed snapshot object.
 */
export async function decryptCmsFile(
	inputPath,
	{ keyFile, privateKeyPem, maxPlaintextBytes = MAX_EXPORT_PLAINTEXT_BYTES } = {}
) {
	if (!keyFile && !privateKeyPem) {
		throw new Error('Provide --key-file <path> or set BACKUP_PRIVATE_KEY to decrypt the export.');
	}

	let workDir = null;
	let effectiveKeyPath = keyFile;
	try {
		if (!effectiveKeyPath) {
			workDir = await mkdtemp(join(tmpdir(), 'ez-restore-key-'));
			effectiveKeyPath = join(workDir, 'backup-private.key');
			await writeFile(effectiveKeyPath, privateKeyPem, { encoding: 'utf8', mode: 0o600 });
		}

		const plaintext = await new Promise((resolve, reject) => {
			const child = spawn('openssl', [
				'cms',
				'-decrypt',
				'-binary',
				'-inform',
				'DER',
				'-inkey',
				effectiveKeyPath,
				'-in',
				inputPath
			]);
			const stdoutChunks = [];
			const stderrChunks = [];
			let totalBytes = 0;
			let oversized = false;

			child.stdout.on('data', (chunk) => {
				totalBytes += chunk.length;
				if (totalBytes > maxPlaintextBytes) {
					oversized = true;
					child.kill('SIGTERM');
					return;
				}
				stdoutChunks.push(chunk);
			});
			child.stderr.on('data', (chunk) => {
				stderrChunks.push(chunk);
			});
			child.on('error', (error) => {
				reject(new Error(`Failed to run openssl: ${error.message}`));
			});
			child.on('close', (code) => {
				if (oversized) {
					reject(
						new Error(`Decrypted snapshot exceeds the ${maxPlaintextBytes}-byte restore limit.`)
					);
					return;
				}
				if (code !== 0) {
					const stderr = Buffer.concat(stderrChunks).toString('utf8').trim() || `exit code ${code}`;
					reject(new Error(`openssl cms -decrypt failed: ${stderr}`));
					return;
				}
				resolve(Buffer.concat(stdoutChunks).toString('utf8'));
			});
		});

		let snapshot;
		try {
			snapshot = JSON.parse(plaintext);
		} catch {
			// Never surface JSON.parse SyntaxError text, which can quote decrypted row values.
			throw new Error('Decrypted payload is not valid JSON.');
		}
		if (
			!snapshot ||
			typeof snapshot !== 'object' ||
			snapshot.schemaVersion !== EXPORT_SCHEMA_VERSION ||
			!Array.isArray(snapshot.tables) ||
			!Array.isArray(snapshot.functions) ||
			!Array.isArray(snapshot.ledger)
		) {
			throw new Error('Decrypted payload is not a valid ez-mini export snapshot.');
		}
		return snapshot;
	} finally {
		if (workDir) {
			await rm(workDir, { recursive: true, force: true });
		}
	}
}

async function assertTargetDatabaseEmpty(client) {
	const existingBlankTables = await client.query(
		`SELECT c.relname AS table_name
		 FROM pg_class c
		 JOIN pg_namespace n ON n.oid = c.relnamespace
		 WHERE n.nspname = 'blank' AND c.relkind = 'r'
		 ORDER BY c.relname ASC`
	);

	for (const row of existingBlankTables.rows) {
		const check = await client.query(`SELECT 1 FROM blank.${quoteIdent(row.table_name)} LIMIT 1`);
		if (check.rowCount > 0) {
			throw new Error(
				`Target database is not empty: blank.${row.table_name} already contains rows.`
			);
		}
	}

	const ledgerExists = await client.query(
		`SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS exists`
	);
	if (ledgerExists.rows[0]?.exists) {
		const ledgerCheck = await client.query(
			'SELECT 1 FROM supabase_migrations.schema_migrations LIMIT 1'
		);
		if (ledgerCheck.rowCount > 0) {
			throw new Error(
				'Target database is not empty: supabase_migrations.schema_migrations already contains rows.'
			);
		}
	}

	return new Set(existingBlankTables.rows.map((row) => row.table_name));
}

function buildCreateTableSql(table) {
	const colDefs = table.columns.map((col) => {
		const nullability = col.notNull ? ' NOT NULL' : '';
		return `${quoteIdent(col.name)} ${col.sqlType}${nullability}`;
	});
	if (Array.isArray(table.primaryKey) && table.primaryKey.length > 0) {
		colDefs.push(`PRIMARY KEY (${table.primaryKey.map((col) => quoteIdent(col)).join(', ')})`);
	}
	return `CREATE TABLE blank.${quoteIdent(table.name)} (${colDefs.join(', ')})`;
}

/**
 * Loads a decrypted snapshot into an empty disposable database inside a single transaction.
 */
export async function restoreSnapshot(client, snapshot) {
	await client.query('BEGIN');
	try {
		const existingBlankTables = await assertTargetDatabaseEmpty(client);

		// Disable FK and updated_at triggers while loading rows so exported timestamps and
		// rows referencing excluded auth.users load identically.
		await client.query("SET LOCAL session_replication_role = 'replica'");
		// Allow SQL functions referencing auth.uid() / auth.users to load into a disposable DB
		// even when the excluded auth schema is absent.
		await client.query('SET LOCAL check_function_bodies = off');

		await client.query('CREATE SCHEMA IF NOT EXISTS blank');
		await client.query('CREATE SCHEMA IF NOT EXISTS supabase_migrations');
		await client.query(
			`CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
				version text PRIMARY KEY,
				statements text[],
				name text
			)`
		);

		let totalRows = 0;
		for (const table of snapshot.tables) {
			if (!existingBlankTables.has(table.name)) {
				await client.query(buildCreateTableSql(table));
			}

			if (table.rows.length === 0) continue;

			const colNames = table.columns.map((col) => quoteIdent(col.name)).join(', ');
			for (let offset = 0; offset < table.rows.length; offset += INSERT_BATCH_SIZE) {
				const batch = table.rows.slice(offset, offset + INSERT_BATCH_SIZE);
				const values = [];
				const rowPlaceholders = [];
				let paramIndex = 1;
				for (const row of batch) {
					const placeholders = [];
					for (let colIdx = 0; colIdx < table.columns.length; colIdx += 1) {
						placeholders.push(`$${paramIndex}::${table.columns[colIdx].sqlType}`);
						values.push(row[colIdx]);
						paramIndex += 1;
					}
					rowPlaceholders.push(`(${placeholders.join(', ')})`);
				}
				await client.query(
					`INSERT INTO blank.${quoteIdent(table.name)} (${colNames}) VALUES ${rowPlaceholders.join(', ')}`,
					values
				);
				totalRows += batch.length;
			}
		}

		for (const fn of snapshot.functions) {
			await client.query(fn.definition);
		}

		for (const row of snapshot.ledger) {
			await client.query(
				'INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ($1, $2, $3::text[])',
				[row.version, row.name, row.statements]
			);
		}

		await client.query('COMMIT');
		return {
			tableCount: snapshot.tables.length,
			totalRows,
			functionCount: snapshot.functions.length,
			ledgerCount: snapshot.ledger.length
		};
	} catch (error) {
		await client.query('ROLLBACK').catch(() => {});
		throw error;
	}
}

export async function restoreDatabase({ inputPath, keyFile, caCertPath, env = process.env }) {
	const snapshot = await decryptCmsFile(inputPath, {
		keyFile,
		privateKeyPem: env.BACKUP_PRIVATE_KEY?.trim()
	});

	const client = await connectDatabase({
		env,
		caCertPath,
		applicationName: 'ez-mini-db-restore'
	});

	try {
		return await restoreSnapshot(client, snapshot);
	} finally {
		await client.end().catch(() => {});
	}
}

async function main(argv) {
	let options;
	try {
		options = parseRestoreArgs(argv);
	} catch (error) {
		console.error(`db-restore: ${error.message}`);
		console.error(
			'Usage: db-restore.mjs --input <file.cms> [--key-file <private.key>] [--ca-cert <path>]'
		);
		return 2;
	}

	try {
		const result = await restoreDatabase({
			inputPath: options.input,
			keyFile: options.keyFile,
			caCertPath: options.caCertPath,
			env: process.env
		});
		console.log(
			`db-restore: restored ${basename(options.input)} (${result.tableCount} tables, ${result.totalRows} rows, ${result.functionCount} functions, ${result.ledgerCount} ledger rows)`
		);
		return 0;
	} catch (error) {
		console.error(`db-restore: ${formatSafeDbError(error, process.env.DATABASE_URL)}`);
		return 1;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await main(process.argv.slice(2));
}
