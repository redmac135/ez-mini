import { expect, test, type Page } from 'playwright/test';
import { openSettings, readStored } from './support/helpers';
import { waitForLocalPages } from './support/local-ready';

async function openPages(page: Page) {
	await page.mouse.move(10, 10);
	await page.getByRole('button', { name: 'Open pages' }).click();
}

test.beforeEach(async ({ page }) => {
	await page.route('http://localhost:1350/v1/**', async (route) => {
		if (route.request().url().endsWith('/auth/session')) {
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({ activeSession: null, sessions: [] })
			});
			return;
		}

		await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
	});
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await waitForLocalPages(page);
});

for (const width of [375, 1024]) {
	test(`the page list scrolls independently with many pages at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 600 });
		// A new page nobody typed in is not kept, so each gets a line.
		for (let i = 0; i < 20; i++) {
			await openPages(page);
			await page.getByRole('button', { name: 'New page' }).click();
			await page.getByRole('textbox', { name: 'Markdown editor' }).pressSequentially(`Page ${i}`);
		}
		await openPages(page);
		const list = page.getByRole('navigation', { name: 'Page tabs' });
		const dimensions = await list.evaluate((element) => {
			element.scrollTop = element.scrollHeight;
			return {
				height: element.clientHeight,
				scrollHeight: element.scrollHeight,
				top: element.scrollTop
			};
		});
		expect(dimensions.scrollHeight).toBeGreaterThan(dimensions.height);
		expect(dimensions.top).toBeGreaterThan(0);
		await expect(page.getByRole('heading', { name: 'Pages' })).toBeVisible();
		await list.getByRole('button', { name: 'Page menu for Page 0', exact: true }).click();
		const menu = page.getByRole('menu', { name: 'Page menu for Page 0', exact: true });
		await expect(menu.getByRole('button', { name: 'Delete' })).toBeVisible();
		const bounds = await menu.evaluate((element) => {
			const menuRect = element.getBoundingClientRect();
			const listRect = element.closest('nav')!.getBoundingClientRect();
			return { bottom: menuRect.bottom, listBottom: listRect.bottom };
		});
		expect(bounds.bottom).toBeLessThanOrEqual(bounds.listBottom + 1);
	});
}

for (const width of [375, 540]) {
	test(`count menu displays metrics at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 600 });
		await page.getByRole('button', { name: /Open count menu/ }).click();
		const menu = page.getByRole('menu', { name: 'Count display options' });
		for (const label of ['characters', 'lines', 'paragraphs']) {
			await expect(menu.getByRole('menuitemradio', { name: new RegExp(label) })).toBeVisible();
		}
		await expect(menu.getByRole('menuitemradio', { name: 'Shown' })).toHaveCount(0);
	});
}

test('note actions fit between the count and settings at a narrow phone width', async ({
	page
}) => {
	await page.setViewportSize({ width: 320, height: 600 });
	await page.getByRole('textbox', { name: 'Markdown editor' }).fill('a'.repeat(1204));
	// The top bar hides while typing at every width; the pointer at the top shows it again.
	await page.mouse.move(160, 10);
	await page.getByRole('button', { name: /Open count menu/ }).click();
	await page.getByRole('menuitemradio', { name: /characters/ }).click();

	const controls = [
		page.getByRole('button', { name: 'Open pages' }),
		page.getByRole('button', { name: /Open count menu.*characters/ }),
		page.getByRole('button', { name: 'Rendered view' }),
		page.getByRole('button', { name: 'Add a photo' }),
		page.getByRole('button', { name: 'Share page' }),
		page.getByRole('button', { name: 'Export PDF' }),
		page.getByRole('button', { name: 'Open editor settings' })
	];
	let right = 0;
	for (const control of controls) {
		await expect(control).toBeVisible();
		const bounds = (await control.boundingBox())!;
		expect(bounds.x).toBeGreaterThanOrEqual(right);
		right = bounds.x + bounds.width;
	}
	expect(right).toBeLessThanOrEqual(320);
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

	await page.getByRole('button', { name: 'Open editor settings' }).click();
	const menu = page.getByRole('menu', { name: 'Editor settings' });
	await expect(menu).toBeVisible();
	await expect(menu.getByRole('button', { name: /Export/ })).toHaveCount(0);
});

async function pdfContents(path: string) {
	const { readFile } = await import('node:fs/promises');
	const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
	const bytes = new Uint8Array(await readFile(path));
	const pdf = await getDocument({ data: bytes, useSystemFonts: false }).promise;
	let text = '';
	let images = 0;
	for (let index = 1; index <= pdf.numPages; index++) {
		const pdfPage = await pdf.getPage(index);
		expect(pdfPage.view[2]).toBeCloseTo(595.28, 1);
		expect(pdfPage.view[3]).toBeCloseTo(841.89, 1);
		const content = await pdfPage.getTextContent();
		text += content.items.map((item) => ('str' in item ? item.str : '')).join('') + '\n';
		const operators = await pdfPage.getOperatorList();
		images += operators.fnArray.filter(
			(op) => op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject
		).length;
	}
	await pdf.destroy();
	return { text, images, pages: pdf.numPages };
}

