// Checks that a pull request into prod brings only work that is already on dev.
//
//   node scripts/prod-pr-source.mjs --base <sha> --head <sha> --dev <ref> [--head-ref <name>]
//
// A pull request from the dev branch itself always passes. Any other branch passes when every
// commit it adds on top of prod is one of:
//   - a commit on dev;
//   - a cherry-pick of a commit on dev (the same change, by `git patch-id --stable`);
//   - a release commit that only bumps the release version and edits docs/releases.md;
//   - a merge of dev that takes dev's files exactly (its tree is the tree of a parent on dev).
// Any other merge commit fails. See docs/releases.md for cherry-picked releases.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Files a release commit may touch, and the only changed lines allowed in each (null: any). */
const RELEASE_FILES = new Map([
	['docs/releases.md', null],
	['package.json', /^\t"version": "\d+\.\d+\.\d+",$/],
	['packages/version/src/index.ts', /^export const RELEASE_VERSION = '\d+\.\d+\.\d+';$/]
]);

/**
 * Whether a unified diff only changes what a release commit may change: the release version in
 * package.json and @ez/version, and the release notes.
 */
export function isReleaseOnlyDiff(diff) {
	let file = null;
	let sawFile = false;
	for (const line of diff.split('\n')) {
		if (line.startsWith('diff --git ')) {
			const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
			if (!match || match[1] !== match[2] || !RELEASE_FILES.has(match[2])) return false;
			file = match[2];
			sawFile = true;
			continue;
		}
		if (
			line.startsWith('--- ') ||
			line.startsWith('+++ ') ||
			line.startsWith('index ') ||
			line.startsWith('@@')
		) {
			continue;
		}
		if (/^(new|deleted) file mode|^(old|new) mode|^similarity index|^rename /.test(line)) {
			return false;
		}
		if (line.startsWith('+') || line.startsWith('-')) {
			const allowed = RELEASE_FILES.get(file);
			if (allowed && !allowed.test(line.slice(1))) return false;
		}
	}
	return sawFile;
}

function git(args, options = {}) {
	return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
}

/** Classifies each commit the head adds on top of the base. Returns the commits that fail. */
export function checkProdSource({ base, head, dev, cwd }) {
	const run = (args, options) => git(args, { cwd, ...options });
	const list = (range) =>
		run(['rev-list', '--reverse', range])
			.split('\n')
			.map((line) => line.trim())
			.filter(Boolean);

	const devPatchIds = new Set();
	for (const commit of list(`${base}..${dev}`)) {
		const id = patchId(cwd, commit);
		if (id) devPatchIds.add(id);
	}

	const failures = [];
	const results = [];
	for (const commit of list(`${base}..${head}`)) {
		const subject = run(['log', '-1', '--format=%s', commit]).trim();
		const parents = run(['rev-list', '--parents', '-n', '1', commit]).trim().split(' ').slice(1);
		let onDev = true;
		try {
			run(['merge-base', '--is-ancestor', commit, dev], { stdio: 'ignore' });
		} catch {
			onDev = false;
		}
		let reason = null;
		if (onDev) reason = 'on dev';
		else if (parents.length > 1)
			reason = takesDevTree(run, commit, parents, dev) ? 'merge that takes dev as is' : null;
		else if (devPatchIds.has(patchId(cwd, commit))) reason = 'cherry-pick of a dev commit';
		else if (isReleaseOnlyDiff(run(['diff', '--no-color', `${commit}^`, commit])))
			reason = 'release version and notes only';
		results.push({ commit, subject, reason });
		if (!reason) failures.push({ commit, subject });
	}
	return { results, failures };
}

/** Whether a merge commit's files are exactly those of one of its parents that is on dev. */
function takesDevTree(run, commit, parents, dev) {
	const tree = run(['rev-parse', `${commit}^{tree}`]).trim();
	return parents.some((parent) => {
		if (run(['rev-parse', `${parent}^{tree}`]).trim() !== tree) return false;
		try {
			run(['merge-base', '--is-ancestor', parent, dev], { stdio: 'ignore' });
			return true;
		} catch {
			return false;
		}
	});
}

function patchId(cwd, commit) {
	const patch = git(['diff-tree', '-p', '--no-color', '--full-index', '--root', commit], { cwd });
	const out = git(['patch-id', '--stable'], { cwd, input: patch }).trim();
	return out ? out.split(/\s+/)[0] : null;
}

function readArgs(argv) {
	const args = {};
	for (let index = 0; index < argv.length; index += 2) {
		const key = argv[index]?.replace(/^--/, '');
		args[key] = argv[index + 1];
	}
	return args;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const args = readArgs(process.argv.slice(2));
	if (args['head-ref'] === 'dev') {
		console.log('prod source: the pull request comes from dev.');
		process.exit(0);
	}
	if (!args.base || !args.head || !args.dev) {
		console.error('prod source: --base, --head and --dev are required.');
		process.exit(2);
	}
	const { results, failures } = checkProdSource(args);
	for (const { commit, subject, reason } of results) {
		console.log(`${commit.slice(0, 12)} ${reason ? `ok (${reason})` : 'NOT ON DEV'}: ${subject}`);
	}
	if (failures.length) {
		console.error(
			`::error::Pull requests into prod may only bring commits from dev, cherry-picks of them, or a release version bump. ${failures.length} commit(s) are none of these.`
		);
		process.exit(1);
	}
	console.log(`prod source: all ${results.length} commit(s) come from dev.`);
}
