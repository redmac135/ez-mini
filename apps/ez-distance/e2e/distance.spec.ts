import { expect, test, type Page } from 'playwright/test';

test.use({ baseURL: 'http://127.0.0.1:1357', viewport: { width: 1280, height: 800 } });

/** Answers the API as a signed-out device, so the app runs on local data. */
async function mockSignedOut(page: Page) {
	await page.route('**/v1/**', async (route) => {
		const pathname = new URL(route.request().url()).pathname;
		if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts')) {
			await route.fulfill({ json: { activeSession: null, sessions: [] } });
			return;
		}
		await route.fulfill({ json: {} });
	});
}

const textBox = (page: Page) => page.getByRole('textbox', { name: 'Who is close to whom' });
const person = (page: Page, name: string) =>
	page.getByRole('application', { name: 'Map of who is close to whom' }).getByRole('button', {
		name,
		exact: true
	});

test('a first visit opens an example page drawn from its text', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	await expect(page.getByRole('button', { name: 'Example' })).toBeVisible();
	await expect(textBox(page)).toHaveValue(/Maya ---- Ben/);
	await expect(person(page, 'Maya')).toBeVisible();
	await expect(page.getByText('9 people · 9 ties · 2 groups')).toBeVisible();
});

test('typing a line adds people and a tie, and a bad line says why', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	await expect(person(page, 'Maya')).toBeVisible();
	await textBox(page).press('ControlOrMeta+End');
	await textBox(page).pressSequentially('\nZara --- Maya\nOmar ----- Ben');
	await expect(person(page, 'Zara')).toBeVisible();
	await expect(
		page.getByRole('button', { name: 'Line 17: Use one to four dashes.' })
	).toBeVisible();
});

test('clicking a person sets how close they are, and the text follows', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	await person(page, 'Lucy').click();
	const panel = page.getByRole('complementary', { name: 'Lucy' });
	await expect(panel).toBeVisible();
	await panel
		.getByRole('group', { name: 'Lucy and Maya' })
		.getByRole('button', { name: 'close' })
		.click();
	await expect(textBox(page)).toHaveValue(/\nLucy --- Maya\n/);
	await panel
		.getByRole('group', { name: 'Lucy and Maya' })
		.getByRole('button', { name: 'close' })
		.click();
	await expect(textBox(page)).not.toHaveValue(/Lucy --- Maya/);
});

test('pages are kept on the device and switch from the side panel', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	await expect(person(page, 'Maya')).toBeVisible();
	await page.getByRole('button', { name: 'Open pages' }).click();
	await page.getByRole('button', { name: 'New page' }).click();
	await expect(page.getByRole('button', { name: 'Page 2' })).toBeVisible();
	await textBox(page).press('ControlOrMeta+End');
	await textBox(page).pressSequentially('\nAda -- Lin');
	await expect(person(page, 'Lin')).toBeVisible();
	await page.waitForTimeout(800); // the save waits for typing to stop

	await page.reload();
	await expect(person(page, 'Lin')).toBeVisible();
	await page.getByRole('button', { name: 'Open pages' }).click();
	await page
		.getByRole('navigation', { name: 'Pages' })
		.getByRole('button', { name: /Example/ })
		.click();
	await expect(person(page, 'Maya')).toBeVisible();
});

test('cold offline start shows saved pages and the login dialog stays local', async ({
	page,
	context
}) => {
	await mockSignedOut(page);
	await page.goto('/');
	await expect(person(page, 'Maya')).toBeVisible();
	await page.close();

	// A fresh tab, so no request from the first one can be counted.
	const offlinePage = await context.newPage();
	const accountRequests: string[] = [];
	await offlinePage.addInitScript(() => {
		Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
	});
	await offlinePage.route('**/v1/**', async (route) => {
		const pathname = new URL(route.request().url()).pathname;
		if (/\/auth\/(session|accounts|oauth)/.test(pathname)) accountRequests.push(pathname);
		await route.fulfill({ json: { activeSession: null, sessions: [] } });
	});
	await offlinePage.goto('/');

	await expect(person(offlinePage, 'Maya')).toBeVisible();
	await offlinePage.getByRole('button', { name: 'Open app menu' }).click();
	await offlinePage.getByRole('menuitem', { name: 'Login' }).click();
	const login = offlinePage.getByRole('dialog', { name: 'Login' });
	await expect(login).toBeVisible();
	await expect(
		login.getByText("You're offline. Connect to the internet to continue.")
	).toBeVisible();
	await expect.poll(() => accountRequests).toEqual([]);
});

test('on a phone the map and the text take turns', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await mockSignedOut(page);
	await page.goto('/');
	await expect(person(page, 'Maya')).toBeVisible();
	await expect(textBox(page)).toBeHidden();
	await page.getByRole('button', { name: 'Text', exact: true }).click();
	await expect(textBox(page)).toBeVisible();
	await expect(person(page, 'Maya')).toBeHidden();
});