async function pdfiumText(path: string) {
	const { readFile } = await import('node:fs/promises');
	const { dirname, join } = await import('node:path');
	const { init } = await import('@embedpdf/pdfium');
	const { createRequire } = await import('node:module');
	const require = createRequire(import.meta.url);
	const wasmBinary = await readFile(
		join(dirname(require.resolve('@embedpdf/pdfium')), 'pdfium.wasm')
	);
	const pdfium = await init({ wasmBinary });
	pdfium.PDFiumExt_Init();
	const bytes = await readFile(path);
	const ptr = pdfium.pdfium._malloc(bytes.length);
	pdfium.pdfium.HEAPU8.set(bytes, ptr);
	const document = pdfium.FPDF_LoadMemDocument(ptr, bytes.length, '');
	const page = pdfium.FPDF_LoadPage(document, 0);
	const textPage = pdfium.FPDFText_LoadPage(page);
	const count = pdfium.FPDFText_CountChars(textPage);
	const buffer = pdfium.pdfium._malloc((count * 2 + 1) * 2);
	const length = pdfium.FPDFText_GetText(textPage, 0, count, buffer);
	const text = new TextDecoder('utf-16le').decode(
		pdfium.pdfium.HEAPU8.slice(buffer, buffer + (length - 1) * 2)
	);
	pdfium.pdfium._free(buffer);
	pdfium.FPDFText_ClosePage(textPage);
	pdfium.FPDF_ClosePage(page);
	pdfium.FPDF_CloseDocument(document);
	pdfium.pdfium._free(ptr);
	return text;
}

async function openExport(page: Page) {
	await page.mouse.move(10, 10);
	await page.getByRole('button', { name: 'Export PDF' }).click();
	const dialog = page.getByRole('dialog', { name: 'Export PDF' });
	await expect(dialog).toBeVisible();
	return dialog;
}

test('Export downloads selectable formatted AST text without opening a tab', async ({
	page,
	context
}) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	const longToken = 'unbroken-token-'.repeat(14);
	await editor.fill(
		`# Draft\n\n**bold** and *italic* and ***bold italic***\n\n${longToken}\n\n你好世界 한국어 हिन्दी ह हिन्दी श्रद्धा श्री नमस्ते क्ष कि क़ שלום مرحبا 😀 **after unicode**\n\n> quoted *line*\n>> deeper line\n\n1. one\n    - nested\n\`\`\`\ncode text\n\`\`\``
	);
	const dialog = await openExport(page);
	const formatted = dialog.getByRole('radio', { name: 'Formatted' });
	await expect(formatted).toBeChecked();
	await expect(formatted).toBeFocused();
	await expect(dialog.getByText('preview', { exact: false })).toHaveCount(0);
	const pagesBefore = context.pages().length;
	const downloadPromise = page.waitForEvent('download');
	await dialog.getByRole('button', { name: 'Save as PDF' }).click();
	const download = await downloadPromise;
	if (process.env.MISTAKES_EVIDENCE_DIR)
		await download.saveAs(process.env.MISTAKES_EVIDENCE_DIR + '/formatted.pdf');
	expect(download.suggestedFilename()).toBe('Draft.pdf');
	await expect(dialog).toHaveCount(0);
	expect(context.pages()).toHaveLength(pagesBefore);
	const result = await pdfContents((await download.path())!);
	expect(result.text).toContain('Draft');
	expect(result.text).toContain('bold and italic and bold italic');
	expect(result.text).toContain('quoted line');
	expect(result.text).toContain('deeper line');
	expect(result.text).not.toContain('>');
	expect(result.text.replace(/\s/g, '')).toContain(longToken);
	expect(result.text).toContain('你好世界');
	expect(result.text).toContain('😀');
	expect(result.text).toContain('한국어');
	// Devanagari extraction is a known reader limitation; see PDF_EXPORT.md.
	const pdfium = await pdfiumText((await download.path())!);
	expect(pdfium).toContain('你好世界');
	expect(result.text).toContain('שלום');
	expect(result.text).toContain('مرحبا');
	expect(result.text).toContain('after unicode');
	expect(result.text).toContain('nested');
	expect(result.text).toContain('code text');
	expect(result.text).not.toContain('**');
	expect(result.images).toBe(0);
});

