import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { Page } from 'playwright/test';
import type { LocalStore } from '../src/lib/blank/local-store';

type Tools = {
	contract(kind: StoreKind): Promise<string[]>;
	open(kind: StoreKind): Promise<LocalStore>;
};
export type StoreKind = 'sqlite' | 'indexedDb';
declare global {
	interface Window {
		blankTools: Tools;
	}
}

let bundle: Promise<string> | null = null;

/** Puts Blank's own store code into the app's page as `window.blankTools`, for a test to call. */
export async function addPageTools(page: Page) {
	bundle ??= build({
		stdin: {
			contents: `
				import { runStoreContract } from './tests/support/store-contract';
				import { openLocalStore } from './src/lib/blank/local-store';
				import { createNativeStore } from './src/lib/native/store';
				const open = async (kind) => (kind === 'sqlite' ? createNativeStore() : openLocalStore());
				window.blankTools = { open, contract: (kind) => runStoreContract(() => open(kind)) };
			`,
			resolveDir: fileURLToPath(new URL('..', import.meta.url)),
			loader: 'ts'
		},
		bundle: true,
		format: 'iife',
		write: false
	}).then((result) => result.outputFiles[0]!.text);
	await page.evaluate(await bundle);
}
