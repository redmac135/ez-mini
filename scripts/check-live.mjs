#!/usr/bin/env node
// Checks from outside that production works: every app's page and its first script load, and the API
// answers through its database. Reads only, signs in nowhere and prints no content.
//
//   node scripts/check-live.mjs
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const APPS = ['blank', 'repeat', 'journey', 'connect', 'distance', 'action'];
const APP = (name) => `https://${name}.ethanzhao.ca/`;
const API = 'https://mini.api.ethanzhao.ca/v1';
const ATTEMPTS = 3;
const WAIT_MS = 20_000;

async function get(url, fetcher) {
	const response = await fetcher(url, { signal: AbortSignal.timeout(15_000), redirect: 'follow' });
	return { status: response.status, text: await response.text() };
}

async function checkApp(name, fetcher) {
	const page = await get(APP(name), fetcher);
	if (page.status !== 200) throw new Error(`the page answered ${page.status}`);
	const script = /_app\/immutable\/entry\/start\.[\w-]+\.js/.exec(page.text)?.[0];
	if (!script) throw new Error('the page does not name the app’s script');
	const code = await get(new URL(script, APP(name)), fetcher);
	// A missing file can come back as the page itself, with a 200.
	if (code.status !== 200 || code.text.trimStart().startsWith('<')) {
		throw new Error(`its script answered ${code.status}`);
	}
}

async function checkApi(fetcher) {
	const version = await get(`${API}/version`, fetcher);
	if (version.status !== 200) throw new Error(`/version answered ${version.status}`);
	// No such page exists. Only the database can say so in these words, so this goes all the way.
	const { status, text } = await get(
		`${API}/links/resolve?username=check-live&page=check-live`,
		fetcher
	);
	if (status !== 404 || !text.includes('The requested item was not found.')) {
		throw new Error(`a lookup in the database answered ${status}`);
	}
}

/** Returns a line for each thing that still fails after every attempt. */
export async function checkLive({
	fetcher = fetch,
	attempts = ATTEMPTS,
	waitMs = WAIT_MS,
	log = console.log
} = {}) {
	const checks = [
		...APPS.map((name) => ({ name, run: () => checkApp(name, fetcher) })),
		{ name: 'API', run: () => checkApi(fetcher) }
	];
	const results = await Promise.all(
		checks.map(async ({ name, run }) => {
			for (let attempt = 1; ; attempt += 1) {
				try {
					await run();
					log(`${name}: fine`);
					return null;
				} catch (error) {
					const problem = `${name}: ${error.message}`;
					log(`${problem} (attempt ${attempt} of ${attempts})`);
					if (attempt === attempts) return problem;
					await sleep(waitMs);
				}
			}
		})
	);
	return results.filter(Boolean);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	const problems = await checkLive();
	for (const problem of problems) console.log(`::error::${problem}`);
	process.exitCode = problems.length ? 1 : 0;
}
