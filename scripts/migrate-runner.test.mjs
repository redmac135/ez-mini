import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DATABASE_MIGRATION } from '../packages/version/src/index.ts';
import {
	buildPgClientConfig,
	connectDatabase,
	formatSafeDbError,
	quoteIdent,
	rejectDatabaseUrlArgs,
	sanitizeErrorMessage
} from './db-connect.mjs';
import { encryptCmsToFile, exportDatabase, readBlankSnapshot } from './db-export.mjs';
import { decryptCmsFile } from './db-restore.mjs';
import {
	MIGRATION_ADVISORY_LOCK_KEY,
	ROOT,
	parseMigrationFilename,
	validateBackupManifest
} from './migrate.mjs';

const POSTGRES_IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.156';
const DB_PASSWORD = 'ez-disposable-test-secret-pw';
const ROW_SENTINEL = 'PRIVATE_SENTINEL_ROW_TEXT_9941';
const DUMMY_SHA256 = 'a'.repeat(64);
const RAW_TEXT_TYPES = { getTypeParser: () => (value) => value };

// --- Unit tests (no Docker required) ---

test('buildPgClientConfig reads DATABASE_URL from env, strips sslmode overrides, and enforces verified TLS', () => {
	assert.throws(
		() => buildPgClientConfig({ env: {} }),
		/DATABASE_URL environment variable is required/
	);
	assert.throws(
		() => buildPgClientConfig({ env: { DATABASE_URL: 'http://localhost:5432/postgres' } }),
		/postgres:\/\/ or postgresql:\/\//
	);
	for (const badMode of ['disable', 'allow', 'prefer', 'no-verify']) {
		assert.throws(
			() =>
				buildPgClientConfig({
					env: {
						DATABASE_URL: `postgresql://postgres:pw@db.example.com:5432/postgres?sslmode=${badMode}`
					}
				}),
			/verified TLS is required/
		);
	}
	assert.throws(
		() =>
			buildPgClientConfig({
				env: { DATABASE_URL: 'postgresql://postgres:pw@db.example.com:5432/postgres?ssl=false' }
			}),
		/verified TLS is required/
	);

	const config = buildPgClientConfig({
		env: {
			DATABASE_URL:
				'postgresql://postgres:pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require'
		}
	});
	assert.equal(config.ssl.rejectUnauthorized, true);
	assert.equal(config.ssl.servername, 'aws-0-us-east-1.pooler.supabase.com');
	assert.equal(config.connectionString.includes('sslmode'), false);
});

test('rejectDatabaseUrlArgs refuses CLI connection string flags and URLs', () => {
	assert.throws(
		() => rejectDatabaseUrlArgs(['--phase', 'expand', '--database-url', 'postgresql://x']),
		/environment only/
	);
	assert.throws(() => rejectDatabaseUrlArgs(['--db-url=postgresql://x']), /environment only/);
	assert.throws(
		() => rejectDatabaseUrlArgs(['postgresql://postgres:secret@host/db']),
		/environment only/
	);
	assert.doesNotThrow(() =>
		rejectDatabaseUrlArgs(['--phase', 'expand', '--backup-manifest', 'm.json'])
	);
});

