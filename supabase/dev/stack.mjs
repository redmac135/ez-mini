#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGateway } from './gateway.mjs';

/**
 * The local development Supabase stand-in.
 *
 *   node supabase/dev/stack.mjs up       start it, apply pending migrations, run the gateway
 *   node supabase/dev/stack.mjs migrate  apply pending migrations only
 *   node supabase/dev/stack.mjs down     stop it, keeping its data
 *   node supabase/dev/stack.mjs reset    stop it and delete its data
 *
 * Its data lives in a Docker volume on this machine and holds only what development creates.
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
/** The Worker's development key (apps/api/.dev.vars.development). Only its hash is stored. */
const DEV_WORKER_KEY = 'local-development-worker-key';

function compose(args, options = {}) {
	const result = spawnSync('docker', ['compose', '-f', join(here, 'compose.yaml'), ...args], {
		stdio: options.input === undefined ? 'inherit' : ['pipe', 'inherit', 'inherit'],
		input: options.input,
		encoding: 'utf8'
	});
	if (result.status !== 0 && !options.allowFailure) {
		throw new Error(`docker compose ${args.join(' ')} failed with ${result.status}`);
	}
	return result.status === 0;
}

function psql(sql, options = {}) {
	return compose(
		[
			'exec',
			'-T',
			'-e',
			'PGPASSWORD=local-development-password',
			'db',
			'psql',
			'-h',
			'localhost',
			'-U',
			'postgres',
			'-d',
			'postgres',
			'-v',
			'ON_ERROR_STOP=1',
			'-q',
			...(options.single ? ['-1'] : []),
			'-f',
			'-'
		],
		{ input: sql, allowFailure: options.allowFailure }
	);
}

function query(sql) {
	const result = spawnSync(
		'docker',
		[
			'compose',
			'-f',
			join(here, 'compose.yaml'),
			'exec',
			'-T',
			'-e',
			'PGPASSWORD=local-development-password',
			'db',
			'psql',
			'-h',
			'localhost',
			'-U',
			'postgres',
			'-d',
			'postgres',
			'-At',
			'-c',
			sql
		],
		{ encoding: 'utf8' }
	);
	if (result.status !== 0) throw new Error(result.stderr || 'query failed');
	return result.stdout.trim();
}

async function waitFor(check, label, attempts = 90) {
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		if (await check()) return;
		await new Promise((resolve) => setTimeout(resolve, 2000));
	}
	throw new Error(`${label} did not become ready.`);
}

async function migrate() {
	// GoTrue creates auth.users on its first start; the schema below references it.
	await waitFor(() => {
		try {
			return (
				query(
					"select to_regclass('auth.users') is not null and exists (select 1 from auth.schema_migrations)"
				) === 't'
			);
		} catch {
			return false;
		}
	}, 'Auth');
	psql(
		'create table if not exists public.dev_migrations (name text primary key, applied_at timestamptz not null default now());'
	);
	const applied = new Set(
		query('select name from public.dev_migrations').split('\n').filter(Boolean)
	);
	if (!applied.has('bootstrap')) {
		psql(readFileSync(join(here, 'bootstrap.sql'), 'utf8'), { single: true });
		psql("insert into public.dev_migrations (name) values ('bootstrap');");
	}
	for (const file of readdirSync(join(root, 'supabase', 'migrations')).sort()) {
		const name = file.replace(/\.sql$/, '');
		if (!file.endsWith('.sql') || applied.has(name)) continue;
		process.stdout.write(`Applying ${file}\n`);
		const sql = readFileSync(join(root, 'supabase', 'migrations', file), 'utf8');
		psql(`${sql}\ninsert into public.dev_migrations (name) values ('${name}');`, { single: true });
	}
	psql(
		`insert into blank.crdt_worker_keys (key_hash) values (sha256(convert_to('${DEV_WORKER_KEY}', 'UTF8'))) on conflict do nothing;\nnotify pgrst, 'reload schema';`
	);
}

async function up() {
	compose(['up', '-d', '--wait']);
	await migrate();
	const gateway = createGateway();
	gateway.listen(54321, '127.0.0.1', () => {
		process.stdout.write(
			[
				'',
				'Local Supabase is ready.',
				'  API gateway:   http://127.0.0.1:54321 (publishable key: local-development-key)',
				'  Database:      postgres://postgres:local-development-password@127.0.0.1:54322/postgres',
				'  Sign-in mail:  http://127.0.0.1:54324 (Mailpit)',
				'Press Ctrl+C to stop the gateway; `node supabase/dev/stack.mjs down` stops the rest.',
				''
			].join('\n')
		);
	});
}

const command = process.argv[2] ?? 'up';
try {
	if (command === 'up') await up();
	else if (command === 'migrate') await migrate();
	else if (command === 'down') compose(['down']);
	else if (command === 'reset') compose(['down', '-v']);
	else {
		process.stderr.write('Usage: node supabase/dev/stack.mjs up|migrate|down|reset\n');
		process.exitCode = 2;
	}
} catch (error) {
	process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
	process.exitCode = 1;
}
