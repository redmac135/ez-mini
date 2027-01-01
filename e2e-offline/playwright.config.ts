import { defineConfig, devices } from 'playwright/test';

/**
 * Runs the built apps as they are deployed, with their real service workers, which the dev servers
 * of `pnpm test:e2e` don't have. `pnpm build:offline` makes the builds first.
 */
const chromiumPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

export default defineConfig({
	testDir: '.',
	testMatch: '*.spec.ts',
	fullyParallel: true,
	forbidOnly: Boolean(process.env.CI),
	retries: process.env.CI ? 1 : 0,
	workers: process.env.CI ? 2 : undefined,
	timeout: 60_000,
	expect: { timeout: 15_000 },
	reporter: process.env.CI ? [['github'], ['list']] : 'list',
	outputDir: '../test-results/offline',
	use: { trace: 'retain-on-failure' },
	projects: [
		{
			name: 'chromium',
			use: {
				...devices['Desktop Chrome'],
				...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {})
			}
		},
		// Safari's engine. One at a time, because its API has to be at the address in the builds.
		{ name: 'webkit', workers: 1, use: { ...devices['Desktop Safari'] } }
	]
});