test('Export literal Markdown wraps across A4 pages and supports keyboard focus', async ({
	page,
	context
}) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	const line = '# Heading **literal** 你好 😀';
	await editor.fill(Array.from({ length: 100 }, (_, i) => `${line} ${i}`).join('\n'));
	let dialog = await openExport(page);
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Export PDF' })).toBeFocused();
	dialog = await openExport(page);
	await page.keyboard.press('ArrowRight');
	const markdown = dialog.getByRole('radio', { name: 'Markdown' });
	await expect(markdown).toBeChecked();
	await expect(markdown).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
	await page.keyboard.press('Space');
	await expect(dialog).toHaveCount(0);
	dialog = await openExport(page);
	await expect(dialog.getByRole('radio', { name: 'Formatted' })).toBeChecked();
	await dialog.getByRole('radio', { name: 'Markdown' }).click();
	const pagesBefore = context.pages().length;
	const downloadPromise = page.waitForEvent('download');
	await dialog.getByRole('button', { name: 'Save as PDF' }).click();
	const download = await downloadPromise;
	const result = await pdfContents((await download.path())!);
	expect(result.pages).toBeGreaterThan(1);
	expect(result.text).toContain(line);
	expect(result.text).toContain('99');
	expect(result.images).toBe(0);
	expect(context.pages()).toHaveLength(pagesBefore);
});

test('Export keeps the PDF dialog open while saving and lets a failed font load retry', async ({
	page
}) => {
	const fontUrl = '**/RobotoMono-Regular.ttf';
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await editor.fill('# Retry export');
	let failFontLoad!: () => void;
	const fontLoad = new Promise<void>((resolve) => (failFontLoad = resolve));
	await page.route(fontUrl, async (route) => {
		await fontLoad;
		await route.fulfill({ status: 503 });
	});
	const dialog = await openExport(page);
	const save = dialog.getByRole('button', { name: 'Save as PDF' });
	await save.click();
	try {
		await expect(dialog.getByRole('button', { name: 'Saving…' })).toBeDisabled();
		await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
		await expect(dialog.getByRole('radio', { name: 'Markdown' })).toBeDisabled();
		await page.keyboard.press('Escape');
		await expect(dialog).toBeVisible();
	} finally {
		failFontLoad();
	}
	await expect(dialog.getByRole('alert')).toContainText('Could not load the PDF fonts');
	await expect(save).toBeEnabled();
	await page.unroute(fontUrl);
	const downloadPromise = page.waitForEvent('download');
	await save.click();
	const download = await downloadPromise;
	// WebKit in tests writes the space as an underscore.
	expect(download.suggestedFilename()).toMatch(/^Retry[ _]export\.pdf$/);
	await expect(dialog).toHaveCount(0);
});

test('typing, ordered list numbering, and list indentation work in the editor', async ({
	page
}) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });

	await editor.pressSequentially('1. first');
	await editor.press('Enter');
	await editor.pressSequentially('second');
	await editor.press('Enter');
	await editor.pressSequentially('third');

	const lines = editor.locator('.line');
	await expect(lines).toHaveText(['1. first', '2. second', '3. third']);

	await editor.press('Control+Home');
	await editor.press('ArrowDown');
	await editor.press('Home');
	await editor.press('Tab');

	await expect(lines).toHaveText(['1. first', '    1. second', '2. third']);
});

test('new pages become active, and deleting the active page selects a remaining page', async ({
	page
}) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await editor.pressSequentially('First page');
	await expect(page.locator('.page-row.active .page-title')).toHaveText('First page');

	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await expect(editor.locator('.line')).toHaveText('');
	await expect(page.locator('.page-row.active .page-title')).toHaveText('Untitled');
	await editor.pressSequentially('Second page');
	await expect(page.locator('.page-row.active .page-title')).toHaveText('Second page');

	await openPages(page);
	await page.getByRole('button', { name: 'First page', exact: true }).click();
	await expect(editor.locator('.line')).toHaveText('First page');

	await openPages(page);
	await page.getByRole('button', { name: 'Second page', exact: true }).click();
	await openPages(page);
	await page.getByRole('button', { name: 'Page menu for Second page' }).click();
	await page.getByRole('button', { name: 'Delete', exact: true }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();

	await expect(page.locator('.page-row.active .page-title')).toHaveText('First page');
	await expect(editor.locator('.line')).toHaveText('First page');
	await expect(page.locator('.page-title')).toHaveText(['First page']);
});