test('sanitizeErrorMessage and formatSafeDbError redact URLs, passwords, and PostgreSQL row data', () => {
	const url = 'postgresql://postgres:superSecretPass99@db.example.com:5432/postgres';
	const cleaned = sanitizeErrorMessage(
		new Error(`connect failed for ${url} with password superSecretPass99`),
		url
	);
	assert.equal(cleaned.includes('superSecretPass99'), false);
	assert.equal(cleaned.includes('db.example.com'), false);
	assert.match(cleaned, /\[REDACTED/);

	const pgErr = Object.assign(
		new Error(`duplicate key value violates unique constraint: Key (content)=(${ROW_SENTINEL})`),
		{
			code: '23505',
			schema: 'blank',
			table: 'pages',
			constraint: 'pages_pkey',
			detail: `Key (content)=(${ROW_SENTINEL}) already exists.`
		}
	);
	const safe = formatSafeDbError(pgErr, url);
	assert.equal(safe.includes(ROW_SENTINEL), false);
	assert.match(safe, /SQLSTATE 23505/);
	assert.match(safe, /schema=blank/);
	assert.match(safe, /table=pages/);
});

test('validateBackupManifest enforces freshness, export integrity fields, and exact ledger set', () => {
	const nowMs = Date.parse('2026-12-19T12:00:00.000Z');
	const base = {
		createdAt: '2026-12-19T11:30:00.000Z',
		newestLedgerVersion: '20261216000000',
		ledgerVersions: ['20261209000000', '20261216000000'],
		exportFile: 'backup.cms',
		exportSha256: DUMMY_SHA256
	};
	assert.equal(
		validateBackupManifest(base, ['20261209000000', '20261216000000'], { nowMs }).ok,
		true
	);

	// Same newestLedgerVersion (20261216000000) but an out-of-order older version was added to live ledger.
	assert.match(
		validateBackupManifest(base, ['20261209000000', '20261214000001', '20261216000000'], { nowMs })
			.error,
		/ledgerVersions does not match live ledger/
	);

	// Stale (60 minutes old).
	assert.match(
		validateBackupManifest(
			{ ...base, createdAt: '2026-12-19T11:00:00.000Z' },
			['20261209000000', '20261216000000'],
			{ nowMs }
		).error,
		/stale/
	);

	// Mismatched newestLedgerVersion.
	assert.match(
		validateBackupManifest(
			{ ...base, newestLedgerVersion: '20261209000000', ledgerVersions: ['20261209000000'] },
			['20261209000000', '20261216000000'],
			{ nowMs }
		).error,
		/does not match live ledger newest version/
	);

	// Path traversal in exportFile is rejected.
	assert.match(
		validateBackupManifest(
			{ ...base, exportFile: '../escape.cms' },
			['20261209000000', '20261216000000'],
			{ nowMs }
		).error,
		/exportFile basename/
	);

	// Empty ledger matches empty manifest.
	assert.equal(
		validateBackupManifest(
			{
				...base,
				createdAt: '2026-12-19T11:59:00.000Z',
				newestLedgerVersion: null,
				ledgerVersions: []
			},
			[],
			{ nowMs }
		).ok,
		true
	);
});

test('readBlankSnapshot records createdAt before the first snapshot query completes', async () => {
	const startMs = Date.parse('2026-12-19T10:00:00.000Z');
	let clockMs = startMs;
	const fakeClient = {
		async query(sql) {
			const text = typeof sql === 'string' ? sql : sql.text;
			if (text.includes('schema_migrations')) {
				// Simulate a slow snapshot taking 90 minutes before returning rows.
				clockMs += 90 * 60 * 1000;
			}
			return { rows: [] };
		}
	};

	const snapshot = await readBlankSnapshot(fakeClient, { now: () => clockMs });
	assert.equal(snapshot.createdAt, '2026-12-19T10:00:00.000Z');
});

// --- Live disposable Postgres 17.6.1.156 integration tests (no external network) ---

function runCmd(command, args, options = {}) {
	const result = spawnSync(command, args, {
		encoding: 'utf8',
		...options
	});
	if (result.error) throw result.error;
	return result;
}

function writeSyntheticBackup(
	dir,
	prefix,
	ledgerVersions,
	{ createdAt = new Date().toISOString(), omitFile = false, tamperFile = false } = {}
) {
	const exportFile = `${prefix}.cms`;
	const exportPath = join(dir, exportFile);
	const manifestPath = join(dir, `${prefix}.manifest.json`);
	const payload = Buffer.from(`synthetic-cms-bytes-${prefix}`, 'utf8');
	const exportSha256 = createHash('sha256').update(payload).digest('hex');

	if (!omitFile) {
		writeFileSync(exportPath, tamperFile ? Buffer.from('tampered-bytes', 'utf8') : payload);
	}

	const sorted = [...ledgerVersions].sort();
	const newestLedgerVersion = sorted.length > 0 ? sorted[sorted.length - 1] : null;
	writeFileSync(
		manifestPath,
		JSON.stringify({
			schemaVersion: 1,
			createdAt,
			newestLedgerVersion,
			ledgerVersions: sorted,
			ledgerCount: sorted.length,
			exportFile,
			exportSha256,
			exportBytes: payload.length
		}),
		'utf8'
	);
	return { exportPath, manifestPath };
}

async function snapshotDbState(client) {
	const ledger = (
		await client.query({
			text: 'SELECT version, name, statements FROM supabase_migrations.schema_migrations ORDER BY version ASC',
			types: RAW_TEXT_TYPES
		})
	).rows;

	const tableNames = (
		await client.query(
			`SELECT c.relname AS table_name
			 FROM pg_class c
			 JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE n.nspname = 'blank' AND c.relkind = 'r'
			 ORDER BY c.relname ASC`
		)
	).rows.map((row) => row.table_name);

	const tables = {};
	for (const tableName of tableNames) {
		const cols = (
			await client.query(
				`SELECT a.attname AS name
				 FROM pg_attribute a
				 JOIN pg_class c ON c.oid = a.attrelid
				 JOIN pg_namespace n ON n.oid = c.relnamespace
				 WHERE n.nspname = 'blank' AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped
				 ORDER BY a.attnum ASC`,
				[tableName]
			)
		).rows.map((row) => row.name);
		const colList = cols.map((col) => quoteIdent(col)).join(', ');
		const rows = (
			await client.query({
				text: `SELECT ${colList} FROM blank.${quoteIdent(tableName)} ORDER BY ${colList}`,
				types: RAW_TEXT_TYPES
			})
		).rows;
		tables[tableName] = rows;
	}

	const functions = (
		await client.query(
			`SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args, pg_get_functiondef(p.oid) AS def
			 FROM pg_proc p
			 JOIN pg_namespace n ON n.oid = p.pronamespace
			 WHERE n.nspname = 'blank' AND p.prokind IN ('f', 'p')
			 ORDER BY 1, 2`
		)
	).rows;

	const columns = (
		await client.query(
			`SELECT c.relname AS table_name, a.attname AS col_name, format_type(a.atttypid, a.atttypmod) AS sql_type,
				a.attnotnull AS not_null, pg_get_expr(ad.adbin, ad.adrelid) AS col_default
			 FROM pg_attribute a
			 JOIN pg_class c ON c.oid = a.attrelid
			 JOIN pg_namespace n ON n.oid = c.relnamespace
			 LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
			 WHERE n.nspname = 'blank' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
			 ORDER BY 1, a.attnum`
		)
	).rows;

	const constraints = (
		await client.query(
			`SELECT c.relname AS table_name, con.conname AS name, con.contype AS type, pg_get_constraintdef(con.oid) AS def
			 FROM pg_constraint con
			 JOIN pg_class c ON c.oid = con.conrelid
			 JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE n.nspname = 'blank'
			 ORDER BY 1, 2`
		)
	).rows;

	const indexes = (
		await client.query(
			`SELECT tablename, indexname, indexdef
			 FROM pg_indexes
			 WHERE schemaname = 'blank'
			 ORDER BY 1, 2`
		)
	).rows;

	const triggers = (
		await client.query(
			`SELECT c.relname AS table_name, t.tgname AS name, pg_get_triggerdef(t.oid) AS def
			 FROM pg_trigger t
			 JOIN pg_class c ON c.oid = t.tgrelid
			 JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE n.nspname = 'blank' AND NOT t.tgisinternal
			 ORDER BY 1, 2`
		)
	).rows;

	const rls = (
		await client.query(
			`SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
			 FROM pg_class c
			 JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE n.nspname = 'blank' AND c.relkind = 'r'
			 ORDER BY 1`
		)
	).rows;

	const policies = (
		await client.query(
			`SELECT tablename, policyname, cmd, roles, qual, with_check
			 FROM pg_policies
			 WHERE schemaname = 'blank'
			 ORDER BY 1, 2`
		)
	).rows;

	return {
		ledger,
		tableNames,
		tables,
		functions,
		schema: { columns, constraints, indexes, triggers, rls, policies }
	};
}

function generateTlsAndBackupCerts(dir, serverIp) {
	execFileSync(
		'openssl',
		[
			'req',
			'-x509',
			'-newkey',
			'rsa:2048',
			'-nodes',
			'-days',
			'1',
			'-subj',
			'/CN=ez-mini-test-ca',
			'-keyout',
			join(dir, 'ca.key'),
			'-out',
			join(dir, 'ca.crt')
		],
		{ stdio: 'ignore' }
	);

	writeFileSync(
		join(dir, 'server-ext.cnf'),
		`subjectAltName=IP:${serverIp},DNS:localhost\nextendedKeyUsage=serverAuth\n`,
		'utf8'
	);
	execFileSync(
		'openssl',
		[
			'req',
			'-newkey',
			'rsa:2048',
			'-nodes',
			'-subj',
			`/CN=${serverIp}`,
			'-keyout',
			join(dir, 'server.key'),
			'-out',
			join(dir, 'server.csr')
		],
		{ stdio: 'ignore' }
	);
	execFileSync(
		'openssl',
		[
			'x509',
			'-req',
			'-in',
			join(dir, 'server.csr'),
			'-CA',
			join(dir, 'ca.crt'),
			'-CAkey',
			join(dir, 'ca.key'),
			'-CAcreateserial',
			'-days',
			'1',
			'-extfile',
			join(dir, 'server-ext.cnf'),
			'-out',
			join(dir, 'server.crt')
		],
		{ stdio: 'ignore' }
	);

	execFileSync(
		'openssl',
		[
			'req',
			'-x509',
			'-newkey',
			'rsa:2048',
			'-nodes',
			'-days',
			'1',
			'-subj',
			'/CN=ez-mini-backup-key',
			'-keyout',
			join(dir, 'backup-private.key'),
			'-out',
			join(dir, 'backup-public.crt')
		],
		{ stdio: 'ignore' }
	);

	chmodSync(join(dir, 'server.key'), 0o644);
	chmodSync(join(dir, 'server.crt'), 0o644);
	chmodSync(join(dir, 'ca.crt'), 0o644);
}

function startDisposablePostgres(workDir) {
	const netName = `ez-mig-test-${process.pid}-${Date.now()}`;
	execFileSync('docker', ['network', 'create', '--internal', netName], { stdio: 'ignore' });

	const containerId = execFileSync(
		'docker',
		[
			'run',
			'-d',
			'--rm',
			'--network',
			netName,
			'--user',
			'100:101',
			'-v',
			`${workDir}:/work:ro`,
			'--entrypoint',
			'bash',
			POSTGRES_IMAGE,
			'-ec',
			[
				'while [ ! -f /work/certs-ready ]; do sleep 0.1; done',
				'initdb -D /tmp/pgdata -U postgres -A trust --no-instructions >/dev/null',
				'cp /work/server.crt /tmp/pgdata/server.crt',
				'cp /work/server.key /tmp/pgdata/server.key',
				'chmod 600 /tmp/pgdata/server.key',
				'cat <<EOF >> /tmp/pgdata/postgresql.conf',
				"listen_addresses = '*'",
				'ssl = on',
				"ssl_cert_file = 'server.crt'",
				"ssl_key_file = 'server.key'",
				'EOF',
				'cat <<EOF > /tmp/pgdata/pg_hba.conf',
				'local all all trust',
				'hostssl all all 0.0.0.0/0 scram-sha-256',
				'hostssl all all ::/0 scram-sha-256',
				'EOF',
				'pg_ctl -D /tmp/pgdata -o "-k /tmp" -l /tmp/pg.log start >/dev/null',
				`psql -h /tmp -U postgres -d postgres -c "ALTER USER postgres WITH PASSWORD '${DB_PASSWORD}'" >/dev/null`,
				'touch /tmp/pg-ready',
				'trap "pg_ctl -D /tmp/pgdata -m immediate stop >/dev/null" TERM INT',
				'while true; do sleep 1; done'
			].join('\n')
		],
		{ encoding: 'utf8' }
	).trim();

	const serverIp = execFileSync(
		'docker',
		['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', containerId],
		{ encoding: 'utf8' }
	).trim();

	generateTlsAndBackupCerts(workDir, serverIp);
	writeFileSync(join(workDir, 'certs-ready'), 'ok\n', 'utf8');

	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		const check = runCmd('docker', ['exec', containerId, 'test', '-f', '/tmp/pg-ready']);
		if (check.status === 0) {
			return {
				containerId,
				netName,
				serverIp,
				caCertPath: join(workDir, 'ca.crt'),
				backupPublicCert: readFileSync(join(workDir, 'backup-public.crt'), 'utf8'),
				backupPrivateKeyPath: join(workDir, 'backup-private.key'),
				dbUrl(dbName) {
					return `postgresql://postgres:${DB_PASSWORD}@${serverIp}:5432/${dbName}?sslmode=verify-full`;
				},
				stop() {
					runCmd('docker', ['rm', '-f', containerId]);
					runCmd('docker', ['network', 'rm', netName]);
				}
			};
		}
		spawnSync('sleep', ['0.2']);
	}

	const logs = runCmd('docker', ['exec', containerId, 'cat', '/tmp/pg.log']).stdout;
	runCmd('docker', ['rm', '-f', containerId]);
	runCmd('docker', ['network', 'rm', netName]);
	throw new Error(`Disposable Postgres did not start in time. Logs:\n${logs}`);
}

