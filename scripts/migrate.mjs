#!/usr/bin/env node
// Pure planner, phase rules, and transactional runner for supabase/migrations/. See docs/versioning.md.
//
//   node scripts/migrate.mjs plan [--since-tag <tag|none>] [--ledger <v1,v2,...>] [--json]
//   node scripts/migrate.mjs apply --phase expand|contract --backup-manifest <path> [--since-tag <tag|none>]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareReleaseVersions, isReleaseVersion } from '../packages/version/src/index.ts';
import {
	connectDatabase,
	formatSafeDbError,
	rejectDatabaseUrlArgs,
	sanitizeErrorMessage
} from './db-connect.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const MIGRATIONS_DIR = join(ROOT, 'supabase/migrations');

export const MIGRATION_FILE = /^(\d{14})_([a-z0-9_]+)\.sql$/;

// Migrations up through v0.2.0 are grandfathered because v0.2.0 is already released and its
// migration files cannot be edited. Every migration after this timestamp must declare its phase.
export const PHASE_REQUIRED_AFTER = '20261216000000';

export const VALID_PHASES = new Set(['expand', 'contract']);

// Grandfathered contract migrations from v0.2.0; every other grandfathered migration is expand.
export const GRANDFATHERED_PHASES = new Map([
	['20261214000001', 'contract'],
	['20261215000000', 'contract']
]);

export function parseMigrationFilename(file) {
	const match = MIGRATION_FILE.exec(file);
	if (!match) return null;
	return {
		version: match[1],
		slug: match[2],
		name: file.slice(0, -'.sql'.length),
		file
	};
}

/**
 * Reads the `-- ez-phase: expand|contract` header from the first line of a migration file.
 * Migrations up through `PHASE_REQUIRED_AFTER` are grandfathered when they omit the header.
 */
export function parseMigrationPhase(version, sql) {
	const firstLine = (sql ?? '').split(/\r?\n/, 1)[0];
	if (firstLine === '-- ez-phase: expand') {
		return { phase: 'expand', explicit: true, error: null };
	}
	if (firstLine === '-- ez-phase: contract') {
		return { phase: 'contract', explicit: true, error: null };
	}
	if (/^--\s*ez-phase\b/.test(firstLine)) {
		return {
			phase: null,
			explicit: true,
			error: `has unknown or malformed phase header "${firstLine}"; expected "-- ez-phase: expand" or "-- ez-phase: contract".`
		};
	}
	if (version > PHASE_REQUIRED_AFTER) {
		return {
			phase: null,
			explicit: false,
			error: `must start with "-- ez-phase: expand" or "-- ez-phase: contract" (required for migrations after ${PHASE_REQUIRED_AFTER}).`
		};
	}
	return {
		phase: GRANDFATHERED_PHASES.get(version) ?? 'expand',
		explicit: false,
		error: null
	};
}

/**
 * Parses and validates a list of `{ file, sql }` migration entries.
 */
export function parseMigrations(entries) {
	const errors = [];
	const migrations = [];
	const seen = new Set();
	const sorted = [...entries]
		.filter((entry) => entry.file.endsWith('.sql'))
		.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));

	for (const { file, sql } of sorted) {
		const parsed = parseMigrationFilename(file);
		if (!parsed) {
			errors.push(`supabase/migrations/${file} must be named <14-digit timestamp>_<name>.sql.`);
			continue;
		}
		if (seen.has(parsed.version)) {
			errors.push(`Two migrations share the timestamp ${parsed.version}.`);
			continue;
		}
		seen.add(parsed.version);

		const phaseInfo = parseMigrationPhase(parsed.version, sql);
		if (phaseInfo.error) {
			errors.push(`supabase/migrations/${file} ${phaseInfo.error}`);
			continue;
		}

		migrations.push({
			...parsed,
			phase: phaseInfo.phase,
			explicitPhase: phaseInfo.explicit
		});
	}

	return { migrations, errors };
}

