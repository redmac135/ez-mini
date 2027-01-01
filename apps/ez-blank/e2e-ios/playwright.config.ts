import { defineConfig } from 'playwright/test';

/**
 * Tests of the iPhone app in Apple's simulator, by touch (BlankTests.swift). Playwright starts each
 * of them and plays the API. They need a Mac with Xcode. Build the app first, then:
 *
 *   pnpm --filter @ez/apps-blank tauri ios init
 *   pnpm --filter @ez/apps-blank tauri ios build --debug --target aarch64-sim
 *   pnpm --filter @ez/apps-blank test:ios
 */
export default defineConfig({
	testDir: '.',
	testMatch: '*.spec.ts',
	globalSetup: './simulator.ts',
	// One simulated iPhone, so the tests take turns.
	workers: 1,
	// The first start on a new simulated iPhone takes minutes by itself.
	timeout: 10 * 60_000,
	// A simulator on a busy machine can be slow to answer; a second failure is the app's.
	retries: process.env.CI ? 1 : 0,
	forbidOnly: Boolean(process.env.CI),
	reporter: process.env.CI ? [['github'], ['list']] : 'list'
});
