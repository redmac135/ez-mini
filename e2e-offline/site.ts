import { readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUILDS = path.join(path.dirname(fileURLToPath(import.meta.url)), '.builds');

/**
 * What the site serves: the newest release, this checkout, or a release after it. The last one is
 * this build with another version in its worker, which is all a browser goes by.
 */
export type Version = 'released' | 'this' | 'next';

const TYPES: Record<string, string> = {
	'.css': 'text/css; charset=utf-8',
	'.html': 'text/html; charset=utf-8',
	'.ico': 'image/x-icon',
	'.js': 'application/javascript',
	'.json': 'application/json',
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
	'.ttf': 'font/ttf',
	'.txt': 'text/plain; charset=utf-8',
	'.webmanifest': 'application/manifest+json',
	'.woff2': 'font/woff2'
};

/** One app's website, hosted the way Cloudflare Pages does it, that can go down or be updated. */
export class Site {
	version: Version;
	/** Paths the host doesn't have, though the version lists them. */
	readonly missing = new Set<string>();
	/** Every path asked for since this was last emptied. */
	requests: string[] = [];
	url = '';
	private server: Server | null = null;
	private port = 0;

	constructor(
		private readonly app: string,
		version: Version
	) {
		this.version = version;
	}

	async start() {
		this.server = createServer((request, response) => {
			const { pathname } = new URL(request.url!, 'http://site');
			this.requests.push(pathname);
			const { type, body } = this.file(pathname);
			response.writeHead(200, {
				'content-type': type,
				'cache-control': 'public, max-age=0, must-revalidate'
			});
			response.end(body);
		});
		await new Promise<void>((resolve) => this.server!.listen(this.port, '127.0.0.1', resolve));
		this.port = (this.server.address() as AddressInfo).port;
		this.url = `http://127.0.0.1:${this.port}`;
	}

	async stop() {
		const server = this.server;
		this.server = null;
		if (!server) return;
		const closed = new Promise((resolve) => server.close(resolve));
		server.closeAllConnections();
		await closed;
	}

	/** The name of the cache a version keeps. */
	cacheName(version: Version) {
		const { version: built } = JSON.parse(this.read(version, '/_app/version.json').toString());
		return `${this.app}-${built}${version === 'next' ? '-next' : ''}`;
	}

	private read(version: Version, pathname: string) {
		const build = version === 'released' ? 'released' : 'this';
		return readFileSync(path.join(BUILDS, build, `ez-${this.app}`, pathname));
	}

	private has(pathname: string) {
		if (pathname === '/' || this.missing.has(pathname)) return false;
		const build = this.version === 'released' ? 'released' : 'this';
		const file = path.join(BUILDS, build, `ez-${this.app}`, path.normalize(pathname));
		return statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
	}

	/** A path that is no file gets the app's page, as on Pages for a site with no 404 page. */
	private file(pathname: string): { type: string; body: Buffer | string } {
		if (!this.has(pathname)) {
			const html = this.read(this.version, '/index.html').toString();
			// So a test can tell which version a tab runs.
			return {
				type: TYPES['.html']!,
				body: html.replace('<html', `<html data-version="${this.version}"`)
			};
		}
		const body = this.read(this.version, pathname);
		const type = TYPES[path.extname(pathname)] ?? 'application/octet-stream';
		return pathname === '/service-worker.js'
			? { type, body: this.worker(body.toString()) }
			: { type, body };
	}

	private worker(source: string) {
		const { version } = JSON.parse(this.read(this.version, '/_app/version.json').toString());
		const own = this.version === 'next' ? source.replaceAll(version, `${version}-next`) : source;
		return `${HIDDEN_BY_ADDRESS}\n${own}`;
	}
}

/**
 * Browsers under test report every tab as visible, so a tab opened at `/?hidden` counts as hidden
 * to the worker. Everything after that, the question, the answer and the reload, is real.
 */
const HIDDEN_BY_ADDRESS = `{
	const visibility = Object.getOwnPropertyDescriptor(WindowClient.prototype, 'visibilityState');
	Object.defineProperty(WindowClient.prototype, 'visibilityState', {
		get() { return new URL(this.url).searchParams.has('hidden') ? 'hidden' : visibility.get.call(this); }
	});
}`;