/**
 * Pure planner over migration files, the last release tag's versions, and an optional ledger set.
 *
 * - Without `ledgerVersions`: returns migrations added since the last release tag, split into
 *   `expand` and `contract` in ascending timestamp order.
 * - With `ledgerVersions`: treats the ledger as a set, refuses any ledger version with no file,
 *   refuses any unapplied file older than the newest applied version that this release did not add,
 *   and returns the remaining unapplied migrations split into `expand` and `contract` in ascending
 *   timestamp order.
 */
export function planMigrations({
	migrations,
	releasedVersions = [],
	ledgerVersions = null,
	lastReleaseTag = null
}) {
	const errors = [];
	const byVersion = new Map();
	const sorted = [...migrations].sort((a, b) =>
		a.version < b.version ? -1 : a.version > b.version ? 1 : 0
	);

	for (const migration of sorted) {
		if (!VALID_PHASES.has(migration.phase)) {
			errors.push(`supabase/migrations/${migration.file} has invalid phase "${migration.phase}".`);
			continue;
		}
		if (byVersion.has(migration.version)) {
			errors.push(`Two migrations share the timestamp ${migration.version}.`);
			continue;
		}
		byVersion.set(migration.version, migration);
	}

	const released = new Set(releasedVersions);
	const source = ledgerVersions == null ? 'release-diff' : 'ledger';

	if (errors.length) {
		return { ok: false, source, lastReleaseTag, errors, expand: [], contract: [] };
	}

	let pending;
	if (ledgerVersions == null) {
		pending = sorted.filter((migration) => !released.has(migration.version));
	} else {
		const ledger = new Set();
		for (const raw of ledgerVersions) {
			const version = String(raw).trim();
			if (!version) continue;
			ledger.add(version);
			if (!byVersion.has(version)) {
				errors.push(`Ledger version ${version} has no matching file in supabase/migrations/.`);
			}
		}

		let newestApplied = null;
		for (const version of ledger) {
			if (newestApplied === null || version > newestApplied) {
				newestApplied = version;
			}
		}

		pending = sorted.filter((migration) => !ledger.has(migration.version));

		if (newestApplied !== null) {
			const tagLabel = lastReleaseTag ?? 'the last release tag';
			for (const migration of pending) {
				if (migration.version < newestApplied && released.has(migration.version)) {
					errors.push(
						`Unapplied migration supabase/migrations/${migration.file} is older than the newest applied version (${newestApplied}) and was not added by this release (already present at ${tagLabel}).`
					);
				}
			}
		}
	}

	if (errors.length) {
		return { ok: false, source, lastReleaseTag, errors, expand: [], contract: [] };
	}

	const toPlanEntry = ({ version, name, file, phase }) => ({ version, name, file, phase });
	return {
		ok: true,
		source,
		lastReleaseTag,
		errors: [],
		expand: pending.filter((migration) => migration.phase === 'expand').map(toPlanEntry),
		contract: pending.filter((migration) => migration.phase === 'contract').map(toPlanEntry)
	};
}

function git(args, root = ROOT) {
	return execFileSync('git', args, {
		cwd: root,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'ignore']
	});
}

export function listReleaseTags(root = ROOT) {
	let output;
	try {
		output = git(['tag', '--list', 'v*'], root);
	} catch {
		return [];
	}
	return output
		.split('\n')
		.map((tag) => tag.trim())
		.filter((tag) => tag.startsWith('v') && isReleaseVersion(tag.slice(1)))
		.sort((a, b) => compareReleaseVersions(b.slice(1), a.slice(1)));
}

function readCommitSha(ref, root = ROOT) {
	try {
		return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], root).trim();
	} catch {
		return null;
	}
}

export function findLastReleaseTag(root = ROOT, { excludeHead = false } = {}) {
	const tags = listReleaseTags(root);
	if (!excludeHead) return tags[0] ?? null;
	const headSha = readCommitSha('HEAD', root);
	for (const tag of tags) {
		if (headSha && readCommitSha(`refs/tags/${tag}`, root) === headSha) continue;
		return tag;
	}
	return null;
}