test('Ctrl+K search cancels a title draft and navigates to the selected page', async ({ page }) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await editor.pressSequentially('Source page');

	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await openPages(page);
	await page.getByRole('button', { name: 'Page menu for Untitled' }).click();
	await page.getByRole('button', { name: 'Edit title' }).click();
	const titleInput = page.getByRole('textbox', { name: 'Edit page title' });
	await titleInput.fill('Destination page');
	await titleInput.press('Enter');

	await page.getByRole('button', { name: 'Page menu for Source page' }).click();
	await page.getByRole('button', { name: 'Edit title' }).click();
	await page.getByRole('textbox', { name: 'Edit page title' }).fill('Unsaved draft');
	await page.keyboard.press('Control+k');

	const dialog = page.getByRole('dialog', { name: 'Search pages' });
	await expect(dialog).toBeVisible();
	await dialog.getByRole('textbox', { name: 'Search your pages' }).fill('Destination');
	await dialog.getByRole('button', { name: /Destination page/ }).click();

	await expect(dialog).not.toBeVisible();
	await expect(page.locator('.page-row.active .page-title')).toHaveText('Destination page');
	await openPages(page);
	await expect(page.getByRole('button', { name: 'Source page', exact: true })).toBeVisible();
});

// Issue #49: Ctrl+S syncs with a notice every time, Ctrl+P opens the PDF export dialog.
const exportDialog = (page: Page) => page.getByRole('dialog', { name: 'Export PDF' });

/** Dispatches a keydown at the window and says whether the page cancelled the browser default. */
const defaultPrevented = (page: Page, key: string) =>
	page.evaluate(
		(key) =>
			!window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, cancelable: true })),
		key
	);

test('Ctrl+P opens the PDF export dialog, replaces browser print and Escape closes it', async ({
	page
}) => {
	await page.getByRole('textbox', { name: 'Markdown editor' }).click();
	// Registered after the app's own listener, so it sees whether the real key press was cancelled.
	await page.evaluate(() => {
		(window as unknown as { __cancelled: boolean[] }).__cancelled = [];
		window.addEventListener('keydown', (event) => {
			if (event.key === 'p')
				(window as unknown as { __cancelled: boolean[] }).__cancelled.push(event.defaultPrevented);
		});
	});
	await page.keyboard.press('Control+p');
	await expect(exportDialog(page)).toBeVisible();
	expect(
		await page.evaluate(() => (window as unknown as { __cancelled: boolean[] }).__cancelled)
	).toEqual([true]);
	expect(await defaultPrevented(page, 'p')).toBe(true);
	await page.keyboard.press('Escape');
	await expect(exportDialog(page)).toHaveCount(0);
});

test('Ctrl+P from page search closes search and leaves a usable export dialog', async ({
	page
}) => {
	await page.keyboard.press('Control+k');
	await expect(page.getByRole('dialog', { name: 'Search pages' })).toBeVisible();
	await page.keyboard.press('Control+p');
	await expect(exportDialog(page)).toBeVisible();
	await expect(page.getByRole('dialog', { name: 'Search pages' })).toHaveCount(0);
	await expect(exportDialog(page).getByRole('radio', { name: 'Formatted' })).toBeFocused();
});

test('Ctrl+S signed out says pages are not synced, and replaces browser save', async ({ page }) => {
	await page.getByRole('textbox', { name: 'Markdown editor' }).click();
	await page.keyboard.press('Control+s');
	await expect(page.getByText('Sign in to sync pages across devices.')).toBeVisible();
	expect(await defaultPrevented(page, 's')).toBe(true);
});

test('Ctrl+S still syncs and keeps the dialog open while Export is showing', async ({ page }) => {
	await page.keyboard.press('Control+p');
	await expect(exportDialog(page)).toBeVisible();
	await page.keyboard.press('Control+s');
	await expect(page.getByText('Sign in to sync pages across devices.')).toBeVisible();
	await expect(exportDialog(page)).toBeVisible();
});

test('Ctrl+S from page search shows its notice above the search dialog', async ({ page }) => {
	await page.keyboard.press('Control+k');
	await expect(page.getByRole('dialog', { name: 'Search pages' })).toBeVisible();
	await page.keyboard.press('Control+s');
	const notice = page.getByText('Sign in to sync pages across devices.');
	await expect(notice).toBeVisible();
	const box = (await notice.boundingBox())!;
	const top = await page.evaluate(
		([x, y]) => document.elementFromPoint(x, y)?.closest('.toast-stack') !== null,
		[box.x + box.width / 2, box.y + box.height / 2]
	);
	expect(top).toBe(true);
});

test('Ctrl+S offline and signed out does not promise a sync', async ({ page, context }) => {
	await context.setOffline(true);
	await page.keyboard.press('Control+s');
	await expect(page.getByText('Offline. Sign in to sync pages across devices.')).toBeVisible();
});

