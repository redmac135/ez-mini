#!/usr/bin/env node
// Stores the encrypted migration export in the private R2 bucket under a size budget,
// and prepares (never applies) the bucket's completed-backup expiry rule.
//
//   node scripts/r2-backup.mjs store --dir <folder> --phase expand|contract --prefix <key prefix>
//   node scripts/r2-backup.mjs inspect [--days 90]
//   node scripts/r2-backup.mjs lifecycle --current <current.json|none> --out <new.json> [--days 90]
//
// Reads R2_BUCKET and CLOUDFLARE_ACCOUNT_ID from the environment; the AWS CLI reads the
// R2 token from AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY. Prints counts and file
// names only because CI logs are public.
import { execFile } from 'node:child_process';
import { appendFile, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Best-effort ceiling for the whole backup bucket, in bytes (decimal, not GiB). */
export const BUDGET_BYTES = 5_000_000_000;
export const BACKUP_PREFIX = 'migration-backups/';
export const EXPIRY_RULE_ID = 'expire-migration-backups';
export const DEFAULT_RETENTION_DAYS = 90;
const PHASES = new Set(['expand', 'contract']);
const MAX_LIST_PAGES = 100_000;

function assertDays(days) {
	if (!Number.isInteger(days) || days < 1)
		throw new Error('--days must be a positive whole number');
}

export class BudgetError extends Error {}

function endpointUrl(env) {
	if (!env.R2_BUCKET) throw new Error('R2_BUCKET is required');
	if (!env.CLOUDFLARE_ACCOUNT_ID) throw new Error('CLOUDFLARE_ACCOUNT_ID is required');
	return `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`;
}

async function aws(args, { bin = 'aws', env = process.env } = {}) {
	try {
		const { stdout } = await run(bin, args, { env, maxBuffer: 64 * 1024 * 1024 });
		return stdout;
	} catch (error) {
		// The CLI's stderr can echo request details; report only that it failed and which call.
		throw new Error(`aws ${args.slice(0, 2).join(' ')} failed (exit ${error.code ?? 'unknown'})`);
	}
}

/**
 * Lists every object under `prefix`, following continuation tokens until the listing
 * reports it is complete. A truncated page with no token is an error, never a short total.
 */
export async function listObjects({ prefix = '', env = process.env, bin } = {}) {
	const endpoint = endpointUrl(env);
	const objects = [];
	let token;
	for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
		const args = [
			's3api',
			'list-objects-v2',
			'--bucket',
			env.R2_BUCKET,
			'--endpoint-url',
			endpoint,
			'--no-paginate',
			'--output',
			'json'
		];
		if (prefix) args.push('--prefix', prefix);
		if (token) args.push('--continuation-token', token);
		let body;
		try {
			body = JSON.parse((await aws(args, { bin, env })) || '{}');
		} catch (error) {
			throw new Error(`could not read the bucket listing: ${error.message}`);
		}
		for (const item of body.Contents ?? []) {
			if (!Number.isSafeInteger(item.Size) || item.Size < 0) {
				throw new Error('bucket listing returned an object without a valid size');
			}
			objects.push({ key: item.Key, size: item.Size, lastModified: item.LastModified });
		}
		if (!body.IsTruncated) return objects;
		token = body.NextContinuationToken;
		if (!token) throw new Error('bucket listing was truncated without a continuation token');
	}
	throw new Error('bucket listing did not finish');
}

/** The pause rule: a bucket already holding `existing` plus the new files must stay within the budget. */
export function checkBudget({ existingBytes, newBytes, limit = BUDGET_BYTES }) {
	const total = existingBytes + newBytes;
	if (total > limit) {
		throw new BudgetError(
			`backup bucket would hold ${total} bytes (${existingBytes} stored + ${newBytes} new), above the ${limit}-byte budget; migration paused`
		);
	}
	return total;
}

async function sizes(dir, phase) {
	const names = [`${phase}.cms`, `${phase}.manifest.json`];
	const files = [];
	for (const name of names) {
		const info = await stat(join(dir, name));
		if (!info.isFile() || info.size === 0) throw new Error(`${name} is missing or empty`);
		files.push({ name, size: info.size });
	}
	return files;
}

/**
 * Checks the budget, then uploads the encrypted export and manifest and confirms each
 * stored size. Any failure throws, so the caller never reaches the migration.
 */
export async function store({ dir, phase, prefix, env = process.env, bin, log = console.log }) {
	if (!PHASES.has(phase)) throw new Error('--phase must be expand or contract');
	if (!prefix?.startsWith(BACKUP_PREFIX))
		throw new Error(`--prefix must start with ${BACKUP_PREFIX}`);
	const endpoint = endpointUrl(env);
	const files = await sizes(dir, phase);
	const newBytes = files.reduce((sum, file) => sum + file.size, 0);
	let existing;
	try {
		existing = await listObjects({ env, bin });
	} catch (error) {
		throw new BudgetError(
			`backup budget could not be measured, migration paused: ${error.message}`
		);
	}
	const existingBytes = existing.reduce((sum, item) => sum + item.size, 0);
	const total = checkBudget({ existingBytes, newBytes });
	log(
		`Backup bucket: ${existing.length} objects, ${existingBytes} bytes; adding ${newBytes}; total ${total} of ${BUDGET_BYTES}`
	);
	for (const file of files) {
		const key = `${prefix}/${file.name}`;
		await aws(
			[
				's3',
				'cp',
				join(dir, file.name),
				`s3://${env.R2_BUCKET}/${key}`,
				'--endpoint-url',
				endpoint,
				'--only-show-errors'
			],
			{ bin, env }
		);
		const head = JSON.parse(
			await aws(
				[
					's3api',
					'head-object',
					'--bucket',
					env.R2_BUCKET,
					'--key',
					key,
					'--endpoint-url',
					endpoint,
					'--output',
					'json'
				],
				{ bin, env }
			)
		);
		if (head.ContentLength !== file.size) {
			throw new Error(`${key} stored ${head.ContentLength} bytes, expected ${file.size}`);
		}
		log(`Stored ${key}`);
	}
}

