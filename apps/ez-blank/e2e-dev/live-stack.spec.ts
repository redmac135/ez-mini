import { expect, test, type Browser, type Page } from 'playwright/test';

// Two people on the real development stack: sign in with codes from the local mail catcher,
// share a page through the Share dialog, edit it live together, invite a third address by
// email to the local mailbox, and revoke access. Everything stays on this machine.

const MAILPIT = 'http://127.0.0.1:54324';
const MAILBOX = 'http://127.0.0.1:1354';
const run = Math.random().toString(36).slice(2, 8);
const address = (name: string) => `${name}-${run}@ez-mini.test`;

const editorOf = (page: Page) => page.getByRole('textbox', { name: 'Markdown editor' });

async function chrome(page: Page, name: string) {
	await expect(async () => {
		await page.mouse.move(400, 20);
		await page.mouse.move(380, 10);
		await page.getByRole('button', { name }).click({ timeout: 1000 });
	}).toPass({ timeout: 20_000 });
}

async function codeFor(email: string, after: number) {
	let code = '';
	await expect
		.poll(
			async () => {
				const list = await (
					await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)
				).json();
				const message = (list.messages ?? []).find(
					(entry: { Created: string }) => Date.parse(entry.Created) >= after
				);
				if (!message) return '';
				const full = await (await fetch(`${MAILPIT}/api/v1/message/${message.ID}`)).json();
				code = /\b(\d{8})\b/.exec(full.Text ?? '')?.[1] ?? '';
				return code;
			},
			{ timeout: 30_000 }
		)
		.not.toBe('');
	return code;
}

async function signIn(browser: Browser, email: string) {
	const context = await browser.newContext();
	const page = await context.newPage();
	await page.goto('/');
	await expect(editorOf(page)).toBeVisible();
	// A cold development Worker can be slow to answer the first account check.
	const retry = page.getByRole('button', { name: 'Retry loading account' });
	if (await retry.isVisible({ timeout: 10_000 }).catch(() => false)) await retry.click();
	await chrome(page, 'Open editor settings');
	await page.getByRole('button', { name: 'Login' }).click();
	const login = page.getByRole('dialog', { name: 'Login' });
	await login.getByLabel('Email', { exact: true }).fill(email);
	const sentAt = Date.now() - 1000;
	await login.getByRole('button', { name: 'Send Email' }).click();
	await login.getByLabel('8-digit verification code').fill(await codeFor(email, sentAt));
	await expect(login).toHaveCount(0, { timeout: 30_000 });
	return page;
}

async function syncNow(page: Page) {
	await page.keyboard.press('Control+Shift+S');
}

test('two people share a page and edit it live on the development stack', async ({ browser }) => {
	const bea = await signIn(browser, address('bea'));
	const ann = await signIn(browser, address('ann'));

	await editorOf(ann).click();
	await ann.keyboard.type('Trip plans');
	await chrome(ann, 'Share page');
	const share = ann.getByRole('dialog', { name: 'Share' });
	await share.getByRole('radio', { name: 'Can edit' }).click();
	const email = share.getByLabel('Email', { exact: true });
	await email.fill(address('bea'));
	await email.press(',');
	await share.getByRole('button', { name: 'Share', exact: true }).click();
	await expect(share.getByRole('button', { name: `Can edit: ${address('bea')}` })).toBeVisible({
		timeout: 30_000
	});

	// An address without an account is invited by email, to the local mailbox.
	await email.fill(address('cleo'));
	await email.press(',');
	await share.getByRole('button', { name: 'Invite', exact: true }).click();
	await expect(share.getByText('Invited').first()).toBeVisible({ timeout: 30_000 });
	await expect
		.poll(async () => {
			const messages = (await (await fetch(`${MAILBOX}/messages`)).json()) as Array<{
				to: string[];
				text: string;
			}>;
			return messages.find((message) => message.to[0] === address('cleo'))?.text ?? '';
		})
		.toContain('http://localhost:1351/?invite=');
	await share.getByRole('button', { name: 'Done' }).click();

	// Bea's device brings the shared page down on its next sync.
	await expect(async () => {
		await syncNow(bea);
		await chrome(bea, 'Open pages');
		await bea.getByRole('button', { name: /^Trip plans.*Shared/ }).click({ timeout: 2000 });
	}).toPass({ timeout: 60_000 });
	await expect(editorOf(bea)).toHaveText('Trip plans');

	// Live, both ways, with named carets.
	await editorOf(bea).click();
	await bea.keyboard.press('Control+End');
	await bea.keyboard.type(' for June');
	await expect(editorOf(ann)).toHaveText('Trip plans for June', { timeout: 20_000 });
	await editorOf(ann).click();
	await ann.keyboard.press('Control+Home');
	await ann.keyboard.type('Our ');
	await expect(editorOf(bea)).toHaveText('Our Trip plans for June', { timeout: 20_000 });
	await expect(ann.locator('[data-remote-cursor]').first()).toBeAttached({ timeout: 20_000 });
	await expect(bea.locator('[data-remote-cursor]').first()).toBeAttached({ timeout: 20_000 });

	// Revoking access removes the page from Bea's device on its next sync.
	await chrome(ann, 'Share page');
	const again = ann.getByRole('dialog', { name: 'Share' });
	await again.getByRole('button', { name: `Can edit: ${address('bea')}` }).click();
	await again.getByRole('menuitem', { name: 'Remove access' }).click();
	await expect(again.getByRole('button', { name: `Can edit: ${address('bea')}` })).toHaveCount(0, {
		timeout: 20_000
	});
	await again.getByRole('button', { name: 'Done' }).click();
	await expect(async () => {
		await syncNow(bea);
		await expect(editorOf(bea)).not.toContainText('Trip plans', { timeout: 2000 });
	}).toPass({ timeout: 60_000 });
});
