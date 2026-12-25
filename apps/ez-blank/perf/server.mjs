import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';

/**
 * Serves a build the way Cloudflare Pages does: brotli, an ETag, `max-age=0, must-revalidate`
 * unless the build's `_headers` says otherwise, and the root page for unknown paths. Each
 * response waits `latencyMs`, and `log` holds every request with the bytes it sent.
 */
export async function serveBuild(first, { latencyMs = 0 } = {}) {
	let directory = first;
	const files = new Map();
	const rules = headerRules(path.join(directory, '_headers'));
	const log = [];
	const read = (pathname) => {
		let name = pathname === '/' ? '/index.html' : pathname;
		let file = path.join(directory, name);
		if (!file.startsWith(directory) || !existsSync(file) || !statSync(file).isFile()) {
			name = '/index.html';
			file = path.join(directory, name);
		}
		if (!files.has(name)) {
			const raw = readFileSync(file);
			const type = TYPES[path.extname(name)] ?? 'application/octet-stream';
			const compress = /javascript|json|css|html|svg|text|ttf/.test(type);
			files.set(name, {
				type,
				etag: `"${createHash('sha1').update(raw).digest('hex')}"`,
				encoding: compress ? 'br' : null,
				body: compress
					? brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })
					: raw
			});
		}
		return files.get(name);
	};
	const server = createServer((request, response) => {
		const { pathname } = new URL(request.url, 'http://localhost');
		const file = read(pathname);
		setTimeout(() => {
			const cache =
				rules.find((rule) => pathname.startsWith(rule.prefix))?.cache ??
				'public, max-age=0, must-revalidate';
			const headers = { etag: file.etag, 'cache-control': cache, 'content-type': file.type };
			if (request.headers['if-none-match'] === file.etag) {
				log.push({ pathname, status: 304, bytes: 0 });
				response.writeHead(304, headers).end();
				return;
			}
			if (file.encoding) headers['content-encoding'] = file.encoding;
			log.push({ pathname, status: 200, bytes: file.body.length });
			response.writeHead(200, headers).end(file.body);
		}, latencyMs);
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		url: `http://127.0.0.1:${server.address().port}`,
		log,
		/** Serves another build from now on, as a release does. */
		release(next) {
			directory = next;
			files.clear();
		},
		close: () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve)))
	};
}

const TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript',
	'.css': 'text/css',
	'.json': 'application/json',
	'.webmanifest': 'application/manifest+json',
	'.txt': 'text/plain',
	'.png': 'image/png',
	'.ico': 'image/x-icon',
	'.ttf': 'font/ttf',
	'.woff2': 'font/woff2'
};

function headerRules(file) {
	if (!existsSync(file)) return [];
	const rules = [];
	for (const line of readFileSync(file, 'utf8').split('\n')) {
		if (line.startsWith('/')) rules.push({ prefix: line.trim().replace(/\*$/, ''), cache: null });
		const cache = /^\s+cache-control:\s*(.+)$/i.exec(line);
		if (cache && rules.length > 0) rules.at(-1).cache = cache[1].trim();
	}
	return rules.filter((rule) => rule.cache);
}
