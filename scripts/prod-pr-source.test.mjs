import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkProdSource, isReleaseOnlyDiff } from './prod-pr-source.mjs';

const RELEASE_DIFF = `diff --git a/package.json b/package.json
index 1111111..2222222 100644
--- a/package.json
+++ b/package.json
@@ -1,7 +1,7 @@
 {
 \t"name": "ez-mini",
-\t"version": "0.2.0",
+\t"version": "0.2.1",
diff --git a/packages/version/src/index.ts b/packages/version/src/index.ts
--- a/packages/version/src/index.ts
+++ b/packages/version/src/index.ts
@@ -9 +9 @@
-export const RELEASE_VERSION = '0.2.0';
+export const RELEASE_VERSION = '0.2.1';
diff --git a/docs/releases.md b/docs/releases.md
--- a/docs/releases.md
+++ b/docs/releases.md
@@ -8,0 +9,2 @@
+## v0.2.1
+- Anything.
`;

test('a release version bump with notes is release-only', () => {
	assert.equal(isReleaseOnlyDiff(RELEASE_DIFF), true);
});

test('other package.json changes, other files and new files are not release-only', () => {
	assert.equal(
		isReleaseOnlyDiff(
			RELEASE_DIFF.replace('+\t"version": "0.2.1",', '+\t"version": "0.2.1", "x": 1,')
		),
		false
	);
	assert.equal(
		isReleaseOnlyDiff(`diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -5 +5 @@
-\t\t"test": "a",
+\t\t"test": "b",
`),
		false
	);
	assert.equal(
		isReleaseOnlyDiff(`diff --git a/apps/api/src/index.ts b/apps/api/src/index.ts
--- a/apps/api/src/index.ts
+++ b/apps/api/src/index.ts
@@ -1 +1 @@
-a
+b
`),
		false
	);
	assert.equal(
		isReleaseOnlyDiff(`diff --git a/docs/releases.md b/docs/releases.md
new file mode 100644
--- /dev/null
+++ b/docs/releases.md
@@ -0,0 +1 @@
+x
`),
		false
	);
	assert.equal(isReleaseOnlyDiff(''), false);
});

