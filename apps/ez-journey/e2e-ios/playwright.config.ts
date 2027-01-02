import { defineConfig } from 'playwright/test';
import { iphoneTests } from '../../../packages/native/testing/config';

export default defineConfig(iphoneTests, { testDir: '.', globalSetup: './iphone.ts' });
