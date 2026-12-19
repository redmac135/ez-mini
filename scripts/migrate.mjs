#!/usr/bin/env node
// Pure planner and phase rules for supabase/migrations/. See docs/versioning.md.
//
//   node scripts/migrate.mjs plan [--since-tag <tag|none>] [--ledger <v1,v2,...>] [--json]
import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareReleaseVersions, isReleaseVersion } from '../packages/version/src/index.ts';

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
			errors.push(
				`supabase/migrations/${migration.file} has invalid phase "${migration.phase}".`
			);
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

async function main(argv) {
	const [command, ...args] = argv;
	if (command !== 'plan') {
		console.error(
			'Usage: migrate.mjs plan [--since-tag <tag|none>] [--ledger <v1,v2,...>] [--migrations-dir <dir>] [--json]'
		);
		return 2;
	}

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
	if (options.sinceTag === 'none') {
		lastReleaseTag = null;
		releasedVersions = [];
	} else {
		lastReleaseTag = options.sinceTag ?? findLastReleaseTag(ROOT, { excludeHead: true });
		if (lastReleaseTag) {
			try {
				releasedVersions = readTagMigrationVersions(lastReleaseTag, ROOT);
			} catch {
				console.error(`migrate plan: release tag "${lastReleaseTag}" was not found.`);
				return 1;
			}
		}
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await main(process.argv.slice(2));
}
