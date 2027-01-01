#!/usr/bin/env node
// Stores the encrypted backups in the private R2 bucket under a size budget, copies the photos
// there, and deletes the backups that newer ones have replaced.
//
//   node scripts/r2-backup.mjs store --dir <folder> --phase expand|contract|nightly --prefix <key prefix>
//   node scripts/r2-backup.mjs photos
//   node scripts/r2-backup.mjs prune [--days 90]
//
// Reads R2_BUCKET, CLOUDFLARE_ACCOUNT_ID and, for photos, PHOTOS_BUCKET from the environment; the
// AWS CLI reads the R2 token from AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY. Prints counts and file
// names only because CI logs are public.
import { execFile } from 'node:child_process';
import { appendFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Best-effort ceiling for the whole backup bucket, in bytes (decimal, not GiB). */
export const BUDGET_BYTES = 5_000_000_000;
/** Photos stop short of it, so they can never keep a release from backing up the database. */
export const PHOTOS_BUDGET_BYTES = 4_000_000_000;
export const BACKUP_PREFIX = 'migration-backups/';
export const DEFAULT_RETENTION_DAYS = 90;
/** What each kind of backup's keys start with. */
export const PREFIXES = {
	expand: BACKUP_PREFIX,
	contract: BACKUP_PREFIX,
	nightly: 'nightly-backups/'
};
/** The photos are copied into a folder per month: `photo-backups/2027-01/u/<user>/<photo>`. */
export const PHOTOS_PREFIX = 'photo-backups/';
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
export async function listObjects({
	prefix = '',
	env = process.env,
	bin,
	bucket = env.R2_BUCKET
} = {}) {
	const endpoint = endpointUrl(env);
	const objects = [];
	let token;
	for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
		const args = [
			's3api',
			'list-objects-v2',
			'--bucket',
			bucket,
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
			`backup bucket would hold ${total} bytes (${existingBytes} stored + ${newBytes} new), above the ${limit}-byte budget; stopped before storing it`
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
	if (!Object.hasOwn(PREFIXES, phase)) {
		throw new Error(`--phase must be one of ${Object.keys(PREFIXES).join(', ')}`);
	}
	if (!prefix?.startsWith(PREFIXES[phase]))
		throw new Error(`--prefix must start with ${PREFIXES[phase]}`);
	const endpoint = endpointUrl(env);
	const files = await sizes(dir, phase);
	const newBytes = files.reduce((sum, file) => sum + file.size, 0);
	let existing;
	try {
		existing = await listObjects({ env, bin });
	} catch (error) {
		throw new BudgetError(
			`backup budget could not be measured, stopped before storing it: ${error.message}`
		);
	}
	const existingBytes = sizeOf(existing);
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

const sizeOf = (objects) => objects.reduce((sum, item) => sum + item.size, 0);
const month = (date) => date.toISOString().slice(0, 7);

/**
 * Copies every photo in use into this month's folder in the backup bucket. Later nights of the
 * month add only what is new, and nothing is ever removed from it, so a photo lost from the live
 * bucket by mistake is still in the copy. Photos in the bin are left out.
 */
export async function copyPhotos({
	now = new Date(),
	env = process.env,
	bin,
	log = console.log
} = {}) {
	if (!env.PHOTOS_BUCKET) throw new Error('PHOTOS_BUCKET is required');
	const endpoint = endpointUrl(env);
	const folder = `${PHOTOS_PREFIX}${month(now)}/`;
	const live = await listObjects({ prefix: 'u/', env, bin, bucket: env.PHOTOS_BUCKET });
	const stored = await listObjects({ env, bin });
	const copied = new Set(
		stored
			.filter((item) => item.key.startsWith(folder))
			.map((item) => `${item.key.slice(folder.length)} ${item.size}`)
	);
	const missing = live.filter((item) => !copied.has(`${item.key} ${item.size}`));
	checkBudget({
		existingBytes: sizeOf(stored),
		newBytes: sizeOf(missing),
		limit: PHOTOS_BUDGET_BYTES
	});
	if (missing.length) {
		await aws(
			[
				...['s3', 'sync', `s3://${env.PHOTOS_BUCKET}/u/`, `s3://${env.R2_BUCKET}/${folder}u/`],
				...['--size-only', '--endpoint-url', endpoint, '--only-show-errors']
			],
			{ bin, env }
		);
		const after = await listObjects({ prefix: folder, env, bin });
		const held = new Set(after.map((item) => `${item.key.slice(folder.length)} ${item.size}`));
		const lost = missing.filter((item) => !held.has(`${item.key} ${item.size}`)).length;
		if (lost) throw new Error(`${lost} of ${missing.length} new photos were not copied`);
	}
	log(`Photos: ${live.length} in use, ${missing.length} new copied to ${folder}`);
}

/**
 * The stored objects that newer backups have replaced: database backups older than `days`, as long
 * as 14 newer nights stay, and the photo folders from before last month. Nothing else in the bucket
 * is ever named here.
 */
export function outdated(objects, { days = DEFAULT_RETENTION_DAYS, now = new Date() } = {}) {
	assertDays(days);
	const match = (pattern) => (item) => pattern.exec(item.key)?.[1];
	const night = match(/^nightly-backups\/(\d{4}-\d{2}-\d{2})\//);
	const photoMonth = match(/^photo-backups\/(\d{4}-\d{2})\//);
	const dates = (of) => [...new Set(objects.map(of).filter(Boolean))].sort();
	const limit = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
	// The 14th newest night. Without one, no database backup goes, however old it is.
	const keepFrom = dates(night).at(-14) ?? '';
	const lastMonth = month(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
	const newestPhotos = dates(photoMonth).at(-1);
	return objects.filter((item) => {
		const folder = photoMonth(item);
		if (folder) return folder < lastMonth && folder !== newestPhotos;
		const stored = item.key.startsWith(BACKUP_PREFIX) ? item.lastModified?.slice(0, 10) : '';
		const date = night(item) || stored;
		return Boolean(date) && date < limit && date < keepFrom;
	});
}

/** Deletes what `outdated` names. Run it only after tonight's backup is stored. */
export async function prune({ days, now, env = process.env, bin, log = console.log } = {}) {
	const endpoint = endpointUrl(env);
	const old = outdated(await listObjects({ env, bin }), { days, now });
	for (const { key } of old) {
		await aws(
			[
				's3',
				'rm',
				`s3://${env.R2_BUCKET}/${key}`,
				'--endpoint-url',
				endpoint,
				'--only-show-errors'
			],
			{ bin, env }
		);
	}
	log(`Old backups deleted: ${old.length} objects, ${sizeOf(old)} bytes`);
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
			await summarize(`Backup (${phase}) failed: ${error.message}`);
			throw error;
		}
	} else if (command === 'photos') {
		await copyPhotos();
	} else if (command === 'prune') {
		await prune({ days });
	} else {
		throw new Error('usage: r2-backup.mjs store|photos|prune');
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).catch((error) => {
		console.error(error.message);
		process.exit(1);
	});
}
