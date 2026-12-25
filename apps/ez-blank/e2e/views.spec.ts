import { expect, test, type Page } from 'playwright/test';
import { expectReadableText } from '../../../e2e-contrast';
import { waitForLocalPages } from './support/local-ready';

// Intent: a page has a source view, the editor with every mark, and a rendered view for reading,
// with the marks hidden. The top bar's button and Ctrl+E switch between them without losing the
// place, the caret or the text.

const editorOf = (page: Page) => page.getByRole('textbox', { name: 'Markdown editor' });
const rendered = (page: Page) => page.locator('.rendered').first();
const showTopBar = (page: Page) => page.mouse.move(200, 10);

const PAGE = [
	'# Fixing the house',
	'',
	'Done **before spring**, *roughly*.',
	'',
	'## The roof',
	'',
	'> Start with the water.',
	'',
	'- ladder back',
	'',
	'```js',
	'const feet = 32; // *not* italics',
	'```',
	'',
	'See [the supplier](https://example.com/gutters).'
].join('\n');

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

test('the button shows the page rendered, with its marks hidden, and goes back', async ({
	page
}) => {
	await editorOf(page).fill(PAGE);
	await showTopBar(page);
	await page.getByRole('button', { name: 'Rendered view' }).click();

	await expect(editorOf(page)).toHaveCount(0);
	const view = rendered(page);
	await expect(view.getByRole('heading', { level: 1 })).toHaveText('Fixing the house');
	await expect(view.getByRole('heading', { level: 2 })).toHaveText('The roof');
	await expect(view.locator('strong')).toHaveText('before spring');
	await expect(view.locator('em')).toHaveText('roughly');
	await expect(view.locator('blockquote')).toHaveText('Start with the water.');
	await expect(view.locator('pre code')).toHaveText('const feet = 32; // *not* italics');
	await expect(view).toContainText('- ladder back');
	await expect(view.getByRole('link', { name: 'the supplier' })).toHaveAttribute(
		'href',
		'https://example.com/gutters'
	);
	await expect(page.getByRole('button', { name: 'Add a photo' })).toBeDisabled();
	await expectReadableText(page, 'rendered view');

	await page.getByRole('button', { name: 'Source view' }).click();
	await expect(rendered(page)).toHaveCount(0);
	await expect(editorOf(page).locator('.line').nth(4)).toHaveText('## The roof');
});

test('Ctrl+E switches views, and typing goes on where the caret was', async ({ page }) => {
	await editorOf(page).fill('one\ntwo');
	await page.keyboard.press('Control+e');
	await expect(rendered(page)).toContainText('two');
	// Nothing typed while reading reaches the page.
	await page.keyboard.type('x');
	await page.keyboard.press('Control+e');
	await expect(editorOf(page)).toBeFocused();
	await page.keyboard.type(' and three');
	await expect(editorOf(page).locator('.line')).toHaveText(['one', 'two and three']);
});

test('switching keeps the line at the top of the window', async ({ page }) => {
	const lines = Array.from({ length: 80 }, (_, n) => (n % 10 === 0 ? `## Part ${n}` : `line ${n}`));
	await editorOf(page).fill(lines.join('\n\n'));
	const topLine = () =>
		page.evaluate(() => {
			const lines = document.querySelectorAll('.rendered [data-line], .editable .line');
			const top = [...lines].find(
				(line) => line.textContent!.trim() && line.getBoundingClientRect().bottom > 2
			);
			return top!.textContent!.trim().replace(/^## /, '');
		});
	await page.evaluate(() => {
		const line = [...document.querySelectorAll('.editable .line')].find(
			(line) => line.textContent === 'line 43'
		)!;
		window.scrollTo(0, line.getBoundingClientRect().top + window.scrollY);
	});
	expect(await topLine()).toBe('line 43');
	await page.keyboard.press('Control+e');
	await expect.poll(topLine).toBe('line 43');
	await page.keyboard.press('Control+e');
	await expect.poll(topLine).toBe('line 43');
});

test('empty lines keep their room, so three look bigger than one', async ({ page }) => {
	await editorOf(page).fill('## Roof\n\nafter one\n\n\n\nafter three\nafter none');
	await page.keyboard.press('Control+e');
	const box = async (text: string) =>
		(await rendered(page).locator('[data-line]').filter({ hasText: text }).boundingBox())!;
	const [heading, one, three, none] = [
		await box('Roof'),
		await box('after one'),
		await box('after three'),
		await box('after none')
	];
	const row = none.height;
	expect(one.y - (heading.y + heading.height)).toBeCloseTo(row, 0);
	expect(three.y - (one.y + row)).toBeCloseTo(3 * row, 0);
	expect(none.y - (three.y + row)).toBeCloseTo(0, 0);
});

test('pages open in the view last used, and a new page opens for writing', async ({ page }) => {
	await editorOf(page).fill('# Kept');
	await page.keyboard.press('Control+e');
	await expect(rendered(page)).toContainText('Kept');
	// Written to this device before the page goes away.
	await page.waitForTimeout(1500);
	await page.reload();
	await expect(rendered(page).getByRole('heading', { name: 'Kept' })).toBeVisible();

	await waitForLocalPages(page);
	await page.keyboard.press('Control+Shift+N');
	await expect(editorOf(page)).toBeVisible();
	await editorOf(page).pressSequentially('new');
	await expect(editorOf(page).locator('.line')).toHaveText(['new']);
});

test('Vim leaves Ctrl+E to the app, and its row numbers stay in the source view', async ({
	page
}) => {
	await editorOf(page).fill('> one\n> two');
	await showTopBar(page);
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Vim mode off' }).click();
	await editorOf(page).click();
	await expect(page.locator('.line-numbers span').first()).toBeVisible();
	await page.keyboard.press('Control+e');
	await expect(rendered(page).locator('blockquote')).toBeVisible();
	await expect(page.locator('.line-numbers span').first()).toBeHidden();
	await expect(page.locator('.vim-mode')).toHaveCount(0);
	await page.keyboard.press('Control+e');
	await expect(page.locator('.line-numbers span').first()).toBeVisible();
	await expect(page.locator('.vim-mode')).toHaveText('NORMAL');
});

test('text that looks like HTML, or a link that runs a script, stays text', async ({ page }) => {
	const text = '<img src=x onerror=alert(1)> [x](javascript:alert(1))';
	await editorOf(page).fill(text);
	await page.keyboard.press('Control+e');
	await expect(rendered(page)).toHaveText(text);
	await expect(rendered(page).locator('img, a')).toHaveCount(0);
});

test('a table typed under a quote is a table in the rendered view', async ({ page }) => {
	await editorOf(page).click();
	await page.keyboard.type('> note');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.type('| Item | Price |');
	await page.keyboard.press('Enter');
	await page.keyboard.type('`a|b`');
	await page.keyboard.press('Tab');
	await page.keyboard.type('two');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.type('after');
	await page.keyboard.press('Control+e');

	const view = rendered(page);
	await expect(view.locator('blockquote')).toHaveText('note');
	await expect(view.locator('th')).toHaveText(['Item', 'Price']);
	await expect(view.locator('td')).toHaveText(['a|b', 'two']);
	await expect(view).toContainText('after');
});
