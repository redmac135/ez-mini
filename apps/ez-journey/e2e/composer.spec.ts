import { expect, test } from 'playwright/test';

test.use({ baseURL: 'http://127.0.0.1:1353' });

async function startWithAnonymousEntry(page: import('playwright/test').Page) {
	let authenticated = false;
	const uploadedEntries: unknown[] = [];
	await page.route('**/v1/**', async (route) => {
		const url = new URL(route.request().url());
		if (url.pathname.endsWith('/auth/session')) {
			const user = authenticated
				? {
						sessionId: 'session-a',
						userId: 'user-a',
						email: 'journey@example.com',
						username: 'journey-user',
						createdAt: 1,
						lastUsedAt: 1,
						active: true
					}
				: null;
			await route.fulfill({ json: { activeSession: user, sessions: user ? [user] : [] } });
			return;
		}
		if (url.pathname.endsWith('/journey/entries') && route.request().method() === 'POST') {
			const body = route.request().postDataJSON();
			uploadedEntries.push(body);
			await route.fulfill({ json: body });
			return;
		}
		if (url.pathname.endsWith('/journey/entries')) {
			await route.fulfill({ json: { entries: [], nextCursor: null } });
			return;
		}
		await route.fulfill({ json: {} });
	});

	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('journey', 3);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const tx = db.transaction('entries', 'readwrite');
		tx.objectStore('entries').put({
			id: 'offline-before-login',
			userId: 'anonymous',
			text: 'Saved before signing in',
			createdAt: '2026-10-14T12:00:00.000Z',
			updatedAt: '2026-10-14T12:00:00.000Z',
			deletedAt: null,
			lastSyncedAt: null,
			lastRemoteChangeAt: null
		});
		await new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
		});
		db.close();
	});
	authenticated = true;
	await page.reload();
	await expect(page.getByRole('dialog')).toContainText('Add local entries to this account?');
	return { uploadedEntries };
}

test.beforeEach(async ({ page }) => {
	await page.goto('/');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	await expect(editor).toBeFocused();
	await expect(page.getByText('Your saved entries will appear here.')).toHaveCount(0);
});

type BoundsCapture = { __composerWidths: number[] };

// Wraps the native animate method before expansion so the test sees the real keyframes
// even when the 360 ms animation has finished before a poll of active animations runs.
async function captureComposerWidthAnimation(page: import('playwright/test').Page) {
	await page.evaluate(() => {
		const widths: number[] = [];
		(window as unknown as BoundsCapture).__composerWidths = widths;
		const native = Element.prototype.animate;
		Element.prototype.animate = function (
			this: Element,
			keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
			options?: number | KeyframeAnimationOptions
		) {
			const animation = native.call(this, keyframes, options);
			if (this.classList.contains('composer')) {
				for (const frame of animation.effect?.getKeyframes() ?? []) {
					if (typeof frame.width === 'string') widths.push(parseFloat(frame.width));
				}
			}
			return animation;
		};
	});
}

async function expectNoPageOverflow(page: import('playwright/test').Page) {
	await expect
		.poll(() => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight))
		.toBeLessThanOrEqual(1);
}

async function addAnonymousEntry(
	page: import('playwright/test').Page,
	entry: { id: string; text: string; createdAt: string }
) {
	await page.evaluate(async (entry) => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('journey', 3);
			request.onupgradeneeded = () => {
				const database = request.result;
				const store = database.objectStoreNames.contains('entries')
					? request.transaction!.objectStore('entries')
					: database.createObjectStore('entries', { keyPath: 'id' });
				if (!store.indexNames.contains('userId')) store.createIndex('userId', 'userId');
				if (!store.indexNames.contains('userCreatedAtId')) {
					store.createIndex('userCreatedAtId', ['userId', 'createdAt', 'id']);
				}
				if (!database.objectStoreNames.contains('settings')) {
					database.createObjectStore('settings', { keyPath: ['userId', 'key'] });
				}
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const tx = db.transaction('entries', 'readwrite');
		tx.objectStore('entries').put({
			...entry,
			userId: 'anonymous',
			updatedAt: entry.createdAt,
			deletedAt: null,
			lastSyncedAt: null,
			lastRemoteChangeAt: null
		});
		await new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
		});
		db.close();
	}, entry);
}

async function localDateAtOffset(page: import('playwright/test').Page, offset: number) {
	return page.evaluate((offset) => {
		const date = new Date();
		date.setDate(date.getDate() + offset);
		return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
	}, offset);
}

