// Runs PostgreSQL's own tools (pg_dump, pg_restore, psql) for the backup scripts.
//
// pg_dump refuses a server newer than itself, so a tool installed on this computer is used only
// when it is at least as new as production's Postgres. Otherwise it runs in Postgres's own image.
// Connection details go through the environment, never the command line.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildPgClientConfig, sanitizeErrorMessage } from './db-connect.mjs';

export const PG_MAJOR = 17;
export const PG_IMAGE = `public.ecr.aws/docker/library/postgres:${PG_MAJOR}-alpine`;
const SYSTEM_CA = '/etc/ssl/certs/ca-certificates.crt';
/** Marks an argument that names a file in the work folder, which a container sees under /work. */
const WORK = '@work/';

export const inWork = (name) => `${WORK}${name}`;

/** libpq's environment for a DATABASE_URL, with the certificate always verified. */
export function connectionEnv({ env = process.env, caCertPath } = {}) {
	const { connectionString } = buildPgClientConfig({ env, caCertPath });
	const url = new URL(connectionString);
	return {
		PGHOST: url.hostname,
		PGPORT: url.port || '5432',
		PGUSER: decodeURIComponent(url.username),
		PGPASSWORD: decodeURIComponent(url.password),
		PGDATABASE: decodeURIComponent(url.pathname.slice(1)) || 'postgres',
		PGSSLMODE: 'verify-full',
		PGSSLROOTCERT: resolve(caCertPath ?? (env.PGSSLROOTCERT?.trim() || SYSTEM_CA))
	};
}

/**
 * What a failed tool may say in a public log. pg_restore and psql quote the row they stopped at,
 * so only the name of the object, what was missing and the exit code pass.
 */
export function safeToolError(tool, status, stderr, databaseUrl = '') {
	if (tool === 'pg_dump') {
		return `pg_dump failed (exit ${status}): ${sanitizeErrorMessage(stderr.trim(), databaseUrl)}`;
	}
	const entry = /from TOC entry \d+; \d+ \d+ (.+)/.exec(stderr)?.[1];
	const code = /^(?:psql:.*?)?ERROR:\s+([0-9A-Z]{5})\b/m.exec(stderr)?.[1];
	const missing = /ERROR:.*?\b((?:role|schema|type|extension) "\w+" does not exist)/.exec(
		stderr
	)?.[1];
	const why = [entry && ` at ${entry}`, code && `, SQLSTATE ${code}`, missing && `: ${missing}`];
	return `${tool} failed (exit ${status})${why.filter(Boolean).join('')}`;
}

/** Runs a command, sending its output to a file when `outFile` is given. */
function run(command, args, { tool, env, input, outFile, databaseUrl }) {
	return new Promise((done, fail) => {
		const out = outFile ? openSync(outFile, 'wx', 0o600) : 'pipe';
		const child = spawn(command, args, { env, stdio: ['pipe', out, 'pipe'] });
		if (outFile) closeSync(out);
		const stdout = [];
		const stderr = [];
		child.stdout?.on('data', (chunk) => stdout.push(chunk));
		child.stderr.on('data', (chunk) => stderr.push(chunk));
		child.on('error', (error) => fail(new Error(`Could not run ${tool}: ${error.code}`)));
		child.on('close', (status) => {
			if (status === 0) return done(Buffer.concat(stdout).toString('utf8'));
			const text = Buffer.concat(stderr).toString('utf8');
			fail(new Error(safeToolError(tool, status, text, databaseUrl)));
		});
		// A tool that stops early closes its input; its exit code says why.
		child.stdin.on('error', () => {});
		child.stdin.end(input ?? '');
	});
}

function installed(tool) {
	const version = spawnSync(tool, ['--version'], { encoding: 'utf8' });
	return version.status === 0 && Number(/(\d+)\./.exec(version.stdout)?.[1]) >= PG_MAJOR;
}

const quiet = (tool) =>
	tool === 'psql' ? ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate'] : [];

/** The tools, pointed at the database in DATABASE_URL. */
export function remoteTools({ workDir, env = process.env, caCertPath }) {
	const pg = connectionEnv({ env, caCertPath });
	const databaseUrl = env.DATABASE_URL;
	return {
		run(tool, args, options = {}) {
			const all = [...quiet(tool), ...args];
			if (installed(tool)) {
				const local = all.map((arg) =>
					arg.startsWith(WORK) ? resolve(workDir, arg.slice(WORK.length)) : arg
				);
				return run(tool, local, {
					...options,
					tool,
					databaseUrl,
					env: { PATH: process.env.PATH, ...pg }
				});
			}
			const names = Object.keys(pg).filter((name) => name !== 'PGSSLROOTCERT');
			const docker = [
				...['run', '--rm', '-i', '--network', 'host'],
				...names.flatMap((name) => ['-e', name]),
				...['-e', 'PGSSLROOTCERT=/ca.pem', '-v', `${pg.PGSSLROOTCERT}:/ca.pem:ro`],
				...['-v', `${resolve(workDir)}:/work:ro`, PG_IMAGE, tool],
				...all.map((arg) => (arg.startsWith(WORK) ? `/work/${arg.slice(WORK.length)}` : arg))
			];
			return run('docker', docker, {
				...options,
				tool,
				databaseUrl,
				env: { PATH: process.env.PATH, HOME: process.env.HOME, ...pg }
			});
		}
	};
}

/** An empty Postgres in a container with no network, for trying a restore. Call `stop` after. */
export async function throwawayTools({ workDir }) {
	const docker = (args, options = {}) =>
		run('docker', args, { tool: 'docker', env: process.env, ...options });
	const id = (
		await docker([
			...['run', '-d', '--rm', '--network', 'none', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust'],
			...['-v', `${resolve(workDir)}:/work:ro`, PG_IMAGE]
		])
	).trim();
	const exec = (tool, args, options = {}) =>
		run('docker', ['exec', '-i', id, tool, '-U', 'postgres', '-h', '127.0.0.1', ...args], {
			...options,
			tool,
			env: process.env
		});
	const stop = () => docker(['rm', '-f', id]).catch(() => {});
	// The image starts Postgres once to set itself up, on its socket alone, and then for good.
	const deadline = Date.now() + 60_000;
	for (;;) {
		try {
			await exec('pg_isready', []);
			break;
		} catch (error) {
			if (Date.now() > deadline) {
				await stop();
				throw new Error('The throwaway Postgres did not start.', { cause: error });
			}
			await new Promise((wait) => setTimeout(wait, 500));
		}
	}
	return {
		run: (tool, args, options) =>
			exec(
				tool,
				[
					...quiet(tool),
					...args.map((arg) => (arg.startsWith(WORK) ? `/work/${arg.slice(WORK.length)}` : arg))
				],
				options
			),
		stop
	};
}
