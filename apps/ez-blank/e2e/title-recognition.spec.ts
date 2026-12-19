import { expect, test } from 'playwright/test';
import { waitForLocalPages } from './support/local-ready';

test('issue 56 shows meaningful formatted content as the page title', async ({ page }) => {
	await page.route('http://localhost:1350/v1/**', async (route) => {
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: route.request().url().endsWith('/auth/session')
				? JSON.stringify({ activeSession: null, sessions: [] })
				: '{}'
		});
	});
	await page.goto('/');
	await waitForLocalPages(page);
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	const title = page.locator('.page-row.active .page-title');
	for (const [content, expected] of [
		['# This is a title', 'This is a title'],
		['*This is a title*', 'This is a title'],
		['**This is a title**', 'This is a title'],
		['```\nthis is a title\n```', 'this is a title'],
		['\n\n## A meaningful title', 'A meaningful title'],
		['\n\n', 'Untitled']
	]) {
		await editor.fill(content);
		await expect(title).toHaveText(expected);
	}
	await editor.fill('# Original');
	await expect(title).toHaveText('Original');
	await page.reload();
	await expect(title).toHaveText('Original');
	await page.mouse.move(10, 10);
	await page.getByRole('button', { name: 'Open pages' }).click();
	await page.getByRole('button', { name: 'Page menu for Original' }).click();
	await page.getByRole('button', { name: 'Edit title' }).click();
	const titleInput = page.getByRole('textbox', { name: 'Edit page title' });
	await titleInput.fill('Custom title');
	await titleInput.press('Enter');
	await editor.fill('**Changed content**');
	await expect(title).toHaveText('Custom title');
	await page.reload();
	await expect(title).toHaveText('Custom title');
});
