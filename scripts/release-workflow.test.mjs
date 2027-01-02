import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from 'js-yaml';

async function readWorkflow(name) {
	return load(await readFile(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8'));
}

const ci = await readWorkflow('ci.yml');
const checksWorkflow = await readWorkflow('checks.yml');
const release = await readWorkflow('release.yml');
const rollBack = await readWorkflow('rollback.yml');
const windows = await readWorkflow('blank-windows.yml');
const backup = await readWorkflow('backup.yml');
const reportFailure = await readWorkflow('report-failure.yml');
const ios = await readWorkflow('iphone.yml');
const checkLive = await readWorkflow('check-live.yml');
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
	assert.deepEqual(Object.keys(checksWorkflow.jobs).sort(), ['e2e', 'offline', 'verify']);
	for (const name of ['verify', 'e2e', 'offline']) {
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
	// Every browser on an iPhone is Safari's engine underneath.
	const browser = ['chromium', 'webkit'];
	assert.deepEqual(e2e.strategy.matrix, { browser, shard: [1, 2] });
	assert.deepEqual(job(checksWorkflow, 'offline').strategy.matrix, { browser });
	assertCommandOrder(e2e, 'pnpm install --frozen-lockfile', 'pnpm test:e2e');
	assertCommandOrder(
		job(checksWorkflow, 'offline'),
		'pnpm install --frozen-lockfile',
		'pnpm build:offline',
		'pnpm test:offline'
	);
	// pnpm test already runs every package's unit tests, the account and auth suites included.
	const all = Object.values(checksWorkflow.jobs).flatMap((value) => commands(value));
	assert.equal(
		all.filter(({ line }) => line.startsWith('pnpm test:account-flow')).length,
		0,
		'test:account-flow repeats suites that pnpm test runs'
	);
	for (const suite of ['pnpm test', 'pnpm test-storybook', 'pnpm test:e2e', 'pnpm test:offline']) {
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
	for (const [name, file] of [
		['windows', 'blank-windows.yml'],
		['iphone', 'iphone.yml']
	]) {
		const app = releaseJob(name);
		assert.equal(app.uses, `./.github/workflows/${file}`);
		assert.deepEqual(app.with, { ref: HEAD_SHA, cache: false });
		assert.deepEqual(needs(app), ['cut']);
	}
});

test('the release jobs run in order, each waiting for what it depends on', () => {
	assert.deepEqual(needs(releaseJob('plan')), ['cut']);
	assert.deepEqual(needs(releaseJob('approve')), ['cut', 'checks', 'plan', 'windows', 'iphone']);
	assert.deepEqual(needs(releaseJob('deploy')), ['cut', 'approve']);
	assert.deepEqual(needs(releaseJob('verify')), ['cut', 'deploy']);
	assert.deepEqual(needs(releaseJob('promote')), ['cut', 'deploy', 'verify']);
	assert.deepEqual(needs(releaseJob('tag')), ['cut', 'promote']);
	assert.deepEqual(needs(releaseJob('testflight')), ['iphone', 'promote']);
	assert.deepEqual(needs(releaseJob('migrate-contract')), ['cut', 'plan', 'tag']);
	assert.deepEqual(needs(releaseJob('rollback')), [
		'cut',
		'approve',
		'deploy',
		'verify',
		'promote'
	]);
});

/**
 * Plays a release through the real `needs` and `if` of every job. `results` sets how a job that
 * runs ends; the rest succeed. Returns the jobs that ran, in order.
 */
function playRelease(results = {}, { contract = '0' } = {}) {
	const ended = {};
	const ran = [];
	const waiting = new Set(Object.keys(release.jobs));
	while (waiting.size) {
		const ready = [...waiting].filter((name) =>
			needs(releaseJob(name)).every((need) => ended[need])
		);
		assert.ok(ready.length, `jobs wait for each other: ${[...waiting].join(', ')}`);
		for (const name of ready) {
			const { if: condition } = releaseJob(name);
			const succeeded = needs(releaseJob(name)).every((need) => ended[need] === 'success');
			const runs =
				(succeeded || /always\(\)/.test(condition ?? '')) &&
				(!condition ||
					evaluateIf(condition, { results: ended, outputs: { 'plan.contract': contract } }));
			ended[name] = runs ? (results[name] ?? 'success') : 'skipped';
			if (runs) ran.push(name);
			waiting.delete(name);
		}
	}
	return ran;
}

const BEFORE_APPROVAL = ['cut', 'checks', 'windows', 'iphone', 'plan'];

test('nothing reaches production or GitHub releases before every check, both apps and approval', () => {
	const live = [...BEFORE_APPROVAL, 'approve', 'deploy', 'verify', 'promote', 'tag', 'testflight'];
	assert.deepEqual(playRelease(), live);
	assert.deepEqual(playRelease({}, { contract: '1' }), [...live, 'migrate-contract']);
	for (const name of ['checks', 'windows', 'iphone', 'plan']) {
		assert.deepEqual(playRelease({ [name]: 'failure' }), BEFORE_APPROVAL, name);
	}
	for (const result of ['failure', 'cancelled']) {
		assert.deepEqual(playRelease({ approve: result }), [...BEFORE_APPROVAL, 'approve'], result);
	}
});

test('a release that fails after approval is restored, and never published or contracted', () => {
	const contract = { contract: '1' };
	const approved = [...BEFORE_APPROVAL, 'approve', 'deploy'];
	assert.deepEqual(playRelease({ deploy: 'failure' }, contract), [...approved, 'rollback']);
	assert.deepEqual(playRelease({ verify: 'failure' }, contract), [
		...approved,
		'verify',
		'rollback'
	]);
	assert.deepEqual(playRelease({ promote: 'failure' }, contract), [
		...approved,
		'verify',
		'promote',
		'rollback'
	]);
	// Already live and merged: nothing to restore, and the contract migrations wait for a re-run.
	const live = [...approved, 'verify', 'promote', 'tag', 'testflight'];
	assert.deepEqual(playRelease({ tag: 'failure' }, contract), live);
	// Apple refusing the app changes nothing for the websites.
	assert.deepEqual(playRelease({ testflight: 'failure' }, contract), [...live, 'migrate-contract']);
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

test('only jobs in the production environment, which accepts dev alone, hold the deploy key', async () => {
	const files = await readdir(new URL('../.github/workflows/', import.meta.url));
	let holders = 0;
	for (const file of files) {
		for (const [name, value] of Object.entries((await readWorkflow(file)).jobs)) {
			if (!JSON.stringify(value).includes('CLOUDFLARE_API_TOKEN')) continue;
			assert.equal(value.environment, 'production', `${file}: ${name}`);
			holders += 1;
		}
	}
	assert.ok(holders >= 2);
});

test('every action is pinned to a commit, because its owner can move a tag', async () => {
	const files = await readdir(new URL('../.github/workflows/', import.meta.url));
	for (const file of files) {
		const text = await readFile(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8');
		for (const [, action] of text.matchAll(/^\s*(?:- )?uses: (\S.*)$/gm)) {
			if (action.startsWith('./')) continue;
			assert.match(action, /^[\w./-]+@[0-9a-f]{40} # \S+$/, file);
		}
	}
});

test('promote polls /v1/version for up to ten minutes before it merges', () => {
	const [verify, merge] = releaseJob('promote').steps;
	assert.match(verify.run, /\/v1\/version/);
	assert.match(verify.run, /DEADLINE=\$\(\(SECONDS \+ 600\)\)/);
	assert.deepEqual(Object.keys(verify.env), ['VERSION']);
	assert.match(merge.run, /\/pulls\/\$PR_NUMBER\/merge/);
	assert.ok([verify, merge].every((step) => !step.if && !step['continue-on-error']));
});

test('only cut, promote, tag and rollback can write, and promote runs no code', () => {
	assert.deepEqual(writers(release), ['cut', 'promote', 'tag', 'rollback']);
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

test('the Windows installer that was tested is published with the release', () => {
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

	// A re-run after a failed test uploads again, and the file outlasts the 30 days approval can wait.
	assert.equal(artifact.with.overwrite, true);
	assert.ok(artifact.with['retention-days'] > 30);

	const tag = releaseJob('tag');
	const download = tag.steps.findIndex((step) =>
		step.uses?.startsWith('actions/download-artifact@')
	);
	assert.equal(tag.steps[download].with.name, artifact.with.name);
	assert.equal(tag.steps[download].with.path, '${{ runner.temp }}/installers');
	const [create] = assertCommandOrder(tag, 'gh release create "v$VERSION"');
	assert.ok(download < create.step);
	assert.ok(create.line.includes(`"$RUNNER_TEMP/installers/${artifact.with.path}"`));
});

test('the iPhone apps are tested and built without a secret, and signed with nothing else beside the key', () => {
	assert.deepEqual(Object.keys(ios.on), ['workflow_call']);
	assert.doesNotMatch(JSON.stringify(ios), /secrets\./);
	// Each app on its own, so one that fails does not hold up the others.
	const iphones = {
		'fail-fast': false,
		matrix: { app: ['blank', 'connect', 'journey', 'repeat'] }
	};
	for (const name of ['simulator', 'build']) {
		const value = job(ios, name);
		assert.deepEqual(value.permissions, { contents: 'read' }, name);
		assert.deepEqual(value.strategy, iphones, name);
		const [checkout] = checkouts(value);
		assert.equal(checkout.with.ref, '${{ inputs.ref }}', name);
		assert.equal(checkout.with['persist-credentials'], false, name);
	}
	assertCommandOrder(
		job(ios, 'simulator'),
		'pnpm install --frozen-lockfile',
		'pnpm --filter @ez/apps-${{ matrix.app }} tauri ios build --debug --target aarch64-sim',
		'pnpm --filter @ez/apps-${{ matrix.app }} test:ios'
	);
	const artifact = job(ios, 'build').steps.find((step) =>
		step.uses?.startsWith('actions/upload-artifact@')
	);
	assert.equal(artifact.with.overwrite, true);
	assert.ok(artifact.with['retention-days'] > 30);

	const send = releaseJob('testflight');
	assert.equal(send.environment, 'testflight');
	assert.deepEqual(send.strategy, iphones);
	assert.deepEqual(send.permissions, {});
	// The app that was built, and no code from the repository or a registry.
	assert.deepEqual(
		send.steps.flatMap((step) => step.uses?.split('@')[0] ?? []),
		['actions/download-artifact']
	);
	assert.equal(send.steps[1].with.name, artifact.with.name);
	assert.doesNotMatch(JSON.stringify(send), /pnpm|npm|node |brew|curl/);
	const holders = Object.entries(release.jobs)
		.filter(([, value]) => JSON.stringify(value).includes('APPLE_'))
		.map(([name]) => name);
	assert.deepEqual(holders, ['testflight']);
	// Without a key there is nothing to send, and the release is still whole.
	for (const step of send.steps.slice(1)) {
		assert.equal(step.if, "steps.key.outputs.set == 'true'");
	}
});

test('contract migrations wait for the published release and a second approval, and only when planned', () => {
	const contract = releaseJob('migrate-contract');
	assert.equal(contract.environment, 'production-database');
	assert.equal(contract.env.PHASE, 'contract');
	const results = { plan: 'success', tag: 'success' };
	assert.equal(evaluateIf(contract.if, { results, outputs: { 'plan.contract': '1' } }), true);
	assert.equal(evaluateIf(contract.if, { results, outputs: { 'plan.contract': '0' } }), false);
	assertCommandOrder(
		contract,
		'node scripts/db-export.mjs',
		'node scripts/r2-backup.mjs store --dir "$RUNNER_TEMP/backup"',
		'node scripts/migrate.mjs apply --phase "$PHASE" --backup-manifest'
	);
});

test('a failed or cancelled deploy or merge restores prod, but never before approval', () => {
	const { if: condition } = releaseJob('rollback');
	const run = (results) => evaluateIf(condition, { results });
	const live = { approve: 'success', deploy: 'success', verify: 'success', promote: 'success' };
	assert.equal(run(live), false);
	for (const name of ['deploy', 'verify', 'promote']) {
		for (const result of ['failure', 'cancelled']) {
			assert.equal(run({ ...live, [name]: result }), true, `${name} ${result}`);
		}
	}
	for (const result of ['skipped', 'cancelled']) {
		assert.equal(run({ approve: 'cancelled', deploy: result, promote: result }), false, result);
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

test('the live apps are opened in a browser, without a secret, before anything is merged', () => {
	const verify = releaseJob('verify');
	assertCommandOrder(verify, 'pnpm exec playwright install', 'pnpm test:live');
	assert.deepEqual(verify.permissions, { contents: 'read' });
	assert.doesNotMatch(JSON.stringify(verify), /secrets\./);
	for (const step of verify.steps.filter((entry) => entry.run)) {
		assert.ok(!step.if && !step['continue-on-error']);
	}
});

test('Roll back is a manual run from dev that checks the older release before it deploys it', () => {
	assert.deepEqual(Object.keys(rollBack.on), ['workflow_dispatch']);
	assert.deepEqual(rollBack.permissions, { contents: 'read' });
	assert.deepEqual(writers(rollBack), []);
	const pick = job(rollBack, 'pick');
	assert.match(pick.steps[0].run, /refs\/heads\/dev/);
	assert.doesNotMatch(JSON.stringify(pick), /secrets\./);
	// `tee` would hide a refusal without pipefail, which only an explicit bash sets.
	assert.equal(pick.steps.find((step) => step.id === 'pick').shell, 'bash');
	const redeploy = job(rollBack, 'redeploy');
	assert.deepEqual(needs(redeploy), ['pick']);
	assert.equal(redeploy.if, undefined);
	assert.equal(checkouts(redeploy)[0].with.ref, '${{ needs.pick.outputs.sha }}');
	assert.deepEqual(redeploy.concurrency, {
		group: 'production-release',
		'cancel-in-progress': false
	});
	assertCommandOrder(
		redeploy,
		"pnpm exec turbo run deploy --filter='./apps/*' --filter='!@ez/apps-api'",
		'pnpm --filter @ez/apps-api exec wrangler deploy --tag "v$VERSION"'
	);
});

test('one release at a time: every production job shares a non-cancelling group', () => {
	const group = { group: 'production-release', 'cancel-in-progress': false };
	for (const name of ['approve', 'deploy', 'verify', 'promote', 'migrate-contract', 'rollback']) {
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

test('every backup is tried with a restore before it is stored, the nightly one included', () => {
	const exports = [releaseJob('approve'), releaseJob('migrate-contract'), job(backup, 'backup')];
	for (const value of exports) {
		const [dump, store] = assertCommandOrder(
			value,
			'node scripts/db-export.mjs',
			'node scripts/r2-backup.mjs store'
		);
		assert.match(dump.line, / --verify /);
		assert.ok(dump.step < store.step);
	}
});

test('the nightly backup runs unattended, with its own secrets, and deletes only after storing', () => {
	assert.deepEqual(Object.keys(backup.on).sort(), ['schedule', 'workflow_dispatch']);
	assert.equal(backup.on.schedule.length, 1);
	assert.deepEqual(backup.permissions, { contents: 'read' });
	const nightly = job(backup, 'backup');
	assert.equal(nightly.environment, 'nightly-backup');
	assertCommandOrder(
		nightly,
		'node scripts/db-export.mjs',
		'node scripts/r2-backup.mjs store --dir "$RUNNER_TEMP/backup" --phase nightly',
		'node scripts/r2-backup.mjs photos',
		'node scripts/r2-backup.mjs prune'
	);
	assert.ok(nightly.steps.every((step) => !step.if && !step['continue-on-error']));
	// Production's own database secret can write; this job must not hold it.
	assert.doesNotMatch(JSON.stringify(backup), /SUPABASE_DB_URL|CLOUDFLARE_API_TOKEN/);
	for (const checkout of checkouts(nightly)) {
		assert.equal(checkout.with['persist-credentials'], false);
	}
});

test('a failed night is reported, by a job that runs no code from the repository', () => {
	const report = job(backup, 'report');
	assert.deepEqual(needs(report), ['backup']);
	assert.equal(report.if, 'always()');
	assert.equal(report.uses, './.github/workflows/report-failure.yml');
	assert.equal(report.with.failed, "${{ needs.backup.result != 'success' }}");
	const issue = job(reportFailure, 'issue');
	assert.deepEqual(issue.permissions, { issues: 'write' });
	assert.equal(checkouts(issue).length, 0);
	assert.doesNotMatch(JSON.stringify(reportFailure), /secrets\./);
});

test('production is checked from outside on a schedule, without a secret, and a failure is reported', () => {
	assert.equal(checkLive.on.schedule.length, 1);
	assert.deepEqual(checkLive.permissions, { contents: 'read' });
	assert.doesNotMatch(JSON.stringify(checkLive), /secrets\.|environment/);
	const report = job(checkLive, 'report');
	assert.deepEqual(needs(report), ['check']);
	assert.equal(report.if, "always() && github.event_name != 'pull_request'");
	assert.equal(report.uses, './.github/workflows/report-failure.yml');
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
