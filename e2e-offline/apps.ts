import { expect, type Locator, type Page } from 'playwright/test';
import { editorOf, readStored } from '../apps/ez-blank/e2e/support/helpers';

/** How to write something in an app and see it again, in the words a person would use. */
export interface AppSteps {
	/** Writes `text` and leaves it saved on the device. */
	write(page: Page, text: string): Promise<void>;
	/** Shows `text`, once the app has started and read it. */
	shows(page: Page, text: string): Promise<void>;
	/** Starts writing `text` and leaves it unsaved. Left out where writing is saved as it goes. */
	begin?(page: Page, text: string): Promise<void>;
	/** Sees that what `begin` wrote is still there. */
	stillWriting?(page: Page, text: string): Promise<void>;
}

/** The page shows before the app has started, and a press then does nothing, so this tries again. */
async function openWith(page: Page, button: string, opened: Locator) {
	await expect(async () => {
		await page.getByRole('button', { name: button, exact: true }).click({ timeout: 1000 });
		await expect(opened).toBeVisible({ timeout: 1000 });
	}).toPass({ timeout: 15_000 });
}

async function beginContact(page: Page, name: string) {
	const choice = page.getByRole('menuitem', { name: 'New contact' });
	await openWith(page, 'Add', choice);
	await choice.click();
	await page.getByLabel('First name').fill(name);
}

async function beginEntry(page: Page, text: string) {
	const choice = page.getByRole('menuitem', { name: 'Entry' });
	await openWith(page, 'Add', choice);
	await choice.click();
	await page.locator('.entry-editor').getByRole('textbox').pressSequentially(text);
}

async function beginHabit(page: Page, title: string) {
	const field = page.getByRole('dialog').getByRole('textbox', { name: 'Habit' });
	await openWith(page, 'Add habit', field);
	await field.fill(title);
}

const network = (page: Page) => page.getByRole('textbox', { name: 'Who is close to whom' });

export const APPS: Record<string, AppSteps> = {
	blank: {
		async write(page, text) {
			await editorOf(page).press('ControlOrMeta+End');
			await editorOf(page).pressSequentially(` ${text}`);
			await expect
				.poll(async () => (await readStored(page)).some((stored) => stored.content.includes(text)))
				.toBe(true);
		},
		shows: (page, text) => expect(editorOf(page)).toContainText(text)
	},
	repeat: {
		async write(page, text) {
			await beginHabit(page, text);
			await page.getByRole('button', { name: 'Create' }).click();
			await expect(page.getByRole('dialog')).toHaveCount(0);
		},
		shows: (page, text) => expect(page.getByText(text, { exact: true })).toBeVisible(),
		begin: beginHabit,
		stillWriting: (page, text) =>
			expect(page.getByRole('dialog').getByRole('textbox', { name: 'Habit' })).toHaveValue(text)
	},
	journey: {
		async write(page, text) {
			await beginEntry(page, text);
			await page.getByRole('button', { name: 'Save journal entry' }).click();
			await expect(page.locator('.entry-editor')).toHaveCount(0);
		},
		shows: (page, text) =>
			expect(
				page.getByRole('button', { name: /open journal entry/i }).filter({ hasText: text })
			).toBeVisible(),
		begin: beginEntry,
		stillWriting: (page, text) =>
			expect(page.locator('.entry-editor').getByRole('textbox')).toContainText(text)
	},
	connect: {
		async write(page, text) {
			await beginContact(page, text);
			await page.getByRole('button', { name: 'Save' }).click();
			await expect(page.getByRole('heading', { name: text })).toBeVisible();
			await page.getByRole('button', { name: 'Back to contacts' }).click();
		},
		shows: (page, text) =>
			expect(page.getByRole('button', { name: new RegExp(text) }).first()).toBeVisible(),
		begin: beginContact,
		stillWriting: (page, text) => expect(page.getByLabel('First name')).toHaveValue(text)
	},
	distance: {
		async write(page, text) {
			await network(page).press('ControlOrMeta+End');
			await network(page).pressSequentially(`\nMe -- ${text}`);
			// It saves a moment after typing stops.
			await page.waitForTimeout(1500);
		},
		// A device's first page may open before the account's others arrive, so it is picked.
		shows: (page, text) =>
			expect(async () => {
				if ((await network(page).inputValue({ timeout: 1000 })).includes(text)) return;
				await page.keyboard.press('Escape');
				await page.getByRole('button', { name: 'Open pages' }).click({ timeout: 1000 });
				await page
					.getByRole('navigation', { name: 'Pages' })
					.getByRole('button', { name: new RegExp(text) })
					.click({ timeout: 1000 });
				await expect(network(page)).toHaveValue(new RegExp(text), { timeout: 1000 });
			}).toPass({ timeout: 15_000 })
	}
};