async function createDatabase(pgEnv, dbName) {
	const admin = await connectDatabase({
		env: { DATABASE_URL: pgEnv.dbUrl('postgres') },
		caCertPath: pgEnv.caCertPath
	});
	try {
		await admin.query(`CREATE DATABASE "${dbName}"`);
	} finally {
		await admin.end();
	}
}

const V010_FILES = [
	'20261014000000_journey_entries.sql',
	'20261117000000_blank_page_sync.sql',
	'20261203000000_blank_page_shares.sql',
	'20261204000000_blank_existing_share_recipients.sql',
	'20261208000000_blank_page_invitations.sql',
	'20261209000000_blank_page_crdt.sql'
];
const V010_VERSIONS = V010_FILES.map((file) => file.slice(0, 14));

async function seedProductionShapedBase(pgEnv, dbName) {
	const client = await connectDatabase({
		env: { DATABASE_URL: pgEnv.dbUrl(dbName) },
		caCertPath: pgEnv.caCertPath
	});
	try {
		await client.query(`
			DO $$ BEGIN
				IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
				IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
				IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
			END $$;
			CREATE SCHEMA IF NOT EXISTS auth;
			CREATE SCHEMA IF NOT EXISTS realtime;
			CREATE SCHEMA IF NOT EXISTS supabase_migrations;
			CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
				version text PRIMARY KEY,
				statements text[],
				name text
			);
			CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
				SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
			$$;
			CREATE TABLE IF NOT EXISTS auth.users (
				id uuid PRIMARY KEY,
				email varchar(255),
				email_confirmed_at timestamptz,
				raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
				created_at timestamptz DEFAULT now()
			);
			INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
				('00000000-0000-0000-0000-000000000001', 'owner@example.com', now()),
				('00000000-0000-0000-0000-000000000002', 'editor@example.com', now())
			ON CONFLICT (id) DO NOTHING;
			CREATE OR REPLACE FUNCTION realtime.send(
				payload jsonb,
				event text,
				topic text,
				private boolean DEFAULT true
			) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$;
			GRANT USAGE ON SCHEMA auth, realtime TO anon, authenticated, service_role;
		`);

		const bootstrapSql = readFileSync(join(ROOT, 'supabase/dev/bootstrap.sql'), 'utf8')
			.split('\n')
			.filter((line) => !line.trim().startsWith('\\set'))
			.join('\n');
		await client.query(bootstrapSql);

		for (const file of V010_FILES) {
			const version = file.slice(0, 14);
			const slug = file.slice(15, -4);
			const sql = readFileSync(join(ROOT, 'supabase/migrations', file), 'utf8');
			await client.query('BEGIN');
			await client.query(sql);
			await client.query(
				'INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ($1, $2, $3)',
				[version, slug, [sql]]
			);
			await client.query('COMMIT');
		}
	} finally {
		await client.end();
	}
}