export function readTagMigrations(tag, root = ROOT) {
	const files = new Map();
	if (!tag) return files;
	const tree = git(
		['ls-tree', '-r', '--name-only', `refs/tags/${tag}`, '--', 'supabase/migrations'],
		root
	)
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.endsWith('.sql'));
	for (const repoPath of tree) {
		const file = repoPath.slice('supabase/migrations/'.length);
		const sql = git(['show', `refs/tags/${tag}:${repoPath}`], root);
		files.set(file, sql);
	}
	return files;
}

export function readTagMigrationVersions(tag, root = ROOT) {
	if (!tag) return [];
	const tree = git(
		['ls-tree', '-r', '--name-only', `refs/tags/${tag}`, '--', 'supabase/migrations'],
		root
	)
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.endsWith('.sql'));
	const versions = [];
	for (const repoPath of tree) {
		const parsed = parseMigrationFilename(repoPath.slice('supabase/migrations/'.length));
		if (parsed) versions.push(parsed.version);
	}
	return versions;
}

export async function readWorkingMigrations(dir = MIGRATIONS_DIR) {
	const files = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
	const entries = [];
	for (const file of files) {
		entries.push({ file, sql: await readFile(join(dir, file), 'utf8') });
	}
	return entries;
}

function parseLedgerArg(value) {
	if (value === '') return [];
	return value
		.split(',')
		.map((item) => item.trim())
		.filter(Boolean);
}

function parsePlanArgs(args) {
	const options = { sinceTag: undefined, ledger: null, json: false, migrationsDir: MIGRATIONS_DIR };
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === '--json') {
			options.json = true;
		} else if (arg === '--since-tag') {
			if (index + 1 >= args.length) throw new Error('--since-tag requires a value.');
			options.sinceTag = args[++index];
		} else if (arg === '--ledger') {
			if (index + 1 >= args.length) throw new Error('--ledger requires a value.');
			const parsed = parseLedgerArg(args[++index]);
			options.ledger = options.ledger === null ? parsed : [...options.ledger, ...parsed];
		} else if (arg === '--migrations-dir') {
			if (index + 1 >= args.length) throw new Error('--migrations-dir requires a value.');
			options.migrationsDir = args[++index];
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return options;
}

function formatPlanText(plan) {
	const lines = [
		`Migration plan (source: ${plan.source}, last release tag: ${plan.lastReleaseTag ?? 'none'})`,
		`expand (${plan.expand.length}):${plan.expand.length ? '' : ' none'}`,
		...plan.expand.map((entry) => `  - ${entry.file}`),
		`contract (${plan.contract.length}):${plan.contract.length ? '' : ' none'}`,
		...plan.contract.map((entry) => `  - ${entry.file}`)
	];
	return lines.join('\n');
}

export const DEFAULT_LOCK_TIMEOUT_MS = 10_000;
export const DEFAULT_STATEMENT_TIMEOUT_MS = 120_000;
export const MAX_BACKUP_AGE_MS = 60 * 60 * 1000;
export const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
// Fixed 32-bit pair for PostgreSQL session advisory locking across migration runs.
export const MIGRATION_ADVISORY_LOCK_KEY = [1702456173, 1835624306];

export function newestLedgerVersion(versions) {
	let newest = null;
	for (const raw of versions ?? []) {
		const version = String(raw).trim();
		if (!version) continue;
		if (newest === null || version > newest) {
			newest = version;
		}
	}
	return newest;
}

const SHA256_HEX = /^[a-f0-9]{64}$/i;

function normalizeVersionSet(versions) {
	const set = new Set();
	for (const raw of versions ?? []) {
		const version = String(raw).trim();
		if (version) set.add(version);
	}
	return set;
}

/**
 * Validates that a backup manifest is under 60 minutes old, carries export integrity metadata,
 * and matches the live ledger's complete version set and newest version.
 */
