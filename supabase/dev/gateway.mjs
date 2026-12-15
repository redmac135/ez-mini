import { createHmac } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { pathToFileURL } from 'node:url';

/**
 * Stands in for the Supabase API gateway in local development: one origin, 127.0.0.1:54321,
 * that routes `/auth/v1` to GoTrue and `/rest/v1` to PostgREST, the way the Worker expects.
 * Like the hosted gateway, it takes the project's publishable key and passes the services the
 * anonymous role's token in its place. The key and token secret are fixed development values.
 */

export const DEV_PUBLISHABLE_KEY = 'local-development-key';
export const DEV_JWT_SECRET = 'local-development-jwt-secret-with-at-least-32-characters';
const UPSTREAMS = {
	'/auth/v1': { host: '127.0.0.1', port: 54325 },
	'/rest/v1': { host: '127.0.0.1', port: 54323 }
};

function base64url(value) {
	return Buffer.from(value).toString('base64url');
}

/** An HS256 token for a role, as the hosted gateway issues for the publishable key. */
export function roleToken(role, secret = DEV_JWT_SECRET) {
	const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
	const now = Math.floor(Date.now() / 1000);
	const payload = base64url(
		JSON.stringify({ iss: 'supabase-dev', role, iat: now, exp: now + 10 * 365 * 24 * 3600 })
	);
	const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
	return `${header}.${payload}.${signature}`;
}

export function createGateway() {
	const anonToken = roleToken('anon');
	return createServer((incoming, outgoing) => {
		const prefix = Object.keys(UPSTREAMS).find(
			(candidate) =>
				incoming.url === candidate ||
				incoming.url?.startsWith(`${candidate}/`) ||
				incoming.url?.startsWith(`${candidate}?`)
		);
		if (!prefix) {
			outgoing.writeHead(404, { 'content-type': 'application/json' });
			outgoing.end(JSON.stringify({ message: 'Not found' }));
			return;
		}
		if (incoming.headers.apikey !== DEV_PUBLISHABLE_KEY) {
			outgoing.writeHead(401, { 'content-type': 'application/json' });
			outgoing.end(JSON.stringify({ message: 'Invalid API key' }));
			return;
		}
		const headers = { ...incoming.headers };
		delete headers.apikey;
		delete headers.host;
		if (headers.authorization === `Bearer ${DEV_PUBLISHABLE_KEY}`) {
			headers.authorization = `Bearer ${anonToken}`;
		}
		const upstream = UPSTREAMS[prefix];
		const forwarded = httpRequest(
			{
				...upstream,
				method: incoming.method,
				path: incoming.url.slice(prefix.length) || '/',
				headers: { ...headers, host: `${upstream.host}:${upstream.port}` }
			},
			(response) => {
				outgoing.writeHead(response.statusCode ?? 502, response.headers);
				response.pipe(outgoing);
			}
		);
		forwarded.on('error', (error) => {
			if (!outgoing.headersSent) outgoing.writeHead(502, { 'content-type': 'application/json' });
			outgoing.end(JSON.stringify({ message: `Upstream unavailable: ${error.message}` }));
		});
		incoming.pipe(forwarded);
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	createGateway().listen(54321, '127.0.0.1', () => {
		process.stdout.write('Development Supabase gateway listening at http://127.0.0.1:54321\n');
	});
}