test.describe('Disposable Postgres 17.6.1.156 migration runner, export, and restore', () => {
	let workDir;
	let pgEnv;

	test.before(() => {
		workDir = mkdtempSync(join(tmpdir(), 'ez-mig-runner-test-'));
		chmodSync(workDir, 0o755);
		pgEnv = startDisposablePostgres(workDir);
	});

	test.after(() => {
		if (pgEnv) pgEnv.stop();
		if (workDir) rmSync(workDir, { recursive: true, force: true });
	});

	test('verifies TLS (refuses untrusted CA and sslmode=disable without mutating DB)', async () => {
		const dbName = 'test_tls';
		await createDatabase(pgEnv, dbName);
		await seedProductionShapedBase(pgEnv, dbName);

		const { manifestPath } = writeSyntheticBackup(workDir, 'tls-check', V010_VERSIONS);
		const verifyClient = await connectDatabase({
			env: { DATABASE_URL: pgEnv.dbUrl(dbName) },
			caCertPath: pgEnv.caCertPath
		});
		try {
			const before = await snapshotDbState(verifyClient);

			const untrusted = runCmd(
				process.execPath,
				[
					'scripts/migrate.mjs',
					'apply',
					'--phase',
					'expand',
					'--since-tag',
					'v0.1.0',
					'--backup-manifest',
					manifestPath
				],
				{
					cwd: ROOT,
					env: {
						...process.env,
						DATABASE_URL: pgEnv.dbUrl(dbName),
						PGSSLROOTCERT: ''
					}
				}
			);
			assert.notEqual(untrusted.status, 0);
			assert.equal(untrusted.stderr.includes(DB_PASSWORD), false);

			const disabled = runCmd(
				process.execPath,
				[
					'scripts/migrate.mjs',
					'apply',
					'--phase',
					'expand',
					'--since-tag',
					'v0.1.0',
					'--backup-manifest',
					manifestPath
				],
				{
					cwd: ROOT,
					env: {
						...process.env,
						DATABASE_URL: `postgresql://postgres:${DB_PASSWORD}@${pgEnv.serverIp}:5432/${dbName}?sslmode=disable`
					}
				}
			);
			assert.notEqual(disabled.status, 0);
			assert.match(disabled.stderr, /verified TLS is required/);

			const after = await snapshotDbState(verifyClient);
			assert.deepEqual(after, before);
		} finally {
			await verifyClient.end();
		}
	});

	test('issue #73: applies expand then out-of-order contract migrations with exact ledger rows and no-op reruns', async (t) => {
		const dbName = 'test_apply_v020';
		await createDatabase(pgEnv, dbName);
		await seedProductionShapedBase(pgEnv, dbName);

		const env = {
			...process.env,
			DATABASE_URL: pgEnv.dbUrl(dbName),
			PGSSLROOTCERT: pgEnv.caCertPath,
			BACKUP_PUBLIC_CERT: pgEnv.backupPublicCert
		};

		// 1. Export before expand into separate export and manifest directories.
		const separateExportDir = join(workDir, 'separate-exports');
		const separateManifestDir = join(workDir, 'separate-manifests');
		mkdirSync(separateExportDir, { recursive: true });
		mkdirSync(separateManifestDir, { recursive: true });
		const expandExport = join(separateExportDir, 'before-expand.cms');
		const expandManifest = join(separateManifestDir, 'before-expand.manifest.json');
		const exp1 = runCmd(
			process.execPath,
			['scripts/db-export.mjs', '--out', expandExport, '--manifest', expandManifest],
			{ cwd: ROOT, env }
		);
		assert.equal(exp1.status, 0, exp1.stderr);

		const applyExpand = runCmd(
			process.execPath,
			[
				'scripts/migrate.mjs',
				'apply',
				'--phase',
				'expand',
				'--since-tag',
				'v0.1.0',
				'--backup-manifest',
				expandManifest
			],
			{ cwd: ROOT, env }
		);
		assert.equal(applyExpand.status, 0, applyExpand.stderr);
		t.diagnostic(`expand stdout: ${applyExpand.stdout.trim()}`);
		assert.match(applyExpand.stdout, /16 applied/);
		assert.match(applyExpand.stdout, /20261216000000_blank_page_client_ids\.sql/);
		assert.ok(applyExpand.stdout.includes(`${DATABASE_MIGRATION}.sql`));
		assert.equal(applyExpand.stdout.includes(DB_PASSWORD), false);
		assert.equal(applyExpand.stderr.includes(DB_PASSWORD), false);

		const contractExport = join(workDir, 'before-contract.cms');
		const contractManifest = join(workDir, 'before-contract.manifest.json');
		const exp2 = runCmd(
			process.execPath,
			['scripts/db-export.mjs', '--out', contractExport, '--manifest', contractManifest],
			{ cwd: ROOT, env }
		);
		assert.equal(exp2.status, 0, exp2.stderr);

		// 4. Rerun expand phase -> does nothing.
		const rerunExpand = runCmd(
			process.execPath,
			[
				'scripts/migrate.mjs',
				'apply',
				'--phase',
				'expand',
				'--since-tag',
				'v0.1.0',
				'--backup-manifest',
				contractManifest
			],
			{ cwd: ROOT, env }
		);
		assert.equal(rerunExpand.status, 0, rerunExpand.stderr);
		t.diagnostic(`expand rerun stdout: ${rerunExpand.stdout.trim()}`);
		assert.match(rerunExpand.stdout, /0 applied/);

		// 5. Apply out-of-order contract phase (20261214000001 and 20261215000000, both older than 20261216000000).
		const applyContract = runCmd(
			process.execPath,
			[
				'scripts/migrate.mjs',
				'apply',
				'--phase',
				'contract',
				'--since-tag',
				'v0.1.0',
				'--backup-manifest',
				contractManifest
			],
			{ cwd: ROOT, env }
		);
		assert.equal(applyContract.status, 0, applyContract.stderr);
		t.diagnostic(`contract stdout: ${applyContract.stdout.trim()}`);
		assert.match(applyContract.stdout, /2 applied/);
		assert.match(applyContract.stdout, /20261214000001_blank_retire_text_sync\.sql/);
		assert.match(applyContract.stdout, /20261215000000_blank_link_levels_and_keys\.sql/);

		// 6. Verify EVERY ledger row (version, name, exact statements SQL) in Postgres.
		const allMigrationFiles = [
			...V010_FILES,
			'20261210000000_blank_page_links.sql',
			'20261211000000_blank_page_doc_read_guard.sql',
			'20261214000000_blank_local_first.sql',
			'20261214000001_blank_retire_text_sync.sql',
			'20261215000000_blank_link_levels_and_keys.sql',
			'20261216000000_blank_page_client_ids.sql',
			'20261217000000_blank_default_usernames.sql',
			'20261218000000_blank_page_doc_row.sql',
			'20261220000000_blank_username_reservations.sql',
			'20261221000000_connect_records.sql',
			'20261222000000_journey_entry_place.sql',
			'20261223000000_journey_entry_place_id.sql',
			'20261224000000_distance_pages.sql',
			'20261225000000_blank_folders.sql',
			'20261226000000_blank_page_docs_batch.sql',
			'20261227000000_journey_entry_time_set.sql',
			'20261228000000_blank_page_access.sql',
			`${DATABASE_MIGRATION}.sql`
		].sort();

		const client = await connectDatabase({ env, caCertPath: pgEnv.caCertPath });
		try {
			const res = await client.query(
				'SELECT version, name, statements FROM supabase_migrations.schema_migrations ORDER BY version ASC'
			);
			for (const row of res.rows) {
				t.diagnostic(`ledger row ${row.version} ${row.name} statements=${row.statements.length}`);
			}
			assert.equal(res.rows.length, allMigrationFiles.length);
			for (let idx = 0; idx < allMigrationFiles.length; idx += 1) {
				const file = allMigrationFiles[idx];
				const parsed = parseMigrationFilename(file);
				const expectedSql = readFileSync(join(ROOT, 'supabase/migrations', file), 'utf8');
				assert.equal(res.rows[idx].version, parsed.version);
				assert.equal(res.rows[idx].name, parsed.slug);
				assert.deepEqual(res.rows[idx].statements, [expectedSql]);
			}
		} finally {
			await client.end();
		}

		// The newest version alone cannot detect that the ledger gained older contract migrations.
		const staleSetRes = runCmd(
			process.execPath,
			[
				'scripts/migrate.mjs',
				'apply',
				'--phase',
				'contract',
				'--since-tag',
				'v0.1.0',
				'--backup-manifest',
				contractManifest
			],
			{ cwd: ROOT, env }
		);
		assert.notEqual(staleSetRes.status, 0);
		assert.match(staleSetRes.stderr, /ledgerVersions does not match live ledger/);

		const postContractExport = join(workDir, 'after-contract.cms');
		const postContractManifest = join(workDir, 'after-contract.manifest.json');
		const exp3 = runCmd(
			process.execPath,
			['scripts/db-export.mjs', '--out', postContractExport, '--manifest', postContractManifest],
			{ cwd: ROOT, env }
		);
		assert.equal(exp3.status, 0, exp3.stderr);

		const rerunContract = runCmd(
			process.execPath,
			[
				'scripts/migrate.mjs',
				'apply',
				'--phase',
				'contract',
				'--since-tag',
				'v0.1.0',
				'--backup-manifest',
				postContractManifest
			],
			{ cwd: ROOT, env }
		);
		assert.equal(rerunContract.status, 0, rerunContract.stderr);
		t.diagnostic(`contract rerun stdout: ${rerunContract.stdout.trim()}`);
		assert.match(rerunContract.stdout, /0 applied/);
	});

	test('rolls back a failing migration completely without leaking row text and stops before later files', async () => {
		const dbName = 'test_fail_rollback';
		await createDatabase(pgEnv, dbName);
		await seedProductionShapedBase(pgEnv, dbName);

		const customDir = join(workDir, 'failing-migrations');
		execFileSync('cp', ['-r', join(ROOT, 'supabase/migrations'), customDir]);
		writeFileSync(
			join(customDir, '20990101000000_fail_midway.sql'),
			`-- ez-phase: expand\nCREATE TABLE blank.should_rollback (id int);\nDO $$ BEGIN RAISE EXCEPTION 'secret row %', '${ROW_SENTINEL}'; END $$;\n`,
			'utf8'
		);
		writeFileSync(
			join(customDir, '20990102000000_never_runs.sql'),
			'-- ez-phase: expand\nCREATE TABLE blank.should_not_exist (id int);\n',
			'utf8'
		);

		const env = {
			...process.env,
			DATABASE_URL: pgEnv.dbUrl(dbName),
			PGSSLROOTCERT: pgEnv.caCertPath
		};
		const { manifestPath } = writeSyntheticBackup(workDir, 'fail-check', V010_VERSIONS);

		const res = runCmd(
			process.execPath,
			[
				'scripts/migrate.mjs',
				'apply',
				'--phase',
				'expand',
				'--since-tag',
				'v0.1.0',
				'--migrations-dir',
				customDir,
				'--backup-manifest',
				manifestPath
			],
			{ cwd: ROOT, env }
		);
		assert.notEqual(res.status, 0);
		assert.match(res.stderr, /20990101000000_fail_midway\.sql failed and was rolled back/);
		assert.match(res.stderr, /SQLSTATE P0001/);
		assert.equal(res.stderr.includes(ROW_SENTINEL), false);
		assert.equal(res.stdout.includes(ROW_SENTINEL), false);

		const client = await connectDatabase({ env, caCertPath: pgEnv.caCertPath });
		try {
			const tables = await client.query(
				"SELECT to_regclass('blank.should_rollback') AS t1, to_regclass('blank.should_not_exist') AS t2"
			);
			assert.equal(tables.rows[0].t1, null);
			assert.equal(tables.rows[0].t2, null);

			const ledger = await client.query(
				"SELECT version FROM supabase_migrations.schema_migrations WHERE version IN ('20990101000000', '20990102000000')"
			);
			assert.deepEqual(ledger.rows, []);
		} finally {
			await client.end();
		}
	});

	test('refuses stale, mismatched, missing/tampered backup, ledger drift, and lock contention without mutating DB', async () => {
		const dbName = 'test_preflight_refusals';
		await createDatabase(pgEnv, dbName);
		await seedProductionShapedBase(pgEnv, dbName);

		const env = {
			...process.env,
			DATABASE_URL: pgEnv.dbUrl(dbName),
			PGSSLROOTCERT: pgEnv.caCertPath
		};

		const verifyClient = await connectDatabase({ env, caCertPath: pgEnv.caCertPath });
		try {
			const initial = await snapshotDbState(verifyClient);

			// 1. Stale backup manifest (65 minutes old).
			const stale = writeSyntheticBackup(workDir, 'stale', V010_VERSIONS, {
				createdAt: new Date(Date.now() - 65 * 60 * 1000).toISOString()
			});
			const staleRes = runCmd(
				process.execPath,
				[
					'scripts/migrate.mjs',
					'apply',
					'--phase',
					'expand',
					'--since-tag',
					'v0.1.0',
					'--backup-manifest',
					stale.manifestPath
				],
				{ cwd: ROOT, env }
			);
			assert.notEqual(staleRes.status, 0);
			assert.match(staleRes.stderr, /stale/);
			assert.deepEqual(await snapshotDbState(verifyClient), initial);

			// 2. Mismatched-ledger backup manifest.
			const wrong = writeSyntheticBackup(workDir, 'wrong-ledger', V010_VERSIONS.slice(0, -1));
			const wrongRes = runCmd(
				process.execPath,
				[
					'scripts/migrate.mjs',
					'apply',
					'--phase',
					'expand',
					'--since-tag',
					'v0.1.0',
					'--backup-manifest',
					wrong.manifestPath
				],
				{ cwd: ROOT, env }
			);
			assert.notEqual(wrongRes.status, 0);
			assert.match(wrongRes.stderr, /does not match live ledger newest version/);
			assert.deepEqual(await snapshotDbState(verifyClient), initial);

			// 3. Missing encrypted backup export file.
			const missing = writeSyntheticBackup(workDir, 'missing-export', V010_VERSIONS, {
				omitFile: true
			});
			const missingRes = runCmd(
				process.execPath,
				[
					'scripts/migrate.mjs',
					'apply',
					'--phase',
					'expand',
					'--since-tag',
					'v0.1.0',
					'--backup-manifest',
					missing.manifestPath
				],
				{ cwd: ROOT, env }
			);
			assert.notEqual(missingRes.status, 0);
			assert.match(missingRes.stderr, /missing or unreadable/);
			assert.deepEqual(await snapshotDbState(verifyClient), initial);

			// 4. Tampered encrypted backup export file (SHA-256 / size mismatch).
			const tampered = writeSyntheticBackup(workDir, 'tampered-export', V010_VERSIONS, {
				tamperFile: true
			});
			const tamperedRes = runCmd(
				process.execPath,
				[
					'scripts/migrate.mjs',
					'apply',
					'--phase',
					'expand',
					'--since-tag',
					'v0.1.0',
					'--backup-manifest',
					tampered.manifestPath
				],
				{ cwd: ROOT, env }
			);
			assert.notEqual(tamperedRes.status, 0);
			assert.match(tamperedRes.stderr, /mismatch/);
			assert.deepEqual(await snapshotDbState(verifyClient), initial);

			// 5. Advisory lock contention respects lock_timeout and emits safe SQLSTATE 55P03.
			const fresh = writeSyntheticBackup(workDir, 'fresh-lock', V010_VERSIONS);
			const holder = await connectDatabase({ env, caCertPath: pgEnv.caCertPath });
			try {
				await holder.query('SELECT pg_advisory_lock($1, $2)', MIGRATION_ADVISORY_LOCK_KEY);
				const lockedRes = runCmd(
					process.execPath,
					[
						'scripts/migrate.mjs',
						'apply',
						'--phase',
						'expand',
						'--since-tag',
						'v0.1.0',
						'--lock-timeout-ms',
						'250',
						'--backup-manifest',
						fresh.manifestPath
					],
					{ cwd: ROOT, env }
				);
				assert.notEqual(lockedRes.status, 0);
				assert.match(lockedRes.stderr, /SQLSTATE 55P03/);
				assert.deepEqual(await snapshotDbState(verifyClient), initial);
			} finally {
				await holder.query('SELECT pg_advisory_unlock($1, $2)', MIGRATION_ADVISORY_LOCK_KEY);
				await holder.end();
			}

			// 6. Ledger drift (unknown version in live ledger).
			await verifyClient.query(
				"INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ('20261299000000', 'unknown_drift', ARRAY['select 1'])"
			);
			const afterDriftSeed = await snapshotDbState(verifyClient);
			const drift = writeSyntheticBackup(workDir, 'drift', [...V010_VERSIONS, '20261299000000']);
			const driftRes = runCmd(
				process.execPath,
				[
					'scripts/migrate.mjs',
					'apply',
					'--phase',
					'expand',
					'--since-tag',
					'v0.1.0',
					'--backup-manifest',
					drift.manifestPath
				],
				{ cwd: ROOT, env }
			);
			assert.notEqual(driftRes.status, 0);
			assert.match(driftRes.stderr, /20261299000000.*no matching file/);
			assert.deepEqual(await snapshotDbState(verifyClient), afterDriftSeed);
		} finally {
			await verifyClient.end();
		}
	});

	test('exports blank schema with CMS encryption, enforces size cap, restores all tables/functions/ledger, and refuses non-empty target', async () => {
		const srcDb = 'test_export_src';
		const dstDb = 'test_restore_dst';
		await createDatabase(pgEnv, srcDb);
		await createDatabase(pgEnv, dstDb);
		await seedProductionShapedBase(pgEnv, srcDb);

		const srcEnv = {
			...process.env,
			DATABASE_URL: pgEnv.dbUrl(srcDb),
			PGSSLROOTCERT: pgEnv.caCertPath,
			BACKUP_PUBLIC_CERT: pgEnv.backupPublicCert
		};

		// Populate multiple blank tables with representative rows and microsecond timestamps.
		const srcClient = await connectDatabase({ env: srcEnv, caCertPath: pgEnv.caCertPath });
		try {
			await srcClient.query(
				`INSERT INTO blank.pages (id, user_id, title, content, created_at, updated_at)
				 VALUES (
					'00000000-0000-0000-0000-0000000000aa',
					'00000000-0000-0000-0000-000000000001',
					'Export Title',
					$1,
					'2026-12-18T12:34:56.789123Z',
					'2026-12-18T12:34:56.789123Z'
				 )`,
				[ROW_SENTINEL]
			);
			await srcClient.query(
				`INSERT INTO blank.user_settings (user_id, active_page_id)
				 VALUES ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000aa')`
			);
			await srcClient.query(
				`INSERT INTO blank.page_shares (page_id, email, role, created_by)
				 VALUES (
					'00000000-0000-0000-0000-0000000000aa',
					'editor@example.com',
					'edit',
					'00000000-0000-0000-0000-000000000001'
				 )`
			);
			await srcClient.query(
				`INSERT INTO blank.page_change_clock (user_id, value)
				 VALUES ('00000000-0000-0000-0000-000000000001', 42)`
			);
		} finally {
			await srcClient.end();
		}

		// 1. Oversized snapshot is refused on export before encrypting.
		await assert.rejects(
			() =>
				exportDatabase({
					outPath: join(workDir, 'oversized.cms'),
					manifestPath: join(workDir, 'oversized.manifest.json'),
					caCertPath: pgEnv.caCertPath,
					env: srcEnv,
					maxPlaintextBytes: 64
				}),
			/exceeds the 64-byte restore limit/
		);

		// 2. Export + encrypt with openssl cms.
		const exportPath = join(workDir, 'roundtrip.cms');
		const manifestPath = join(workDir, 'roundtrip.manifest.json');
		const exp = runCmd(
			process.execPath,
			['scripts/db-export.mjs', '--out', exportPath, '--manifest', manifestPath],
			{ cwd: ROOT, env: srcEnv }
		);
		assert.equal(exp.status, 0, exp.stderr);
		assert.match(exp.stdout, /roundtrip\.cms/);
		assert.match(exp.stdout, /tables/);
		assert.equal(exp.stdout.includes(ROW_SENTINEL), false);
		assert.equal(exp.stderr.includes(ROW_SENTINEL), false);
		assert.equal(exp.stdout.includes(DB_PASSWORD), false);
		assert.equal(exp.stderr.includes(DB_PASSWORD), false);

		// Encrypted file must not contain plaintext row sentinel.
		const rawEncrypted = readFileSync(exportPath);
		assert.equal(rawEncrypted.includes(Buffer.from(ROW_SENTINEL, 'utf8')), false);

		// Restore also enforces the same plaintext size cap.
		await assert.rejects(
			() =>
				decryptCmsFile(exportPath, {
					keyFile: pgEnv.backupPrivateKeyPath,
					maxPlaintextBytes: 64
				}),
			/exceeds the 64-byte restore limit/
		);

		// Malformed decrypted JSON must never leak decrypted row text in SyntaxError output.
		const malformedPath = join(workDir, 'malformed.cms');
		await encryptCmsToFile(
			Buffer.from(`{"broken": "${ROW_SENTINEL}"`, 'utf8'),
			pgEnv.backupPublicCert,
			malformedPath
		);
		await assert.rejects(
			() => decryptCmsFile(malformedPath, { keyFile: pgEnv.backupPrivateKeyPath }),
			(error) =>
				error instanceof Error &&
				error.message === 'Decrypted payload is not valid JSON.' &&
				!error.message.includes(ROW_SENTINEL)
		);

		const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
		assert.equal(manifest.newestLedgerVersion, '20261209000000');
		assert.deepEqual(manifest.ledgerVersions, V010_VERSIONS);
		assert.equal(manifest.tableCounts.pages, 1);
		assert.equal(manifest.tableCounts.user_settings, 1);
		assert.equal(manifest.tableCounts.page_shares, 1);
		assert.equal(manifest.tableCounts.page_change_clock, 1);

		// 3. Restore into empty disposable database.
		const dstEnv = {
			...process.env,
			DATABASE_URL: pgEnv.dbUrl(dstDb),
			PGSSLROOTCERT: pgEnv.caCertPath
		};
		const restore = runCmd(
			process.execPath,
			['scripts/db-restore.mjs', '--input', exportPath, '--key-file', pgEnv.backupPrivateKeyPath],
			{ cwd: ROOT, env: dstEnv }
		);
		assert.equal(restore.status, 0, restore.stderr);
		assert.match(restore.stdout, /restored roundtrip\.cms/);
		assert.equal(restore.stdout.includes(ROW_SENTINEL), false);
		assert.equal(restore.stdout.includes(DB_PASSWORD), false);

		// 4. Compare ALL blank tables, ALL rows, ALL functions, and ALL ledger rows between source and restored DB.
		const c1 = await connectDatabase({ env: srcEnv, caCertPath: pgEnv.caCertPath });
		const c2 = await connectDatabase({ env: dstEnv, caCertPath: pgEnv.caCertPath });
		try {
			const srcState = await snapshotDbState(c1);
			const dstState = await snapshotDbState(c2);

			assert.ok(srcState.tableNames.length >= 4);
			assert.deepEqual(dstState.tableNames, srcState.tableNames);
			assert.deepEqual(dstState.tables, srcState.tables);
			assert.ok(srcState.functions.length > 0);
			assert.deepEqual(dstState.functions, srcState.functions);
			assert.deepEqual(dstState.ledger, srcState.ledger);

			// Also verify microsecond timestamp precision explicitly on blank.pages.
			const tsRes = await c2.query(
				'SELECT content, to_char(created_at AT TIME ZONE \'UTC\', \'YYYY-MM-DD"T"HH24:MI:SS.US"Z"\') AS ts FROM blank.pages'
			);
			assert.equal(tsRes.rows[0].content, ROW_SENTINEL);
			assert.equal(tsRes.rows[0].ts, '2026-12-18T12:34:56.789123Z');

			// 5. Restoring again into the now non-empty database must be refused and leave DB unchanged.
			const secondRestore = runCmd(
				process.execPath,
				['scripts/db-restore.mjs', '--input', exportPath, '--key-file', pgEnv.backupPrivateKeyPath],
				{ cwd: ROOT, env: dstEnv }
			);
			assert.notEqual(secondRestore.status, 0);
			assert.match(secondRestore.stderr, /not empty/);
			assert.deepEqual(await snapshotDbState(c2), dstState);
		} finally {
			await c1.end();
			await c2.end();
		}
	});
});