export function validateBackupManifest(
	manifest,
	liveLedgerVersions,
	{ nowMs = Date.now(), maxAgeMs = MAX_BACKUP_AGE_MS } = {}
) {
	if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
		return { ok: false, error: 'Backup manifest must be a JSON object.' };
	}

	if (typeof manifest.createdAt !== 'string' || !manifest.createdAt.trim()) {
		return { ok: false, error: 'Backup manifest is missing a valid createdAt timestamp.' };
	}

	const createdMs = Date.parse(manifest.createdAt);
	if (!Number.isFinite(createdMs)) {
		return { ok: false, error: 'Backup manifest createdAt is not a valid ISO timestamp.' };
	}

	const ageMs = nowMs - createdMs;
	if (ageMs < -MAX_FUTURE_CLOCK_SKEW_MS) {
		return { ok: false, error: 'Backup manifest createdAt is too far in the future.' };
	}
	if (ageMs >= maxAgeMs) {
		const ageMinutes = Math.floor(ageMs / 60_000);
		return {
			ok: false,
			error: `Backup manifest is stale (${ageMinutes} minutes old; must be under ${Math.floor(maxAgeMs / 60_000)} minutes).`
		};
	}

	if (
		typeof manifest.exportFile !== 'string' ||
		!manifest.exportFile.trim() ||
		basename(manifest.exportFile) !== manifest.exportFile ||
		manifest.exportFile === '.' ||
		manifest.exportFile === '..'
	) {
		return {
			ok: false,
			error: 'Backup manifest is missing a valid exportFile basename.'
		};
	}

	if (typeof manifest.exportSha256 !== 'string' || !SHA256_HEX.test(manifest.exportSha256)) {
		return {
			ok: false,
			error: 'Backup manifest is missing a valid 64-character hex exportSha256 digest.'
		};
	}

	if (!Array.isArray(manifest.ledgerVersions)) {
		return {
			ok: false,
			error: 'Backup manifest is missing the ledgerVersions array.'
		};
	}

	const liveSet = normalizeVersionSet(liveLedgerVersions);
	const manifestSet = normalizeVersionSet(manifest.ledgerVersions);

	const liveNewest = newestLedgerVersion(liveSet);
	const manifestNewest =
		manifest.newestLedgerVersion === undefined || manifest.newestLedgerVersion === ''
			? null
			: manifest.newestLedgerVersion;

	if (manifestNewest !== liveNewest) {
		return {
			ok: false,
			error: `Backup manifest newestLedgerVersion (${manifestNewest ?? 'none'}) does not match live ledger newest version (${liveNewest ?? 'none'}).`
		};
	}

	const missingInManifest = [...liveSet].filter((version) => !manifestSet.has(version)).sort();
	const extraInManifest = [...manifestSet].filter((version) => !liveSet.has(version)).sort();
	if (missingInManifest.length > 0 || extraInManifest.length > 0) {
		return {
			ok: false,
			error: `Backup manifest ledgerVersions does not match live ledger (missing: ${missingInManifest.length}, extra: ${extraInManifest.length}).`
		};
	}

	return { ok: true, error: null, ageMs, newestLedgerVersion: liveNewest };
}

/**
 * Verifies that the encrypted backup file named by the manifest exists, is non-empty,
 * and matches the manifest's SHA-256 digest (and byte length when recorded).
 */
