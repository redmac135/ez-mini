#!/usr/bin/env node
// Release versioning checks. See docs/versioning.md.
//
//   node scripts/release.mjs check                     versions, release notes, and migrations agree
//   node scripts/release.mjs version                   print the release version
//   node scripts/release.mjs notes                     print this release's notes from docs/releases.md
//   node scripts/release.mjs check-tag --unreleased    fail if v<version> is already tagged
//   node scripts/release.mjs check-tag --commit <sha>  fail if v<version> tags a different commit
//   node scripts/release.mjs check-merge --prod <ref> --head <sha>
//                                                      fail unless merging <sha> into prod gives
//                                                      exactly <sha>'s files
import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { compareReleaseVersions, isReleaseVersion } from '../packages/version/src/index.ts';
import {
	MIGRATION_FILE,
	findLastReleaseTag,
	parseMigrationPhase,
	readTagMigrations
} from './migrate.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const LOCAL_SCHEMAS = [
	{ app: 'Blank', file: 'apps/ez-blank/src/lib/blank/local-store.ts' },
	{ app: 'Repeat', file: 'apps/ez-repeat/src/lib/repeat/storage.ts' },
	{ app: 'Journey', file: 'apps/ez-journey/src/lib/journey/storage.ts' },
	{ app: 'ez-connect', file: 'apps/ez-connect/src/lib/connect/storage.ts' },
	{ app: 'ez-distance', file: 'apps/ez-distance/src/lib/distance/storage.ts' }
];

/** Splits docs/releases.md into `## v<version>` sections. */
export function parseReleaseNotes(markdown) {
	const releases = [];
	let current = null;
	for (const line of markdown.split('\n')) {
		const heading = /^## v(\S+)\s*$/.exec(line);
		if (heading) {
			current = { version: heading[1], lines: [] };
			releases.push(current);
			continue;
		}
		if (/^## /.test(line)) {
			current = null;
			continue;
		}
		current?.lines.push(line);
	}

	return releases.map(({ version, lines }) => {
		const rows = new Map();
		for (const line of lines) {
			const cells = /^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*$/.exec(line);
			if (cells && !/^-+$/.test(cells[1]) && cells[1] !== 'Component') rows.set(cells[1], cells[2]);
		}
		return { version, rows, body: lines.join('\n').trim() };
	});
}

/** Reads the newest step version from a `defineLocalSchema([...])` call. */
export function readLocalSchemaVersion(source) {
	const start = source.indexOf('defineLocalSchema([');
	if (start === -1) return null;
	const end = source.indexOf('\n]);', start);
	const block = source.slice(start, end === -1 ? undefined : end);
	const versions = [...block.matchAll(/^\t\tversion: (\d+),$/gm)].map((match) => Number(match[1]));
	return versions.length ? Math.max(...versions) : null;
}

function toEntryMap(source) {
	if (!source) return null;
	if (source instanceof Map) return source;
	return new Map(Object.entries(source));
}

export function validateMigrations(files, options = {}) {
	const errors = [];
	const migrations = files.filter((file) => file.endsWith('.sql')).sort();
	const contents = toEntryMap(options.contents);
	const released = toEntryMap(options.released);
	const seen = new Set();
	for (const file of migrations) {
		const match = MIGRATION_FILE.exec(file);
		if (!match) {
			errors.push(`supabase/migrations/${file} must be named <14-digit timestamp>_<name>.sql.`);
			continue;
		}
		if (seen.has(match[1])) errors.push(`Two migrations share the timestamp ${match[1]}.`);
		seen.add(match[1]);

		const sql = contents?.get(file);
		const phaseInfo = parseMigrationPhase(match[1], sql ?? '');
		if (phaseInfo.error) {
			errors.push(`supabase/migrations/${file} ${phaseInfo.error}`);
		}
	}

	if (released) {
		const currentSet = new Set(migrations);
		const tagLabel = options.lastReleaseTag ?? 'the last release tag';
		for (const [file, releasedSql] of released) {
			if (!currentSet.has(file)) {
				errors.push(
					`supabase/migrations/${file} was released in ${tagLabel} and cannot be removed.`
				);
				continue;
			}
			if (contents?.has(file) && contents.get(file) !== releasedSql) {
				errors.push(
					`supabase/migrations/${file} was released in ${tagLabel} and cannot be modified.`
				);
			}
		}
	}

	return { errors, latest: migrations.at(-1)?.replace(/\.sql$/, '') ?? null };
}

/**
 * Checks that the release version, its notes, the protocol and database versions the Worker
 * reports, and the local data versions all agree.
 */
