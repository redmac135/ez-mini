import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const workflow = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');

/** Returns one top-level job's block from the workflow. */
function job(name) {
	const start = workflow.indexOf(`\n  ${name}:\n`);
	assert.notEqual(start, -1, `missing job ${name}`);
	const next = workflow.slice(start + 1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
	return next === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
}

function assertOrder(text, ...steps) {
	let position = -1;
	for (const step of steps) {
		const next = text.indexOf(step, position + 1);
		assert.ok(next > position, `expected "${step}" after the previous step`);
		position = next;
	}
}

test('every CI run checks the release version and notes', () => {
	assert.match(job('checks'), /pnpm release:check/);
});

test('pull requests to prod must carry an untagged release version', () => {
	const prCheck = job('release-unreleased');
	assert.match(prCheck, /github\.base_ref == 'prod'/);
	assert.match(prCheck, /fetch-depth: 0/);
	assertOrder(prCheck, 'release.mjs check', 'release.mjs check-tag --unreleased');
});

test('production deploys check the release tag, then deploy the Worker before the apps', () => {
	const deploy = job('deploy');
	assert.match(deploy, /needs: checks/);
	assert.match(deploy, /github\.ref == 'refs\/heads\/prod'/);
	assert.match(deploy, /contents: read/);
	assert.doesNotMatch(deploy, /contents: write/);
	assert.match(deploy, /cancel-in-progress: false/);
	assertOrder(
		deploy,
		'fetch-depth: 0',
		'release.mjs check-tag --commit "$GITHUB_SHA"',
		'CLOUDFLARE_API_TOKEN repository secret is required',
		'--filter @ez/apps-api exec wrangler deploy --tag "v$VERSION"',
		"--filter='!@ez/apps-api'"
	);
});

test('only the tag job can write, and it tags the deployed commit after deploy', () => {
	const tag = job('tag-release');
	assert.match(tag, /needs: deploy/);
	assert.match(tag, /github\.ref == 'refs\/heads\/prod'/);
	assert.equal(workflow.match(/contents: write/g)?.length, 1);
	assert.match(tag, /contents: write/);
	assertOrder(
		tag,
		'release.mjs check-tag --commit "$GITHUB_SHA"',
		'git tag -a "v$VERSION" "$GITHUB_SHA"',
		'git push origin "refs/tags/v$VERSION"'
	);
	assert.doesNotMatch(tag, /--force|-f /);
});
