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

test('only the tag and release jobs can write to the repository', () => {
	assert.deepEqual(workflow.permissions, { contents: 'read' });
	const writers = Object.entries(workflow.jobs)
		.filter(([, { permissions = {} }]) =>
			typeof permissions === 'string'
				? permissions === 'write-all'
				: Object.values(permissions).includes('write')
		)
		.map(([name]) => name);
	assert.deepEqual(writers, ['tag-release', 'publish-release']);
	assert.deepEqual(job('tag-release').permissions, { contents: 'write' });
	assert.deepEqual(job('publish-release').permissions, { contents: 'write' });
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
	assert.ok(needs(deploy).includes('checks'));
	assert.ok(needs(deploy).includes('tag-release'));
	assert.deepEqual(deploy.concurrency, {
		group: 'production-release',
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

/**
 * Evaluates a job's `if:` the way Actions does for the constructs ci.yml uses, so the test reads
 * the real expression instead of a copy of it.
 */
function evaluateIf(expression, { results = {}, outputs = {}, cancelled = false, push = true }) {
	const js = expression
		.replace(/\s+/g, ' ')
		.replace(/!cancelled\(\)/g, () => String(!cancelled))
		.replace(/github\.event_name/g, () => JSON.stringify(push ? 'push' : 'pull_request'))
		.replace(/github\.ref/g, () => JSON.stringify(push ? 'refs/heads/prod' : 'refs/heads/dev'))
		.replace(/needs\.([\w-]+)\.result/g, (_, name) => JSON.stringify(results[name] ?? 'skipped'))
		.replace(/needs\.([\w-]+)\.outputs\.(\w+)/g, (_, name, key) =>
			JSON.stringify(outputs[`${name}.${key}`] ?? '')
		);
	assert.match(js, /^[\s\w"'/.=!&|()-]+$/, `unsupported expression: ${js}`);
	return Function(`return (${js});`)();
}

const ALL_SUCCEEDED = { checks: 'success', 'tag-release': 'success', plan: 'success' };

test('the production jobs run in this order, each waiting for what it depends on', () => {
	assert.deepEqual(needs(job('plan')), ['checks', 'tag-release']);
	assert.deepEqual(needs(job('migrate-expand')), ['checks', 'tag-release', 'plan']);
	assert.deepEqual(needs(job('deploy')), ['checks', 'tag-release', 'plan', 'migrate-expand']);
	assert.deepEqual(needs(job('verify-live')), ['deploy']);
	assert.deepEqual(needs(job('migrate-contract')), ['plan', 'deploy', 'verify-live']);
});

test('deploy runs after a skipped migrate-expand but never after a failure or a cancel', () => {
	const { if: condition } = job('deploy');
	const run = (overrides, options = {}) =>
		evaluateIf(condition, { results: { ...ALL_SUCCEEDED, ...overrides }, ...options });
	assert.equal(run({ 'migrate-expand': 'success' }), true);
	assert.equal(run({ 'migrate-expand': 'skipped' }), true);
	assert.equal(run({ 'migrate-expand': 'failure' }), false);
	assert.equal(run({ 'migrate-expand': 'cancelled' }), false);
	assert.equal(run({ 'migrate-expand': 'success' }, { cancelled: true }), false);
	assert.equal(run({ 'migrate-expand': 'skipped', plan: 'failure' }), false);
	assert.equal(run({ 'migrate-expand': 'skipped', plan: 'skipped' }), false);
	assert.equal(run({ 'migrate-expand': 'skipped', 'tag-release': 'failure' }), false);
	assert.equal(run({ 'migrate-expand': 'skipped', checks: 'failure' }), false);
	assert.equal(run({ 'migrate-expand': 'success' }, { push: false }), false);
});

test('the migration jobs are skipped when the plan finds none for their phase', () => {
	for (const [name, phase] of [
		['migrate-expand', 'expand'],
		['migrate-contract', 'contract']
	]) {
		const { if: condition } = job(name);
		const results = { ...ALL_SUCCEEDED, deploy: 'success', 'verify-live': 'success' };
		assert.equal(evaluateIf(condition, { results, outputs: { [`plan.${phase}`]: '2' } }), true);
		assert.equal(evaluateIf(condition, { results, outputs: { [`plan.${phase}`]: '0' } }), false);
	}
	assert.deepEqual(Object.keys(job('plan').outputs).sort(), ['contract', 'expand']);
});

test('both migration jobs use the approval environment and one shared non-cancelling concurrency group', () => {
	for (const name of ['migrate-expand', 'migrate-contract']) {
		assert.equal(job(name).environment, 'production-database');
	}
	const group = { group: 'production-release', 'cancel-in-progress': false };
	for (const name of ['migrate-expand', 'deploy', 'verify-live', 'migrate-contract']) {
		assert.deepEqual(job(name).concurrency, group, name);
	}
});

test('plan holds no secret, and permissions stay read-only outside the tag job', () => {
	const plan = job('plan');
	assert.ok(plan.steps.every((step) => step.env === undefined));
	assert.doesNotMatch(JSON.stringify(plan), /secrets\./);
	for (const name of ['plan', 'migrate-expand', 'deploy', 'verify-live', 'migrate-contract']) {
		assert.deepEqual(job(name).permissions, { contents: 'read' }, name);
	}
	assert.equal(job('migration-rehearsal').permissions, undefined);
});

test('SUPABASE_DB_URL appears only in the two environment jobs, in export and apply steps', () => {
	const holders = Object.entries(workflow.jobs)
		.filter(([, value]) => JSON.stringify(value).includes('SUPABASE_DB_URL'))
		.map(([name]) => name);
	assert.deepEqual(holders, ['migrate-expand', 'migrate-contract']);
	assert.ok(!JSON.stringify(workflow.env ?? {}).includes('SUPABASE_DB_URL'));
	for (const name of holders) {
		const value = job(name);
		assert.ok(!JSON.stringify(value.env ?? {}).includes('SUPABASE_DB_URL'));
		const withSecret = value.steps
			.filter((step) => JSON.stringify(step).includes('SUPABASE_DB_URL'))
			.map((step) => step.env.DATABASE_URL);
		assert.deepEqual(withSecret, [
			'${{ secrets.SUPABASE_DB_URL }}',
			'${{ secrets.SUPABASE_DB_URL }}'
		]);
		for (const step of value.steps.filter((step) => step.env?.DATABASE_URL)) {
			assert.match(step.run, /scripts\/(db-export|migrate)\.mjs/);
		}
	}
});

test('each phase exports, stores the encrypted export, then applies with that export', () => {
	for (const [name, phase] of [
		['migrate-expand', 'expand'],
		['migrate-contract', 'contract']
	]) {
		const value = job(name);
		assert.equal(value.env.PHASE, phase);
		assert.ok(checksOutAllTags(value));
		assertCommandOrder(
			value,
			'node scripts/db-export.mjs',
			'node scripts/r2-backup.mjs store --dir "$RUNNER_TEMP/backup"',
			'node scripts/migrate.mjs apply --phase "$PHASE" --backup-manifest'
		);
		const storing = value.steps.find((step) => step.run?.includes('r2-backup.mjs store'));
		assert.equal(storing.env.AWS_ACCESS_KEY_ID, '${{ secrets.R2_ACCESS_KEY_ID }}');
		assert.equal(storing.env.DATABASE_URL, undefined);
		assert.ok(!commands(value).some(({ line }) => /^(set -x|env\b|printenv)/.test(line)));
	}
});

test('verify-live waits for the deploy and polls /v1/version for up to ten minutes', () => {
	const verify = job('verify-live');
	assert.equal(verify.if, PROD_PUSH);
	const text = verify.steps.map((step) => step.run ?? '').join('\n');
	assert.match(text, /\/v1\/version/);
	assert.match(text, /DEADLINE=\$\(\(SECONDS \+ 600\)\)/);
	assert.match(text, /scripts\/release\.mjs version/);
});

test('a pull request touching migrations rehearses them on a disposable database', () => {
	const rehearsal = job('migration-rehearsal');
	assert.equal(rehearsal.if, "github.event_name == 'pull_request'");
	assert.ok(rehearsal.steps.every((step) => !JSON.stringify(step).includes('secrets.')));
	assert.ok(rehearsal.steps.some((step) => step.run?.includes('git diff --quiet')));
	find(commands(rehearsal), 'node scripts/migrate.mjs plan');
	find(commands(rehearsal), 'node --test scripts/migrate-runner.test.mjs');
});

test('once the release is live, its notes are published as a GitHub release for the existing tag', () => {
	const publish = job('publish-release');
	assert.equal(publish.if, PROD_PUSH);
	assert.deepEqual(needs(publish), ['tag-release', 'verify-live']);
	assert.ok(checksOutAllTags(publish));
	const [, , , create] = assertCommandOrder(
		publish,
		'VERSION="$(node scripts/release.mjs version)"',
		'node scripts/release.mjs check-tag --commit "$GITHUB_SHA"',
		'node scripts/release.mjs notes',
		'gh release create "v$VERSION"'
	);
	assert.match(create.line, /\s--verify-tag(\s|$)/);
	assert.doesNotMatch(create.line, /\s--target(\s|=)/);
	assert.ok(!commands(publish).some(({ line }) => /^git (tag|push)\b/.test(line)));
	const step = publish.steps[create.step];
	assert.deepEqual(step.env, { GH_TOKEN: '${{ github.token }}' });
	assert.doesNotMatch(JSON.stringify(publish), /secrets\./);
});