export async function verifyBackupExportFile(manifest, manifestPath, backupFilePath = null) {
	if (!backupFilePath && !manifestPath) {
		throw new Error('Backup manifest path is required to verify the encrypted export file.');
	}
	let exportPath;
	if (backupFilePath) {
		exportPath = backupFilePath;
	} else if (
		typeof manifest.exportRelativePath === 'string' &&
		manifest.exportRelativePath.trim()
	) {
		if (basename(manifest.exportRelativePath) !== manifest.exportFile) {
			throw new Error('Backup manifest exportRelativePath does not match exportFile basename.');
		}
		exportPath = join(dirname(manifestPath), manifest.exportRelativePath);
	} else {
		exportPath = join(dirname(manifestPath), manifest.exportFile);
	}
	let bytes;
	try {
		bytes = await readFile(exportPath);
	} catch {
		throw new Error(`Backup export file "${manifest.exportFile}" is missing or unreadable.`);
	}
	if (bytes.length === 0) {
		throw new Error(`Backup export file "${manifest.exportFile}" is empty.`);
	}
	if (
		typeof manifest.exportBytes === 'number' &&
		Number.isInteger(manifest.exportBytes) &&
		bytes.length !== manifest.exportBytes
	) {
		throw new Error(
			`Backup export file "${manifest.exportFile}" size mismatch (expected ${manifest.exportBytes} bytes, got ${bytes.length}).`
		);
	}
	const actualSha256 = createHash('sha256').update(bytes).digest('hex');
	if (actualSha256 !== manifest.exportSha256.toLowerCase()) {
		throw new Error(
			`Backup export file "${manifest.exportFile}" SHA-256 mismatch; refusing to mutate database.`
		);
	}
	return { exportPath, bytes: bytes.length, sha256: actualSha256 };
}

function parsePositiveIntArg(flag, raw) {
	const value = Number(raw);
	if (!Number.isInteger(value) || value <= 0) {
		throw new Error(`${flag} must be a positive integer in milliseconds.`);
	}
	return value;
}

function parseApplyArgs(args) {
	rejectDatabaseUrlArgs(args);
	const options = {
		phase: null,
		backupManifest: null,
		backupFile: null,
		sinceTag: undefined,
		migrationsDir: MIGRATIONS_DIR,
		lockTimeoutMs: DEFAULT_LOCK_TIMEOUT_MS,
		statementTimeoutMs: DEFAULT_STATEMENT_TIMEOUT_MS,
		caCertPath: undefined
	};
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === '--phase') {
			if (index + 1 >= args.length) throw new Error('--phase requires a value.');
			options.phase = args[++index];
		} else if (arg === '--backup-manifest') {
			if (index + 1 >= args.length) throw new Error('--backup-manifest requires a value.');
			options.backupManifest = args[++index];
		} else if (arg === '--backup-file') {
			if (index + 1 >= args.length) throw new Error('--backup-file requires a value.');
			options.backupFile = args[++index];
		} else if (arg === '--since-tag') {
			if (index + 1 >= args.length) throw new Error('--since-tag requires a value.');
			options.sinceTag = args[++index];
		} else if (arg === '--migrations-dir') {
			if (index + 1 >= args.length) throw new Error('--migrations-dir requires a value.');
			options.migrationsDir = args[++index];
		} else if (arg === '--lock-timeout-ms') {
			if (index + 1 >= args.length) throw new Error('--lock-timeout-ms requires a value.');
			options.lockTimeoutMs = parsePositiveIntArg('--lock-timeout-ms', args[++index]);
		} else if (arg === '--statement-timeout-ms') {
			if (index + 1 >= args.length) throw new Error('--statement-timeout-ms requires a value.');
			options.statementTimeoutMs = parsePositiveIntArg('--statement-timeout-ms', args[++index]);
		} else if (arg === '--ca-cert') {
			if (index + 1 >= args.length) throw new Error('--ca-cert requires a value.');
			options.caCertPath = args[++index];
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	if (!VALID_PHASES.has(options.phase)) {
		throw new Error('--phase must be "expand" or "contract".');
	}
	if (!options.backupManifest) {
		throw new Error('--backup-manifest <path> is required.');
	}
	return options;
}

function resolveReleaseTagContext(sinceTag, root = ROOT) {
	if (sinceTag === 'none') {
		return { lastReleaseTag: null, releasedVersions: [] };
	}
	const lastReleaseTag = sinceTag ?? findLastReleaseTag(root, { excludeHead: true });
	if (!lastReleaseTag) {
		return { lastReleaseTag: null, releasedVersions: [] };
	}
	const releasedVersions = readTagMigrationVersions(lastReleaseTag, root);
	return { lastReleaseTag, releasedVersions };
}

