import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

/** One installed app, by its cookie. */
interface Device {
	/** The account of these tests is signed in and in use from now on. */
	signIn(): void;
	/** What `/auth/session` answers. */
	sessions(): unknown;
}

/** A request and how to answer it, in the shape of a Playwright route: what the websites' tests use. */
export interface FakeRoute {
	request(): {
		url(): string;
		method(): string;
		headers(): Record<string, string>;
		postDataJSON(): unknown;
		postDataBuffer(): Buffer;
	};
	fulfill(answer: {
		status?: number;
		json?: unknown;
		body?: Buffer;
		contentType?: string;
	}): unknown;
	abort(): void;
}

/**
 * An API on a real port for an installed app's own requests, signing in with an emailed code or a
 * provider and a cookie, as the Worker does. `answer` does the rest for its app.
 */
export async function startFakeApi<D extends Device>(
	email: string,
	newDevice: () => D,
	answerRest: (device: D, route: FakeRoute) => unknown
) {
	const devices = new Map<string, D>();
	/** What the app sent that a web page never could or should. */
	const origins = new Set<string | undefined>();
	const agents = new Set<string | undefined>();
	/** Provider sign-ins under way, and the browsers that showed the provider's page. */
	const flows = new Map<string, { device: string; returnTo: string }>();
	const browsers: string[] = [];
	let refusing = false;

	const http = createServer((request, response) => {
		void (async () => {
			const body = await readBody(request);
			const headers = Object.fromEntries(
				Object.entries(request.headers).map(([name, value]) => [name, String(value)])
			);
			origins.add(request.headers.origin);
			agents.add(request.headers['user-agent']);
			const cookie = /(?:^|; )device=([^;]+)/.exec(headers.cookie ?? '')?.[1];
			const id = cookie ?? crypto.randomUUID();
			const device = devices.get(id) ?? newDevice();
			devices.set(id, device);
			if (!cookie) {
				response.setHeader('set-cookie', `device=${id}; Path=/; HttpOnly; Secure; Max-Age=7776000`);
			}
			const answer = (status: number, json: unknown) => {
				response.writeHead(status, { 'content-type': 'application/json' });
				response.end(JSON.stringify(json));
			};
			const path = (request.url ?? '').replace('/v1', '');
			const isJson = /json/.test(headers['content-type'] ?? '') && body.length > 0;
			const json = isJson ? (JSON.parse(body.toString()) as Record<string, unknown>) : null;
			if (path === '/auth/login') return answer(200, { sent: true });
			if (path === '/auth/verify') {
				if (json?.email !== email || json?.token !== '12345678') {
					return answer(400, { error: 'Token has expired or is invalid' });
				}
				device.signIn();
				return answer(200, device.sessions());
			}
			// The provider's sign-in as the Worker runs it (apps/api/src/auth/oauth.ts): the browser is
			// another device, and only carries the code back to the app that started.
			const url = new URL(request.url ?? '', `http://${request.headers.host}`);
			const query = (name: string) => url.searchParams.get(name) ?? '';
			const redirect = (to: string) => response.writeHead(302, { location: to }).end();
			if (url.pathname === '/v1/auth/oauth/start') {
				const flow = crypto.randomUUID();
				flows.set(flow, { device: id, returnTo: query('return_to') });
				return redirect(`${url.origin}/provider?flow=${flow}`);
			}
			if (url.pathname === '/provider') {
				browsers.push(request.headers['user-agent'] ?? '');
				const answers = refusing ? 'error=access_denied' : 'code=the-code';
				return redirect(`${url.origin}/v1/auth/oauth/callback?flow=${query('flow')}&${answers}`);
			}
			if (url.pathname === '/v1/auth/oauth/callback') {
				const flow = flows.get(query('flow'))!;
				if (flow.device !== id) return redirect(`${flow.returnTo}${url.search}`);
				flows.delete(query('flow'));
				if (query('error')) return redirect(`${flow.returnTo}?oauth=error&oauth_reason=cancelled`);
				device.signIn();
				return redirect(`${flow.returnTo}?oauth=success&oauth_reason=sign-in&oauth_intent=sign-in`);
			}
			await answerRest(device, {
				request: () => ({
					url: () => `http://api.test${request.url}`,
					method: () => request.method ?? 'GET',
					headers: () => headers,
					postDataJSON: () => json,
					postDataBuffer: () => body
				}),
				fulfill: (result) => {
					if (!result.body) return answer(result.status ?? 200, result.json);
					response.writeHead(result.status ?? 200, { 'content-type': result.contentType });
					response.end(result.body);
				},
				abort: () => request.socket.destroy()
			});
		})().catch((error: unknown) => {
			console.error(error);
			request.socket.destroy();
		});
	});
	await new Promise<void>((ready) => http.listen(0, '127.0.0.1', ready));
	return {
		url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/v1`,
		devices,
		origins,
		agents,
		browsers,
		/** Whether the person cancels at the provider. */
		refuse: (value: boolean) => (refusing = value),
		async stop() {
			http.closeAllConnections();
			await new Promise((done) => http.close(done));
		}
	};
}

async function readBody(request: IncomingMessage) {
	const parts: Buffer[] = [];
	for await (const part of request) parts.push(part as Buffer);
	return Buffer.concat(parts);
}
