import { expect, test, type Page } from 'playwright/test';
import { waitForLocalPages } from './support/local-ready';

// Devices correct what is typed: they swap a word after a space, capitalise a sentence, revise a
// dictated phrase. They find those words by the text they entered, so the editor must leave its
// text in place while someone types. It also has to scroll to the caret for the edits it makes.

/** A 1 x 1 PNG. */
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
	'base64'
);

const editorOf = (page: Page) => page.getByRole('textbox', { name: 'Markdown editor' });

const text = (page: Page) =>
	editorOf(page).evaluate((editor) =>
		[...editor.querySelectorAll('.line')].map((line) => line.textContent).join('\n')
	);

async function openEditor(page: Page) {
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
	await editorOf(page).click();
}

/** Selects the last `count` characters before the caret, as a device does to correct them. */
const selectBefore = (page: Page, count: number) =>
	page.evaluate((count) => {
		const { focusNode, focusOffset } = getSelection()!;
		getSelection()!.setBaseAndExtent(focusNode!, focusOffset - count, focusNode!, focusOffset);
	}, count);

/** How far the caret is inside the part of the window that shows; negative when it is outside. */
const caretRoom = (page: Page) =>
	page.evaluate(() => {
		const { focusNode, focusOffset } = getSelection()!;
		const range = document.createRange();
		range.setStart(focusNode!, focusOffset);
		const element = focusNode instanceof Element ? focusNode : focusNode!.parentElement!;
		const rect = range.getClientRects()[0] ?? element.closest('.line')!.getBoundingClientRect();
		const view = window.visualViewport!;
		return Math.min(rect.top - view.offsetTop, view.offsetTop + view.height - rect.bottom);
	});

/** The page scrolls just before its next paint. */
const expectCaretInView = (page: Page) =>
	expect.poll(() => caretRoom(page), { timeout: 2000 }).toBeGreaterThanOrEqual(0);

test('typing leaves the text the device is working on in place', async ({ page }) => {
	await openEditor(page);
	await page.keyboard.type('# Some ');
	await page.evaluate(() => {
		const line = document.querySelector('.editable .line')!;
		Object.assign(window, { typed: { line, node: line.firstChild } });
	});
	await page.keyboard.type('words in a heading');
	await page.keyboard.press('Backspace');

	expect(await text(page)).toBe('# Some words in a headin');
	expect(
		await page.evaluate(() => {
			const { typed } = window as unknown as { typed: { line: Element; node: Node } };
			const line = document.querySelector('.editable .line')!;
			return line === typed.line && line.firstChild === typed.node && line.childNodes.length === 1;
		})
	).toBe(true);
});

test('a word the device corrects is replaced, and undo brings it back', async ({
	page,
	browserName
}) => {
	test.skip(browserName !== 'chromium', 'Only Chromium lets a test type as a device does');
	await openEditor(page);
	const device = await page.context().newCDPSession(page);
	await page.keyboard.type('hes');
	await selectBefore(page, 3);
	await device.send('Input.insertText', { text: 'He’s' });
	await page.keyboard.type(' here');
	expect(await text(page)).toBe('He’s here');

	await page.keyboard.press('Control+z');
	await page.keyboard.press('Control+z');
	expect(await text(page)).toMatch(/^(hes)?$/);
});

test('a phrase revised without a composition, as on iOS, appears once', async ({
	page,
	browserName
}) => {
	test.skip(browserName !== 'chromium', 'Only Chromium lets a test type as a device does');
	await openEditor(page);
	const device = await page.context().newCDPSession(page);
	await page.keyboard.type('Note: ');
	let phrase = '';
	for (const next of ['hello', 'hello world', 'Hello, world. This', 'Hello, world. This is it.']) {
		if (phrase) await selectBefore(page, phrase.length);
		await device.send('Input.insertText', { text: next });
		phrase = next;
	}
	expect(await text(page)).toBe('Note: Hello, world. This is it.');
});

