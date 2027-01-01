import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, test as base, type Browser, type Page } from 'playwright/test';

const BINARY = resolve(
	process.env.BLANK_BINARY ??
		fileURLToPath(new URL('../src-tauri/target/release/ez-blank-native.exe', import.meta.url))
);
const PORT = 9333;
/** No API, unless a test brings one. Every start of the app would ask the real one who it is. */
const NO_API = { BLANK_API_URL: 'http://127.0.0.1:9/v1' };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** The system clock with fractions of a millisecond, as the page's own times have. */
const now = () => performance.timeOrigin + performance.now();

export interface RunningApp {
	page: Page;
	process: ChildProcess;
	startedAt: number;
	/** Closes the window as its close button does, and returns once the app has ended. */
	close(): Promise<void>;
	/** Ends the app with no warning, as a crash or a power cut would. */
	kill(): Promise<void>;
}

/** Starts the app and connects to its page. */
export async function startApp(
	dataDirectory: string,
	environment: Record<string, string> = {},
	binary = BINARY
): Promise<RunningApp> {
	if (process.platform !== 'win32') throw new Error('These tests drive the Windows app.');
	const startedAt = now();
	const app = spawn(binary, [], {
		stdio: 'ignore',
		env: {
			...process.env,
			...NO_API,
			BLANK_DATA_DIR: dataDirectory,
			WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
			...environment
		}
	});
	const ended = new Promise<void>((done) => app.once('exit', () => done()));
	const { browser, page } = await connect(app).catch((error: unknown) => {
		// Left running, it would take the next start over instead of letting it be one.
		spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F']);
		throw error;
	});

	async function end(limit: number) {
		const inTime = await Promise.race([ended.then(() => true), sleep(limit).then(() => false)]);
		await browser.close().catch(() => {});
		if (!inTime) {
			spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F']);
			throw new Error('The app did not end.');
		}
		// WebView2's own processes let go of the folder and the port a moment later.
		await until(async () => !(await portAnswers()), 'the web view to end');
	}
	return {
		page,
		process: app,
		startedAt,
		async close() {
			spawnSync('taskkill', ['/PID', String(app.pid)]);
			await end(10_000);
		},
		async kill() {
			spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F']);
			await end(10_000);
		}
	};
}

/** Starts Blank while it is running, and returns the exit code once it has handed over. */
export function startAgain(dataDirectory: string) {
	const env = { ...process.env, ...NO_API, BLANK_DATA_DIR: dataDirectory };
	const second = spawn(BINARY, [], { env });
	return new Promise<number | null>((done) => second.once('exit', done));
}

async function connect(app: ChildProcess): Promise<{ browser: Browser; page: Page }> {
	await until(async () => app.exitCode !== null || portAnswers(), 'the web view to start');
	if (app.exitCode !== null) throw new Error(`The app ended at once (${app.exitCode}).`);
	const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 15_000 });
	let page: Page | undefined;
	await until(async () => {
		page = browser.contexts()[0]?.pages()[0];
		return page !== undefined;
	}, 'the page');
	await editorOf(page!).waitFor();
	return { browser, page: page! };
}

async function portAnswers() {
	return fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1000) }).then(
		(response) => response.ok,
		() => false
	);
}

async function until(check: () => Promise<boolean> | boolean, what: string) {
	const deadline = Date.now() + 30_000;
	while (!(await check())) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
		await sleep(20);
	}
}

export const editorOf = (page: Page) => page.getByRole('textbox', { name: 'Markdown editor' });

export async function emptyDataDirectory() {
	return mkdtemp(join(tmpdir(), 'blank-app-'));
}

export async function removeDataDirectory(directory: string) {
	await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

/** `start` opens the app on this test's own data folder; what is still open is ended after it. */
export const test = base.extend<{
	dataDirectory: string;
	start(environment?: Record<string, string>): Promise<RunningApp>;
}>({
	// eslint-disable-next-line no-empty-pattern -- Playwright reads the fixtures it needs from it
	dataDirectory: async ({}, use) => {
		const directory = await emptyDataDirectory();
		await use(directory);
		await removeDataDirectory(directory).catch(() => {});
	},
	start: async ({ dataDirectory }, use) => {
		const started: RunningApp[] = [];
		await use(async (environment) => {
			const app = await startApp(dataDirectory, environment);
			started.push(app);
			return app;
		});
		for (const app of started) if (app.process.exitCode === null) await app.kill().catch(() => {});
	}
});
