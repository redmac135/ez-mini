import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from 'js-yaml';

async function readWorkflow(name) {
	return load(await readFile(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8'));
}

const ci = await readWorkflow('ci.yml');
const checksWorkflow = await readWorkflow('checks.yml');
const release = await readWorkflow('release.yml');
const windows = await readWorkflow('blank-windows.yml');
const HEAD_SHA = '${{ needs.cut.outputs.sha }}';

function job(workflow, name) {
	const value = workflow.jobs[name];
	assert.ok(value, `missing job ${name}`);
	return value;
}

const releaseJob = (name) => job(release, name);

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

function checkouts(value) {
	return (value.steps ?? []).filter((step) => step.uses?.startsWith('actions/checkout@'));
}

function writers(workflow) {
	return Object.entries(workflow.jobs)
		.filter(([, { permissions = {} }]) =>
			typeof permissions === 'string'
				? permissions === 'write-all'
				: Object.values(permissions).includes('write')
		)
		.map(([name]) => name);
}

/**
 * Evaluates a job's `if:` the way Actions does for the constructs release.yml uses, so the test
 * reads the real expression instead of a copy of it.
 */
function evaluateIf(expression, { results = {}, outputs = {} }) {
	const js = expression
		.replace(/\s+/g, ' ')
		.replace(/always\(\)/g, 'true')
		.replace(/needs\.([\w-]+)\.result/g, (_, name) => JSON.stringify(results[name] ?? 'skipped'))
		.replace(/needs\.([\w-]+)\.outputs\.(\w+)/g, (_, name, key) =>
			JSON.stringify(outputs[`${name}.${key}`] ?? '')
		);
	assert.match(js, /^[\s\w"'/.=!&|()-]+$/, `unsupported expression: ${js}`);
	return Function(`return (${js});`)();
}

test('CI checks dev and pull requests, and runs nothing for prod', () => {
	assert.deepEqual(ci.on, {
		pull_request: { 'branches-ignore': ['prod'] },
		push: { branches: ['dev'] }
	});
	assert.deepEqual(ci.permissions, { contents: 'read' });
	assert.equal(job(ci, 'checks').uses, './.github/workflows/checks.yml');
	assert.deepEqual(writers(ci), []);
	assert.doesNotMatch(JSON.stringify(ci), /secrets\.|refs\/heads\/prod/);
});

test('the shared checks run the release check and the whole suite, each suite once', () => {
	assert.ok(checksWorkflow.on.workflow_call);
	assert.deepEqual(Object.keys(checksWorkflow.jobs).sort(), ['e2e', 'verify']);
	for (const name of ['verify', 'e2e']) {
		const value = job(checksWorkflow, name);
		assert.deepEqual(value.permissions, { contents: 'read' }, name);
		const [checkout] = checkouts(value);
		assert.equal(checkout.with.ref, '${{ inputs.ref }}', name);
		assert.equal(checkout.with['persist-credentials'], false, name);
	}
	const verify = job(checksWorkflow, 'verify');
	assertCommandOrder(
		verify,
		'pnpm install --frozen-lockfile',
		'pnpm release:check',
		'pnpm check',
		'pnpm lint',
		'pnpm test',
		'pnpm test-storybook',
		'pnpm build',
		'pnpm build-storybook'
	);
	const e2e = job(checksWorkflow, 'e2e');
	assert.deepEqual(e2e.strategy.matrix.shard, [1, 2]);
	assertCommandOrder(e2e, 'pnpm install --frozen-lockfile', 'pnpm test:e2e');
	// pnpm test already runs every package's unit tests, the account and auth suites included.
	const all = Object.values(checksWorkflow.jobs).flatMap((value) => commands(value));
	assert.equal(
		all.filter(({ line }) => line.startsWith('pnpm test:account-flow')).length,
		0,
		'test:account-flow repeats suites that pnpm test runs'
	);
	for (const suite of ['pnpm test', 'pnpm test-storybook', 'pnpm test:e2e']) {
		assert.equal(
			all.filter(({ line }) => line === suite || line.startsWith(`${suite} `)).length,
			1,
			`${suite} runs once`
		);
	}
	assert.doesNotMatch(JSON.stringify(checksWorkflow), /secrets\./);
});

test('a release is a manual run, never pull_request_target', () => {
	assert.deepEqual(Object.keys(release.on), ['workflow_dispatch']);
	assert.deepEqual(Object.keys(release.on.workflow_dispatch.inputs), ['branch']);
	assert.deepEqual(release.permissions, { contents: 'read' });
	assert.doesNotMatch(JSON.stringify(release), /github\.event\.pull_request|pull_request_target/);
});

test('cut runs only from dev, checks the release, then creates the branch and its pull request', () => {
	const cut = releaseJob('cut');
	assert.deepEqual(needs(cut), []);
	assert.equal(cut.steps[0].uses, undefined);
	assert.match(cut.steps[0].run, /"\$GITHUB_REF" != "refs\/heads\/dev"/);
	assert.deepEqual(cut.permissions, { contents: 'write', 'pull-requests': 'write' });
	const [checkout] = checkouts(cut);
	assert.equal(checkout.with.ref, 'dev');
	const [, , , , push, list, create] = assertCommandOrder(
		cut,
		'node scripts/release.mjs check',
		'node scripts/release.mjs check-tag --unreleased',
		'node scripts/prod-pr-source.mjs --head-ref "$BRANCH" --base origin/prod --head "$SHA"',
		'node scripts/release.mjs check-merge --prod origin/prod --head "$SHA"',
		'git push origin "$SHA:refs/heads/$BRANCH"',
		'PR="$(gh api "repos/$REPOSITORY/pulls?state=open&base=prod&head=$OWNER:$BRANCH"',
		'PR="$(gh api "repos/$REPOSITORY/pulls" -f title="Release v$VERSION"'
	);
	assert.doesNotMatch(push.line, /\s(--force|-f)(\s|$)|\s\+/);
	assert.equal(list.step, create.step);
	assert.match(create.line, /-f base=prod/);
	assert.match(
		JSON.stringify(cut),
		/BRANCH=\\"release\/v\$\(node scripts\/release\.mjs version\)\\"/
	);
	assert.deepEqual(Object.keys(cut.outputs).sort(), ['branch', 'pr', 'sha', 'version']);
});

test('every release job builds the cut commit; cut reads dev and rollback reads prod', () => {
	const refs = { cut: 'dev', rollback: 'prod' };
	for (const [name, value] of Object.entries(release.jobs)) {
		for (const checkout of checkouts(value)) {
			assert.equal(checkout.with.ref, refs[name] ?? HEAD_SHA, name);
			assert.equal(checkout.with['fetch-depth'], 0, name);
			if (!['cut', 'tag'].includes(name)) {
				assert.equal(checkout.with['persist-credentials'], false, name);
			}
		}
	}
	const checks = releaseJob('checks');
	assert.equal(checks.uses, './.github/workflows/checks.yml');
	assert.deepEqual(checks.with, { ref: HEAD_SHA, cache: false });
	assert.deepEqual(needs(checks), ['cut']);
	const installer = releaseJob('windows');
	assert.equal(installer.uses, './.github/workflows/blank-windows.yml');
	assert.deepEqual(installer.with, { ref: HEAD_SHA, cache: false });
	assert.deepEqual(needs(installer), ['cut']);
});

test('the release jobs run in order, each waiting for what it depends on', () => {
	assert.deepEqual(needs(releaseJob('plan')), ['cut']);
	assert.deepEqual(needs(releaseJob('approve')), ['cut', 'checks', 'plan']);
	assert.deepEqual(needs(releaseJob('deploy')), ['cut', 'approve']);
	assert.deepEqual(needs(releaseJob('verify-live')), ['cut', 'deploy']);
	assert.deepEqual(needs(releaseJob('promote')), ['cut', 'verify-live']);
	assert.deepEqual(needs(releaseJob('tag')), ['cut', 'promote']);
	assert.deepEqual(needs(releaseJob('installers')), ['cut', 'windows', 'tag']);
	assert.deepEqual(needs(releaseJob('migrate-contract')), ['cut', 'plan', 'promote']);
	assert.deepEqual(needs(releaseJob('rollback')), ['cut', 'deploy', 'verify-live', 'promote']);
});

test('approval comes first, then a recheck, then the expand migrations', () => {
	const approve = releaseJob('approve');
	assert.equal(approve.environment, 'production-database');
	assert.equal(approve.env.PHASE, 'expand');
	const [recheck, , , migrate] = assertCommandOrder(
		approve,
		'node scripts/release.mjs check-tag --unreleased',
		'node scripts/release.mjs check-merge --prod origin/prod --head "$HEAD_SHA"',
		'node scripts/db-export.mjs',
		'node scripts/migrate.mjs apply --phase "$PHASE" --backup-manifest'
	);
	assert.ok(recheck.step < migrate.step);
	assert.match(approve.steps[recheck.step].run, /"open \$HEAD_SHA"/);
	for (const step of approve.steps.filter((entry) => JSON.stringify(entry).includes('secrets.'))) {
		assert.equal(step.if, "env.EXPAND != '0'");
	}
});

test('the deploy sends the Worker before the apps and holds no database secret', () => {
	const deploy = releaseJob('deploy');
	const [worker, apps] = assertCommandOrder(
		deploy,
		'pnpm --filter @ez/apps-api exec wrangler deploy --tag "v$VERSION"',
		"pnpm exec turbo run deploy --filter='./apps/*' --filter='!@ez/apps-api'"
	);
	assert.equal(worker.step, apps.step);
	assert.equal(
		deploy.steps[worker.step].env.CLOUDFLARE_API_TOKEN,
		'${{ secrets.CLOUDFLARE_API_TOKEN }}'
	);
	assert.deepEqual(deploy.permissions, { contents: 'read' });
	assert.equal(deploy.if, undefined);
});

test('verify-live polls /v1/version for up to ten minutes', () => {
	const text = releaseJob('verify-live')
		.steps.map((step) => step.run ?? '')
		.join('\n');
	assert.match(text, /\/v1\/version/);
	assert.match(text, /DEADLINE=\$\(\(SECONDS \+ 600\)\)/);
});

test('only cut, promote, tag, installers and rollback can write, and promote runs no code', () => {
	assert.deepEqual(writers(release), ['cut', 'promote', 'tag', 'installers', 'rollback']);
	assert.deepEqual(releaseJob('rollback').permissions, {
		contents: 'read',
		'pull-requests': 'read',
		statuses: 'write'
	});
	const promote = releaseJob('promote');
	assert.deepEqual(promote.permissions, {
		contents: 'write',
		'pull-requests': 'write',
		statuses: 'write'
	});
	assert.equal(checkouts(promote).length, 0);
	const [status, merge] = assertCommandOrder(
		promote,
		'gh api "repos/$REPOSITORY/statuses/$HEAD_SHA"',
		'if ! gh api -X PUT "repos/$REPOSITORY/pulls/$PR_NUMBER/merge"'
	);
	assert.match(status.line, /context="Release deployed"/);
	assert.match(merge.line, /merge_method=merge/);
	assert.match(merge.line, /sha="\$HEAD_SHA"/);
	assert.deepEqual(releaseJob('tag').permissions, { contents: 'write' });
});

test('the deployed commit is tagged without force, then published without creating a tag', () => {
	const tag = releaseJob('tag');
	const [, , push, create] = assertCommandOrder(
		tag,
		'node scripts/release.mjs check-tag --commit "$HEAD_SHA"',
		'git tag -a "v$VERSION" "$HEAD_SHA"',
		'git push origin "refs/tags/v$VERSION"',
		'gh release create "v$VERSION"'
	);
	assert.doesNotMatch(push.line, /\s(--force|-f)(\s|$)|\s\+refs\//);
	assert.match(create.line, /\s--verify-tag(\s|$)/);
	assert.doesNotMatch(create.line, /\s--target(\s|=)/);
});

test('the tested Windows installer is what the release gets, and it holds nothing else up', () => {
	const build = job(windows, 'windows');
	assert.deepEqual(Object.keys(windows.on), ['workflow_call']);
	assert.doesNotMatch(JSON.stringify(windows), /secrets\./);
	assert.deepEqual(build.permissions, { contents: 'read' });
	const [checkout] = checkouts(build);
	assert.equal(checkout.with.ref, '${{ inputs.ref }}');
	assert.equal(checkout.with['persist-credentials'], false);
	assertCommandOrder(
		build,
		'pnpm install --frozen-lockfile',
		'pnpm --filter @ez/apps-blank tauri build --bundles nsis -- --locked',
		'Start-Process ./Blank-windows-setup.exe /S -Wait',
		'pnpm --filter @ez/apps-blank test:native'
	);
	const artifact = build.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));

	const installers = releaseJob('installers');
	assert.deepEqual(installers.permissions, { contents: 'write' });
	assert.equal(checkouts(installers).length, 0);
	const download = installers.steps.find((step) =>
		step.uses?.startsWith('actions/download-artifact@')
	);
	assert.equal(download.with.name, artifact.with.name);
	assertCommandOrder(installers, `gh release upload "v$VERSION" ${artifact.with.path}`);

	for (const [name, value] of Object.entries(release.jobs)) {
		if (name !== 'installers') assert.ok(!needs(value).includes('windows'), name);
	}
});

test('contract migrations wait for promote and a second approval, and only when planned', () => {
	const contract = releaseJob('migrate-contract');
	assert.equal(contract.environment, 'production-database');
	assert.equal(contract.env.PHASE, 'contract');
	const results = { plan: 'success', promote: 'success' };
	assert.equal(evaluateIf(contract.if, { results, outputs: { 'plan.contract': '1' } }), true);
	assert.equal(evaluateIf(contract.if, { results, outputs: { 'plan.contract': '0' } }), false);
	assertCommandOrder(
		contract,
		'node scripts/db-export.mjs',
		'node scripts/r2-backup.mjs store --dir "$RUNNER_TEMP/backup"',
		'node scripts/migrate.mjs apply --phase "$PHASE" --backup-manifest'
	);
});

test('a failed or cancelled deploy, verify or merge restores prod; anything else does not', () => {
	const { if: condition } = releaseJob('rollback');
	const run = (results) => evaluateIf(condition, { results });
	const live = { deploy: 'success', 'verify-live': 'success', promote: 'success' };
	assert.equal(run(live), false);
	assert.equal(run({ deploy: 'skipped', 'verify-live': 'skipped', promote: 'skipped' }), false);
	for (const name of ['deploy', 'verify-live', 'promote']) {
		for (const result of ['failure', 'cancelled']) {
			assert.equal(run({ ...live, [name]: result }), true, `${name} ${result}`);
		}
	}
});

test('rollback skips a merged pull request and redeploys prod apps before its Worker', () => {
	const rollback = releaseJob('rollback');
	assert.match(rollback.steps[0].run, /--jq \.merged/);
	const red = rollback.steps[1];
	assert.match(red.run, /statuses\/\$HEAD_SHA" -f state=failure -f context="Release deployed"/);
	assert.equal(red['continue-on-error'], true);
	for (const step of rollback.steps.slice(1)) {
		assert.equal(step.if, "steps.merged.outputs.merged != 'true'");
	}
	assertCommandOrder(
		rollback,
		"pnpm exec turbo run deploy --filter='./apps/*' --filter='!@ez/apps-api'",
		'pnpm --filter @ez/apps-api exec wrangler deploy --tag "v$VERSION"'
	);
	assert.match(JSON.stringify(rollback), /\/v1\/version/);
});

test('one release at a time: every production job shares a non-cancelling group', () => {
	const group = { group: 'production-release', 'cancel-in-progress': false };
	for (const name of [
		'approve',
		'deploy',
		'verify-live',
		'promote',
		'migrate-contract',
		'rollback'
	]) {
		assert.deepEqual(releaseJob(name).concurrency, group, name);
	}
});

test('SUPABASE_DB_URL appears only in the two approval jobs, in export and apply steps', () => {
	const holders = Object.entries(release.jobs)
		.filter(([, value]) => JSON.stringify(value).includes('SUPABASE_DB_URL'))
		.map(([name]) => name);
	assert.deepEqual(holders, ['approve', 'migrate-contract']);
	for (const name of holders) {
		const value = releaseJob(name);
		assert.ok(!JSON.stringify(value.env ?? {}).includes('SUPABASE_DB_URL'));
		for (const step of value.steps.filter((entry) => entry.env?.DATABASE_URL)) {
			assert.equal(step.env.DATABASE_URL, '${{ secrets.SUPABASE_DB_URL }}');
			assert.match(step.run, /scripts\/(db-export|migrate)\.mjs/);
		}
	}
	for (const name of ['cut', 'plan']) {
		assert.doesNotMatch(JSON.stringify(releaseJob(name)), /secrets\./, name);
	}
});

test('a pull request touching migrations rehearses them on a disposable database', () => {
	const rehearsal = job(ci, 'migration-rehearsal');
	assert.equal(rehearsal.if, "github.event_name == 'pull_request'");
	assert.ok(rehearsal.steps.every((step) => !JSON.stringify(step).includes('secrets.')));
	find(commands(rehearsal), 'node scripts/migrate.mjs plan');
	find(commands(rehearsal), 'node --test scripts/migrate-runner.test.mjs');
});

/**
 * Runs the promote job's merge step with bash, as Actions does, against a fake `gh` that logs
 * every call and fails the merge when MOCK_MERGE_FAILS is set.
 */
async function runPromote({ mergeFails }) {
	const dir = await mkdtemp(join(tmpdir(), 'promote-'));
	try {
		const log = join(dir, 'gh.log');
		const gh = join(dir, 'gh');
		await writeFile(
			gh,
			[
				'#!/usr/bin/env bash',
				'printf "%s\\n" "$*" >> "$GH_LOG"',
				'case "$*" in *"/merge"*) [ -n "$MOCK_MERGE_FAILS" ] && exit 1 ;; esac',
				'exit 0',
				''
			].join('\n')
		);
		await chmod(gh, 0o755);
		const step = releaseJob('promote').steps.find((entry) =>
			entry.run?.includes('/pulls/$PR_NUMBER/merge')
		);
		const result = spawnSync('bash', ['-e', '-c', step.run], {
			encoding: 'utf8',
			env: {
				PATH: `${dir}:${process.env.PATH}`,
				GH_LOG: log,
				MOCK_MERGE_FAILS: mergeFails ? '1' : '',
				REPOSITORY: 'owner/repo',
				PR_NUMBER: '7',
				HEAD_SHA: 'abc123',
				VERSION: '1.2.3'
			}
		});
		const calls = (await readFile(log, 'utf8')).trim().split('\n');
		return { status: result.status, calls };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

const statusOf = (call) =>
	/statuses\/abc123/.test(call)
		? /state=(\w+)/.exec(call)[1]
		: /\/merge/.test(call)
			? 'merge'
			: call;

test('promote: Release deployed ends green only after the merge goes through', async () => {
	const { status, calls } = await runPromote({ mergeFails: false });
	assert.equal(status, 0);
	assert.deepEqual(calls.map(statusOf), ['success', 'merge', 'success']);
	assert.match(calls[1], /-f sha=abc123/);
	assert.match(calls[2], /merged into prod/);
});

test('promote: a merge that fails turns Release deployed red and fails the job', async () => {
	const { status, calls } = await runPromote({ mergeFails: true });
	assert.equal(status, 1);
	assert.deepEqual(calls.map(statusOf), ['success', 'merge', 'failure']);
	assert.ok(calls.every((call) => /context=Release deployed/.test(call) || /\/merge/.test(call)));
});