// Issue #51: `[[` lists pages, a pick writes `[[target|Title]]`, and Ctrl+click opens it.
test('typing [[ links to another page, and Ctrl+click opens it', async ({ page }) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await editor.pressSequentially('Trip plan');
	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await editor.pressSequentially('See [[tri');

	const list = page.getByRole('listbox', { name: 'Link to a page' });
	await expect(list.getByRole('option')).toHaveText(['Trip plan']);
	await page.keyboard.press('Enter');
	await expect(list).toHaveCount(0);
	await expect(editor).toHaveText(/^See \[\[[0-9a-f]{8}\|Trip plan\]\]$/);

	// Escape closes the list and typing goes on as plain text.
	await editor.pressSequentially(' and [[');
	await expect(list).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(list).toHaveCount(0);

	await editor.locator('.wiki-label').click({ modifiers: ['ControlOrMeta'] });
	await expect(editor).toHaveText('Trip plan');
});

test('a link written with the whole page id still opens its page', async ({ page }) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await editor.pressSequentially('Trip plan');
	await expect.poll(async () => (await readStored(page)).length).toBe(1);
	const [trip] = await readStored(page);
	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await editor.fill(`See [[ann/${trip!.id}|Trip plan]]`);
	await editor.locator('.wiki-label').click({ modifiers: ['ControlOrMeta'] });
	await expect(editor).toHaveText('Trip plan');
});

// Vim and lined-up text need every character of a line to be as wide as the next.
test('every character of a link or inline code is as wide as plain text', async ({ page }) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	const link = '[[ann/0b6a3c1e|Trip plan]]';
	const code = 'run `pnpm` then `test` now'.padEnd(link.length, '.');
	await editor.fill(['x'.repeat(link.length), link, code].join('\n'));
	await openSettings(page);
	await page.getByRole('button', { name: 'Vim mode off' }).click();
	await page.keyboard.press('Escape');
	await expect(page.locator('body')).toHaveAttribute('data-font', 'mono');
	await expect(editor.locator('.wiki-target')).toHaveText('ann/0b6a3c1e');
	await expect(editor.locator('.inline-code')).toHaveCount(2);
	const widths = await editor.locator('.line').evaluateAll((lines) =>
		lines.map((line) => {
			const range = document.createRange();
			range.selectNodeContents(line);
			return range.getBoundingClientRect().width;
		})
	);
	const [plain, ...others] = widths;
	expect(plain).toBeGreaterThan(0);
	expect(others).toHaveLength(2);
	for (const width of others) expect(Math.abs(width - plain!)).toBeLessThan(0.5);
});

// Issue #52: folders sit above the pages, hold pages moved there by Move to… or by dragging,
// and deleting one lists the pages it deletes.
test('folders hold pages, and deleting one lists and deletes them', async ({ page }) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await editor.pressSequentially('Groceries');
	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await editor.pressSequentially('Taxes');
	await openPages(page);
	await expect(page.getByRole('navigation', { name: 'Folders' })).toHaveCount(0);

	await page.getByRole('button', { name: 'New folder' }).click();
	await page.getByRole('textbox', { name: 'New folder name' }).fill('Errands');
	await page.keyboard.press('Enter');
	const folders = page.getByRole('navigation', { name: 'Folders' });
	const errands = folders.getByRole('button', { name: /^Errands/ });
	await expect(errands).toHaveText(/Errands\s*0/);
	await expect(folders.getByRole('button', { name: /Shared with me/ })).toHaveCount(0);

	// Move to… files a page.
	const list = page.getByRole('navigation', { name: 'Page tabs' });
	await list.getByRole('button', { name: 'Page menu for Groceries', exact: true }).click();
	await page.getByRole('button', { name: 'Move to…' }).click();
	const move = page.getByRole('dialog', { name: 'Move "Groceries" to' });
	await move.getByRole('button', { name: 'Errands' }).click();
	await expect(move).toHaveCount(0);
	await expect(list.getByRole('button', { name: /^Groceries/ })).toHaveCount(0);
	await expect(errands).toHaveText(/Errands\s*1/);

	// Dragging a page onto a folder files it too.
	await list.getByRole('button', { name: /^Taxes/ }).dragTo(errands);
	await expect(errands).toHaveText(/Errands\s*2/);

	await errands.click();
	await expect(page.getByRole('heading', { name: 'Errands' })).toBeVisible();
	await expect(list.getByRole('button', { name: /^Groceries/ })).toBeVisible();
	await expect(list.getByRole('button', { name: /^Taxes/ })).toBeVisible();
	await page.getByRole('button', { name: 'Back to all pages' }).click();
	await expect(page.getByRole('heading', { name: 'Pages' })).toBeVisible();

	await folders.getByRole('button', { name: 'Folder menu for Errands' }).click();
	await page.getByRole('button', { name: 'Delete', exact: true }).click();
	const confirm = page.getByRole('dialog', { name: 'Delete "Errands"?' });
	await expect(confirm.getByRole('listitem')).toHaveText(['Taxes', 'Groceries']);
	await confirm.getByRole('button', { name: 'Delete folder and 2 pages' }).click();
	await expect(folders).toHaveCount(0);
	await expect(list.getByRole('button', { name: /^(Groceries|Taxes)/ })).toHaveCount(0);
});

