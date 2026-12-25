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
