import { defineConfig, devices } from 'playwright/test';

/**
 * Browser checks against the real local development stack, not a fake API. Start the stack
 * first (apps/api/README.md#development): `pnpm dev:supabase`, `pnpm dev:mailbox`, the
 * Worker and Blank's dev server. Then, from the repo root:
 *
 *   npx playwright test -c apps/ez-blank/e2e-dev/playwright.config.ts
 */
export default defineConfig({
	testDir: '.',
	testMatch: '*.spec.ts',
	workers: 1,
	timeout: 300_000,
	reporter: 'line',
	use: {
		...devices['Desktop Chrome'],
		// Same site as the Worker on localhost:1350, so its session cookies work over http.
		baseURL: 'http://localhost:1351',
		...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
			? { launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } }
			: {}),
		trace: 'retain-on-failure'
	}
});
