#!/usr/bin/env node
// Decides what the Roll back workflow puts back, and refuses a version that today's data has
// outgrown.
//
//   node scripts/rollback.mjs pick [--to <version>]
//
// Prints `version=` and `sha=` for the workflow. Needs every tag.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listReleaseTags, parseMigrations, readTagMigrations } from './migrate.mjs';
import { LOCAL_SCHEMAS, readLocalSchemaVersion } from './release.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VERSION_URL = 'https://mini.api.ethanzhao.ca/v1/version';
const WORKER = 'apps/api/wrangler.toml';

const git = (...args) =>
	execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/** A file as a release had it, or '' when it didn't have it yet. */
function fileAt(tag, path) {
	try {
		return git('show', `refs/tags/${tag}:${path}`);
	} catch {
		return '';
	}
}

/** The release to put back: the one named, or else the one before what is live. */
export function pickTarget({ live, to, tags }) {
	const at = tags.indexOf(`v${live}`);
	if (at === -1) throw new Error(`v${live} is live, but no release has that tag`);
	const target = to ? `v${to.replace(/^v/, '')}` : tags[at + 1];
	if (!target || !tags.includes(target)) throw new Error(`there is no release ${target ?? ''}`);
	if (tags.indexOf(target) <= at) throw new Error(`${target} is not older than v${live}`);
	return target;
}

/**
 * Why `target` can't run on what `live` left behind. Each release is a tag's migrations (file name
 * to SQL), each app's local data version, and the Worker's configuration.
 */
export function blockers(live, target) {
	const found = [];
	const { migrations } = parseMigrations(
		[...live.migrations].map(([file, sql]) => ({ file, sql }))
	);
	for (const migration of migrations) {
		if (migration.phase === 'contract' && !target.migrations.has(migration.file)) {
			found.push(`the database no longer has what it needs, since ${migration.file}`);
		}
	}
	for (const [app, version] of live.localData) {
		if ((target.localData.get(app) ?? 0) < version) {
			found.push(`${app} can't open what the newer version stored on people's devices`);
		}
	}
	const objects = (worker) => [...worker.matchAll(/^tag = "([^"]+)"/gm)].map((match) => match[1]);
	const missing = objects(live.worker).filter((tag) => !objects(target.worker).includes(tag));
	if (missing.length)
		found.push(`its Worker doesn't know the stored objects ${missing.join(', ')}`);
	return found;
}

function read(tag) {
	return {
		migrations: readTagMigrations(tag),
		localData: new Map(
			LOCAL_SCHEMAS.map(({ app, file }) => [app, readLocalSchemaVersion(fileAt(tag, file)) ?? 0])
		),
		worker: fileAt(tag, WORKER)
	};
}

async function main([command, flag, to]) {
	if (command !== 'pick' || (flag && flag !== '--to')) {
		throw new Error('usage: rollback.mjs pick [--to <version>]');
	}
	const response = await fetch(VERSION_URL, { signal: AbortSignal.timeout(15_000) });
	const live = (await response.json()).worker;
	const target = pickTarget({ live, to, tags: listReleaseTags() });
	const found = blockers(read(`v${live}`), read(target));
	if (found.length) {
		throw new Error(`${target} can't be put back: ${found.join('; ')}. Release a fix instead.`);
	}
	console.log(`from=${live}`);
	console.log(`version=${target.slice(1)}`);
	console.log(`sha=${git('rev-parse', '--verify', `refs/tags/${target}^{commit}`).trim()}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	main(process.argv.slice(2)).catch((error) => {
		console.error(`::error::${error.message}`);
		process.exitCode = 1;
	});
}