async function makeRepo() {
	const dir = await mkdtemp(join(tmpdir(), 'prod-source-'));
	const git = (...args) =>
		execFileSync('git', args, {
			cwd: dir,
			encoding: 'utf8',
			env: {
				...process.env,
				GIT_AUTHOR_NAME: 't',
				GIT_AUTHOR_EMAIL: 't@example.com',
				GIT_COMMITTER_NAME: 't',
				GIT_COMMITTER_EMAIL: 't@example.com'
			}
		}).trim();
	const write = async (path, text) => {
		await mkdir(join(dir, path, '..'), { recursive: true });
		await writeFile(join(dir, path), text);
	};
	const commit = async (message, files) => {
		for (const [path, text] of Object.entries(files)) await write(path, text);
		git('add', '-A');
		git('commit', '-q', '-m', message);
		return git('rev-parse', 'HEAD');
	};
	git('init', '-q', '-b', 'prod');
	await commit('base', {
		'package.json': '{\n\t"name": "ez-mini",\n\t"version": "0.2.0",\n\t"private": true\n}\n',
		'packages/version/src/index.ts': "export const RELEASE_VERSION = '0.2.0';\n",
		'docs/releases.md': '# Releases\n',
		'apps/a.txt': 'a\n',
		'apps/b.txt': 'b\n'
	});
	git('checkout', '-q', '-b', 'dev');
	const devA = await commit('dev: change a', { 'apps/a.txt': 'a2\n' });
	await commit('dev: change b', { 'apps/b.txt': 'b2\n' });
	git('checkout', '-q', 'prod');
	// prod moves on after dev branched, as it does after a release merge, so a cherry-pick gets
	// a new parent and a new hash.
	await commit('prod: merge', { 'docs/releases.md': '# Releases\n\n## v0.2.0\n' });
	return { dir, git, commit, devA, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test('cherry-picks of dev commits plus a release bump pass', async () => {
	const repo = await makeRepo();
	try {
		const base = repo.git('rev-parse', 'prod');
		repo.git('checkout', '-q', '-b', 'release');
		repo.git('cherry-pick', repo.devA);
		const pkg = await readFile(join(repo.dir, 'package.json'), 'utf8');
		await repo.commit('release v0.2.1', {
			'package.json': pkg.replace('"0.2.0"', '"0.2.1"'),
			'packages/version/src/index.ts': "export const RELEASE_VERSION = '0.2.1';\n",
			'docs/releases.md': '# Releases\n\n## v0.2.1\n'
		});
		const head = repo.git('rev-parse', 'HEAD');
		const { results, failures } = checkProdSource({ base, head, dev: 'dev', cwd: repo.dir });
		assert.deepEqual(failures, []);
		assert.deepEqual(
			results.map((r) => r.reason),
			['cherry-pick of a dev commit', 'release version and notes only']
		);
	} finally {
		await repo.cleanup();
	}
});

test('dev itself passes and a change that is not on dev fails', async () => {
	const repo = await makeRepo();
	try {
		const base = repo.git('rev-parse', 'prod');
		const fromDev = checkProdSource({ base, head: 'dev', dev: 'dev', cwd: repo.dir });
		assert.deepEqual(fromDev.failures, []);
		assert.equal(fromDev.results.length, 2);

		repo.git('checkout', '-q', '-b', 'sneaky');
		repo.git('cherry-pick', repo.devA);
		await repo.commit('not on dev', { 'apps/b.txt': 'other\n' });
		const head = repo.git('rev-parse', 'HEAD');
		const { failures } = checkProdSource({ base, head, dev: 'dev', cwd: repo.dir });
		assert.deepEqual(
			failures.map((f) => f.subject),
			['not on dev']
		);
	} finally {
		await repo.cleanup();
	}
});

test('a merge of dev that takes dev as is passes, and any other merge fails', async () => {
	const repo = await makeRepo();
	try {
		// prod and dev both changed apps/a.txt, so the merge conflicts and is resolved to dev's files.
		await repo.commit('prod: hotfix a', { 'apps/a.txt': 'hotfix\n' });
		const prodTip = repo.git('rev-parse', 'HEAD');
		repo.git('checkout', '-q', '-b', 'release');
		try {
			repo.git('merge', '-q', '--no-ff', '--no-commit', 'dev');
		} catch {
			// conflict expected
		}
		repo.git('read-tree', '--reset', '-u', 'dev');
		repo.git('commit', '-q', '-m', 'merge dev into release');
		const head = repo.git('rev-parse', 'HEAD');
		const taken = checkProdSource({ base: prodTip, head, dev: 'dev', cwd: repo.dir });
		assert.deepEqual(taken.failures, []);
		assert.equal(taken.results.at(-1).reason, 'merge that takes dev as is');

		repo.git('checkout', '-q', '-b', 'mixed', prodTip);
		try {
			repo.git('merge', '-q', '--no-ff', '--no-commit', 'dev');
		} catch {
			// conflict expected
		}
		repo.git('read-tree', '--reset', '-u', 'dev');
		await repo.commit('merge dev with an extra change', { 'apps/b.txt': 'extra\n' });
		const mixedHead = repo.git('rev-parse', 'HEAD');
		assert.equal(repo.git('rev-list', '--parents', '-n', '1', mixedHead).split(' ').length, 3);
		const mixed = checkProdSource({ base: prodTip, head: mixedHead, dev: 'dev', cwd: repo.dir });
		assert.deepEqual(
			mixed.failures.map((f) => f.subject),
			['merge dev with an extra change']
		);
	} finally {
		await repo.cleanup();
	}
});
