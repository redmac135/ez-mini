import { defineConfig } from 'playwright/test';

/**
 * Tests of the Windows app itself: the program people install, driven through WebView2's
 * debugging port (https://playwright.dev/docs/webview2), each test with an empty data folder.
 * Build it first, on Windows, then:
 *
 *   pnpm --filter @ez/apps-blank tauri build --no-bundle
 *   pnpm --filter @ez/apps-blank test:native
 */
export default defineConfig({
	testDir: '.',
	testMatch: '*.spec.ts',
	// Blank runs once per computer, so the tests take turns.
	workers: 1,
	timeout: 60_000,
	forbidOnly: Boolean(process.env.CI),
	reporter: process.env.CI ? [['github'], ['list']] : 'list'
});