test('expands only when the cursor reaches a fourth visual line', async ({ page }) => {
	await page.setViewportSize({ width: 520, height: 900 });
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveAttribute('data-placeholder', 'What’s on your mind?');
	await expect(page.getByText('ez journey', { exact: true })).toHaveCount(0);
	const navbarWidth = (await page.locator('.navbar-content').boundingBox())?.width ?? 0;
	const viewportWidth = page.viewportSize()?.width ?? 0;
	expect(navbarWidth).toBeGreaterThan(viewportWidth * 0.95);
	await editor.click();
	await editor.pressSequentially('A quiet walk after lunch');
	await expect(page.locator('.composer')).not.toHaveClass(/expanded/);
	await editor.pressSequentially(' and a few more words'.repeat(12));

	await expect(page.locator('.composer')).toHaveClass(/expanded/);
	await expect(page.locator('.composer')).toHaveCSS('overflow-y', 'visible');
	await expect(page.locator('.editor-wrap')).toHaveCSS('overflow-y', 'visible');
	await expect(editor).toHaveCSS('padding-top', '64px');
	await expect(page.getByRole('button', { name: 'Save and submit entry' })).toBeVisible();
	await expect
		.poll(async () => (await page.locator('.composer').boundingBox())?.y ?? 0)
		.toBeCloseTo(44, 0);
	const editorSurface = await page.locator('.editor-wrap').boundingBox();
	expect(editorSurface?.width).toBe(Math.min(680, viewportWidth - 48));
	expect(editorSurface?.x).toBeCloseTo((viewportWidth - (editorSurface?.width ?? 0)) / 2, 0);
	await page.getByRole('button', { name: 'Minimize entry' }).click();
	await expect(page.locator('.composer')).not.toHaveClass(/expanded/);
	await expect(editor).toContainText('A quiet walk after lunch');
	await editor.click();
	await expect(page.locator('.composer')).toHaveClass(/expanded/);
});

test('expands at three line breaks, collapses below the threshold, and submits', async ({
	page
}) => {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await captureComposerWidthAnimation(page);
	await editor.click();
	await editor.pressSequentially('First line');
	await editor.press('Enter');
	await editor.press('Enter');
	await editor.press('Enter');
	await expect(page.locator('.composer')).toHaveClass(/expanded/);
	// The animation is created in a later frame than the class change, so wait for the capture.
	const readWidths = () =>
		page.evaluate(() => (window as unknown as BoundsCapture).__composerWidths.slice());
	await expect.poll(async () => (await readWidths()).length).toBeGreaterThanOrEqual(2);
	const widths = await readWidths();
	expect(widths.at(-1)!).toBeGreaterThan(widths[0]);
	await editor.press('Backspace');
	await expect(page.locator('.composer')).not.toHaveClass(/expanded/);
	await editor.press('Enter');
	await expect(page.locator('.composer')).toHaveClass(/expanded/);
	await editor.pressSequentially('Last line');
	await page.getByRole('button', { name: 'Save and submit entry' }).click();
	await expect(page.locator('.composer')).not.toHaveClass(/expanded/);
	await expect(editor).toHaveText('');
});

test('app menu toggles theme and opens the shared login flow', async ({ page }) => {
	await page.route('**/v1/auth/session', (route) =>
		route.fulfill({ json: { activeSession: null, sessions: [] } })
	);
	await page.route('**/v1/auth/accounts', (route) =>
		route.fulfill({ json: { activeSession: null, sessions: [] } })
	);
	await page.evaluate(() => localStorage.setItem('ez-journey-theme', 'light'));
	await page.reload();
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeFocused();
	await page.getByRole('button', { name: 'Open app menu' }).click();
	const menu = page.getByRole('menu', { name: 'App menu' });
	const themeItem = page.getByRole('menuitem', { name: 'Dark mode' });
	const menuBorder = await menu.evaluate((element) => getComputedStyle(element).borderTopColor);
	expect(menuBorder).not.toBe('rgba(0, 0, 0, 0)');
	await themeItem.hover();
	await expect
		.poll(() => themeItem.evaluate((element) => getComputedStyle(element).backgroundColor))
		.toBe('rgba(0, 0, 0, 0.1)');
	await themeItem.click();
	await expect(page.locator('body')).toHaveAttribute('data-theme', 'dark');
	await expect(page.getByRole('button', { name: 'Open app menu' }).locator('svg path')).toHaveCSS(
		'fill',
		'rgb(241, 241, 236)'
	);

	await page.getByRole('button', { name: 'Open app menu' }).click();
	await page.getByRole('menuitem', { name: 'Login' }).click();
	await expect(page.getByRole('dialog')).toBeVisible();
	await expect(page.getByRole('dialog')).toContainText('Email');
});