test('a page listener that runs first does not cost the edit', async ({ page, browserName }) => {
	test.skip(browserName !== 'chromium', 'Only Chromium lets a test type as a device does');
	// Edge's autofill on iPhone listens this way. Once it has run, the browser hands the editor's
	// observer its changes early, which used to put the old text back over the new.
	await page.addInitScript(() => {
		for (const type of ['beforeinput', 'input', 'compositionend']) {
			document.addEventListener(type, () => {}, true);
		}
	});
	await openEditor(page);
	const device = await page.context().newCDPSession(page);
	await page.keyboard.type('its ');
	await device.send('Input.imeSetComposition', {
		text: 'raining',
		selectionStart: 7,
		selectionEnd: 7
	});
	await device.send('Input.insertText', { text: 'raining' });
	await page.keyboard.type(' now');
	expect(await text(page)).toBe('its raining now');
	await page.waitForTimeout(500);
	await page.reload();
	await expect.poll(() => text(page)).toBe('its raining now');
});

test('Markdown is still drawn as it is typed', async ({ page }) => {
	await openEditor(page);
	await page.keyboard.type('a **bold** word and `code`!');
	await page.keyboard.press('Enter');
	await page.keyboard.type('- one');
	await page.keyboard.press('Enter');
	await page.keyboard.type('two');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.type('## Title');

	expect(await text(page)).toBe('a **bold** word and `code`!\n- one\n- two\n## Title');
	await expect(editorOf(page).locator('strong')).toHaveText('bold');
	await expect(editorOf(page).locator('code')).toHaveText('`code`');
	await expect(editorOf(page).locator('.line.list')).toHaveCount(2);
	await expect(editorOf(page).locator('.line.heading')).toHaveText('## Title');
	await page.waitForTimeout(500);
	await page.reload();
	await expect.poll(() => text(page)).toBe('a **bold** word and `code`!\n- one\n- two\n## Title');
});

test('Enter carries a quote on, and leaves it from an empty line', async ({ page }) => {
	await openEditor(page);
	await page.keyboard.type('> one');
	await page.keyboard.press('Enter');
	await page.keyboard.type('two **words**');
	await expect(editorOf(page).locator('.line.quote')).toHaveText(['> one', '> two **words**']);
	await expect(editorOf(page).locator('.quote-marker')).toHaveText(['>', '>']);

	await page.keyboard.press('Enter');
	expect(await text(page)).toBe('> one\n> two **words**\n> ');
	await page.keyboard.press('Enter');
	await page.keyboard.type('after');
	expect(await text(page)).toBe('> one\n> two **words**\nafter');
	await expect(editorOf(page).locator('.line.quote')).toHaveCount(2);

	// One step back for the word, one for leaving, one for the line.
	for (let step = 0; step < 3; step += 1) await page.keyboard.press('Control+z');
	expect(await text(page)).toBe('> one\n> two **words**');
	await page.waitForTimeout(500);
	await page.reload();
	await expect.poll(() => text(page)).toBe('> one\n> two **words**');
});

test('typing in a new quote line leaves the text the device is working on in place', async ({
	page,
	browserName
}) => {
	test.skip(browserName !== 'chromium', 'Only Chromium lets a test type as a device does');
	await openEditor(page);
	await page.keyboard.type('> one');
	await page.keyboard.press('Enter');
	await page.evaluate(() => {
		const line = document.querySelectorAll('.editable .line')[1]!;
		Object.assign(window, { typed: { line, node: line.lastChild } });
	});
	await page.keyboard.type('hes');
	expect(
		await page.evaluate(() => {
			const { typed } = window as unknown as { typed: { line: Element; node: Node } };
			const line = document.querySelectorAll('.editable .line')[1]!;
			return line === typed.line && line.lastChild === typed.node;
		})
	).toBe(true);
	const device = await page.context().newCDPSession(page);
	await selectBefore(page, 3);
	await device.send('Input.insertText', { text: 'He’s' });
	await page.keyboard.type(' here');
	expect(await text(page)).toBe('> one\n> He’s here');
});

