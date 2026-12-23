import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const designFiles = [
	'packages/design/colors.css',
	'packages/design/spacing.css',
	'packages/design/radius.css',
	'packages/design/animation.css',
	'packages/design/typography.css'
];

async function read(path) {
	return readFile(new URL(`../${path}`, import.meta.url), 'utf8');
}

test('design package exports only generic tokens', async () => {
	const designCss = (await Promise.all(designFiles.map(read))).join('\n');

	assert.equal(designCss.includes('--color-editor'), false);
	assert.equal(designCss.includes('--size-editor'), false);
	assert.equal(designCss.includes('--font-size-editor'), false);
	assert.equal(designCss.includes('--line-height-editor'), false);
});

test('editor-specific tokens live with the editor component', async () => {
	const editorCss = await read('packages/editor/src/Editor.svelte');
	const blankRoute = await read('apps/ez-blank/src/routes/+page.svelte');

	assert.equal(editorCss.includes('--editor-caret-color'), true);
	assert.equal(editorCss.includes('--editor-selection-color'), true);
	assert.equal(editorCss.includes('--editor-max-width'), false);
	assert.equal(blankRoute.includes('<Workspace maxWidth='), true);
});

test('token entrypoints include animation tokens', async () => {
	const tokensCss = await read('packages/design/tokens.css');
	const indexCss = await read('packages/design/index.css');

	assert.match(tokensCss, /@import '\.\/index\.css';/);
	assert.match(indexCss, /@import '\.\/animation\.css';/);
});

test('PWA support uses SvelteKit native service worker instead of the Vite plugin', async () => {
	const viteConfig = await read('apps/ez-blank/vite.config.ts');
	const serviceWorker = await read('apps/ez-blank/src/service-worker.ts');
	const layout = await read('apps/ez-blank/src/routes/+layout.svelte');
	const manifest = JSON.parse(await read('apps/ez-blank/static/manifest.webmanifest'));

	assert.equal(viteConfig.includes('@vite-pwa/sveltekit'), false);
	assert.equal(serviceWorker.includes('$service-worker'), true);
	assert.equal(layout.includes('controllerchange'), true);
	assert.equal(layout.includes('queueAppUpdatedNotice'), true);
	assert.equal(manifest.display, 'standalone');
	assert.equal(manifest.icons.length >= 2, true);
});

test('service worker serves cached app shell before remote navigation fetches', async () => {
	const serviceWorker = await read('apps/ez-blank/src/service-worker.ts');

	assert.match(serviceWorker, /caches\.match\(APP_SHELL\)/);
	assert.match(serviceWorker, /event\.waitUntil\(refreshedShell\)/);
	assert.equal(serviceWorker.includes('fetch(event.request).catch'), false);
});

test('top chrome controls share one fixed container to avoid overscroll drift', async () => {
	const page = await read('apps/ez-blank/src/routes/+page.svelte');

	assert.match(page, /\.top-chrome\s*\{\s*position:\s*fixed;/);
	assert.match(page, /\.drawer-toggle\s*\{\s*position:\s*absolute;/);
	assert.match(
		page,
		/\.top-chrome :global\(\.navbar-shell\),\s*\n\s*\.top-chrome :global\(\.navbar\)\s*\{\s*\n\s*pointer-events: none;/
	);
	assert.equal(page.includes('.drawer-toggle {\n\t\tposition: fixed;'), false);
});

test('tab order keeps count before settings and disables hidden drawer tab stops', async () => {
	const page = await read('apps/ez-blank/src/routes/+page.svelte');

	assert.equal(page.indexOf('class="count-shell"') < page.indexOf('<Navbar visible='), true);
	assert.match(page, /tabindex=\{countVisible \? 0 : -1\}/);
	assert.match(
		page,
		/<Sidebar[\s\S]*ariaHidden=\{!drawerOpen\}[\s\S]*inert=\{!drawerOpen\}[\s\S]*>/
	);
});

test('Worker Wrangler config disables generated preview and workers.dev URLs', async () => {
	const apiWrangler = await read('apps/api/wrangler.toml');

	assert.match(apiWrangler, /workers_dev = false/);
	assert.match(apiWrangler, /preview_urls = false/);
});

/** The rules in a CSS text (or a Svelte file's <style>), as [selector, declarations]. */
function rules(text) {
	const css = text.includes('<style')
		? (text.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '')
		: text;
	return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [
		m[1].trim(),
		m[2]
	]);
}

function tokenBlock(css, selector) {
	const start = css.indexOf(`${selector} {`);
	assert.notEqual(start, -1, selector);
	const body = css.slice(start, css.indexOf('}', start));
	return new Set([...body.matchAll(/(--color-[a-z-]+)\s*:/g)].map((m) => m[1]));
}

test('every page starts on the theme surface and ink, and controls take their parent ink', async () => {
	const base = rules(await read('packages/design/index.css'));
	const body = base.find(([selector]) => selector === 'body')?.[1] ?? '';
	assert.match(body, /background-color:\s*var\(--color-bg\)/);
	assert.match(body, /(^|[;\s])color:\s*var\(--color-fg\)/);
	const controls = base.find(([selector]) => /button/.test(selector) && /textarea/.test(selector));
	assert.ok(controls, 'a rule for button, input, select and textarea');
	assert.match(controls[1], /color:\s*inherit/);
	for (const app of ['home', 'ez-blank', 'ez-repeat', 'ez-journey', 'ez-connect', 'ez-distance']) {
		const layout = await read(`apps/${app}/src/routes/+layout.svelte`);
		assert.match(layout, /import '@ez\/design\/tokens\.css';/, app);
	}
});

test('every colour token has a light and a dark value', async () => {
	const colors = await read('packages/design/colors.css');
	const light = tokenBlock(colors, "body[data-theme='light']");
	const dark = tokenBlock(colors, "body[data-theme='dark']");
	assert.ok(light.size > 5);
	assert.deepEqual([...dark].sort(), [...light].sort());
});

test('shared components that paint a surface also set its ink', async () => {
	const dir = 'packages/ui/src/lib';
	const files = (await readdir(new URL(`../${dir}`, import.meta.url))).filter(
		(name) => name.endsWith('.svelte') && !name.includes('.stories.')
	);
	const surface = /background(-color)?\s*:\s*var\(--color-(bg|panel)\)/;
	const missing = [];
	for (const name of files) {
		for (const [selector, body] of rules(await read(`${dir}/${name}`))) {
			if (surface.test(body) && !/(^|[;\s])color\s*:/.test(body))
				missing.push(`${name} ${selector}`);
		}
	}
	assert.deepEqual(missing, []);
});
