// TEMPORARY: pictures for review, printed to the job log. Removed before this is ready.
import { execSync } from 'node:child_process';
import { expect, test, type Page } from 'playwright/test';

test.use({ baseURL: 'http://127.0.0.1:1353', timezoneId: 'America/Toronto' });

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const ENTRIES = [
	{
		id: '00000000-0000-4000-8000-000000000001',
		text: 'Coffee by the lake before anyone else was up. The water was completely flat and I stayed longer than I meant to.',
		createdAt: at(1),
		place: 'Toronto'
	},
	{
		id: '00000000-0000-4000-8000-000000000002',
		text: '# Second try at the bread\n\nMore water this time, and a longer rest. *Much* better.',
		createdAt: at(2)
	},
	{
		id: '00000000-0000-4000-8000-000000000003',
		text: 'Called Mom. She is planting tomatoes again.',
		createdAt: at(26)
	},
	{
		id: '00000000-0000-4000-8000-000000000004',
		text: 'Long walk home, no headphones. Counted four dogs and one very confident cat.',
		createdAt: at(30)
	}
];
const LONG = Array.from(
	{ length: 9 },
	(_, n) => `Part ${n + 1}: the long way round, past the old station and the bakery, then home.`
).join('\n\n');

async function picture(page: Page, name: string) {
	await page.waitForTimeout(600);
	const shot = await page.screenshot({ type: 'jpeg', quality: 82 });
	console.log(`PIC ${name} ${shot.toString('base64')}`);
}

async function begin(page: Page, theme: 'light' | 'dark') {
	await page.goto('/');
	await expect(page.locator('.add-button')).toBeVisible();
	await expect(page.locator('body')).toHaveAttribute('data-theme', /light|dark/);
	await page.waitForTimeout(500);
	await page.evaluate(
		async ({ entries, theme }) => {
			localStorage.setItem('ez-journey-theme', theme);
			localStorage.setItem('ez-journey-auto-location', 'off');
			const db = await new Promise<IDBDatabase>((resolve) => {
				const request = indexedDB.open('journey', 3);
				request.onsuccess = () => resolve(request.result);
			});
			const tx = db.transaction('entries', 'readwrite');
			for (const entry of entries) {
				tx.objectStore('entries').put({
					...entry,
					userId: 'anonymous',
					updatedAt: entry.createdAt,
					deletedAt: null,
					lastSyncedAt: null
				});
			}
			await new Promise<void>((resolve) => (tx.oncomplete = () => resolve()));
			db.close();
		},
		{ entries: ENTRIES, theme }
	);
	await page.reload();
	await expect(page.locator('.entry-card')).toHaveCount(4);
}

async function newEntry(page: Page) {
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Entry' }).click();
	return page.locator('.entry-editor').getByRole('textbox', { name: 'Markdown editor' });
}

test('format', () => {
	for (const file of execSync('git ls-files "apps/ez-journey/**/*.svelte"', { encoding: 'utf8' })
		.split('\n')
		.filter(Boolean)) {
		const diff = execSync(
			`node_modules/.bin/prettier "${file}" | diff "${file}" - | base64 -w0 || true`,
			{ encoding: 'utf8' }
		);
		if (diff) console.log(`FORMAT ${file} ${diff}`);
	}
});

for (const theme of ['light', 'dark'] as const) {
	test.describe(`phone ${theme}`, () => {
		test.use({ viewport: PHONE, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
		test('buttons', async ({ page }) => {
			await begin(page, theme);
			await picture(page, `phone-${theme}-timeline`);
			await page.locator('.entry-card').first().tap();
			await picture(page, `phone-${theme}-saved`);
		});
	});

	test(`desktop ${theme}`, async ({ page }) => {
		await page.setViewportSize(DESKTOP);
		await begin(page, theme);
		await page.locator('.entry-card').first().click();
		await page.mouse.move(300, 500);
		await picture(page, `desktop-${theme}-saved`);
		await page.getByRole('button', { name: 'Save journal entry' }).hover();
		await picture(page, `desktop-${theme}-hover`);
	});
}
