import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	checkMergeTree,
	checkReleaseTag,
	loadReleaseInput,
	parseReleaseNotes,
	readLocalSchemaVersion,
	validateMigrations,
	validateRelease
} from './release.mjs';

const versionModule = {
	RELEASE_VERSION: '1.2.0',
	SYNC_PROTOCOL_VERSION: 3,
	MIN_SYNC_PROTOCOL_VERSION: 2,
	DATABASE_MIGRATION: '20260102000000_second'
};

const notes = `# Releases

## v1.2.0

| Component          | Version                         |
| ------------------ | ------------------------------- |
| Apps               | 1.2.0                           |
| API Worker         | 1.2.0                           |
| Sync protocol      | 3 (oldest supported: 2)         |
| Database migration | \`20260102000000_second\`       |
| Local data         | Blank 2, Repeat 3               |

- Adds a thing.

## v1.1.0

| Component  | Version |
| ---------- | ------- |
| API Worker | 1.1.0   |

- Earlier thing.
`;

function input(overrides = {}) {
	return {
		packageVersion: '1.2.0',
		versionModule,
		releaseNotes: notes,
		migrationFiles: ['20260101000000_first.sql', '20260102000000_second.sql'],
		localSchemas: [
			{ app: 'Blank', version: 2 },
			{ app: 'Repeat', version: 3 }
		],
		...overrides
	};
}

test('the repository release version, notes, migrations, and local data agree', async () => {
	assert.deepEqual(validateRelease(await loadReleaseInput()), []);
});

test('a consistent release passes', () => {
	assert.deepEqual(validateRelease(input()), []);
});

test('the package version and RELEASE_VERSION must match', () => {
	assert.match(
		validateRelease(input({ packageVersion: '1.3.0' })).join('\n'),
		/must match package.json/
	);
});

test('a release needs its own notes section, listed first', () => {
	const errors = validateRelease(
		input({
			packageVersion: '1.3.0',
			versionModule: { ...versionModule, RELEASE_VERSION: '1.3.0' }
		})
	);
	assert.match(errors.join('\n'), /needs a "## v1.3.0" section/);

	const reordered = notes.replace('## v1.2.0', '## v1.0.0');
	assert.match(validateRelease(input({ releaseNotes: reordered })).join('\n'), /newest first/);
});

test('release notes must record the Worker, protocol, migration, and local data versions', () => {
	for (const [find, replace, message] of [
		['| API Worker         | 1.2.0 ', '| API Worker         | 1.1.0 ', /"API Worker"/],
		['3 (oldest supported: 2)', '3 (oldest supported: 1)', /"Sync protocol"/],
		['`20260102000000_second`', '`20260101000000_first`', /"Database migration"/],
		['Blank 2, Repeat 3', 'Blank 1, Repeat 3', /"Local data"/],
		['- Adds a thing.', '', /describe what the release contains/]
	]) {
		const errors = validateRelease(input({ releaseNotes: notes.replace(find, replace) }));
		assert.match(errors.join('\n'), message, find);
	}
});

test('older releases must still record their Worker version', () => {
	const errors = validateRelease(
		input({ releaseNotes: notes.replace('| API Worker | 1.1.0   |', '') })
	);
	assert.match(errors.join('\n'), /v1.1.0 must record its API Worker version/);
});

test('database migrations must be uniquely timestamped and match DATABASE_MIGRATION', () => {
	assert.deepEqual(validateMigrations(['b.txt', '20260101000000_a.sql']), {
		errors: [],
		latest: '20260101000000_a'
	});
	assert.match(
		validateMigrations(['20260101000000_a.sql', '20260101000000_b.sql']).errors.join(),
		/share the timestamp/
	);
	assert.match(validateMigrations(['2026_bad.sql']).errors.join(), /must be named/);

	const errors = validateRelease(
		input({ migrationFiles: [...input().migrationFiles, '20260103000000_third.sql'] })
	);
	assert.match(errors.join('\n'), /must name the newest migration \(20260103000000_third\)/);
});

test('the protocol minimum cannot pass the current protocol', () => {
	const errors = validateRelease(
		input({ versionModule: { ...versionModule, MIN_SYNC_PROTOCOL_VERSION: 4 } })
	);
	assert.match(errors.join('\n'), /cannot be newer/);
});

test("an app's protocol minimum cannot pass that app's current protocol", () => {
	const errors = validateRelease(
		input({
			versionModule: {
				...versionModule,
				APP_SYNC_PROTOCOLS: {
					blank: { current: 3, minimum: 4 },
					repeat: { current: 3, minimum: 2 }
				}
			}
		})
	);
	assert.match(errors.join('\n'), /APP_SYNC_PROTOCOLS blank minimum \(4\)/);
	assert.doesNotMatch(errors.join('\n'), /repeat/);
});

test('release notes parse into versioned sections with component rows', () => {
	const [latest, previous] = parseReleaseNotes(notes);
	assert.equal(latest.version, '1.2.0');
	assert.equal(latest.rows.get('Sync protocol'), '3 (oldest supported: 2)');
	assert.equal(latest.rows.has('Component'), false);
	assert.match(latest.body, /Adds a thing/);
	assert.equal(previous.rows.get('API Worker'), '1.1.0');
});

test('local schema versions are read from the newest defineLocalSchema step', () => {
	const source = `export const SCHEMA = defineLocalSchema([
	{
		version: 3,
		description: 'Baseline',
		upgrade() {}
	},
	{
		version: 4,
		description: 'Next',
		upgrade() {}
	}
]);`;
	assert.equal(readLocalSchemaVersion(source), 4);
	assert.equal(readLocalSchemaVersion('const x = 1;'), null);
});

