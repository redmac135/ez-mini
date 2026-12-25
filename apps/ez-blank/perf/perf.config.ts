import { defineConfig, devices } from 'playwright/test';
export default defineConfig({ testDir: '.', testMatch: '*.perf.ts', workers: 1, retries: 0, timeout: 900_000, reporter: 'list', use: { ...devices['Desktop Chrome'] } });
