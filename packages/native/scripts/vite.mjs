import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { rmSync } from 'node:fs';

const require = createRequire(import.meta.url);
const vite = join(dirname(require.resolve('vite/package.json')), 'bin/vite.js');
// Run from the app's folder: `vite.mjs dev <port>` or `vite.mjs build`.
const [mode, port] = process.argv.slice(2);
if (mode !== 'build' && !(mode === 'dev' && port)) throw new Error('Use dev <port> or build.');

const args =
	mode === 'dev' ? ['dev', '--host', '0.0.0.0', '--port', port, '--strictPort'] : ['build'];
const result = spawnSync(process.execPath, [vite, ...args], {
	env: { ...process.env, VITE_EZ_NATIVE: '1' },
	stdio: 'inherit'
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
if (mode === 'build') {
	// A packaged binary owns its assets; a web service worker must never replace them.
	rmSync('build-tauri/service-worker.js', { force: true });
}