test('Enter and Tab write a table and keep its columns lined up', async ({ page }) => {
	await openEditor(page);
	await page.keyboard.type('| if I type this | then this |');
	await page.keyboard.press('Enter');
	await page.keyboard.type('one');
	await page.keyboard.press('Tab');
	await page.keyboard.type('a much longer cell');
	await page.keyboard.press('Enter');
	const table = [
		'| if I type this | then this          |',
		'| -------------- | ------------------ |',
		'| one            | a much longer cell |'
	].join('\n');
	const emptyRow = '|                |                    |';
	expect(await text(page)).toBe(`${table}\n${emptyRow}`);

	await page.keyboard.press('Enter');
	await page.keyboard.type('after');
	expect(await text(page)).toBe(`${table}\nafter`);

	// One step back for the word, one for leaving, one for the row.
	await page.keyboard.press('Control+z');
	await page.keyboard.press('Control+z');
	expect(await text(page)).toBe(`${table}\n${emptyRow}`);
	await page.keyboard.press('Control+z');
	await page.keyboard.press('Control+y');
	expect(await text(page)).toBe(`${table}\n${emptyRow}`);

	// Going back to a cell selects it, so typing replaces it.
	await page.keyboard.press('Shift+Tab');
	expect(await page.evaluate(() => getSelection()!.toString())).toBe('a much longer cell');
	await page.keyboard.type('short');
	await page.keyboard.press('Tab');
	const narrow = [
		'| if I type this | then this |',
		'| -------------- | --------- |',
		'| one            | short     |',
		'|                |           |'
	].join('\n');
	expect(await text(page)).toBe(narrow);
	await page.waitForTimeout(500);
	await page.reload();
	await expect.poll(() => text(page)).toBe(narrow);
});

test('a key that only moves between cells is not a step to undo', async ({ page }) => {
	await openEditor(page);
	await page.keyboard.type('| a | b |');
	await page.keyboard.press('Enter');
	await page.keyboard.type('x');
	const typed = '| a   | b   |\n| --- | --- |\n| x    |     |';
	expect(await text(page)).toBe(typed);
	for (const key of ['Tab', 'Shift+Tab', 'Tab', 'Shift+Tab']) await page.keyboard.press(key);
	expect(await text(page)).toBe(typed.replace('x    ', 'x   '));
	await page.keyboard.press('Control+z');
	expect(await text(page)).toBe(typed);
});

for (const viewport of [
	{ width: 1280, height: 720 },
	{ width: 390, height: 700 }
]) {
	test(`the page follows the caret while typing at ${viewport.width}px`, async ({ page }) => {
		await page.setViewportSize(viewport);
		await openEditor(page);
		for (let line = 0; line < 40; line += 1) {
			await page.keyboard.type(`line ${line}`);
			await page.keyboard.press('Enter');
			if (line % 5 === 4) await expectCaretInView(page);
		}
		// One long paragraph, which only wraps.
		for (let part = 0; part < 12; part += 1) {
			await page.keyboard.type('several words that wrap on to the next row of this line ');
			await expectCaretInView(page);
		}
		expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

		// Undo far from where the page has been scrolled to comes back to its place.
		await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
		await page.keyboard.press('Control+z');
		await expectCaretInView(page);
	});
}

