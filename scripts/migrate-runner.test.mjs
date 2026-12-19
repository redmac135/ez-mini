import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	buildPgClientConfig,
	connectDatabase,
	rejectDatabaseUrlArgs,
	sanitizeErrorMessage
} from './db-connect.mjs';
import { MIGRATION_ADVISORY_LOCK_KEY, ROOT, validateBackupManifest } from './migrate.mjs';

const POSTGRES_IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.156';
const DB_PASSWORD = 'ez-disposable-test-secret-pw';
const ROW_SENTINEL = 'PRIVATE_SENTINEL_ROW_TEXT_9941';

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

test('sanitizeErrorMessage redacts DATABASE_URL and password', () => {
	const url = 'postgresql://postgres:superSecretPass99@db.example.com:5432/postgres';
	const cleaned = sanitizeErrorMessage(
		new Error(`connect failed for ${url} with password superSecretPass99`),
		url
	);
	assert.equal(cleaned.includes('superSecretPass99'), false);
	assert.equal(cleaned.includes('db.example.com'), false);
	assert.match(cleaned, /\[REDACTED/);
});

test('validateBackupManifest enforces freshness under 60 minutes and exact newest ledger version', () => {
	const nowMs = Date.parse('2026-12-19T12:00:00.000Z');
	const fresh = {
		createdAt: '2026-12-19T11:30:00.000Z',
		newestLedgerVersion: '20261216000000'
	};
	assert.equal(
		validateBackupManifest(fresh, ['20261209000000', '20261216000000'], { nowMs }).ok,
		true
	);

	const stale = {
		createdAt: '2026-12-19T11:00:00.000Z',
		newestLedgerVersion: '20261216000000'
	};
	assert.match(validateBackupManifest(stale, ['20261216000000'], { nowMs }).error, /stale/);

	const wrongLedger = {
		createdAt: '2026-12-19T11:55:00.000Z',
		newestLedgerVersion: '20261209000000'
	};
	assert.match(
		validateBackupManifest(wrongLedger, ['20261209000000', '20261216000000'], { nowMs }).error,
		/does not match live ledger newest version/
	);

	const emptyLedger = {
		createdAt: '2026-12-19T11:59:00.000Z',
		newestLedgerVersion: null
	};
	assert.equal(validateBackupManifest(emptyLedger, [], { nowMs }).ok, true);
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

function generateTlsAndBackupCerts(dir, serverIp) {
	// Ephemeral CA for Postgres TLS verification.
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

	// Server CSR + cert signed by the ephemeral CA with IP SAN matching the container IP.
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

	// Separate X.509 key pair for openssl cms backup encryption/decryption.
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

	// Make server cert readable by container UID 100 (postgres) when copied inside.
	chmodSync(join(dir, 'server.key'), 0o644);
	chmodSync(join(dir, 'server.crt'), 0o644);
	chmodSync(join(dir, 'ca.crt'), 0o644);
}

function startDisposablePostgres(workDir) {
	const netName = `ez-mig-test-${process.pid}-${Date.now()}`;
	execFileSync('docker', ['network', 'create', '--internal', netName], { stdio: 'ignore' });

	// Start a container on the isolated --internal network, inspect its IP, then generate certs for that IP.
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

	// Wait until Postgres is accepting SSL connections.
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

async function seedProductionShapedBase(pgEnv, dbName, { upToVersion = '20261209000000' } = {}) {
	const client = await connectDatabase({
		env: { DATABASE_URL: pgEnv.dbUrl(dbName) },
		caCertPath: pgEnv.caCertPath
	});
	try {
		// Minimal roles, auth schema, realtime stub, blank base tables, and Supabase ledger table.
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
				email_confirmed_at timestamptz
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

		const v010Files = [
			'20261014000000_journey_entries.sql',
			'20261117000000_blank_page_sync.sql',
			'20261203000000_blank_page_shares.sql',
			'20261204000000_blank_existing_share_recipients.sql',
			'20261208000000_blank_page_invitations.sql',
			'20261209000000_blank_page_crdt.sql'
		];
		for (const file of v010Files) {
			const version = file.slice(0, 14);
			if (version > upToVersion) break;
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

	test('verifies TLS (refuses untrusted CA and sslmode=disable)', async () => {
		const dbName = 'test_tls';
		await createDatabase(pgEnv, dbName);
		await seedProductionShapedBase(pgEnv, dbName);

		const manifestPath = join(workDir, 'tls-manifest.json');
		writeFileSync(
			manifestPath,
			JSON.stringify({
				schemaVersion: 1,
				createdAt: new Date().toISOString(),
				newestLedgerVersion: '20261209000000'
			}),
			'utf8'
		);

		// Without trusting the ephemeral CA, rejectUnauthorized: true must fail the TLS handshake.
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

		// Explicit sslmode=disable must be refused before connecting.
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
	});

	test('applies expand then out-of-order contract migrations with exact ledger rows and no-op reruns', async () => {
		const dbName = 'test_apply_v020';
		await createDatabase(pgEnv, dbName);
		await seedProductionShapedBase(pgEnv, dbName);

		const env = {
			...process.env,
			DATABASE_URL: pgEnv.dbUrl(dbName),
			PGSSLROOTCERT: pgEnv.caCertPath,
			BACKUP_PUBLIC_CERT: pgEnv.backupPublicCert
		};

		// 1. Export before expand.
		const expandExport = join(workDir, 'before-expand.cms');
		const expandManifest = join(workDir, 'before-expand.manifest.json');
		const exp1 = runCmd(
			process.execPath,
			['scripts/db-export.mjs', '--out', expandExport, '--manifest', expandManifest],
			{ cwd: ROOT, env }
		);
		assert.equal(exp1.status, 0, exp1.stderr);

		// 2. Apply expand phase (4 files: 12-10, 12-11, 12-14a, 12-16).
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
		assert.match(applyExpand.stdout, /4 applied/);
		assert.match(applyExpand.stdout, /20261216000000_blank_page_client_ids\.sql/);
		assert.equal(applyExpand.stdout.includes(DB_PASSWORD), false);
		assert.equal(applyExpand.stderr.includes(DB_PASSWORD), false);

		// 3. Export before contract (newest ledger is now 20261216000000).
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
		assert.match(applyContract.stdout, /2 applied/);
		assert.match(applyContract.stdout, /20261214000001_blank_retire_text_sync\.sql/);
		assert.match(applyContract.stdout, /20261215000000_blank_link_levels_and_keys\.sql/);

		// 6. Verify exact ledger rows (version, name, statements) in Postgres.
		const client = await connectDatabase({ env, caCertPath: pgEnv.caCertPath });
		try {
			const res = await client.query(
				'SELECT version, name, array_length(statements, 1) AS stmt_count FROM supabase_migrations.schema_migrations ORDER BY version ASC'
			);
			assert.equal(res.rows.length, 12);
			const contractRow = res.rows.find((row) => row.version === '20261215000000');
			assert.equal(contractRow.name, 'blank_link_levels_and_keys');
			assert.equal(contractRow.stmt_count, 1);
		} finally {
			await client.end();
		}

		// 7. Rerun contract phase -> does nothing.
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
				contractManifest
			],
			{ cwd: ROOT, env }
		);
		assert.equal(rerunContract.status, 0, rerunContract.stderr);
		assert.match(rerunContract.stdout, /0 applied/);
	});

	test('rolls back a failing migration completely (no object, no ledger row) and stops before later files', async () => {
		const dbName = 'test_fail_rollback';
		await createDatabase(pgEnv, dbName);
		await seedProductionShapedBase(pgEnv, dbName);

		const customDir = join(workDir, 'failing-migrations');
		execFileSync('cp', ['-r', join(ROOT, 'supabase/migrations'), customDir]);
		writeFileSync(
			join(customDir, '20261220000000_fail_midway.sql'),
			"-- ez-phase: expand\nCREATE TABLE blank.should_rollback (id int);\nDO $$ BEGIN RAISE EXCEPTION 'boom'; END $$;\n",
			'utf8'
		);
		writeFileSync(
			join(customDir, '20261221000000_never_runs.sql'),
			'-- ez-phase: expand\nCREATE TABLE blank.should_not_exist (id int);\n',
			'utf8'
		);

		const env = {
			...process.env,
			DATABASE_URL: pgEnv.dbUrl(dbName),
			PGSSLROOTCERT: pgEnv.caCertPath
		};
		const manifestPath = join(workDir, 'fail-manifest.json');
		writeFileSync(
			manifestPath,
			JSON.stringify({
				schemaVersion: 1,
				createdAt: new Date().toISOString(),
				newestLedgerVersion: '20261209000000'
			}),
			'utf8'
		);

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
		assert.match(res.stderr, /20261220000000_fail_midway\.sql failed and was rolled back/);

		const client = await connectDatabase({ env, caCertPath: pgEnv.caCertPath });
		try {
			const tables = await client.query(
				"SELECT to_regclass('blank.should_rollback') AS t1, to_regclass('blank.should_not_exist') AS t2"
			);
			assert.equal(tables.rows[0].t1, null);
			assert.equal(tables.rows[0].t2, null);

			const ledger = await client.query(
				"SELECT version FROM supabase_migrations.schema_migrations WHERE version IN ('20261220000000', '20261221000000')"
			);
			assert.deepEqual(ledger.rows, []);
		} finally {
			await client.end();
		}
	});

	test('refuses stale backup, mismatched-ledger backup, ledger drift, and lock contention', async () => {
		const dbName = 'test_preflight_refusals';
		await createDatabase(pgEnv, dbName);
		await seedProductionShapedBase(pgEnv, dbName);

		const env = {
			...process.env,
			DATABASE_URL: pgEnv.dbUrl(dbName),
			PGSSLROOTCERT: pgEnv.caCertPath
		};

		// 1. Stale backup manifest (65 minutes old).
		const staleManifest = join(workDir, 'stale-manifest.json');
		writeFileSync(
			staleManifest,
			JSON.stringify({
				schemaVersion: 1,
				createdAt: new Date(Date.now() - 65 * 60 * 1000).toISOString(),
				newestLedgerVersion: '20261209000000'
			}),
			'utf8'
		);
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
				staleManifest
			],
			{ cwd: ROOT, env }
		);
		assert.notEqual(staleRes.status, 0);
		assert.match(staleRes.stderr, /stale/);

		// 2. Mismatched-ledger backup manifest.
		const wrongManifest = join(workDir, 'wrong-ledger-manifest.json');
		writeFileSync(
			wrongManifest,
			JSON.stringify({
				schemaVersion: 1,
				createdAt: new Date().toISOString(),
				newestLedgerVersion: '20261208000000'
			}),
			'utf8'
		);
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
				wrongManifest
			],
			{ cwd: ROOT, env }
		);
		assert.notEqual(wrongRes.status, 0);
		assert.match(wrongRes.stderr, /does not match live ledger newest version/);

		// 3. Advisory lock contention respects lock_timeout.
		const freshManifest = join(workDir, 'fresh-manifest.json');
		writeFileSync(
			freshManifest,
			JSON.stringify({
				schemaVersion: 1,
				createdAt: new Date().toISOString(),
				newestLedgerVersion: '20261209000000'
			}),
			'utf8'
		);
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
					freshManifest
				],
				{ cwd: ROOT, env }
			);
			assert.notEqual(lockedRes.status, 0);
			assert.match(lockedRes.stderr, /lock timeout/i);
		} finally {
			await holder.query('SELECT pg_advisory_unlock($1, $2)', MIGRATION_ADVISORY_LOCK_KEY);
			await holder.end();
		}

		// 4. Ledger drift (unknown version in live ledger).
		const driftClient = await connectDatabase({ env, caCertPath: pgEnv.caCertPath });
		try {
			await driftClient.query(
				"INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ('20261299000000', 'unknown_drift', ARRAY['select 1'])"
			);
		} finally {
			await driftClient.end();
		}
		const driftManifest = join(workDir, 'drift-manifest.json');
		writeFileSync(
			driftManifest,
			JSON.stringify({
				schemaVersion: 1,
				createdAt: new Date().toISOString(),
				newestLedgerVersion: '20261299000000'
			}),
			'utf8'
		);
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
				driftManifest
			],
			{ cwd: ROOT, env }
		);
		assert.notEqual(driftRes.status, 0);
		assert.match(driftRes.stderr, /20261299000000.*no matching file/);
	});

	test('exports blank schema with CMS encryption, prints counts only, restores into empty DB, and refuses non-empty target', async () => {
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

		// Populate representative rows with a private sentinel and microsecond timestamp.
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
		} finally {
			await srcClient.end();
		}

		// 1. Export + encrypt with openssl cms.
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

		const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
		assert.equal(manifest.newestLedgerVersion, '20261209000000');
		assert.equal(manifest.tableCounts.pages, 1);
		assert.equal(manifest.tableCounts.user_settings, 1);

		// 2. Restore into empty disposable database.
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

		// 3. Compare source and restored rows, functions, and ledger.
		const c1 = await connectDatabase({ env: srcEnv, caCertPath: pgEnv.caCertPath });
		const c2 = await connectDatabase({ env: dstEnv, caCertPath: pgEnv.caCertPath });
		try {
			const [p1, p2] = await Promise.all([
				c1.query(
					'SELECT id, user_id, title, content, to_char(created_at AT TIME ZONE \'UTC\', \'YYYY-MM-DD"T"HH24:MI:SS.US"Z"\') AS ts FROM blank.pages ORDER BY id'
				),
				c2.query(
					'SELECT id, user_id, title, content, to_char(created_at AT TIME ZONE \'UTC\', \'YYYY-MM-DD"T"HH24:MI:SS.US"Z"\') AS ts FROM blank.pages ORDER BY id'
				)
			]);
			assert.deepEqual(p2.rows, p1.rows);
			assert.equal(p2.rows[0].content, ROW_SENTINEL);
			assert.equal(p2.rows[0].ts, '2026-12-18T12:34:56.789123Z');

			const [f1, f2] = await Promise.all([
				c1.query(
					"SELECT proname, pg_get_functiondef(p.oid) AS def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'blank' ORDER BY 1, 2"
				),
				c2.query(
					"SELECT proname, pg_get_functiondef(p.oid) AS def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'blank' ORDER BY 1, 2"
				)
			]);
			assert.equal(f2.rows.length, f1.rows.length);
			assert.ok(f2.rows.length > 0);
			assert.deepEqual(f2.rows, f1.rows);

			const [l1, l2] = await Promise.all([
				c1.query(
					'SELECT version, name, statements FROM supabase_migrations.schema_migrations ORDER BY version'
				),
				c2.query(
					'SELECT version, name, statements FROM supabase_migrations.schema_migrations ORDER BY version'
				)
			]);
			assert.deepEqual(l2.rows, l1.rows);
		} finally {
			await c1.end();
			await c2.end();
		}

		// 4. Restoring again into the now non-empty database must be refused.
		const secondRestore = runCmd(
			process.execPath,
			['scripts/db-restore.mjs', '--input', exportPath, '--key-file', pgEnv.backupPrivateKeyPath],
			{ cwd: ROOT, env: dstEnv }
		);
		assert.notEqual(secondRestore.status, 0);
		assert.match(secondRestore.stderr, /not empty/);
	});
});
