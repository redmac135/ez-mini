import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error('Run through pnpm tauri.');
const cli = ['dlx', '@tauri-apps/cli@2.13.1'];
function run(args) {
	const result = spawnSync(process.execPath, [pnpm, ...cli, ...args], { stdio: 'inherit' });
	if (result.error) throw result.error;
	if (result.status !== 0) process.exit(result.status ?? 1);
}
const drawIcons = () => run(['icon', 'static/android-chrome-512x512.png']);
const args = process.argv.slice(2);
if (args[0] !== 'icon' && !existsSync('src-tauri/icons/icon.ico')) drawIcons();
run(args);
// A new iPhone or Android project comes with Tauri's own icon.
if (args[1] === 'init') drawIcons();
