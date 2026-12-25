import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FakeDevice, FakeServer, type FakeAccount } from '../e2e/support/fake-server';

/**
 * The website tests' fake API (e2e/support/fake-server.ts) on a real port, signing in with an
 * emailed code and a cookie as the Worker does, for the app's own requests.
 */
export async function startFakeApi(server: FakeServer, account: FakeAccount) {
	const devices = new Map<string, FakeDevice>();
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
			const device = devices.get(id) ?? new FakeDevice(server);
			devices.set(id, device);
			if (!cookie) {
				response.setHeader('set-cookie', `device=${id}; Path=/; HttpOnly; Secure; Max-Age=7776000`);
			}
			const answer = (status: number, json: unknown) => {
				response.writeHead(status, { 'content-type': 'application/json' });
				response.end(JSON.stringify(json));
			};
			const path = (request.url ?? '').replace('/v1', '');
			const json = body ? (JSON.parse(body) as Record<string, unknown>) : null;
			if (path === '/auth/login') return answer(200, { sent: true });
			if (path === '/auth/verify') {
				if (json?.email !== account.email || json?.token !== '12345678') {
					return answer(400, { error: 'Token has expired or is invalid' });
				}
				device.signIn(account, { active: true });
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
				device.signIn(account, { active: true });
				return redirect(`${flow.returnTo}?oauth=success&oauth_reason=sign-in&oauth_intent=sign-in`);
			}
			// Everything else is the shared fake server's, which answers a Playwright route.
			const route = {
				request: () => ({
					url: () => `http://api.test${request.url}`,
					method: () => request.method,
					headers: () => headers,
					postDataJSON: () => json
				}),
				fulfill: (result: { status?: number; json: unknown }) =>
					answer(result.status ?? 200, result.json),
				abort: () => request.socket.destroy()
			};
			await (
				server as unknown as { handle(device: FakeDevice, route: unknown): Promise<void> }
			).handle(device, route);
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
	return Buffer.concat(parts).toString('utf8');
}