test.describe('on a phone', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 500 } });

	test('the caret stays in view, with no bar at the bottom', async ({ page }) => {
		await openEditor(page);
		for (let line = 0; line < 20; line += 1) {
			await page.keyboard.type(`line ${line}`);
			await page.keyboard.press('Enter');
			await expectCaretInView(page);
		}
		await expect(page.getByRole('toolbar', { name: 'Writing tools' })).toHaveCount(0);
		await expect(page.locator('html')).toHaveCSS('scroll-padding-bottom', '64px');
	});

	const topBar = (page: Page) => page.locator('.top-chrome');
	const BAR_BUTTONS = ['Open pages', 'Add a photo', 'Share page', 'Open editor settings'];

	/** The bar is at the top of what shows, solid, and its buttons take the tap, not the text. */
	async function expectBarAt(page: Page, top: number) {
		await expect(topBar(page)).toHaveClass(/bar-shown/);
		await expect(topBar(page).locator('.bar-background')).toHaveCSS('opacity', '1');
		for (const name of BAR_BUTTONS) {
			const hit = await page.getByRole('button', { name }).evaluate((button) => {
				const box = button.getBoundingClientRect();
				const under = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
				return { top: box.top, bottom: box.bottom, onButton: button.contains(under) };
			});
			expect(hit.onButton, name).toBe(true);
			expect(hit.top, name).toBeGreaterThanOrEqual(top);
			expect(hit.bottom, name).toBeLessThanOrEqual(top + 56);
		}
	}

	/** Drags a finger from one height to another, which scrolls the page the other way. */
	async function drag(page: Page, from: number, to: number) {
		const device = await page.context().newCDPSession(page);
		const finger = (type: 'touchStart' | 'touchMove', y: number) =>
			device.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x: 195, y }] });
		await finger('touchStart', from);
		for (let step = 1; step <= 10; step += 1) {
			await finger('touchMove', from + ((to - from) * step) / 10);
		}
		await device.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await device.detach();
	}

	for (const theme of ['light', 'dark']) {
		test(`the top bar stays while typing, scrolling and reading, in ${theme}`, async ({
			page,
			browserName
		}) => {
			test.skip(browserName !== 'chromium', 'Only Chromium lets a test scroll by touch');
			await openEditor(page);
			if (theme === 'dark') {
				await page.getByRole('button', { name: 'Open editor settings' }).tap();
				await page.getByRole('button', { name: 'Dark mode' }).tap();
				await page.keyboard.press('Escape');
				await editorOf(page).tap();
			}
			for (let line = 0; line < 30; line += 1) {
				await page.keyboard.type(`line ${line}`);
				await expect(topBar(page)).toHaveClass(/bar-shown/);
				await page.keyboard.press('Enter');
			}
			await expectBarAt(page, 0);

			const scrolled = () => page.evaluate(() => window.scrollY);
			const end = await scrolled();
			await drag(page, 150, 400);
			await expect.poll(scrolled).toBeLessThan(end);
			await expectBarAt(page, 0);
			const middle = await scrolled();
			await drag(page, 300, 200);
			await expect.poll(scrolled).toBeGreaterThan(middle);
			await expectBarAt(page, 0);
			await expect(async () => {
				await drag(page, 100, 450);
				expect(await scrolled()).toBe(0);
			}).toPass();
			await expectBarAt(page, 0);

			// At the top of the page the text starts below the bar, and what scrolls under the bar
			// does not show through it.
			const {
				bar,
				background,
				page: pageColor
			} = await page.evaluate(() => {
				const element = document.querySelector('.bar-background')!;
				return {
					bar: element.getBoundingClientRect().bottom,
					background: getComputedStyle(element).backgroundColor,
					page: getComputedStyle(document.body).backgroundColor
				};
			});
			expect(background).toBe(pageColor);
			const firstLine = editorOf(page).locator('.line').first();
			expect((await firstLine.boundingBox())!.y).toBeGreaterThanOrEqual(bar);

			// It used to go away a moment after a tap, and at once when a page with text opened.
			await editorOf(page).locator('.line').nth(3).tap();
			await page.waitForTimeout(1800);
			await expectBarAt(page, 0);
			await page.reload();
			await expect.poll(() => text(page)).toContain('line 29');
			await page.waitForTimeout(1800);
			await expectBarAt(page, 0);
			// The sync status stays a dot, so it covers no more of the text than before.
			await expect(page.locator('.sync-status')).toHaveClass(/compact/);
		});
	}

	test('the top bar stays above the keyboard, with the photo button in it', async ({ page }) => {
		// Chromium has no keyboard to open here, so the part of the page it leaves is made up: the
		// browser slid the page up 150 px and shows 300 px of it.
		await page.addInitScript(() => {
			const viewport = Object.assign(new EventTarget(), {
				scale: 1,
				width: 390,
				height: 500,
				offsetTop: 0,
				offsetLeft: 0
			});
			Object.defineProperty(window, 'visualViewport', { value: viewport });
		});
		const showPart = (part: { height: number; offsetTop: number; scale?: number }) =>
			page.evaluate((part) => {
				Object.assign(window.visualViewport!, part);
				window.visualViewport!.dispatchEvent(new Event('resize'));
			}, part);
		await openEditor(page);
		await page.keyboard.type('Dinner');
		for (let line = 0; line < 8; line += 1) await page.keyboard.press('Enter');
		const photo = page.getByRole('button', { name: 'Add a photo' });
		await expectBarAt(page, 0);

		await showPart({ height: 300, offsetTop: 150 });
		await expectBarAt(page, 150);
		await page.keyboard.press('Enter');
		await page.keyboard.press('Backspace');
		await expectBarAt(page, 150);
		// Between the pages button and the count, a tap leaves the caret where it is.
		await page.touchscreen.tap(75, 150 + 20);
		await expect(editorOf(page)).toBeFocused();

		// The phone's own menu opens, and the keyboard stays for the way back.
		const chooserPromise = page.waitForEvent('filechooser');
		await photo.tap();
		const chooser = await chooserPromise;
		expect(await chooser.element().getAttribute('capture')).toBeNull();
		await expect(editorOf(page)).toBeFocused();
		await chooser.setFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
		await expect(editorOf(page).locator('img')).toHaveCount(1);
		// It lands where the writing was, not on the line under the tap on the bar.
		await expect(editorOf(page).locator('.line').nth(8).locator('img')).toHaveCount(1);

		// Pulling the page past its end moves what shows further than the keyboard is high, and the
		// bar stays where it is.
		await showPart({ height: 300, offsetTop: 260 });
		await expect(topBar(page)).toHaveCSS('top', '200px');

		// The keyboard goes, and the bar is back at the top. Zooming in doesn't move it.
		await showPart({ height: 500, offsetTop: 0 });
		await expect(topBar(page)).toHaveCSS('top', '0px');
		await showPart({ height: 500, offsetTop: 60 });
		await expect(topBar(page)).toHaveCSS('top', '0px');
		await showPart({ height: 250, offsetTop: 150, scale: 2 });
		await expect(topBar(page)).toHaveCSS('top', '0px');
	});
});

