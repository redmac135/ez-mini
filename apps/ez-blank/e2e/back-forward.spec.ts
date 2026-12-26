import { expect, test, type Page } from 'playwright/test';
import { editorOf, mockAnonymous, openPages, readStored } from './support/helpers';
import { waitForLocalPages } from './support/local-ready';

// Intent: the browser's back and forward go through the pages someone opened, in the order they
// opened them, and leave Blank only before the first one. They never lose text.

const steps = (page: Page) => page.evaluate(() => history.length);

async function newPage(page: Page, text: string) {
	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await expect(editorOf(page)).toHaveText('');
	await editorOf(page).pressSequentially(text);
}

async function openFromList(page: Page, title: string) {
	await openPages(page);
	await page
		.getByRole('navigation', { name: 'Page tabs' })
		.getByRole('button', { name: title, exact: true })
		.click();
}

test.beforeEach(async ({ page, context }) => {
	await mockAnonymous(context);
	await page.goto('/');
	await expect(editorOf(page)).toBeVisible();
	await waitForLocalPages(page);
});

test('back returns from a linked page to the caret, and forward goes on again', async ({
	page
}) => {
	await editorOf(page).pressSequentially('Trip plan');
	await newPage(page, 'See [[tri');
	await expect(page.getByRole('listbox', { name: 'Link to a page' })).toBeVisible();
	await page.keyboard.press('Enter');
	await page.keyboard.press('Home');
	await editorOf(page)
		.locator('.wiki-label')
		.click({ modifiers: ['ControlOrMeta'] });
	await expect(editorOf(page)).toHaveText('Trip plan');

	await page.goBack();
	await expect(editorOf(page)).toHaveText(/^See /);
	await expect(editorOf(page)).toBeFocused();
	await page.goForward();
	await expect(editorOf(page)).toHaveText('Trip plan');
	await expect(editorOf(page)).toBeFocused();
	await page.keyboard.type('!');
	await expect(editorOf(page)).toHaveText('Trip plan!');
});

test('only opening another page adds a step', async ({ page }) => {
	const first = await steps(page);
	await editorOf(page).pressSequentially('Alpha');
	await page.waitForTimeout(600);
	expect(await steps(page)).toBe(first);
	// The page already open, from the list and from search.
	const search = page.getByRole('dialog', { name: 'Search pages' });
	await openFromList(page, 'Alpha');
	await page.keyboard.press('Control+k');
	await search.getByRole('button', { name: /^Alpha/ }).click();
	await expect(search).toHaveCount(0);
	expect(await steps(page)).toBe(first);

	await newPage(page, 'Beta');
	expect(await steps(page)).toBe(first + 1);
	await page.keyboard.press('Control+k');
	await search.getByRole('button', { name: /^Alpha/ }).click();
	await expect(editorOf(page)).toHaveText('Alpha');
	expect(await steps(page)).toBe(first + 2);
	await page.goBack();
	await expect(editorOf(page)).toHaveText('Beta');
	await page.goBack();
	await expect(editorOf(page)).toHaveText('Alpha');
});

test('a new page nobody wrote on is no step, but forward still leads to it', async ({ page }) => {
	await editorOf(page).pressSequentially('Alpha');
	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await expect(editorOf(page)).toHaveText('');
	await page.goBack();
	await expect(editorOf(page)).toHaveText('Alpha');
	await page.goForward();
	await expect(editorOf(page)).toHaveText('');
	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await editorOf(page).pressSequentially('Beta');
	await page.goBack();
	await expect(editorOf(page)).toHaveText('Alpha');
});

test('going back and forward right after typing keeps every word', async ({ page }) => {
	await editorOf(page).pressSequentially('Alpha');
	await newPage(page, 'Beta');
	await page.keyboard.insertText(' and the last words');
	await page.evaluate(() => history.back());
	await expect(editorOf(page)).toHaveText('Alpha');
	await page.keyboard.insertText(' too');
	await page.evaluate(() => history.forward());
	await expect(editorOf(page)).toHaveText('Beta and the last words');
	await expect
		.poll(async () => (await readStored(page)).map((stored) => stored.content).sort())
		.toEqual(['Alpha too', 'Beta and the last words']);
});

test('a page is where it was scrolled to when back returns to it', async ({ page }) => {
	await editorOf(page).fill(['Long', ...Array.from({ length: 120 }, (_, n) => `${n}`)].join('\n'));
	await page.keyboard.press('Control+Home');
	await newPage(page, 'Short');
	await openFromList(page, 'Long');
	await page.evaluate(() => window.scrollTo(0, 900));
	await openFromList(page, 'Short');
	await expect(editorOf(page)).toHaveText('Short');
	await page.goBack();
	await expect(editorOf(page)).toContainText('Long');
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(900);
});

test('a reload keeps the page, and the way back and forward', async ({ page }) => {
	await editorOf(page).pressSequentially('Alpha');
	await newPage(page, 'Beta');
	await newPage(page, 'Gamma');
	await page.goBack();
	await expect(editorOf(page)).toHaveText('Beta');
	await expect.poll(async () => (await readStored(page)).length).toBe(3);
	await page.reload();
	await expect(editorOf(page)).toHaveText('Beta');
	await waitForLocalPages(page);
	await page.goBack();
	await expect(editorOf(page)).toHaveText('Alpha');
	await page.goForward();
	await expect(editorOf(page)).toHaveText('Beta');
	await page.goForward();
	await expect(editorOf(page)).toHaveText('Gamma');
});

test('going back to a deleted page says so and stays', async ({ page }) => {
	await editorOf(page).pressSequentially('Alpha');
	await newPage(page, 'Beta');
	await newPage(page, 'Gamma');
	await openPages(page);
	await page.getByRole('button', { name: 'Page menu for Beta', exact: true }).click();
	await page
		.getByRole('menu', { name: 'Page menu for Beta', exact: true })
		.getByRole('button', { name: 'Delete' })
		.click();
	await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByRole('button', { name: 'Page menu for Beta', exact: true })).toHaveCount(
		0
	);

	await page.goBack();
	await expect(page.getByText("That page isn't on this device anymore.")).toBeVisible();
	await expect(editorOf(page)).toHaveText('Gamma');
	await page.goBack();
	await expect(editorOf(page)).toHaveText('Alpha');
});

test('back with search, the share window or the page list open closes it', async ({ page }) => {
	await editorOf(page).pressSequentially('Alpha');
	await newPage(page, 'Beta');
	const search = page.getByRole('dialog', { name: 'Search pages' });
	const share = page.getByRole('dialog', { name: 'Share' });
	const list = page.getByRole('navigation', { name: 'Page tabs' });

	await page.keyboard.press('Control+k');
	await expect(search).toBeVisible();
	await page.goBack();
	await expect(search).toHaveCount(0);
	await expect(editorOf(page)).toHaveText('Alpha');

	await page.mouse.move(300, 30);
	await page.mouse.move(300, 10);
	await page.getByRole('button', { name: 'Share page' }).click();
	await expect(share).toBeVisible();
	await page.goForward();
	await expect(share).toHaveCount(0);
	await expect(editorOf(page)).toHaveText('Beta');

	await openPages(page);
	await expect(list).toBeVisible();
	await page.goBack();
	await expect(list).toHaveCount(0);
	await expect(editorOf(page)).toHaveText('Alpha');
});