/**
 * Applies pending migrations for the requested phase against a live TLS-verified PostgreSQL server.
 */
export async function applyMigrations({
	phase,
	backupManifest,
	backupManifestPath,
	backupFilePath = null,
	migrationsDir = MIGRATIONS_DIR,
	sinceTag,
	lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
	statementTimeoutMs = DEFAULT_STATEMENT_TIMEOUT_MS,
	caCertPath,
	env = process.env,
	nowMs = null,
	root = ROOT
}) {
	if (!VALID_PHASES.has(phase)) {
		throw new Error('phase must be "expand" or "contract".');
	}

	const entries = await readWorkingMigrations(migrationsDir);
	const parsed = parseMigrations(entries);
	if (parsed.errors.length) {
		throw new Error(parsed.errors.join('\n'));
	}

	const { lastReleaseTag, releasedVersions } = resolveReleaseTagContext(sinceTag, root);

	const sqlByVersion = new Map();
	for (const entry of entries) {
		const meta = parseMigrationFilename(entry.file);
		if (meta) {
			sqlByVersion.set(meta.version, { sql: entry.sql, slug: meta.slug, file: entry.file });
		}
	}

	const client = await connectDatabase({
		env,
		caCertPath,
		applicationName: 'ez-mini-migrate'
	});

	let lockHeld = false;
	const applied = [];
	try {
		await client.query(`SET lock_timeout = '${lockTimeoutMs}ms'`);
		await client.query(`SET statement_timeout = '${statementTimeoutMs}ms'`);
		await client.query('SELECT pg_advisory_lock($1, $2)', MIGRATION_ADVISORY_LOCK_KEY);
		lockHeld = true;

		let ledgerResult;
		try {
			ledgerResult = await client.query(
				'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version ASC'
			);
		} catch (error) {
			if (error && error.code === '42P01') {
				throw new Error(
					'Migration ledger table supabase_migrations.schema_migrations does not exist.'
				);
			}
			throw error;
		}

		const liveLedgerVersions = ledgerResult.rows.map((row) => String(row.version).trim());
		const liveLedgerSet = new Set(liveLedgerVersions);

		// Evaluate freshness after acquiring the advisory lock so waiting for the lock cannot bypass the 60-minute cap.
		const manifestCheck = validateBackupManifest(backupManifest, liveLedgerVersions, {
			nowMs: nowMs ?? Date.now()
		});
		if (!manifestCheck.ok) {
			throw new Error(manifestCheck.error);
		}
		await verifyBackupExportFile(backupManifest, backupManifestPath, backupFilePath);

		const plan = planMigrations({
			migrations: parsed.migrations,
			releasedVersions,
			ledgerVersions: liveLedgerVersions,
			lastReleaseTag
		});
		if (!plan.ok) {
			throw new Error(plan.errors.join('\n'));
		}

		const targets = plan[phase];
		for (const entry of targets) {
			if (liveLedgerSet.has(entry.version)) {
				continue;
			}
			const source = sqlByVersion.get(entry.version);
			if (!source) {
				throw new Error(`Missing SQL file for planned version ${entry.version}.`);
			}

			await client.query('BEGIN');
			try {
				await client.query(source.sql);
				await client.query(
					'INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ($1, $2, $3)',
					[entry.version, source.slug, [source.sql]]
				);
				await client.query('COMMIT');
			} catch (error) {
				await client.query('ROLLBACK').catch(() => {});
				const detail = formatSafeDbError(error, env.DATABASE_URL);
				throw new Error(`Migration ${entry.file} failed and was rolled back: ${detail}`);
			}

			liveLedgerSet.add(entry.version);
			applied.push(entry);
		}

		return {
			phase,
			lastReleaseTag,
			ledgerBefore: liveLedgerVersions.length,
			ledgerAfter: liveLedgerVersions.length + applied.length,
			applied
		};
	} finally {
		if (lockHeld) {
			await client
				.query('SELECT pg_advisory_unlock($1, $2)', MIGRATION_ADVISORY_LOCK_KEY)
				.catch(() => {});
		}
		await client.end().catch(() => {});
	}
}