test('Enter, joining lines and typing over lines follow Markdown', async ({ page }) => {
	await openEditor(page);
	await page.keyboard.type('1. one');
	await page.keyboard.press('Enter');
	await page.keyboard.type('two');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.type('after the *list* here');
	expect(await text(page)).toBe('1. one\n2. two\nafter the *list* here');

	// Break the line in its emphasis, then join it again.
	for (let step = 0; step < 8; step += 1) await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('Enter');
	expect(await text(page)).toBe('1. one\n2. two\nafter the *li\nst* here');
	await page.keyboard.press('Backspace');
	expect(await text(page)).toBe('1. one\n2. two\nafter the *list* here');
	await expect(editorOf(page).locator('em')).toHaveText('list');

	// Type over a selection that crosses lines, and over everything.
	await page.keyboard.press('Control+Home');
	for (let step = 0; step < 4; step += 1) await page.keyboard.press('ArrowRight');
	await page.keyboard.press('Shift+ArrowDown');
	await page.keyboard.type('X');
	expect(await text(page)).toBe('1. oXwo\nafter the *list* here');
	await page.keyboard.press('Control+z');
	expect(await text(page)).toBe('1. one\n2. two\nafter the *list* here');
	await page.keyboard.press('Control+a');
	await page.keyboard.type('New');
	await page.keyboard.press('Control+a');
	await page.keyboard.type('Newer');
	expect(await text(page)).toBe('Newer');
	expect(await editorOf(page).evaluate((editor) => editor.childNodes.length)).toBe(1);
});
