import { expect, test, type Page } from 'playwright/test';

// TEMPORARY: pictures for review. Removed before the pull request is ready.
test.use({ baseURL: 'http://127.0.0.1:1353' });

async function waitForJourney(page: Page) {
	await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
	await expect(page.locator('body')).toHaveAttribute('data-theme', /^(light|dark)$/);
	await expect
		.poll(() =>
			page.evaluate(async () => (await indexedDB.databases()).map((database) => database.name))
		)
		.toContain('journey');
}

async function seed(page: Page) {
	await page.evaluate(async () => {
		const open = (name: string, version: number, stores: string[]) =>
			new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open(name, version);
				request.onupgradeneeded = () => {
					for (const store of stores)
						if (!request.result.objectStoreNames.contains(store))
							request.result.createObjectStore(store, { keyPath: 'id' });
				};
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
		const put = (db: IDBDatabase, store: string, rows: unknown[]) =>
			new Promise<void>((resolve, reject) => {
				const tx = db.transaction(store, 'readwrite');
				for (const row of rows) tx.objectStore(store).put(row);
				tx.oncomplete = () => resolve();
				tx.onerror = () => reject(tx.error);
			});
		const draw = async (index: number) => {
			const [width, height] = index % 3 === 0 ? [900, 1200] : [1200, 900];
			const canvas = new OffscreenCanvas(width, height);
			const context = canvas.getContext('2d')!;
			const hue = (index * 47) % 360;
			const sky = context.createLinearGradient(0, 0, 0, height);
			sky.addColorStop(0, `hsl(${hue} 45% 55%)`);
			sky.addColorStop(1, `hsl(${(hue + 40) % 360} 70% 82%)`);
			context.fillStyle = sky;
			context.fillRect(0, 0, width, height);
			context.fillStyle = `hsl(${(hue + 60) % 360} 80% 92%)`;
			context.beginPath();
			context.arc(width * (0.25 + (index % 4) * 0.16), height * 0.32, 80, 0, 7);
			context.fill();
			for (let layer = 0; layer < 3; layer += 1) {
				context.fillStyle = `hsl(${(hue + 150) % 360} 25% ${44 - layer * 11}%)`;
				context.beginPath();
				context.moveTo(0, height);
				for (let x = 0; x <= width; x += 20)
					context.lineTo(
						x,
						height * (0.58 + layer * 0.13) + Math.sin(x / 130 + index + layer * 2) * 50
					);
				context.lineTo(width, height);
				context.fill();
			}
			return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
		};
		const sentence =
			'Took the long way home along the water and stopped twice to look at the light on the far side. ';
		const write = (words: number) =>
			sentence
				.repeat(Math.ceil(words / 19))
				.split(' ')
				.slice(0, words)
				.join(' ');
		const photos: unknown[] = [];
		const entries: unknown[] = [];
		const now = new Date();
		// Words by day, newest first; a zero with photos is a photo-only day, -1 is nothing at all.
		const plan = [34, 130, 260, 12, -1, 320, 0, 420, 90, 610, 45, -1, 210, 0, 150, 1100, 60, 25];
		const shots = [1, 2, 0, 1, 0, 3, 4, 1, 0, 2, 1, 0, 1, 5, 0, 1, 2, 0];
		for (let day = 0; day < 54; day += 1) {
			const words = plan[day % plan.length]!;
			if (words < 0) continue;
			const at = new Date(now);
			at.setDate(at.getDate() - day);
			at.setHours(day === 0 ? 0 : 9 + (day % 11), day === 0 ? 5 : (day * 13) % 60, 0, 0);
			const lines = words ? [write(words)] : [];
			for (let shot = 0; shot < shots[day % shots.length]!; shot += 1) {
				const id = `p${day}x${shot}`.padEnd(20, 'z');
				const index = day * 5 + shot;
				photos.push({
					id,
					blob: await draw(index),
					contentType: 'image/jpeg',
					width: 1200,
					height: 900,
					takenAt: null,
					addedAt: at.toISOString(),
					uploadedAt: null
				});
				lines.push(`![](photo:${id})`);
			}
			entries.push({
				id: `day-${day}`,
				userId: 'anonymous',
				text: lines.join('\n'),
				createdAt: at.toISOString(),
				updatedAt: at.toISOString(),
				place: day % 2 ? 'Toronto' : null,
				deletedAt: null,
				lastSyncedAt: null,
				lastRemoteChangeAt: null
			});
		}
		const photoDb = await open('ez-journey-photos', 2, ['photos', 'removals']);
		await put(photoDb, 'photos', photos);
		photoDb.close();
		const journey = await open('journey', 3, []);
		await put(journey, 'entries', entries);
		journey.close();
	});
}

const SIZES = {
	phone: { width: 390, height: 844 },
	desktop: { width: 1440, height: 900 }
} as const;

for (const size of ['phone', 'desktop'] as const) {
	for (const scheme of ['light', 'dark'] as const) {
		test.describe(`${size} ${scheme}`, () => {
			test.use({ viewport: SIZES[size], deviceScaleFactor: size === 'phone' ? 2 : 1 });
			test(`pictures ${size} ${scheme}`, async ({ page }) => {
				test.setTimeout(120_000);
				const shot = async (name: string) => {
					await page.waitForTimeout(600);
					await page.screenshot({
						path: `test-results/review/${name}-${size}-${scheme}.jpg`,
						type: 'jpeg',
						quality: 82
					});
				};
				await page.goto('/');
				await waitForJourney(page);
				await page.evaluate((value) => localStorage.setItem('ez-journey-theme', value), scheme);
				await seed(page);
				await page.reload();
				await waitForJourney(page);
				await expect(page.locator('.timeline img').first()).toBeVisible();
				await shot('0-timeline-top');
				await page.getByRole('button', { name: 'Open pages' }).click();
				await shot('1-drawer');
				await page.keyboard.press('Escape');
				await page.waitForTimeout(400);
				await page.evaluate(() => window.scrollTo(0, 1250));
				await shot('2-timeline-scrolled');
				await page.getByRole('button', { name: 'Open calendar' }).click();
				await shot('3-calendar');
				await page.getByRole('button', { name: 'Previous' }).click();
				await shot('3-calendar-before');
				await page
					.locator('.picker .grid button:not(.outside)')
					.filter({ hasText: /^20$/ })
					.click();
				await page.waitForTimeout(1500);
				await shot('4-jumped');
				await page.getByRole('button', { name: 'Add', exact: true }).click();
				await shot('5-add');
				await page.keyboard.press('Escape');
				await page.getByRole('button', { name: 'Open pages' }).click();
				await page
					.getByRole('complementary', { name: 'Pages' })
					.getByRole('button', { name: 'Photos' })
					.click();
				await expect(page.locator('.gallery img').first()).toBeVisible();
				await shot('6-photos-top');
				await page.evaluate(() => window.scrollTo(0, 900));
				await shot('7-photos-scrolled');
				await page.getByRole('button', { name: 'Open app menu' }).click();
				await shot('8-photos-menu');
				await page.getByRole('menuitem', { name: 'Settings' }).click();
				await shot('9-settings');
				if (size === 'phone' && scheme === 'light') {
					await page.keyboard.press('Escape');
					await page.goBack();
					await page.setViewportSize({ width: 320, height: 640 });
					await shot('10-narrow');
				}
			});
		});
	}
}