async function runPlan(args) {
	let options;
	try {
		options = parsePlanArgs(args);
	} catch (error) {
		console.error(`migrate plan: ${error.message}`);
		return 2;
	}

	const entries = await readWorkingMigrations(options.migrationsDir);
	const parsed = parseMigrations(entries);
	if (parsed.errors.length) {
		for (const error of parsed.errors) console.error(`migrate plan: ${error}`);
		return 1;
	}

	let lastReleaseTag = null;
	let releasedVersions = [];
	try {
		({ lastReleaseTag, releasedVersions } = resolveReleaseTagContext(options.sinceTag, ROOT));
	} catch {
		console.error(`migrate plan: release tag "${options.sinceTag}" was not found.`);
		return 1;
	}

	const plan = planMigrations({
		migrations: parsed.migrations,
		releasedVersions,
		ledgerVersions: options.ledger,
		lastReleaseTag
	});

	if (!plan.ok) {
		for (const error of plan.errors) console.error(`migrate plan: ${error}`);
		return 1;
	}

	if (options.json) {
		console.log(
			JSON.stringify(
				{
					source: plan.source,
					lastReleaseTag: plan.lastReleaseTag,
					expand: plan.expand,
					contract: plan.contract
				},
				null,
				2
			)
		);
	} else {
		console.log(formatPlanText(plan));
	}
	return 0;
}

async function runApply(args) {
	let options;
	try {
		options = parseApplyArgs(args);
	} catch (error) {
		console.error(`migrate apply: ${error.message}`);
		return 2;
	}

	let backupManifest;
	try {
		backupManifest = JSON.parse(await readFile(options.backupManifest, 'utf8'));
	} catch (error) {
		console.error(
			`migrate apply: failed to read backup manifest "${options.backupManifest}": ${sanitizeErrorMessage(error, process.env.DATABASE_URL)}`
		);
		return 1;
	}

	try {
		const result = await applyMigrations({
			phase: options.phase,
			backupManifest,
			backupManifestPath: options.backupManifest,
			backupFilePath: options.backupFile,
			migrationsDir: options.migrationsDir,
			sinceTag: options.sinceTag,
			lockTimeoutMs: options.lockTimeoutMs,
			statementTimeoutMs: options.statementTimeoutMs,
			caCertPath: options.caCertPath,
			env: process.env,
			root: ROOT
		});

		if (result.applied.length === 0) {
			console.log(
				`migrate apply (phase: ${result.phase}): 0 applied (ledger: ${result.ledgerBefore} rows; no pending migrations)`
			);
		} else {
			console.log(
				`migrate apply (phase: ${result.phase}): ${result.applied.length} applied (ledger: ${result.ledgerBefore} -> ${result.ledgerAfter})`
			);
			for (const entry of result.applied) {
				console.log(`  - ${entry.file}`);
			}
		}
		return 0;
	} catch (error) {
		console.error(`migrate apply: ${formatSafeDbError(error, process.env.DATABASE_URL)}`);
		return 1;
	}
}

async function main(argv) {
	const [command, ...args] = argv;
	if (command === 'plan') {
		return runPlan(args);
	}
	if (command === 'apply') {
		return runApply(args);
	}
	console.error(
		'Usage:\n' +
			'  migrate.mjs plan [--since-tag <tag|none>] [--ledger <v1,v2,...>] [--migrations-dir <dir>] [--json]\n' +
			'  migrate.mjs apply --phase expand|contract --backup-manifest <path> [--since-tag <tag|none>] [--migrations-dir <dir>]'
	);
	return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await main(process.argv.slice(2));
}
