import { call } from './wire.ts';

/**
 * `fetch` for the API, sent by the app's Rust side (packages/native/rust/src/api.rs), which keeps the
 * device's sign-in cookies. A web view would treat them as another site's and drop them.
 */
export function createNativeFetch(apiUrl: string, send = call): typeof fetch {
	return async (input, init = {}) => {
		const url = String(input instanceof Request ? input.url : input);
		if (!url.startsWith(`${apiUrl}/`)) throw new TypeError('Not an API address.');
		init.signal?.throwIfAborted();
		const body = await readBody(init.body);
		const request = send<{ status: number; headers: Record<string, string> }>(
			'api',
			{
				method: init.method ?? 'GET',
				path: url.slice(apiUrl.length),
				headers: Object.fromEntries(new Headers(init.headers))
			},
			body ? [body] : []
		).catch((error: unknown) => {
			// What fetch throws when a request gets no answer. The apps show this to the person.
			throw new TypeError("Couldn't connect. Check your internet.", { cause: error });
		});
		const { head, blobs } = await (init.signal ? until(request, init.signal) : request);
		const empty = [101, 204, 205, 304].includes(head.status);
		return new Response(empty ? null : (blobs[0] as Uint8Array<ArrayBuffer>), head);
	};
}

async function readBody(body: RequestInit['body']) {
	if (body === undefined || body === null) return null;
	return new Uint8Array(await new Response(body).arrayBuffer());
}

/** Stops waiting once the signal aborts. The request itself may still arrive. */
function until<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const abort = () => reject(signal.reason as Error);
		if (signal.aborted) return abort();
		signal.addEventListener('abort', abort, { once: true });
		request.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
	});
}