test('sign-in offers to add anonymous entries and declining keeps them local', async ({ page }) => {
	const { uploadedEntries } = await startWithAnonymousEntry(page);
	await page.getByRole('button', { name: 'No', exact: true }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect(page.getByRole('button', { name: /open journal entry/i })).toHaveCount(0);
	const owners = await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('journey', 3);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const tx = db.transaction('entries', 'readonly');
		const entries = await new Promise<Array<{ userId: string }>>((resolve, reject) => {
			const request = tx.objectStore('entries').getAll();
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		db.close();
		return entries.map(({ userId }) => userId);
	});
	expect(owners).toEqual(['anonymous']);
	expect(uploadedEntries).toEqual([]);
});

test('choosing to add anonymous entries claims and syncs them to the signed-in account', async ({
	page
}) => {
	const { uploadedEntries } = await startWithAnonymousEntry(page);
	await page.getByRole('button', { name: 'Yes, add entries' }).click();
	await expect(page.getByRole('button', { name: /open journal entry/i })).toContainText(
		'Saved before signing in'
	);
	await expect.poll(() => uploadedEntries.length).toBe(1);
	expect(uploadedEntries[0]).toMatchObject({
		id: 'offline-before-login',
		user_id: 'user-a',
		text: 'Saved before signing in'
	});
});

test('saved entries appear in the timeline and open as editable full-screen entries', async ({
	page
}) => {
	await page.evaluate(() => localStorage.setItem('ez-journey-theme', 'light'));
	await page.reload();
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeFocused();
	await editor.pressSequentially('A moment worth keeping');
	await page.getByRole('button', { name: 'Save', exact: true }).click();

	const entryCard = page.getByRole('button', { name: /open journal entry/i });
	await expect(entryCard).toContainText('A moment worth keeping');
	const restingCardStyle = await entryCard.evaluate((element) => ({
		background: getComputedStyle(element).backgroundColor,
		border: getComputedStyle(element).borderTopColor
	}));
	expect(restingCardStyle.border).not.toBe(restingCardStyle.background);
	await entryCard.hover();
	const hoveredCardBackground = await entryCard.evaluate(
		(element) => getComputedStyle(element).backgroundColor
	);
	expect(hoveredCardBackground).not.toBe(restingCardStyle.background);
	await expect(entryCard.locator('time')).toHaveCount(1);
	await expect(entryCard).not.toContainText(/October|September|November/);
	await expect(page.locator('.day-heading')).toHaveCount(1);
	await expect(page.locator('.day-dot')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.14)');
	await entryCard.click();

	const fullScreenEditor = page.locator('.entry-editor.fullscreen');
	await expect(fullScreenEditor).toBeVisible();
	await expect(fullScreenEditor).toHaveCSS('overflow-y', 'hidden');
	await expect(page.locator('.entry-content')).toHaveCSS('overflow-y', 'visible');
	const viewportWidth = page.viewportSize()?.width ?? 0;
	const editorWidth = Math.min(680, viewportWidth - 48);
	const entrySurfaceLocator = page.locator('.entry-content');
	await expect
		.poll(async () => (await entrySurfaceLocator.boundingBox())?.x ?? 0)
		.toBeCloseTo((viewportWidth - editorWidth) / 2, 0);
	const entrySurface = await entrySurfaceLocator.boundingBox();
	expect(entrySurface?.width).toBe(editorWidth);
	const entryText = fullScreenEditor.getByRole('textbox', { name: 'Markdown editor' });
	await entryText.pressSequentially(' and more');
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(entryCard).toContainText('A moment worth keeping and more');
});

test('calendar selection opens the saved entry for that day and clears the previous draft', async ({
	page
}) => {
	const today = await localDateAtOffset(page, 0);
	const createdAt = await page.evaluate((date) => {
		const [year, month, day] = date.split('-').map(Number);
		return new Date(year, month - 1, day, 12).toISOString();
	}, today);
	await addAnonymousEntry(page, {
		id: 'calendar-selected-entry',
		text: 'Saved for the selected day',
		createdAt
	});
	await page.reload();
	const composerEditor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(composerEditor).toBeVisible();
	await composerEditor.pressSequentially('Draft from another day');
	await page.getByRole('button', { name: 'Open calendar' }).click();
	await page.getByRole('button', { name: today, exact: true }).click();

	const selectedEntryEditor = page.locator('.entry-editor').getByRole('textbox', {
		name: 'Markdown editor'
	});
	await expect(selectedEntryEditor).toContainText('Saved for the selected day');
	await expect(selectedEntryEditor).not.toContainText('Draft from another day');
	await page.getByRole('button', { name: 'Close journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(composerEditor).toHaveText('');
});

test('Journey search finds an entry and opens it in the journal editor', async ({ page }) => {
	await page.goto('/?demo=journey');
	await expect(page.getByRole('button', { name: /open journal entry/i })).toHaveCount(30);
	await page.getByRole('button', { name: 'Search Journey entries' }).click();
	const search = page.getByRole('textbox', { name: 'Search Journey entries' });
	await search.fill('longer route home');
	const result = page.locator('.search-result').filter({ hasText: 'longer route home' }).first();
	await expect(result).toBeVisible();
	await result.click();
	await expect(page.locator('.entry-editor')).toBeVisible();
	await expect(page.locator('.entry-editor')).toContainText('longer route home');
});

test('calendar selection clears a previous draft for an empty day', async ({ page }) => {
	const tomorrow = await localDateAtOffset(page, 1);
	const composerEditor = page.getByRole('textbox', { name: 'Markdown editor' });
	await composerEditor.pressSequentially('Draft from today');
	await page.getByRole('button', { name: 'Open calendar' }).click();
	await page.getByRole('button', { name: tomorrow, exact: true }).click();

	await expect(composerEditor).toHaveText('');
	await expect(page.locator('.entry-editor')).toHaveCount(0);
});

test('calendar arrows keep month view open and move through consecutive year ranges', async ({
	page
}) => {
	await page.getByRole('button', { name: 'Open calendar' }).click();
	const headerButtons = page.locator('.picker header .labels button');
	const yearLabel = headerButtons.nth(1);
	const year = Number(await yearLabel.textContent());
	await headerButtons.nth(0).click();
	await page.getByRole('button', { name: 'Next' }).click();
	await expect(yearLabel).toHaveText(String(year + 1));
	const monthGrid = page.locator('.picker .grid.months');
	await expect(monthGrid.getByRole('button', { name: 'Jan', exact: true })).toBeVisible();

	await yearLabel.click();
	const rangeStart = Math.floor((year + 1) / 12) * 12;
	await page.getByRole('button', { name: 'Previous' }).click();
	await expect(yearLabel).toHaveText(String(rangeStart - 12));
	await expect(
		monthGrid.getByRole('button', { name: String(rangeStart - 12), exact: true })
	).toBeVisible();
	await expect(
		monthGrid.getByRole('button', { name: String(rangeStart - 1), exact: true })
	).toBeVisible();
});

test('distant calendar jumps can load continuously toward newer entries', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto('/?demo=journey');
	const entryCards = page.getByRole('button', { name: /open journal entry/i });
	await expect(entryCards).toHaveCount(30);
	const selectedDate = await localDateAtOffset(page, -60);
	await page.getByRole('button', { name: 'Open calendar' }).click();
	const targetMonth = new Date(`${selectedDate}T12:00:00`);
	const monthLabels = page.locator('.picker header .labels button');
	while (
		(await monthLabels.nth(0).textContent()) !==
			new Intl.DateTimeFormat('en', { month: 'short' }).format(targetMonth) ||
		Number(await monthLabels.nth(1).textContent()) !== targetMonth.getFullYear()
	) {
		await page.getByRole('button', { name: 'Previous' }).click();
	}
	await page.getByRole('button', { name: selectedDate, exact: true }).click();
	await expect(page.locator('.entry-editor')).toBeVisible();
	await page.getByRole('button', { name: 'Close journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(entryCards).toHaveCount(60);

	await page.locator('.timeline-scroll').evaluate((element) => {
		element.scrollTop = 0;
	});
	await expect(entryCards).toHaveCount(90);
});

test('the app keeps page margins inside the viewport in every editor state', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto('/?demo=journey');
	const entryCards = page.getByRole('button', { name: /open journal entry/i });
	await expect(entryCards).toHaveCount(30);
	await expect
		.poll(() =>
			page
				.locator('.timeline-scroll')
				.evaluate((element) => element.scrollHeight > element.clientHeight)
		)
		.toBe(true);
	await expectNoPageOverflow(page);

	const composerEditor = page.getByRole('textbox', { name: 'Markdown editor' });
	await composerEditor.pressSequentially('A moment to save');
	await composerEditor.press('Enter');
	await composerEditor.press('Enter');
	await composerEditor.press('Enter');
	await expect(page.locator('.composer')).toHaveClass(/expanded/);
	await expectNoPageOverflow(page);

	await page.getByRole('button', { name: 'Save and submit entry' }).click();
	const entryCard = page.getByRole('button', { name: /open journal entry/i }).filter({
		hasText: 'A moment to save'
	});
	await expect(entryCard).toContainText('A moment to save');
	await expectNoPageOverflow(page);

	await entryCard.click();
	await expect(page.locator('.entry-editor.fullscreen')).toBeVisible();
	await expectNoPageOverflow(page);
});

test('backing out of a changed journal entry asks before discarding edits', async ({ page }) => {
	const composerEditor = page.getByRole('textbox', { name: 'Markdown editor' });
	await composerEditor.pressSequentially('A saved moment');
	await page.getByRole('button', { name: 'Save', exact: true }).click();

	const entryCard = page.getByRole('button', { name: /open journal entry/i });
	await expect(entryCard).toContainText('A saved moment');
	await entryCard.click();

	const entryEditor = page
		.locator('.entry-editor')
		.getByRole('textbox', { name: 'Markdown editor' });
	await entryEditor.pressSequentially(' with an unsaved addition');
	await page.getByRole('button', { name: 'Close journal entry' }).click();

	const confirmation = page.getByRole('dialog', { name: 'Discard changes?' });
	await expect(confirmation).toContainText(
		'Your changes to this journal entry haven’t been saved.'
	);
	await confirmation.getByRole('button', { name: 'Cancel' }).click();
	await expect(confirmation).toHaveCount(0);
	await expect(entryEditor).toContainText('with an unsaved addition');

	await page.getByRole('button', { name: 'Close journal entry' }).click();
	await page
		.getByRole('dialog', { name: 'Discard changes?' })
		.getByRole('button', { name: 'Discard changes' })
		.click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(entryCard).toContainText('A saved moment');
	await expect(entryCard).not.toContainText('unsaved addition');

	await entryCard.click();
	await page.getByRole('button', { name: 'Close journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(page.getByRole('dialog', { name: 'Discard changes?' })).toHaveCount(0);
});

test('short drafts can be saved from the compact composer', async ({ page }) => {
	await page.evaluate(() => localStorage.setItem('ez-journey-theme', 'light'));
	await page.reload();
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeFocused();
	const surfaceColors = await page.locator('.composer').evaluate((composer) => {
		const footer = composer.querySelector<HTMLElement>('.composer-footer')!;
		const divider = composer.querySelector<HTMLElement>('.composer-divider')!;
		return {
			composer: getComputedStyle(composer).backgroundColor,
			footer: getComputedStyle(footer).backgroundColor,
			divider: getComputedStyle(divider).backgroundColor,
			border: getComputedStyle(composer).borderTopColor,
			footerHeight: getComputedStyle(footer).height
		};
	});
	expect(surfaceColors.footer).toBe(surfaceColors.composer);
	expect(surfaceColors.divider).not.toBe(surfaceColors.composer);
	expect(surfaceColors.border).not.toBe(surfaceColors.composer);
	expect(surfaceColors.footerHeight).toBe('68px');
	await editor.pressSequentially('Quick note');
	await expect(page.locator('.composer')).not.toHaveClass(/expanded/);
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.locator('.composer')).not.toHaveClass(/expanded/);
	await expect(page.getByRole('button', { name: /open journal entry/i })).toContainText(
		'Quick note'
	);
	await page.reload();
	await expect(page.getByRole('button', { name: /open journal entry/i })).toContainText(
		'Quick note'
	);
});

test('development demo data loads more timeline pages on scroll', async ({ page }) => {
	await page.goto('/?demo=journey');
	const entryCards = page.getByRole('button', { name: /open journal entry/i });
	await expect(entryCards).toHaveCount(30);
	const scrollArea = page.locator('.timeline-scroll');
	await scrollArea.evaluate((element) => {
		element.scrollTop = element.scrollHeight;
	});
	await expect(entryCards).toHaveCount(60);
	await expect(entryCards.first()).toContainText('I took the longer route home');
});
