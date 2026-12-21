// Shared TLS-verified PostgreSQL connection helper for migration and backup scripts.
// Reads DATABASE_URL from the environment only and always enforces rejectUnauthorized: true.
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';

const DISALLOWED_SSL_MODES = new Set(['disable', 'allow', 'prefer', 'no-verify']);
const DISALLOWED_SSL_FLAGS = new Set(['0', 'false', 'no', 'off']);
const STRIPPED_SSL_PARAMS = [
	'ssl',
	'sslmode',
	'sslrootcert',
	'sslcert',
	'sslkey',
	'sslpassword',
	'uselibpqcompat'
];

/**
 * Rejects any attempt to pass a database URL on the command line.
 */
export function rejectDatabaseUrlArgs(args) {
	for (const arg of args) {
		if (
			arg === '--database-url' ||
			arg.startsWith('--database-url=') ||
			arg === '--db-url' ||
			arg.startsWith('--db-url=') ||
			arg === '--connection-string' ||
			arg.startsWith('--connection-string=') ||
			/^postgres(ql)?:\/\//i.test(arg)
		) {
			throw new Error(
				'DATABASE_URL must be supplied through the environment only, never as a CLI argument.'
			);
		}
	}
}

/**
 * Redacts the connection string and its password from any error text before logging.
 */
export function sanitizeErrorMessage(error, databaseUrl = '') {
	let message = error instanceof Error ? error.message : String(error);
	if (databaseUrl) {
		message = message.split(databaseUrl).join('[REDACTED_DATABASE_URL]');
		try {
			const parsed = new URL(databaseUrl);
			if (parsed.password) {
				const decoded = decodeURIComponent(parsed.password);
				for (const secret of new Set([parsed.password, decoded])) {
					if (secret.length >= 3) {
						message = message.split(secret).join('[REDACTED]');
					}
				}
			}
		} catch {
			// Ignore malformed URL during redaction.
		}
	}
	return message.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[REDACTED_DATABASE_URL]');
}

const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;
const KNOWN_SQLSTATE_LABELS = new Map([
	['55P03', 'lock_not_available'],
	['57014', 'query_canceled'],
	['42P01', 'undefined_table'],
	['23505', 'unique_violation'],
	['23503', 'foreign_key_violation'],
	['22P02', 'invalid_text_representation'],
	['P0001', 'raise_exception']
]);

/**
 * Formats a PostgreSQL or runtime error without exposing row values or connection credentials.
 * PostgreSQL DatabaseErrors emit SQLSTATE and schema/table/constraint identifiers only.
 */
export function formatSafeDbError(error, databaseUrl = '') {
	if (
		error &&
		typeof error === 'object' &&
		typeof error.code === 'string' &&
		SQLSTATE_PATTERN.test(error.code)
	) {
		const label = KNOWN_SQLSTATE_LABELS.get(error.code);
		const parts = [
			label ? `PostgreSQL SQLSTATE ${error.code} (${label})` : `PostgreSQL SQLSTATE ${error.code}`
		];
		if (typeof error.schema === 'string' && error.schema) {
			parts.push(`schema=${error.schema}`);
		}
		if (typeof error.table === 'string' && error.table) {
			parts.push(`table=${error.table}`);
		}
		if (typeof error.constraint === 'string' && error.constraint) {
			parts.push(`constraint=${error.constraint}`);
		}
		return parts.join(', ');
	}
	return sanitizeErrorMessage(error, databaseUrl);
}

/**
 * Validates DATABASE_URL from the environment and builds a strict TLS pg.Client config.
 */
export function buildPgClientConfig({ env = process.env, caCertPath, applicationName } = {}) {
	const raw = env.DATABASE_URL?.trim();
	if (!raw) {
		throw new Error('DATABASE_URL environment variable is required.');
	}

	let parsed;
	try {
		parsed = new URL(raw);
	} catch {
		throw new Error('DATABASE_URL is not a valid URL.');
	}

	if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
		throw new Error('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
	}

	const sslmode = parsed.searchParams.get('sslmode')?.toLowerCase();
	if (sslmode && DISALLOWED_SSL_MODES.has(sslmode)) {
		throw new Error(`DATABASE_URL sslmode="${sslmode}" is not allowed; verified TLS is required.`);
	}

	const sslFlag = parsed.searchParams.get('ssl')?.toLowerCase();
	if (sslFlag && DISALLOWED_SSL_FLAGS.has(sslFlag)) {
		throw new Error(`DATABASE_URL ssl="${sslFlag}" is not allowed; verified TLS is required.`);
	}

	const rootCertPath = caCertPath ?? env.PGSSLROOTCERT?.trim() ?? '';
	const ca = rootCertPath ? readFileSync(rootCertPath, 'utf8') : undefined;

	// Strip pg-connection-string TLS params so the explicit strict ssl object below always governs.
	for (const param of STRIPPED_SSL_PARAMS) {
		parsed.searchParams.delete(param);
	}

	const ssl = {
		rejectUnauthorized: true,
		...(ca ? { ca } : {}),
		...(parsed.hostname && isIP(parsed.hostname) === 0 ? { servername: parsed.hostname } : {})
	};

	return {
		connectionString: parsed.toString(),
		ssl,
		...(applicationName ? { application_name: applicationName } : {})
	};
}

export async function connectDatabase(options = {}) {
	const config = buildPgClientConfig(options);
	// Loaded here so the release checks and planner run in jobs that never install dependencies.
	const { default: pg } = await import('pg');
	const client = new pg.Client(config);
	await client.connect();
	return client;
}

export function quoteIdent(identifier) {
	return `"${String(identifier).replace(/"/g, '""')}"`;
}
