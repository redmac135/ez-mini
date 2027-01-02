#!/usr/bin/env node
// Decrypts a backup made by db-export.mjs and loads it into an empty database.
//
//   node scripts/db-restore.mjs --input <file.cms> --key-file <private.key> [--disposable] [--ca-cert <path>]
//
// The target is a new Supabase project, or with --disposable any empty Postgres: then the roles and
// the piece of Supabase's auth schema that the tables need are made first. Nothing is ever loaded
// over existing data. Prints counts and file names only, never rows, keys or DATABASE_URL.
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatSafeDbError, rejectDatabaseUrlArgs } from './db-connect.mjs';
import { inWork, remoteTools } from './pg-tools.mjs';

/** Every schema the apps own. A new app's schema is added here; db-export.mjs refuses to miss one. */
export const APP_SCHEMAS = ['blank', 'repeat', 'journey', 'connect', 'distance'];
export const LEDGER_SCHEMA = 'supabase_migrations';
/** Who the rows belong to. Without the same account ids, a restored row belongs to nobody. */
export const ACCOUNT_TABLES = ['auth.users', 'auth.identities'];
export const APP_DUMP = 'app.dump';
export const ACCOUNTS_DUMP = 'accounts.dump';

// What Supabase provides and the dump refers to, for a Postgres that isn't Supabase's.
const DISPOSABLE_SQL = `
do $$ declare name text; begin
	foreach name in array array['anon', 'authenticated', 'service_role'] loop
		if not exists (select 1 from pg_roles where rolname = name) then
			execute format('create role %I nologin', name);
		end if;
	end loop;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
	$$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
`;

const list = (names) => names.map((name) => `'${name}'`).join(', ');

/** `select` that gives "schema.table<tab>rows" for every table a backup holds. */
export const COUNTS_SQL = `
select t.name || chr(9) || (xpath('/row/c/text()',
	query_to_xml('select count(*) as c from ' || t.name, false, true, '')))[1]::text
from (
	select format('%I.%I', n.nspname, c.relname) as name
	from pg_class c join pg_namespace n on n.oid = c.relnamespace
	where c.relkind in ('r', 'p') and (
		n.nspname in (${list([...APP_SCHEMAS, LEDGER_SCHEMA])})
		or n.nspname || '.' || c.relname in (${list(ACCOUNT_TABLES)})
	)
) t order by 1`;

export function parseCounts(text) {
	return Object.fromEntries(
		text
			.split('\n')
			.filter(Boolean)
			.map((line) => {
				const [name, rows] = line.split('\t');
				return [name, Number(rows)];
			})
	);
}

/**
 * The entries of a dump's table of contents to restore. Every database has its own public schema,
 * and a Supabase project may already have a function of ours there. Who may use the account tables
 * is Supabase's to say, and it names roles that only a Supabase project has.
 */