// Issue #53: Vim mode in the editor.
test('Vim mode edits with normal-mode keys and Escape stays in the editor', async ({ page }) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await page.mouse.move(400, 20);
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Vim mode off' }).click();
	await expect(page.getByRole('button', { name: 'vim mode on', exact: true })).toBeVisible();
	await editor.click();
	await expect(page.locator('.vim-mode')).toHaveText('NORMAL');

	// Normal-mode keys type nothing.
	await page.keyboard.type('x');
	await page.keyboard.type('ihello world');
	await expect(page.locator('.vim-mode')).toHaveText('-- INSERT --');
	await page.keyboard.press('Escape');
	await expect(page.locator('.vim-mode')).toHaveText('NORMAL');
	await expect(editor).toBeFocused();
	await expect(editor).toHaveText('hello world');
	await page.keyboard.type('0dw');
	await expect(editor).toHaveText('world');
	await page.keyboard.type('u');
	await expect(editor).toHaveText('hello world');
});

test('Vim shows relative line numbers and plays macros', async ({ page }) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	const numbers = page.locator('.line-numbers span');
	await page.mouse.move(400, 20);
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Vim mode off' }).click();
	await editor.click();
	await page.keyboard.type('ione');
	await page.keyboard.press('Enter');
	await page.keyboard.type('two');
	await page.keyboard.press('Enter');
	await page.keyboard.type('three');
	await page.keyboard.press('Escape');
	await expect(numbers).toHaveText(['2', '1', '3']);
	await page.keyboard.type('gg');
	await expect(numbers).toHaveText(['1', '1', '2']);

	await page.keyboard.type('qaA!');
	await expect(page.locator('.vim-mode')).toHaveText('-- INSERT -- recording @a');
	await page.keyboard.press('Escape');
	await page.keyboard.type('jq2@a');
	await expect(editor).toHaveText('one!two!three!');
	await expect(page.locator('.vim-mode')).toHaveText('NORMAL');
});

/** Where every line of the page wraps: each line's box, and each row of text inside it. */
const lineLayout = (page: Page) =>
	page.getByRole('textbox', { name: 'Markdown editor' }).evaluate((editor) =>
		[...editor.querySelectorAll('.line')].map((line) => {
			const box = line.getBoundingClientRect();
			const range = document.createRange();
			range.selectNodeContents(line);
			const rows = [...range.getClientRects()].map((row) => Math.round(row.width));
			return [Math.round(box.left), Math.round(box.width), Math.round(box.height), ...rows];
		})
	);

test('in the mono font, turning Vim on keeps the text width, so every line wraps as before', async ({
	page
}) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	const paragraph =
		'A long sentence that runs across the whole width of the page and wraps more than once.';
	await editor.fill(
		['# A heading that is long enough to wrap on a phone', `- ${paragraph}`, `> ${paragraph}`]
			.concat(Array.from({ length: 117 }, () => paragraph))
			.join('\n')
	);
	await openSettings(page);
	await page.getByRole('button', { name: 'Sans font' }).click();
	await page.getByRole('button', { name: 'Serif font' }).click();
	await page.keyboard.press('Escape');
	for (const width of [1280, 390, 320]) {
		await page.setViewportSize({ width, height: 800 });
		const before = await lineLayout(page);
		const toggleVim = async (now: string) => {
			await openSettings(page);
			const menu = page.getByRole('menu', { name: 'Editor settings' });
			await menu.getByRole('button', { name: now }).click();
			await page.keyboard.press('Escape');
			await expect(menu).toHaveCount(0);
		};
		await toggleVim('Vim mode off');
		const numbers = page.locator('.line-numbers span');
		await expect(numbers.first()).toBeVisible();
		expect(await lineLayout(page)).toEqual(before);

		// The numbers, three digits here, stay on screen and clear of the text beside them.
		await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
		await expect(numbers.filter({ hasText: /^\d{3}$/ }).first()).toBeVisible();
		const text = Math.min(...(await lineLayout(page)).map(([left]) => left!));
		for (const box of await numbers.evaluateAll((spans) =>
			spans.map((span) => span.getBoundingClientRect().toJSON())
		)) {
			expect(box.left).toBeGreaterThanOrEqual(0);
			expect(box.right).toBeLessThanOrEqual(text);
		}
		await page.evaluate(() => window.scrollTo(0, 0));
		await toggleVim('Vim mode on');
	}
});