export function validateRelease(input) {
	const errors = [];
	const {
		packageVersion,
		versionModule,
		releaseNotes,
		migrationFiles,
		migrationContents,
		releasedMigrations,
		lastReleaseTag,
		localSchemas
	} = input;
	const version = versionModule.RELEASE_VERSION;

	if (!isReleaseVersion(packageVersion)) {
		errors.push(`package.json version ${packageVersion} must be major.minor.patch.`);
	}
	if (version !== packageVersion) {
		errors.push(
			`packages/version RELEASE_VERSION (${version}) must match package.json (${packageVersion}).`
		);
	}
	if (versionModule.MIN_SYNC_PROTOCOL_VERSION > versionModule.SYNC_PROTOCOL_VERSION) {
		errors.push('MIN_SYNC_PROTOCOL_VERSION cannot be newer than SYNC_PROTOCOL_VERSION.');
	}
	for (const [app, row] of Object.entries(versionModule.APP_SYNC_PROTOCOLS ?? {})) {
		if (row.minimum > row.current) {
			errors.push(
				`APP_SYNC_PROTOCOLS ${app} minimum (${row.minimum}) cannot be newer than its current protocol (${row.current}).`
			);
		}
	}

	const migrations = validateMigrations(migrationFiles, {
		contents: migrationContents,
		released: releasedMigrations,
		lastReleaseTag
	});
	errors.push(...migrations.errors);
	if (migrations.latest !== versionModule.DATABASE_MIGRATION) {
		errors.push(
			`packages/version DATABASE_MIGRATION (${versionModule.DATABASE_MIGRATION}) must name the newest migration (${migrations.latest}).`
		);
	}

	const releases = parseReleaseNotes(releaseNotes);
	const seen = new Set();
	releases.forEach((release, index) => {
		if (!isReleaseVersion(release.version)) {
			errors.push(`docs/releases.md heading v${release.version} is not a release version.`);
			return;
		}
		if (seen.has(release.version)) errors.push(`docs/releases.md lists v${release.version} twice.`);
		seen.add(release.version);
		const previous = releases[index - 1];
		if (
			previous &&
			isReleaseVersion(previous.version) &&
			compareReleaseVersions(previous.version, release.version) <= 0
		) {
			errors.push('docs/releases.md must list releases newest first.');
		}
		if (!release.rows.has('API Worker')) {
			errors.push(`docs/releases.md v${release.version} must record its API Worker version.`);
		}
	});

	const current = releases.find((release) => release.version === version);
	if (!current) {
		errors.push(`docs/releases.md needs a "## v${version}" section for this release.`);
		return errors;
	}
	if (releases[0] !== current) {
		errors.push(`docs/releases.md must list v${version} first.`);
	}

	const expected = new Map([
		['API Worker', version],
		['Apps', version],
		[
			'Sync protocol',
			`${versionModule.SYNC_PROTOCOL_VERSION} (oldest supported: ${versionModule.MIN_SYNC_PROTOCOL_VERSION})`
		],
		['Database migration', `\`${versionModule.DATABASE_MIGRATION}\``],
		[
			'Local data',
			localSchemas.map(({ app, version: schemaVersion }) => `${app} ${schemaVersion}`).join(', ')
		]
	]);
	for (const [component, value] of expected) {
		const actual = current.rows.get(component);
		if (actual !== value) {
			errors.push(
				`docs/releases.md v${version} "${component}" is ${actual ? `"${actual}"` : 'missing'}; expected "${value}".`
			);
		}
	}
	if (!/\S/.test(current.body.replace(/^\|.*$/gm, ''))) {
		errors.push(`docs/releases.md v${version} must describe what the release contains.`);
	}
	return errors;
}

/**
 * Decides whether this release's tag allows the commit to ship. `tagCommit` is the commit the
 * tag points to, or null when the tag does not exist.
 */
export function checkReleaseTag({ version, tagCommit, commit, unreleased }) {
	const tag = `v${version}`;
	if (tagCommit === null) return { ok: true, tag, exists: false };
	if (!unreleased && commit && tagCommit === commit) return { ok: true, tag, exists: true };
	return {
		ok: false,
		tag,
		exists: true,
		error: `${tag} is already released from ${tagCommit}. Bump the version in package.json and packages/version, and add a docs/releases.md section, before releasing again.`
	};
}

/**
 * A release deploys its pull request's head commit, then merges it into prod. Prod must end up
 * holding exactly what was deployed, so merging the head into prod has to give the head's own
 * files: everything on prod is already in the head, and the merge adds nothing else.
 */
