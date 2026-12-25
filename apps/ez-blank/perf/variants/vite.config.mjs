import { svelte } from '@sveltejs/vite-plugin-svelte';
import path from 'node:path';
const cm = path.join(process.env.CM_DIR, 'node_modules');
export default {
	root: import.meta.dirname,
	base: './',
	plugins: [svelte({ configFile: false })],
	resolve: { alias: [
		...['@codemirror/state', '@codemirror/view', '@codemirror/commands', 'y-codemirror.next', 'yjs'].map((name) => ({ find: new RegExp(`^${name}$`), replacement: path.join(cm, name) }))
	] },
	build: { outDir: path.resolve(process.env.OUT_DIR), emptyOutDir: true }
};
