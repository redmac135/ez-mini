import { expect, test, type Page } from 'playwright/test';
import { openSettings } from './support/helpers';
import { waitForLocalPages } from './support/local-ready';

// Intent: pages are written in the font chosen in the settings menu, sans at first, and the
// interface is always in the device's sans font. Writing in Vim mode is always monospace, and
// turning it off brings the chosen font back. Wrapped lists and quotes line up under their words,
// and tables and code keep their columns, in every font.

const editorOf = (page: Page) => page.getByRole('textbox', { name: 'Markdown editor' });
const body = (page: Page) => page.locator('body');

async function pressInSettings(page: Page, name: string) {
	await openSettings(page);
	await page
		.getByRole('menu', { name: 'Editor settings' })
		.getByRole('button', { name, exact: true })
		.click();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('menu', { name: 'Editor settings' })).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
	await page.route('http://localhost:1350/v1/**', (route) =>
		route.fulfill({
			json: route.request().url().endsWith('/auth/session')
				? { activeSession: null, sessions: [] }
				: {}
		})
	);
	await page.goto('/');
	await expect(editorOf(page)).toBeVisible();
	await waitForLocalPages(page);
});

test('Vim mode is monospace, and turning it off brings back the chosen font', async ({ page }) => {
	await editorOf(page).fill('Some words');
	const family = () => editorOf(page).evaluate((element) => getComputedStyle(element).fontFamily);
	await expect(body(page)).toHaveAttribute('data-font', 'sans');
	expect(await family()).not.toContain('Mono');

	await pressInSettings(page, 'Sans font');
	await expect(body(page)).toHaveAttribute('data-font', 'serif');

	await pressInSettings(page, 'Vim mode off');
	await expect(body(page)).toHaveAttribute('data-font', 'mono');
	expect(await family()).toContain('Roboto Mono');
	// Only the writing changes: the interface stays in the device's own font.
	expect(
		await body(page).evaluate((element) => getComputedStyle(element).fontFamily)
	).not.toContain('Mono');
	// The menu still shows the chosen font, which Vim mode leaves alone.
	await openSettings(page);
	await expect(page.getByRole('button', { name: 'Serif font' })).toBeDisabled();
	await page.keyboard.press('Escape');

	await pressInSettings(page, 'Vim mode on');
	await expect(body(page)).toHaveAttribute('data-font', 'serif');
});

test('a reload opens in the font shown last, before the app has run', async ({ page }) => {
	await pressInSettings(page, 'Sans font');
	await expect(body(page)).toHaveAttribute('data-font', 'serif');

	let run = () => {};
	const running = new Promise<void>((resolve) => (run = resolve));
	await page.route('**/*', async (route) => {
		if (route.request().resourceType() === 'script') await running;
		await route.fallback();
	});
	await page.reload({ waitUntil: 'commit' });
	await expect(body(page)).toHaveAttribute('data-font', 'serif');
	run();
	await waitForLocalPages(page);
	await expect(body(page)).toHaveAttribute('data-font', 'serif');
});

const WORDS = 'some words that go on for long enough to need a second row on a phone, and a third';

for (const view of ['source', 'rendered']) {
	test(`wrapped lists and quotes line up under their words in the ${view} view`, async ({
		page
	}) => {
		await page.setViewportSize({ width: 390, height: 800 });
		await editorOf(page).fill(
			[
				WORDS,
				`- ${WORDS}`,
				`    - ${WORDS}`,
				`12. ${WORDS}`,
				'',
				`> ${WORDS}`,
				'',
				'`code` in it'
			].join('\n')
		);
		for (const font of ['Sans font', 'Serif font', 'Mono font']) {
			await openSettings(page);
			await expect(page.getByRole('button', { name: font })).toBeVisible();
			await page.keyboard.press('Escape');
			if (view === 'rendered') await page.keyboard.press('Control+e');
			const lines = await page
				.locator(view === 'source' ? '.editable .line' : '.rendered :is(.row, .item)')
				.evaluateAll((elements) =>
					elements.map((element) => {
						const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
						const range = document.createRange();
						const lefts: number[] = [];
						let top = -Infinity;
						for (let node = walker.nextNode(); node; node = walker.nextNode()) {
							const text = node.textContent ?? '';
							const start = text.indexOf('some words');
							if (start < 0) continue;
							for (let index = start; index < text.length; index += 1) {
								if (text[index] === ' ') continue;
								range.setStart(node, index);
								range.setEnd(node, index + 1);
								const box = range.getBoundingClientRect();
								if (box.top > top + 5) lefts.push(box.left);
								top = Math.max(top, box.top);
							}
						}
						const numbered = /^\s*\d/.test(element.textContent ?? '');
						return { lefts, numbered, rows: element.getBoundingClientRect().height / (18 * 1.7) };
					})
				);
			const wrapped = lines.filter(({ lefts }) => lefts.length > 0);
			expect(wrapped).toHaveLength(5);
			for (const { lefts, numbered } of wrapped) {
				expect(lefts.length).toBeGreaterThan(1);
				// A number is as wide as its font draws it, which differs a little between devices.
				const off = numbered ? 2.5 : 1;
				for (const left of lefts) expect(Math.abs(left - lefts[0]!)).toBeLessThanOrEqual(off);
			}
			// A second font on a line never makes its rows taller.
			for (const { rows } of lines) expect(Math.abs(rows - Math.round(rows))).toBeLessThan(0.02);
			if (view === 'rendered') await page.keyboard.press('Control+e');
			await pressInSettings(page, font);
		}
	});
}

test('a table keeps its columns in the source view', async ({ page }) => {
	await editorOf(page).fill('| iiii | b |\n| WWWW | b |');
	await expect(body(page)).toHaveAttribute('data-font', 'sans');
	const [first, second] = await editorOf(page)
		.locator('.line')
		.evaluateAll((lines) =>
			lines.map((line) => {
				const range = document.createRange();
				range.selectNodeContents(line);
				return range.getBoundingClientRect().width;
			})
		);
	expect(first).toBeGreaterThan(0);
	expect(Math.abs(first! - second!)).toBeLessThan(0.5);
});
