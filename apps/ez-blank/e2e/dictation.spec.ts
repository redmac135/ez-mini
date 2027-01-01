import { expect, test, type CDPSession, type Page } from 'playwright/test';

// Speech-to-text, IMEs and autocorrect compose text in place and revise it. These tests
// drive Chromium's own input method pipeline; they do not stand in for a particular tool.

async function mockApi(page: Page) {
	await page.route('http://localhost:1350/v1/**', async (route) => {
		const body = route.request().url().endsWith('/auth/session')
			? { activeSession: null, sessions: [] }
			: {};
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify(body)
		});
	});
}

const editorOf = (page: Page) => page.getByRole('textbox', { name: 'Markdown editor' });

async function openEditor(page: Page) {
	await mockApi(page);
	await page.goto('/');
	await editorOf(page).click();
	return page.context().newCDPSession(page);
}

const text = (page: Page) =>
	editorOf(page).evaluate((editor) =>
		[...editor.querySelectorAll('.line')].map((line) => line.textContent).join('\n')
	);

const nextFrames = (page: Page) =>
	page.evaluate(
		() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
	);

/** The text still being recognised, which replaces what was composed so far. */
async function hypothesis(
	page: Page,
	input: CDPSession,
	value: string,
	replace?: [number, number]
) {
	await input.send('Input.imeSetComposition', {
		text: value,
		selectionStart: value.length,
		selectionEnd: value.length,
		...(replace && { replacementStart: replace[0], replacementEnd: replace[1] })
	});
	// Real revisions arrive frames apart; the editor must leave the composition alone.
	await nextFrames(page);
}

const commit = (input: CDPSession, value: string) =>
	input.send('Input.insertText', { text: value });

test.skip(
	({ browserName }) => browserName !== 'chromium',
	'Only Chromium lets a test type as a device does'
);

test('a revised dictation phrase appears once, is formatted, and persists', async ({ page }) => {
	const input = await openEditor(page);

	for (const value of ['hello', 'hello world', 'hello world this is']) {
		await hypothesis(page, input, value);
		expect(await text(page)).toBe(value);
	}
	await commit(input, 'Hello **world**, this is a test.');

	expect(await text(page)).toBe('Hello **world**, this is a test.');
	await expect(editorOf(page).locator('strong')).toHaveText('world');
	await page.keyboard.type(' Typed');
	expect(await text(page)).toBe('Hello **world**, this is a test. Typed');
	await page.waitForTimeout(500);
	await page.reload();
	await expect.poll(() => text(page)).toBe('Hello **world**, this is a test. Typed');
});

test('text still being composed is saved before the phrase ends', async ({ page }) => {
	const input = await openEditor(page);
	await hypothesis(page, input, 'not finished yet');
	await page.waitForTimeout(500);
	await page.reload();

	await expect.poll(() => text(page)).toBe('not finished yet');
});

test('punctuation sent in the same task as its phrase loses nothing', async ({ page }) => {
	const input = await openEditor(page);
	await hypothesis(page, input, 'hello');
	await Promise.all([commit(input, 'hello'), commit(input, '.'), commit(input, ' Bye.')]);

	await expect.poll(() => text(page)).toBe('hello. Bye.');
});

test('revising earlier words replaces them', async ({ page }) => {
	const input = await openEditor(page);
	await commit(input, 'I want to by milk today');
	await hypothesis(page, input, 'buy', [10, 12]);
	await commit(input, 'buy');

	expect(await text(page)).toBe('I want to buy milk today');
});

test('dictating over a selection keeps the lines after it', async ({ page }) => {
	const input = await openEditor(page);
	await commit(input, 'first line\nsecond line\nthird');
	await page.keyboard.press('Control+Home');
	for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
	for (let i = 0; i < 11; i++) await page.keyboard.press('Shift+ArrowRight');
	await hypothesis(page, input, 'new');
	await commit(input, 'new');

	expect(await text(page)).toBe('first new line\nthird');
});

test('one undo removes a whole dictated phrase', async ({ page }) => {
	const input = await openEditor(page);
	await commit(input, 'Note: ');
	await hypothesis(page, input, 'hello');
	await hypothesis(page, input, 'hello world');
	await commit(input, 'hello world');
	await page.keyboard.press('Control+z');

	expect(await text(page)).toBe('Note: ');
});

test('Enter that accepts an IME candidate does not break the line', async ({ page }) => {
	const input = await openEditor(page);
	await hypothesis(page, input, 'にほん');
	await input.send('Input.dispatchKeyEvent', {
		type: 'rawKeyDown',
		key: 'Enter',
		code: 'Enter',
		windowsVirtualKeyCode: 229
	});
	await commit(input, '日本');

	expect(await text(page)).toBe('日本');
});

test('dragging text to another line moves it', async ({ page }) => {
	const input = await openEditor(page);
	await commit(input, 'move this\nover here ');
	await page.keyboard.press('Control+Home');
	for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
	const points = await editorOf(page).evaluate((editor) => {
		const from = getSelection()!.getRangeAt(0).getBoundingClientRect();
		const range = document.createRange();
		range.selectNodeContents(editor.querySelectorAll('.line')[1]);
		const to = [...range.getClientRects()].at(-1)!;
		return {
			from: [from.x + from.width / 2, from.y + from.height / 2],
			to: [to.right - 1, to.y + to.height / 2]
		};
	});
	await page.mouse.move(points.from[0], points.from[1]);
	await page.mouse.down();
	await page.mouse.move(points.to[0], points.to[1], { steps: 10 });
	await page.mouse.up();

	await expect.poll(() => text(page)).toBe('this\nover here move ');
});

test('edits from another tab during dictation are kept', async ({ page, context }) => {
	const input = await openEditor(page);
	await commit(input, 'top\nmiddle\nbottom');
	await page.waitForTimeout(500);
	const other = await context.newPage();
	await openEditor(other);
	await expect.poll(() => text(other)).toBe('top\nmiddle\nbottom');

	await page.bringToFront();
	await editorOf(page).locator('.line').nth(1).click();
	await page.keyboard.press('End');
	await hypothesis(page, input, ' we');
	// The other tab must have the words so far, or its save would overwrite them.
	await expect.poll(() => text(other)).toBe('top\nmiddle we\nbottom');
	await other.keyboard.press('Control+End');
	await other.keyboard.type(' B');
	await other.keyboard.press('Control+Home');
	await other.keyboard.type('T ');
	// The derived title confirms that the other tab's edits have arrived.
	await expect(page.locator('[aria-label="Page tabs"]')).toContainText('T top');
	await hypothesis(page, input, ' we said');
	// Held back while composing, so the phrase being recognised is not disturbed.
	expect(await text(page)).toBe('top\nmiddle we said\nbottom');
	await commit(input, ' we said.');

	await expect.poll(() => text(page)).toBe('T top\nmiddle we said.\nbottom B');
	await expect.poll(() => text(other)).toBe('T top\nmiddle we said.\nbottom B');
	await page.keyboard.type('!');
	await expect.poll(() => text(page)).toBe('T top\nmiddle we said.!\nbottom B');
});
