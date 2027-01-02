import { createServer, type Server } from 'node:http';
import type { BrowserContext, Route } from 'playwright/test';

const PORT = 1350;
type Handler = (route: Route) => unknown;

/**
 * The tests' API behind a real address. Playwright answers requests itself in Chromium, but in
 * WebKit it doesn't see those of a page that has a service worker. They go out, and come here.
 */
export class ApiServer {
	private server: Server | null = null;
	private handler: Handler = (route) => route.abort();

	/** Stands in for the context that an API attaches to, and keeps its answers for this server. */
	standIn(context: BrowserContext): BrowserContext {
		return new Proxy(context, {
			get: (target, name) => {
				if (name === 'route') {
					return async (url: string | RegExp, handler: Handler) => {
						if (String(url).includes(`localhost:${PORT}`)) this.handler = handler;
						else await target.route(url, handler);
					};
				}
				const value = Reflect.get(target, name) as unknown;
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
	}

	async start() {
		const server = createServer(async (request, response) => {
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(chunk as Buffer);
			const body = Buffer.concat(chunks);
			const headers = {
				'access-control-allow-origin': request.headers.origin ?? '*',
				'access-control-allow-credentials': 'true',
				'access-control-allow-headers':
					request.headers['access-control-request-headers'] ?? 'content-type',
				'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE'
			};
			if (request.method === 'OPTIONS') {
				response.writeHead(204, headers).end();
				return;
			}
			const reply: Parameters<Route['fulfill']>[0] = {};
			const answered = await this.handler({
				request: () => ({
					url: () => `http://localhost:${PORT}${request.url}`,
					method: () => request.method,
					headers: () => request.headers,
					postDataJSON: () => (body.length ? JSON.parse(body.toString()) : null),
					postDataBuffer: () => (body.length ? body : null)
				}),
				fulfill: async (options: typeof reply) => (Object.assign(reply, options), true),
				abort: async () => false
			} as unknown as Route);
			if (answered === false) {
				request.socket.destroy();
				return;
			}
			const json = reply.json !== undefined;
			response.writeHead(reply.status ?? 200, {
				...headers,
				...reply.headers,
				'content-type': reply.contentType ?? (json ? 'application/json' : 'text/plain')
			});
			response.end(json ? JSON.stringify(reply.json) : reply.body);
		});
		await new Promise<void>((resolve) => server.listen(PORT, 'localhost', resolve));
		this.server = server;
	}

	async stop() {
		const server = this.server;
		this.server = null;
		if (!server) return;
		const closed = new Promise((resolve) => server.close(resolve));
		server.closeAllConnections();
		await closed;
	}
}
