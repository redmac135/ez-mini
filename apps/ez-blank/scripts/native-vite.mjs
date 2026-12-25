import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { cpSync, rmSync } from 'node:fs';

const require = createRequire(import.meta.url);
const vite = join(dirname(require.resolve('vite/package.json')), 'bin/vite.js');
const mode = process.argv[2];
if (mode !== 'dev' && mode !== 'build') throw new Error('Use dev or build.');

const args =
	mode === 'dev' ? ['dev', '--host', '0.0.0.0', '--port', '1358', '--strictPort'] : ['build'];
const result = spawnSync(process.execPath, [vite, ...args], {
	env: { ...process.env, VITE_BLANK_NATIVE: '1' },
	stdio: 'inherit'
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
if (mode === 'build') {
	// A packaged binary owns its assets; a web service worker must never replace them.
	rmSync(new URL('../build-tauri/service-worker.js', import.meta.url), { force: true });
	for (const style of ['Regular', 'Italic', 'Bold', 'BoldItalic']) {
		const file = `RobotoMono-${style}.ttf`;
		cpSync(
			new URL(`../src/lib/editor/pdf-fonts/${file}`, import.meta.url),
			new URL(`../build-tauri/fonts/${file}`, import.meta.url)
		);
	}
}