export function restorable(contents, existingFunctions = []) {
	return contents
		.split('\n')
		.filter((line) => line && !line.startsWith(';'))
		.filter(
			(line) => !/ (SCHEMA - public|(COMMENT|ACL) - SCHEMA public|DEFAULT ACL|ACL auth) /.test(line)
		)
		.filter((line) => {
			const name = / FUNCTION public (\w+)\(/.exec(line)?.[1];
			return !name || !existingFunctions.includes(name);
		});
}

/** Loads the two dumps in the tools' work folder into the empty database the tools point at. */
export async function restoreDumps(tools, { workDir, disposable = false }) {
	const sql = (query) => tools.run('psql', [], { input: query });
	const held = (
		await sql(
			`select nspname from pg_namespace where nspname in (${list([...APP_SCHEMAS, LEDGER_SCHEMA])});`
		)
	).trim();
	if (held) {
		throw new Error(`The database is not empty: it has ${held.split('\n').join(', ')}.`);
	}
	if (disposable) await sql(DISPOSABLE_SQL);

	const hasAccounts = (await sql(`select to_regclass('auth.users') is not null;`)).trim() === 't';
	const database = (await sql('select current_database();')).trim();
	let loads = 0;
	const load = async (dump, lines) => {
		const file = `restore-${(loads += 1)}.list`;
		await writeFile(join(workDir, file), `${lines.join('\n')}\n`, { mode: 0o644 });
		await tools.run('pg_restore', [
			...['--exit-on-error', '--single-transaction', '--no-owner', '-d', database],
			...['-L', inWork(file), inWork(dump)]
		]);
	};
	const contents = (dump) => tools.run('pg_restore', ['-l', inWork(dump)]);

	// The accounts go first, because every table refers to them. Their trigger, which gives a new
	// account a username, goes last: it needs blank's function, and must not run for these rows.
	const accounts = restorable(await contents(ACCOUNTS_DUMP));
	const isTrigger = (line) => / TRIGGER auth /.test(line);
	const isRows = (line) => / TABLE DATA auth /.test(line);
	// Sign-in methods refer to their user, so in a Supabase project, which has the tables and their
	// keys already, the users' rows go in first.
	const rows = accounts.filter(isRows).sort((a) => (/ auth users /.test(a) ? -1 : 1));
	await load(ACCOUNTS_DUMP, hasAccounts ? rows : accounts.filter((line) => !isTrigger(line)));
	const functions = await sql(
		`select proname from pg_proc where pronamespace = 'public'::regnamespace;`
	);
	await load(APP_DUMP, restorable(await contents(APP_DUMP), functions.trim().split('\n')));
	const triggers = accounts.filter(isTrigger);
	if (triggers.length) await load(ACCOUNTS_DUMP, triggers);
	return parseCounts(await sql(`${COUNTS_SQL};`));
}

/** Decrypts a backup into `workDir` as its two dumps. */
export async function decryptBackup(inputPath, { keyFile, workDir }) {
	const openssl = spawn(
		'openssl',
		['cms', '-decrypt', '-binary', '-inform', 'DER', '-inkey', keyFile, '-in', inputPath],
		{ stdio: ['ignore', 'pipe', 'ignore'] }
	);
	const tar = spawn('tar', ['-xzf', '-', '-C', workDir, APP_DUMP, ACCOUNTS_DUMP], {
		stdio: [openssl.stdout, 'ignore', 'ignore']
	});
	// 'exit', because 'close' would wait for the pipe that the other program reads.
	const ended = (child) =>
		new Promise((done) => {
			child.on('error', () => done(-1));
			child.on('exit', done);
		});
	const [decrypted, unpacked] = await Promise.all([ended(openssl), ended(tar)]);
	openssl.stdout.destroy();
	if (decrypted !== 0) throw new Error('The backup did not decrypt. Is this its private key?');
	if (unpacked !== 0) {
		throw new Error(
			'The backup does not hold the two dumps. One made before 2027 is JSON: restore it with the scripts at its release tag.'
		);
	}
}

function parseRestoreArgs(args) {
	rejectDatabaseUrlArgs(args);
	const options = { disposable: false };
	const names = { '--input': 'input', '--key-file': 'keyFile', '--ca-cert': 'caCertPath' };
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === '--disposable') options.disposable = true;
		else if (names[arg]) {
			if (index + 1 >= args.length) throw new Error(`${arg} requires a value.`);
			options[names[arg]] = args[++index];
		} else throw new Error(`Unknown argument: ${arg}`);
	}
	if (!options.input) throw new Error('--input <path> is required.');
	if (!options.keyFile) throw new Error('--key-file <path> is required.');
	return options;
}

export async function restoreDatabase({
	input,
	keyFile,
	disposable,
	caCertPath,
	env = process.env
}) {
	const workDir = await mkdtemp(join(tmpdir(), 'ez-restore-'));
	try {
		await decryptBackup(input, { keyFile, workDir });
		return await restoreDumps(remoteTools({ workDir, env, caCertPath }), { workDir, disposable });
	} finally {
		await rm(workDir, { recursive: true, force: true });
	}
}

async function main(argv) {
	let options;
	try {
		options = parseRestoreArgs(argv);
	} catch (error) {
		console.error(`db-restore: ${error.message}`);
		console.error(
			'Usage: db-restore.mjs --input <file.cms> --key-file <private.key> [--disposable] [--ca-cert <path>]'
		);
		return 2;
	}
	try {
		const counts = await restoreDatabase(options);
		const rows = Object.values(counts).reduce((sum, count) => sum + count, 0);
		console.log(
			`db-restore: restored ${basename(options.input)} (${Object.keys(counts).length} tables, ${rows} rows)`
		);
		return 0;
	} catch (error) {
		console.error(`db-restore: ${formatSafeDbError(error, process.env.DATABASE_URL)}`);
		return 1;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await main(process.argv.slice(2));
}
