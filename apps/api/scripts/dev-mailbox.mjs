import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

/** Local-only Resend-shaped sink. Nothing is forwarded or delivered. */
export function createDevMailbox() {
	const messages = [];
	const deliveries = new Map();
	return createServer(async (request, response) => {
		response.setHeader('content-type', 'application/json');
		response.setHeader('cache-control', 'no-store');
		function reply(status, body) {
			response.writeHead(status).end(JSON.stringify(body));
		}
		if (request.method === 'GET' && request.url === '/messages') return reply(200, messages);
		if (request.method !== 'POST' || request.url !== '/emails') return reply(404, {});
		if (request.headers['content-type'] !== 'application/json') return reply(415, {});
		let raw = '';
		for await (const chunk of request) {
			raw += chunk;
			if (raw.length > 65536) return reply(413, {});
		}
		let message;
		try {
			message = JSON.parse(raw);
		} catch {
			return reply(400, {});
		}
		if (
			!Array.isArray(message?.to) ||
			message.to.length !== 1 ||
			typeof message.to[0] !== 'string' ||
			!/^[^@\s]+@(?:[a-z0-9-]+\.)*test$/i.test(message.to[0]) ||
			typeof message.subject !== 'string' ||
			typeof message.text !== 'string'
		)
			return reply(400, { error: 'Only one .test recipient is supported.' });
		const key = request.headers['idempotency-key'];
		if (typeof key !== 'string' || !key) return reply(400, {});
		const fingerprint = JSON.stringify({
			to: message.to,
			subject: message.subject,
			text: message.text
		});
		const existing = deliveries.get(key);
		if (existing && existing.fingerprint !== fingerprint) return reply(409, {});
		let id = existing?.id;
		if (!id) {
			id = `dev-${messages.length + 1}`;
			deliveries.set(key, { id, fingerprint });
			messages.push({ id, to: message.to, subject: message.subject, text: message.text });
		}
		return reply(200, { id });
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	createDevMailbox().listen(1354, '127.0.0.1', () => {
		process.stdout.write('Development mailbox listening at http://127.0.0.1:1354/messages\n');
	});
}
