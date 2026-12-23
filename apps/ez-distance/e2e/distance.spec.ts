import { expect, test, type Page } from 'playwright/test';
import { expectReadableText } from '../../../e2e-contrast';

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
	await expect(person(page, 'Maya')).toBeVisible({ timeout: 15_000 });
	await textBox(page).press('ControlOrMeta+End');
	await textBox(page).pressSequentially('\nZara --- Maya\nOmar ----- Ben');
	await expect(person(page, 'Zara')).toBeVisible();
	await expect(
		page.getByRole('button', { name: 'Line 15: Use one to four dashes.' })
	).toBeVisible();
});

test('clicking a person sets how close they are, and the text follows', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	await expect(person(page, 'Maya')).toBeVisible({ timeout: 15_000 });
	await expect(person(page, 'Lucy')).toBeVisible();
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
	await expect(person(page, 'Maya')).toBeVisible({ timeout: 15_000 });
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
	await expect(person(page, 'Maya')).toBeVisible({ timeout: 15_000 });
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
	await expect(person(page, 'Maya')).toBeVisible({ timeout: 15_000 });
	await expect(textBox(page)).toBeHidden();
	await page.getByRole('button', { name: 'Text', exact: true }).click();
	await expect(textBox(page)).toBeVisible();
	await expect(person(page, 'Maya')).toBeHidden();
});

const CLASS_TEXT = `// Class 10B
Maya ---- Ben
Maya --- Priya
Ben -- Priya
Priya -- Sam
Leo -- Ben
Sam -- Maya
Jo ---- Zoe
Zoe --- Nina
Aiden -- Jo
Theo --- Aiden
Nina -- Jo
Marcus ---- Diego
Kai --- Marcus
Omar -- Diego
Ella -- Kai
Leo --- Kai
Hana ---- Iris
Ravi --- Hana
Clara -- Iris
Sam -- Clara
Theo --- Felix
Felix -- Marcus
Nina -- Ella
Priya - Hana
Omar - Noah
Ravi - Noah
Grace --- Owen
Mia -- Grace, Owen
Diego x Theo
Lucy

#Robotics: Maya, Ben, Priya*, Leo, Sam
#Band: Jo, Aiden, Zoe*, Nina, Theo
#Soccer: Marcus*, Diego, Kai, Omar, Leo, Ella
#Debate: Hana, Ravi, Clara, Sam, Iris
`;

/** Pictures of the main screens for review; CI keeps them as the `distance-screenshots` artifact. */
test('screenshots of the main screens', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await mockSignedOut(page);
	await page.goto('/');
	await expect(person(page, 'Maya')).toBeVisible({ timeout: 15_000 });
	await page.getByRole('button', { name: 'Open pages' }).click();
	await page.getByRole('button', { name: 'New page' }).click();
	await textBox(page).fill(CLASS_TEXT);
	await expect(person(page, 'Grace')).toBeVisible();
	await page.waitForTimeout(900);
	await page.getByRole('button', { name: 'Fit everyone in view' }).click();
	await textBox(page).evaluate((area) => (area.scrollTop = 0));
	const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(name) });
	await shot('1-map-and-text.png');

	await person(page, 'Maya').click();
	await expect(page.getByRole('complementary', { name: 'Maya' })).toBeVisible();
	await shot('2-person-panel.png');
	await page.getByRole('button', { name: 'Close', exact: true }).click();

	await page.getByRole('button', { name: 'Open app menu' }).click();
	await page.getByRole('menuitemradio', { name: 'Bubble' }).click();
	await page.getByRole('menuitemcheckbox', { name: 'Suggest groups' }).click();
	await page.keyboard.press('Escape');
	await page.waitForTimeout(300);
	await shot('3-bubbles-and-suggested-group.png');

	await page.getByRole('button', { name: 'Open pages' }).click();
	await page.waitForTimeout(400);
	await shot('4-pages-panel.png');
	await page.keyboard.press('Escape');

	await page.getByRole('button', { name: 'Open app menu' }).click();
	await page.getByRole('menuitem', { name: 'Dark mode' }).click();
	await page.keyboard.press('Escape');
	await page.waitForTimeout(400);
	await shot('5-dark.png');

	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole('button', { name: 'Map', exact: true }).click();
	await page.getByRole('button', { name: 'Fit everyone in view' }).click();
	await page.waitForTimeout(300);
	await shot('6-phone-map.png');
	await page.getByRole('button', { name: 'Text', exact: true }).click();
	await shot('7-phone-text.png');
});

for (const scheme of ['dark', 'light'] as const) {
	test(`every screen has readable text in ${scheme} mode`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: scheme });
		await mockSignedOut(page);
		await page.goto('/');
		await expect(person(page, 'Maya')).toBeVisible({ timeout: 15_000 });
		await expect(page.locator('body')).toHaveAttribute('data-theme', scheme);
		await expectReadableText(page, 'map and text');

		await page.getByRole('button', { name: 'Open pages' }).click();
		await page.waitForTimeout(400);
		await expectReadableText(page, 'pages drawer');
		await page.keyboard.press('Escape');

		await page.getByTitle('Rename page').click();
		await expect(page.getByRole('dialog')).toBeVisible();
		await expectReadableText(page, 'rename dialog');
		await page.getByRole('button', { name: 'Cancel' }).click();

		await person(page, 'Lucy').click();
		await expect(page.getByRole('complementary', { name: 'Lucy' })).toBeVisible();
		await expectReadableText(page, 'person panel');
		await page.getByRole('button', { name: 'Close', exact: true }).click();

		await page.getByRole('button', { name: 'Open app menu' }).click();
		await expectReadableText(page, 'app menu');
		await page.getByRole('menuitem', { name: 'Guide' }).click();
		await expect(page.getByRole('dialog', { name: 'Guide' })).toContainText('best friends');
		await expectReadableText(page, 'guide');
	});
}

/** Dark-mode pictures of the drawer, the rename dialog and the person panel, for review. */
test('dark mode screenshots', async ({ page }, testInfo) => {
	await page.emulateMedia({ colorScheme: 'dark' });
	await mockSignedOut(page);
	await page.goto('/');
	await expect(person(page, 'Maya')).toBeVisible({ timeout: 15_000 });
	await page.waitForTimeout(600);
	const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(name) });
	await page.getByRole('button', { name: 'Open pages' }).click();
	await page.waitForTimeout(400);
	await shot('dark-1-pages.png');
	await page.keyboard.press('Escape');
	await page.waitForTimeout(400);
	await page.getByTitle('Rename page').click();
	await expect(page.getByRole('dialog')).toBeVisible();
	await shot('dark-2-rename.png');
	await page.getByRole('button', { name: 'Cancel' }).click();
	await person(page, 'Lucy').click();
	await expect(page.getByRole('complementary', { name: 'Lucy' })).toBeVisible();
	await shot('dark-3-person.png');
});
