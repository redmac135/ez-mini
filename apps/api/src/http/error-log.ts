import { ApiError } from './errors.ts';

/** Keeps the shape of a path and hides what names a person, page or file. */
function routeOf(path: string) {
	return path
		.split('/')
		.map((part, index) => (index < 3 && /^[a-z-]{0,20}$/.test(part) ? part : ':id'))
		.join('/');
}

/**
 * Logs a request that failed through no fault of the caller, as one JSON line in the Worker's logs.
 * It never holds the address, body, headers or ids, because they can carry people's writing or
 * sessions, and for the same reason only an unexpected error's type and stack are kept, without its
 * message. Messages of our own errors are fixed texts or the database's own words for a failure.
 */
export function logServerError(error: unknown, method: string, path: string) {
	const status = error instanceof ApiError ? error.status : 500;
	if (status < 500) return;
	console.error(
		JSON.stringify({
			event: 'request-failed',
			status,
			method,
			route: routeOf(path),
			...(error instanceof ApiError
				? { message: error.message.slice(0, 300) }
				: {
						type: error instanceof Error ? error.name : typeof error,
						stack: stackOf(error)
					})
		})
	);
}

function stackOf(error: unknown) {
	const stack = error instanceof Error ? (error.stack ?? '') : '';
	return stack
		.split('\n')
		.filter((line) => /^\s+at /.test(line))
		.slice(0, 8)
		.map((line) => line.trim());
}