test('a release tag may be created once and only re-tags the same commit', () => {
	assert.deepEqual(checkReleaseTag({ version: '1.2.0', tagCommit: null, unreleased: true }), {
		ok: true,
		tag: 'v1.2.0',
		exists: false
	});
	assert.equal(
		checkReleaseTag({ version: '1.2.0', tagCommit: 'abc', commit: 'abc', unreleased: false }).ok,
		true
	);

	const moved = checkReleaseTag({ version: '1.2.0', tagCommit: 'abc', commit: 'def' });
	assert.equal(moved.ok, false);
	assert.match(moved.error, /v1.2.0 is already released from abc. Bump the version/);

	assert.equal(checkReleaseTag({ version: '1.2.0', tagCommit: 'abc', unreleased: true }).ok, false);
});

test('migrations after 20261216000000 must declare an expand or contract phase header', () => {
	assert.deepEqual(
		validateMigrations(['20261217000000_add_column.sql'], {
			contents: { '20261217000000_add_column.sql': '-- ez-phase: expand\nselect 1;\n' }
		}).errors,
		[]
	);
	assert.deepEqual(
		validateMigrations(['20261217000000_drop_column.sql'], {
			contents: { '20261217000000_drop_column.sql': '-- ez-phase: contract\nselect 1;\n' }
		}).errors,
		[]
	);
	assert.match(
		validateMigrations(['20261217000000_missing.sql'], {
			contents: { '20261217000000_missing.sql': 'select 1;\n' }
		}).errors.join('\n'),
		/must start with "-- ez-phase: expand" or "-- ez-phase: contract"/
	);
	assert.match(
		validateMigrations(['20261217000000_bad.sql'], {
			contents: { '20261217000000_bad.sql': '-- ez-phase: retire\nselect 1;\n' }
		}).errors.join('\n'),
		/unknown or malformed phase header/
	);
});

test('migrations present at the last release tag cannot be modified or removed', async () => {
	const real = await loadReleaseInput();
	assert.ok(real.lastReleaseTag, 'expected a release tag in git');
	const targetFile = '20261216000000_blank_page_client_ids.sql';
	assert.ok(real.releasedMigrations.has(targetFile));

	const modifiedContents = new Map(real.migrationContents);
	modifiedContents.set(targetFile, `${modifiedContents.get(targetFile)}\n-- edited\n`);
	assert.match(
		validateRelease({ ...real, migrationContents: modifiedContents }).join('\n'),
		new RegExp(`${targetFile} was released in ${real.lastReleaseTag} and cannot be modified`)
	);

	const removedFiles = real.migrationFiles.filter((file) => file !== targetFile);
	assert.match(
		validateRelease({ ...real, migrationFiles: removedFiles }).join('\n'),
		new RegExp(`${targetFile} was released in ${real.lastReleaseTag} and cannot be removed`)
	);
});

test('checkMergeTree passes only when merging the head into prod gives the head exactly', async () => {
	const cwd = await mkdtemp(join(tmpdir(), 'release-merge-'));
	try {
		const git = (...args) =>
			execFileSync('git', args, {
				cwd,
				encoding: 'utf8',
				env: {
					...process.env,
					GIT_AUTHOR_NAME: 'Test',
					GIT_AUTHOR_EMAIL: 'test@example.com',
					GIT_COMMITTER_NAME: 'Test',
					GIT_COMMITTER_EMAIL: 'test@example.com'
				}
			}).trim();
		const commit = async (file, text, message) => {
			await writeFile(join(cwd, file), text);
			git('add', file);
			git('commit', '-q', '-m', message);
			return git('rev-parse', 'HEAD');
		};
		git('init', '-q', '-b', 'prod');
		await commit('app.txt', 'one\n', 'first release');
		git('checkout', '-q', '-b', 'dev');
		const ahead = await commit('app.txt', 'two\n', 'new work');
		assert.deepEqual(checkMergeTree({ prod: 'prod', head: ahead, cwd }), { ok: true });

		// prod gets a merge commit of the release, as the release workflow makes.
		git('checkout', '-q', 'prod');
		git('merge', '-q', '--no-ff', '-m', 'Release', ahead);
		git('checkout', '-q', 'dev');
		const next = await commit('other.txt', 'more\n', 'more work');
		assert.deepEqual(checkMergeTree({ prod: 'prod', head: next, cwd }), { ok: true });

		// A change made only on prod (a cherry-picked release) is missing from dev.
		git('checkout', '-q', 'prod');
		await commit('hotfix.txt', 'fix\n', 'hotfix only on prod');
		const missing = checkMergeTree({ prod: 'prod', head: next, cwd });
		assert.equal(missing.ok, false);
		assert.match(missing.error, /Cherry-picked releases/);

		// The same file changed differently on both sides conflicts.
		await commit('app.txt', 'prod\n', 'prod edit');
		git('checkout', '-q', 'dev');
		const clash = await commit('app.txt', 'dev\n', 'dev edit');
		const conflict = checkMergeTree({ prod: 'prod', head: clash, cwd });
		assert.equal(conflict.ok, false);
		assert.match(conflict.error, /conflicts/);

		// The fix: on the release branch, merge prod keeping the branch's own files.
		git('checkout', '-q', '-b', 'release/v2', next);
		git('merge', '-q', '-s', 'ours', '-m', 'Merge prod', 'prod');
		const fixed = git('rev-parse', 'HEAD');
		assert.deepEqual(checkMergeTree({ prod: 'prod', head: fixed, cwd }), { ok: true });
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});