// Shortcuts are fixed: the settings menu has no page for changing them.
test('shortcuts are fixed, with no page to change them', async ({ page }) => {
	await page.mouse.move(400, 20);
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await expect(page.getByRole('menu', { name: 'Editor settings' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Keyboard shortcuts' })).toHaveCount(0);
	await page.keyboard.press('Escape');

	await page.keyboard.press('Control+j');
	await expect(page.getByRole('dialog', { name: 'Search pages' })).toHaveCount(0);
	await page.keyboard.press('Control+k');
	await expect(page.getByRole('dialog', { name: 'Search pages' })).toBeVisible();
});

const LONG_NOTE = Array.from(
	{ length: 12 },
	(_, line) => `Line ${line + 1}: a long sentence that runs across the whole width of the page.`
).join('\n');

// Ethan's Dec 22 layout fixes: on a narrow screen the top bar hides while typing, the count goes
// under the open sidebar, and the sync chip keeps its outline and fill over the text.
test('on a narrow screen the top bar hides while typing and the count goes under the sidebar', async ({
	page
}, testInfo) => {
	await page.setViewportSize({ width: 390, height: 700 });
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await editor.fill(LONG_NOTE);
	await expect(page.getByRole('button', { name: 'Open pages' })).toHaveCount(0);
	await expect(page.locator('.navbar-shell')).not.toHaveClass(/visible/);
	const chip = page.getByRole('button', { name: /^Sync status/ });
	await expect
		.poll(() => chip.evaluate((element) => getComputedStyle(element).backgroundColor))
		.not.toBe('rgba(0, 0, 0, 0)');
	// Let the fades and the sidebar's slide finish before the picture.
	await page.waitForTimeout(600);
	await page.screenshot({ path: testInfo.outputPath('blank-narrow-typing.png') });

	await page.mouse.move(195, 10);
	await expect(page.getByRole('button', { name: 'Open pages' })).toBeVisible();
	await expect(page.locator('.count-shell')).toHaveClass(/count-visible/);
	// While it shows, the narrow top bar is solid, with a line under it.
	await expect
		.poll(() =>
			page.evaluate(() => {
				const bar = getComputedStyle(document.querySelector('.bar-background')!);
				return [bar.opacity, bar.backgroundColor, bar.borderBottomStyle].join(' ');
			})
		)
		.toMatch(/^1 rgb\(.*\) solid$/);
	await page.waitForTimeout(600);
	await page.screenshot({ path: testInfo.outputPath('blank-narrow-bar-shown.png') });
	await openPages(page);
	await expect(page.locator('.count-shell')).not.toHaveClass(/count-visible/);
	// Let the fades and the sidebar's slide finish before the picture.
	await page.waitForTimeout(600);
	await page.screenshot({ path: testInfo.outputPath('blank-narrow-sidebar.png') });

	await page.locator('.drawer-toggle').click();
	await page.mouse.move(300, 10);
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Dark mode' }).click();
	await page.keyboard.press('Escape');
	await page.mouse.move(100, 10);
	await page.waitForTimeout(600);
	await page.screenshot({ path: testInfo.outputPath('blank-narrow-bar-dark.png') });
});

// A notice raised while the settings menu is open moves clear of it, then glides back.
test('notices move clear of the open settings menu', async ({ page }, testInfo) => {
	for (const width of [1280, 390]) {
		await page.setViewportSize({ width, height: 800 });
		await page.mouse.move(width / 2, 10);
		await page.getByRole('button', { name: 'Open editor settings' }).click();
		const menu = page.getByRole('menu', { name: 'Editor settings' });
		await menu.getByRole('button', { name: /^Vim mode/ }).click();
		await expect(menu).toBeVisible();
		const notice = page.locator('.toast').first();
		await expect(notice).toBeVisible();
		await expect
			.poll(async () => {
				const [box, menuBox] = [(await notice.boundingBox())!, (await menu.boundingBox())!];
				return box.x + box.width <= menuBox.x + 1 || box.y >= menuBox.y + menuBox.height - 1;
			})
			.toBe(true);
		await page.screenshot({ path: testInfo.outputPath(`blank-notice-beside-menu-${width}.png`) });

		await page.keyboard.press('Escape');
		await expect(menu).toHaveCount(0);
		await expect
			.poll(async () => {
				const box = await notice.boundingBox();
				return box ? Math.round(width - (box.x + box.width)) : 0;
			})
			.toBeLessThanOrEqual(17);
		await page.locator('.toast').first().click();
		await expect(page.locator('.toast')).toHaveCount(0);
	}
});

// Notices sit in the top right corner while the top bar is hidden, and make room for it.
test('notices follow the top bar: in the corner while it is hidden, below it while it shows', async ({
	page
}) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	const bar = page.locator('.navbar-shell');
	const toasts = page.locator('.toast');
	const box = async () => (await toasts.first().boundingBox())!;
	for (const width of [1280, 390]) {
		await page.setViewportSize({ width, height: 800 });
		await page.mouse.move(width / 2, 500);
		await editor.fill('');
		await editor.fill(`Typing hides the bar at ${width}`);
		await expect(bar).not.toHaveClass(/visible/);
		// Two at once, so the whole stack has to move together.
		await page.keyboard.press('Control+s');
		await expect(toasts.first()).toBeVisible();
		await expect.poll(async () => Math.round((await box()).y)).toBe(12);
		expect(Math.round(width - (await box()).x - (await box()).width)).toBeLessThanOrEqual(17);

		await page.keyboard.press('Control+s');
		await expect(async () => {
			// The bar hides again by itself a moment after the pointer stops.
			await page.mouse.move(width / 4, 20);
			await page.mouse.move(width / 4, 10);
			await expect(bar).toHaveClass(/visible/);
			await page.waitForTimeout(300);
			const settings = page.getByRole('button', { name: 'Open editor settings' });
			const actions = (await settings.boundingBox())!;
			expect((await box()).y).toBeGreaterThanOrEqual(actions.y + actions.height);
		}).toPass();

		await page.mouse.move(width / 2, 500);
		await page.keyboard.press('Control+s');
		await editor.press('End');
		await page.keyboard.type('!');
		await expect(bar).not.toHaveClass(/visible/);
		await expect.poll(async () => Math.round((await box()).y)).toBe(12);
		const stack = await toasts.evaluateAll((items) =>
			items.map((item) => item.getBoundingClientRect().toJSON())
		);
		for (let index = 1; index < stack.length; index += 1) {
			expect(stack[index]!.top).toBeGreaterThanOrEqual(stack[index - 1]!.bottom);
		}

		// The pointer on a notice in the corner leaves the bar away, and a click closes it.
		await toasts.first().hover();
		await expect(bar).not.toHaveClass(/visible/);
		const count = await toasts.count();
		await toasts.first().click();
		await expect.poll(() => toasts.count()).toBeLessThan(count);
		await expect(toasts).toHaveCount(0, { timeout: 10_000 });
	}
});

test('a word count pinned in the corner keeps notices below it', async ({ page }) => {
	await page.getByRole('textbox', { name: 'Markdown editor' }).fill('Two words');
	await openSettings(page);
	const cycle = page.getByRole('button', { name: /^Cycle word count visibility/ });
	await cycle.click();
	await cycle.click();
	await expect(cycle).toHaveText('Count pinned');
	await page.keyboard.press('Escape');
	await page.mouse.move(600, 500);
	await page.getByRole('textbox', { name: 'Markdown editor' }).press('End');
	await page.keyboard.type(' more');
	await expect(page.locator('.count-shell')).toHaveClass(/docked-right/);
	await page.keyboard.press('Control+s');
	const count = (await page.locator('.count-toggle').boundingBox())!;
	await expect
		.poll(async () => (await page.locator('.toast').first().boundingBox())?.y ?? 0)
		.toBeGreaterThanOrEqual(count.y + count.height);
});

test('with reduced motion, notices change place without gliding', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.keyboard.press('Control+s');
	await expect(page.locator('.toast').first()).toBeVisible();
	expect(
		await page
			.locator('.toast-stack')
			.evaluate((stack) => getComputedStyle(stack).transitionDuration)
	).toBe('0s');
});

// Ethan's notes on v0.2.15: on a wide screen the count leaves with the top bar when the pages
// sidebar opens, and the sidebar's close button slides with the sidebar instead of jumping ahead.
test('the count leaves with the top bar and the close button slides with the sidebar', async ({
	page
}, testInfo) => {
	await page.setViewportSize({ width: 1280, height: 700 });
	await page.getByRole('textbox', { name: 'Markdown editor' }).fill(LONG_NOTE);
	await page.mouse.move(640, 10);
	await expect(page.locator('.count-shell')).toHaveClass(/count-visible/);
	await page.locator('.drawer-toggle').click();
	// Stop every transition halfway, to see where the close button is while the sidebar slides.
	const halfway = await page.evaluate(() => {
		for (const animation of document.getAnimations()) {
			animation.pause();
			animation.currentTime = 90;
		}
		const close = document.querySelector('.drawer-toggle')!.getBoundingClientRect();
		const sidebar = document.querySelector('.sidebar')!.getBoundingClientRect();
		return { close: close.right, sidebar: sidebar.right };
	});
	await page.screenshot({ path: testInfo.outputPath('blank-drawer-halfway.png') });
	expect.soft(halfway.close).toBeLessThanOrEqual(halfway.sidebar + 1);
	await page.evaluate(() => {
		for (const animation of document.getAnimations()) animation.finish();
	});
	await expect.soft(page.locator('.count-shell')).not.toHaveClass(/count-visible/);
	await expect(page.locator('.navbar-shell')).not.toHaveClass(/visible/);
	await page.waitForTimeout(400);
	await page.screenshot({ path: testInfo.outputPath('blank-drawer-open-wide.png') });
});