export function checkMergeTree({ prod, head, cwd = ROOT }) {
	const git = (args) =>
		execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
	let merged;
	try {
		merged = git(['merge-tree', '--write-tree', prod, head]).split('\n')[0];
	} catch {
		return {
			ok: false,
			error: `Merging ${head} into prod conflicts: prod has changes this branch lacks. See "Cherry-picked releases" in docs/versioning.md.`
		};
	}
	if (merged !== git(['rev-parse', `${head}^{tree}`])) {
		return {
			ok: false,
			error: `Merging ${head} into prod would deploy one set of files and leave prod with another, because prod has changes this branch lacks. See "Cherry-picked releases" in docs/versioning.md.`
		};
	}
	return { ok: true };
}

export async function loadReleaseInput(root = ROOT) {
	const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
	const versionModule = await import(
		pathToFileURL(join(root, 'packages/version/src/index.ts')).href
	);
	const localSchemas = [];
	for (const { app, file } of LOCAL_SCHEMAS) {
		const schemaVersion = readLocalSchemaVersion(await readFile(join(root, file), 'utf8'));
		localSchemas.push({ app, version: schemaVersion ?? 'missing' });
	}
	const migrationsDir = join(root, 'supabase/migrations');
	const migrationFiles = await readdir(migrationsDir);
	const migrationContents = new Map();
	for (const file of migrationFiles.filter((entry) => entry.endsWith('.sql')).sort()) {
		migrationContents.set(file, await readFile(join(migrationsDir, file), 'utf8'));
	}
	const lastReleaseTag = findLastReleaseTag(root);
	const releasedMigrations = lastReleaseTag ? readTagMigrations(lastReleaseTag, root) : new Map();
	return {
		packageVersion: packageJson.version,
		versionModule,
		releaseNotes: await readFile(join(root, 'docs/releases.md'), 'utf8'),
		migrationFiles,
		migrationContents,
		releasedMigrations,
		lastReleaseTag,
		localSchemas
	};
}

function readTagCommit(tag) {
	try {
		return execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], {
			cwd: ROOT,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore']
		}).trim();
	} catch {
		return null;
	}
}

async function main(argv) {
	const [command, ...args] = argv;
	const input = await loadReleaseInput();
	const version = input.versionModule.RELEASE_VERSION;

	switch (command) {
		case 'check': {
			const errors = validateRelease(input);
			if (errors.length) {
				for (const error of errors) console.error(`release check: ${error}`);
				return 1;
			}
			console.log(`release check: v${version} is consistent.`);
			return 0;
		}
		case 'version':
			console.log(version);
			return 0;
		case 'notes': {
			const release = parseReleaseNotes(input.releaseNotes).find(
				(entry) => entry.version === version
			);
			if (!release) {
				console.error(`release notes: docs/releases.md has no v${version} section.`);
				return 1;
			}
			console.log(release.body);
			return 0;
		}
		case 'check-tag': {
			const commitIndex = args.indexOf('--commit');
			const commit = commitIndex === -1 ? null : args[commitIndex + 1];
			const unreleased = args.includes('--unreleased');
			if (!unreleased && !commit) {
				console.error('check-tag needs --unreleased or --commit <sha>.');
				return 2;
			}
			const result = checkReleaseTag({
				version,
				tagCommit: readTagCommit(`v${version}`),
				commit,
				unreleased
			});
			if (!result.ok) {
				console.error(`release tag: ${result.error}`);
				return 1;
			}
			console.log(
				result.exists
					? `release tag: ${result.tag} already tags ${commit}.`
					: `release tag: ${result.tag} is available.`
			);
			return 0;
		}
		case 'check-merge': {
			const prodIndex = args.indexOf('--prod');
			const headIndex = args.indexOf('--head');
			const prod = prodIndex === -1 ? null : args[prodIndex + 1];
			const head = headIndex === -1 ? null : args[headIndex + 1];
			if (!prod || !head) {
				console.error('check-merge needs --prod <ref> and --head <sha>.');
				return 2;
			}
			const result = checkMergeTree({ prod, head });
			if (!result.ok) {
				console.error(`release merge: ${result.error}`);
				return 1;
			}
			console.log(`release merge: merging ${head} into ${prod} gives exactly ${head}'s files.`);
			return 0;
		}
		default:
			console.error(
				'Usage: release.mjs check | version | notes | check-tag [--unreleased | --commit <sha>] | check-merge --prod <ref> --head <sha>'
			);
			return 2;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await main(process.argv.slice(2));
}
