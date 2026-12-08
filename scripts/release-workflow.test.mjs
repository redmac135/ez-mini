import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { load } from 'js-yaml';

const workflow = load(
	await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
);
const PROD_PUSH = "github.event_name == 'push' && github.ref == 'refs/heads/prod'";

function job(name) {
	const value = workflow.jobs[name];
	assert.ok(value, `missing job ${name}`);
	return value;
}

function needs(value) {
	return [value.needs ?? []].flat();
}

/** Every shell command the job runs, in order, with the index of its step. */
function commands(value) {
	return value.steps.flatMap((step, index) =>
		typeof step.run === 'string'
			? step.run
					.split('\n')
					.map((line) => line.trim())
					.filter((line) => line && !line.startsWith('#'))
					.map((line) => ({ step: index, line }))
			: []
	);
}

/** Returns the position of the first command `prefix` or `prefix <args>`, failing when absent. */
function find(list, prefix) {
	const index = list.findIndex(({ line }) => line === prefix || line.startsWith(`${prefix} `));
	assert.notEqual(index, -1, `missing command ${prefix}`);
	return index;
}

function assertCommandOrder(value, ...prefixes) {
	const list = commands(value);
	const positions = prefixes.map((prefix) => find(list, prefix));
	for (let index = 1; index < positions.length; index += 1) {
		assert.ok(
			positions[index - 1] < positions[index],
			`expected "${prefixes[index]}" after "${prefixes[index - 1]}"`
		);
	}
	return positions.map((position) => list[position]);
}

function checksOutAllTags(value) {
	return value.steps.some(
		(step) => step.uses?.startsWith('actions/checkout@') && step.with?.['fetch-depth'] === 0
	);
}

test('every CI run checks the release version and notes', () => {
	const checks = job('checks');
	assert.equal(checks.if, undefined);
	find(commands(checks), 'pnpm release:check');
});

test('pull requests to prod must carry an untagged release version', () => {
	const prCheck = job('release-unreleased');
	assert.equal(prCheck.if, "github.event_name == 'pull_request' && github.base_ref == 'prod'");
	assert.ok(checksOutAllTags(prCheck));
	assertCommandOrder(
		prCheck,
		'node scripts/release.mjs check',
		'node scripts/release.mjs check-tag --unreleased'
	);
});

test('only the tag job can write to the repository', () => {
	assert.deepEqual(workflow.permissions, { contents: 'read' });
	const writers = Object.entries(workflow.jobs)
		.filter(([, { permissions = {} }]) =>
			typeof permissions === 'string'
				? permissions === 'write-all'
				: Object.values(permissions).includes('write')
		)
		.map(([name]) => name);
	assert.deepEqual(writers, ['tag-release']);
	assert.deepEqual(job('deploy').permissions, { contents: 'read' });
});

test('production pushes claim the release tag without force before anything deploys', () => {
	const tag = job('tag-release');
	assert.equal(tag.if, PROD_PUSH);
	assert.deepEqual(needs(tag), ['checks']);
	assert.equal(tag.concurrency['cancel-in-progress'], false);
	assert.ok(checksOutAllTags(tag));
	assert.ok(tag.steps.every((step) => step.env === undefined));
	assertCommandOrder(
		tag,
		'node scripts/release.mjs check',
		'node scripts/release.mjs check-tag --commit "$GITHUB_SHA"',
		'git tag -a "v$VERSION" "$GITHUB_SHA"',
		'git push origin "refs/tags/v$VERSION"'
	);
	for (const { line } of commands(tag).filter(({ line }) => /^git (tag|push)\b/.test(line))) {
		assert.doesNotMatch(line, /\s(--force|-f)(\s|$)|\s\+refs\//);
	}
});

test('production deploys wait for the tag, recheck it, then deploy the Worker before the apps', () => {
	const deploy = job('deploy');
	assert.equal(deploy.if, PROD_PUSH);
	assert.ok(needs(deploy).includes('checks'));
	assert.ok(needs(deploy).includes('tag-release'));
	assert.deepEqual(deploy.concurrency, {
		group: 'production-deploy',
		'cancel-in-progress': false
	});
	assert.ok(checksOutAllTags(deploy));
	const [checkTag, worker, apps] = assertCommandOrder(
		deploy,
		'node scripts/release.mjs check-tag --commit "$GITHUB_SHA"',
		'pnpm --filter @ez/apps-api exec wrangler deploy --tag "v$VERSION"',
		"pnpm exec turbo run deploy --filter='./apps/*' --filter='!@ez/apps-api'"
	);
	assert.ok(checkTag.step < worker.step);
	assert.equal(worker.step, apps.step);
	const deployStep = deploy.steps[worker.step];
	assert.equal(deployStep.env.CLOUDFLARE_API_TOKEN, '${{ secrets.CLOUDFLARE_API_TOKEN }}');
	assert.equal(deploy.steps[checkTag.step].env, undefined);
});
