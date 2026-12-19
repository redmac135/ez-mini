import { expect, type Page } from 'playwright/test';

export async function waitForLocalPages(page: Page) {
	await expect(page.locator('.page-row.active .page-title')).toHaveCount(1);
}
