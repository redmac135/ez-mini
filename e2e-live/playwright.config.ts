import { defineConfig, devices } from 'playwright/test';

/** Opens the live apps in a real browser, signed out, as the release does before it merges. */
export default defineConfig({
	testDir: '.',
	testMatch: '*.spec.ts',
	fullyParallel: true,
	forbidOnly: true,
	// A release that fails here is taken back, so one slow answer isn't enough to fail it.
	retries: 2,
	workers: 3,
	timeout: 60_000,
	expect: { timeout: 20_000 },
	reporter: process.env.CI ? [['github'], ['list']] : 'list',
	outputDir: '../test-results/live',
	use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' }
});
