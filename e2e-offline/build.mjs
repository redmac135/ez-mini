import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Builds every app twice into e2e-offline/.builds: `this` is the checkout, `released` the newest
 * release tag, so the tests can update a tab from what people run today to this version.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const builds = path.join(root, 'e2e-offline/.builds');
// Nothing here may reach the real API, so the builds point at an address only the tests answer.
const env = {
	...process.env,
	PUBLIC_EZ_API_URL: 'http://localhost:1350/v1',
	PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
	PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-key'
};

const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, env, stdio: 'inherit' });

async function build(checkout, name) {
	run(checkout, 'pnpm', '--filter', './apps/ez-*', 'build');
	for (const app of await readdir(path.join(checkout, 'apps'))) {
		if (!app.startsWith('ez-')) continue;
		await cp(path.join(checkout, 'apps', app, 'build'), path.join(builds, name, app), {
			recursive: true
		}).catch((error) => {
			// ez-action is only a plan so far.
			if (error.code !== 'ENOENT') throw error;
		});
	}
}

await rm(builds, { recursive: true, force: true });
await build(root, 'this');

const tag = execFileSync('git', ['tag', '--list', 'v*', '--sort=-v:refname'], { cwd: root })
	.toString()
	.split('\n')[0];
if (!tag) throw new Error('No release tag found. Fetch the tags first.');
console.log(`Building ${tag}, the released version.`);
const released = await mkdtemp(path.join(tmpdir(), 'ez-mini-released-'));
try {
	run(root, 'git', 'worktree', 'add', '--detach', released, tag);
	run(released, 'pnpm', 'install', '--frozen-lockfile', '--prefer-offline');
	await build(released, 'released');
} finally {
	run(root, 'git', 'worktree', 'remove', '--force', released);
}