/** Completed objects under the backup prefix older than `days`: what an expiry rule would remove at once. */
export async function inspect({
	days = DEFAULT_RETENTION_DAYS,
	now = new Date(),
	env = process.env,
	bin
} = {}) {
	assertDays(days);
	const objects = await listObjects({ prefix: BACKUP_PREFIX, env, bin });
	const cutoff = now.getTime() - days * 86_400_000;
	const eligible = objects.filter((item) => new Date(item.lastModified).getTime() <= cutoff);
	const sum = (list) => list.reduce((total, item) => total + item.size, 0);
	return {
		days,
		objects: objects.length,
		bytes: sum(objects),
		eligibleObjects: eligible.length,
		eligibleBytes: sum(eligible),
		eligibleKeys: eligible.map((item) => item.key)
	};
}

/**
 * Returns a lifecycle configuration holding every existing rule except an earlier copy of
 * the backup expiry, plus that expiry scoped to the backup prefix. PutBucketLifecycle
 * replaces the whole configuration, so dropping an unrelated rule here would delete it.
 */
export function buildLifecycle(current, days = DEFAULT_RETENTION_DAYS) {
	assertDays(days);
	const rules = current?.Rules;
	if (!Array.isArray(rules)) {
		throw new Error(
			'current lifecycle configuration must have a Rules list; use { "Rules": [] } for none'
		);
	}
	// An unrelated rule that reuses the expiry's ID must survive, so refuse instead of replacing it.
	const owned = (rule) => rule?.Filter?.Prefix === BACKUP_PREFIX && rule.Expiration !== undefined;
	const clash = rules.find((rule) => rule?.ID === EXPIRY_RULE_ID && !owned(rule));
	if (clash)
		throw new Error(
			`an existing rule named ${EXPIRY_RULE_ID} is not the backup expiry; rename or remove it first`
		);
	// Update the existing backup expiry in place so any other action it carries (such as an
	// incomplete-upload abort) survives; add a fresh rule only when none exists.
	const expiry = { Status: 'Enabled', Expiration: { Days: days } };
	const existing = rules.find((rule) => rule?.ID === EXPIRY_RULE_ID);
	if (!existing) {
		return {
			Rules: [...rules, { ID: EXPIRY_RULE_ID, Filter: { Prefix: BACKUP_PREFIX }, ...expiry }]
		};
	}
	// Enabling the rule would also switch on any other action it holds while disabled.
	const hasOtherActions = Object.keys(existing).some(
		(key) => !['ID', 'Status', 'Filter', 'Expiration'].includes(key)
	);
	if (hasOtherActions && existing.Status !== 'Enabled') {
		throw new Error(
			`the existing ${EXPIRY_RULE_ID} rule is disabled and holds other actions; enabling it would activate them`
		);
	}
	return { Rules: rules.map((rule) => (rule === existing ? { ...rule, ...expiry } : rule)) };
}

function parseArgs(argv) {
	const [command, ...rest] = argv;
	const options = {};
	for (let index = 0; index < rest.length; index += 2) {
		if (!rest[index]?.startsWith('--') || rest[index + 1] === undefined) {
			throw new Error(`bad argument ${rest[index] ?? ''}`);
		}
		options[rest[index].slice(2)] = rest[index + 1];
	}
	return { command, options };
}

/** Appends a line to the GitHub run summary so a paused or failed phase says why. */
async function summarize(line) {
	if (process.env.GITHUB_STEP_SUMMARY)
		await appendFile(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}

async function main(argv) {
	const { command, options } = parseArgs(argv);
	const days = options.days === undefined ? DEFAULT_RETENTION_DAYS : Number(options.days);
	if (command !== 'store') assertDays(days);
	if (command === 'store') {
		const phase = options.phase;
		try {
			await store({
				dir: options.dir,
				phase,
				prefix: options.prefix,
				log: (line) => {
					console.log(line);
					if (line.startsWith('Backup bucket:')) summarize(`Backup budget (${phase}): ${line}`);
				}
			});
		} catch (error) {
			await summarize(`Backup (${phase}) stopped before migrating: ${error.message}`);
			throw error;
		}
	} else if (command === 'inspect') {
		const { eligibleKeys, ...summary } = await inspect({ days });
		console.log(JSON.stringify(summary));
		for (const key of eligibleKeys) console.log(`eligible ${key}`);
	} else if (command === 'lifecycle') {
		const current =
			options.current === 'none'
				? { Rules: [] }
				: JSON.parse(await readFile(options.current, 'utf8'));
		await writeFile(options.out, `${JSON.stringify(buildLifecycle(current, days), null, 2)}\n`);
		console.log(`Wrote ${options.out}; nothing was applied`);
	} else {
		throw new Error('usage: r2-backup.mjs store|inspect|lifecycle');
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).catch((error) => {
		console.error(error.message);
		process.exit(1);
	});
}
