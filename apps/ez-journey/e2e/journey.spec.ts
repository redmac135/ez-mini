import { expect, test, type Page } from 'playwright/test';
import { expectReadableText, findLowContrastText } from '../../../e2e-contrast';

test.use({ baseURL: 'http://127.0.0.1:1353' });

// Intent: journey has one way to add something, the Add button, with Entry and Photo. Entries are
// written on a full screen with its own scroller. The timeline and Photos are pages the drawer
// switches between; each scrolls as a whole under a top bar that stays, with the date stuck to it;
// the calendar only moves the page that is open.

/**
 * The page is prerendered, so the Add button shows before the app has started. Wait for the app
 * (it sets the theme on start) and for its entries store, which some tests write to directly.
 */
async function waitForJourney(page: Page) {
	await expect(page.locator('.action-button')).toBeVisible();
	await expect(page.locator('body')).toHaveAttribute('data-theme', /^(light|dark)$/);
	await expect
		.poll(() =>
			page.evaluate(async () =>
				(await indexedDB.databases()).some((database) => database.name === 'journey')
			)
		)
		.toBe(true);
}

/** Writes entries straight into the app's store, signed out by default; reload to see them. */
async function putEntries(
	page: Page,
	entries: { id: string; text: string; createdAt: string }[],
	userId = 'anonymous'
) {
	await page.evaluate(
		async ({ entries, userId }) => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open('journey', 3);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const tx = db.transaction('entries', 'readwrite');
			for (const entry of entries) {
				tx.objectStore('entries').put({
					...entry,
					userId,
					updatedAt: entry.createdAt,
					deletedAt: null,
					lastSyncedAt: null,
					lastRemoteChangeAt: null
				});
			}
			await new Promise<void>((resolve, reject) => {
				tx.oncomplete = () => resolve();
				tx.onerror = () => reject(tx.error);
			});
			db.close();
		},
		{ entries, userId }
	);
}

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
	await waitForJourney(page);
	await putEntries(page, [
		{
			id: 'offline-before-login',
			text: 'Saved before signing in',
			createdAt: '2026-10-14T12:00:00.000Z'
		}
	]);
	authenticated = true;
	await page.reload();
	await waitForJourney(page);
	await expect(page.getByRole('dialog')).toContainText('Add local entries?');
	return { uploadedEntries };
}

test.beforeEach(async ({ page }) => {
	await page.goto('/');
	await waitForJourney(page);
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveCount(0);
});

async function openNewEntry(page: Page) {
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Entry' }).click();
	const screen = page.locator('.entry-editor.fullscreen');
	await expect(screen).toBeVisible();
	return screen.getByRole('textbox', { name: 'Markdown editor' });
}

async function openSettings(page: Page) {
	await page.getByRole('button', { name: 'Open app menu' }).click();
	await page.getByRole('menuitem', { name: 'Settings' }).click();
	await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
}

async function writeEntry(page: Page, text: string) {
	const editor = await openNewEntry(page);
	await editor.click();
	await editor.pressSequentially(text);
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
}

async function localDateAtOffset(page: import('playwright/test').Page, offset: number) {
	return page.evaluate((offset) => {
		const date = new Date();
		date.setDate(date.getDate() + offset);
		return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
	}, offset);
}

/** Picks a day in the day chip's calendar, counted from today. */
async function pickDay(page: Page, offset: number) {
	const date = await localDateAtOffset(page, offset);
	await page.getByRole('button', { name: /^For .*Change the day$/ }).click();
	const menu = page.getByRole('dialog', { name: 'Pick the day' });
	const day = menu.locator(`[data-date="${date}"]`);
	await expect(menu.getByRole('grid')).toBeVisible();
	// It opens on the entry's month, which may be the one beside it.
	if (!(await day.count()))
		await menu.getByRole('button', { name: offset < 0 ? 'Previous' : 'Next' }).click();
	await day.click();
	await expect(menu).toHaveCount(0);
}

test('Add offers Entry and Photo, and Entry opens the writer for today', async ({ page }) => {
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const menu = page.getByRole('menu', { name: 'Add' });
	// Entry is used most, so it is the one next to the button.
	await expect(menu.getByRole('menuitem')).toHaveText(['Photo', 'Entry']);
	await page.getByRole('menuitem', { name: 'Entry' }).click();
	const editor = page.locator('.entry-editor').getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeFocused();
	await expect(editor).toHaveAttribute('data-placeholder', 'What’s on your mind?');
	await expect(page.getByRole('button', { name: /^For Today/ })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
	const save = page.getByRole('button', { name: 'Save journal entry' });
	await expect(save).toBeDisabled();
	await editor.pressSequentially('A moment worth keeping');
	await save.click();
	await expect(page.getByRole('button', { name: /open journal entry/i })).toContainText(
		'A moment worth keeping'
	);
	await page.reload();
	await waitForJourney(page);
	await expect(page.getByRole('button', { name: /open journal entry/i })).toContainText(
		'A moment worth keeping'
	);
});

test('the day chip writes an entry for an earlier day', async ({ page }) => {
	const yesterday = await localDateAtOffset(page, -1);
	const editor = await openNewEntry(page);
	await pickDay(page, -1);
	const chip = page.getByRole('button', { name: /^For Yesterday/ });
	await expect(chip).toHaveClass(/past/);
	await editor.click();
	await editor.pressSequentially('Looking back');
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.locator(`.day-group[data-date="${yesterday}"]`)).toContainText('Looking back');
});

// Intent: the day chip's calendar is journey's own, so it looks the same in every browser, and it
// does what the browser's did: nothing after today, any earlier month or year, all by keyboard.
test.describe("the day chip's calendar", () => {
	const chip = (page: Page) => page.getByRole('button', { name: /^For .*Change the day$/ });
	const menu = (page: Page) => page.getByRole('dialog', { name: 'Pick the day' });
	const day = (page: Page, date: string) => menu(page).locator(`[data-date="${date}"]`);

	test.beforeEach(async ({ page }) => {
		await page.clock.setFixedTime(new Date('2026-10-20T15:00:00'));
		await page.reload();
		await waitForJourney(page);
	});

	test('picks a day in another year, and none after today', async ({ page }) => {
		const editor = await openNewEntry(page);
		await editor.pressSequentially('Long ago');
		await chip(page).click();
		await expect(day(page, '2026-10-20')).toHaveAccessibleName(/Oct.* 20.* 2026/);
		await expect(day(page, '2026-10-20')).toHaveAttribute('aria-current', 'date');
		await expect(day(page, '2026-10-21')).toBeDisabled();
		const next = menu(page).getByRole('button', { name: 'Next' });
		await expect(next).toHaveAttribute('aria-disabled', 'true');
		await next.click({ force: true });
		await expect(menu(page).getByRole('grid', { name: 'Oct 2026' })).toBeVisible();

		await menu(page).getByRole('button', { name: '2026', exact: true }).click();
		await expect(menu(page).getByRole('button', { name: '2027' })).toBeDisabled();
		await menu(page).getByRole('button', { name: '2024' }).click();
		await menu(page).getByRole('button', { name: 'Feb' }).click();
		await expect(menu(page).getByRole('grid', { name: 'Feb 2024' })).toBeVisible();
		await day(page, '2024-02-29').click();
		await expect(menu(page)).toHaveCount(0);
		await expect(chip(page)).toHaveText(/Feb 29/);

		await page.getByRole('button', { name: 'Save journal entry' }).click();
		await expect(page.locator('.day-group[data-date="2024-02-29"]')).toContainText('Long ago');
	});

	test('works by keyboard, and Escape closes only the calendar', async ({ page }) => {
		const editor = await openNewEntry(page);
		await editor.pressSequentially('Still here');
		await chip(page).focus();
		await page.keyboard.press('Enter');
		await expect(day(page, '2026-10-20')).toBeFocused();
		// It stops at today.
		await page.keyboard.press('ArrowDown');
		await expect(day(page, '2026-10-20')).toBeFocused();
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('ArrowLeft');
		await expect(day(page, '2026-10-12')).toBeFocused();
		await page.keyboard.press('PageUp');
		await expect(day(page, '2026-09-12')).toBeFocused();
		await page.keyboard.press('Shift+PageUp');
		await expect(day(page, '2025-09-12')).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(menu(page)).toHaveCount(0);
		await expect(chip(page)).toBeFocused();
		await expect(chip(page)).toHaveText(/Today/);
		await expect(editor).toHaveText('Still here');

		await page.keyboard.press('Enter');
		await expect(day(page, '2026-10-20')).toBeFocused();
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('Enter');
		await expect(menu(page)).toHaveCount(0);
		await expect(chip(page)).toHaveText(/Oct 13/);
		await expect(chip(page)).toBeFocused();

		// It opens on the entry's day, with today outlined.
		await page.keyboard.press('Enter');
		await expect(day(page, '2026-10-13')).toBeFocused();
		await expect(day(page, '2026-10-20')).toHaveCSS('outline-style', 'solid');
	});

	for (const [width, height] of [
		[1280, 800],
		[390, 844],
		[320, 480]
	]) {
		test(`stays on the screen at ${width} x ${height}`, async ({ page }) => {
			await page.setViewportSize({ width, height });
			await openNewEntry(page);
			await chip(page).click();
			await expect(day(page, '2026-10-20')).toBeFocused();
			const inside = () =>
				menu(page).evaluate((element) => {
					const box = element.getBoundingClientRect();
					return (
						box.left >= 0 &&
						box.top >= 0 &&
						box.right <= window.innerWidth &&
						box.bottom <= window.innerHeight &&
						element.scrollWidth <= element.clientWidth
					);
				});
			await expect.poll(inside).toBe(true);
			// A month of six weeks, the tallest there is.
			await menu(page).getByRole('button', { name: 'Previous' }).click();
			await menu(page).getByRole('button', { name: 'Previous' }).click();
			await expect(menu(page).getByRole('row')).toHaveCount(7);
			await expect.poll(inside).toBe(true);
			await day(page, '2026-08-31').click();
			await expect(chip(page)).toHaveText(/Aug 31/);
		});
	}
});

test('a typed place can be picked, removed and saved', async ({ page }) => {
	const editor = await openNewEntry(page);
	await page.getByRole('button', { name: 'Place', exact: true }).click();
	const picker = page.getByRole('dialog', { name: 'Where was this?' });
	await expect(picker).toBeVisible();
	await picker.getByRole('textbox', { name: 'Search places' }).fill('Harbourfront');
	await picker.getByRole('button', { name: 'Use “Harbourfront”' }).click();
	await expect(picker).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^Place: Harbourfront/ })).toBeVisible();
	await page.getByRole('button', { name: 'Remove place' }).click();
	await expect(page.getByRole('button', { name: 'Place', exact: true })).toBeVisible();

	await page.getByRole('button', { name: 'Place', exact: true }).click();
	await page.getByRole('textbox', { name: 'Search places' }).fill('Harbourfront');
	await page.getByRole('textbox', { name: 'Search places' }).press('Enter');
	await editor.click();
	await editor.pressSequentially('Walk by the lake');
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.getByRole('button', { name: /open journal entry/i })).toContainText(
		'Harbourfront'
	);

	// The place is now one you use, offered next time and found by typing.
	await openNewEntry(page);
	await page.getByRole('button', { name: 'Place', exact: true }).click();
	await expect(
		page
			.getByRole('dialog', { name: 'Where was this?' })
			.getByRole('button', { name: 'Harbourfront' })
	).toBeVisible();
});

test('a new entry starts with the city you are in', async ({ page, context }) => {
	await context.grantPermissions(['geolocation']);
	await context.setGeolocation({ latitude: 43.6475, longitude: -79.4135 });
	await openNewEntry(page);
	await expect(
		page.getByRole('button', { name: /^Place: Toronto, where you are now/ })
	).toBeVisible();
	await page.getByRole('button', { name: 'Remove place' }).click();
	await expect(page.getByRole('button', { name: 'Place', exact: true })).toBeVisible();
});

/** A 1 x 1 PNG. */
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
	'base64'
);

type PromptWindow = Window & {
	answerPrompt: (allow: boolean) => void;
	nextRequests: Array<'position' | 'unavailable' | 'wait'>;
	givePosition: () => void;
};

/**
 * A browser whose location prompt stays open until the test answers it. Once allowed, each request
 * takes the next of `requests`: a position, no position, or a wait until the test gives it.
 */
async function holdLocationPrompt(page: Page, requests: PromptWindow['nextRequests'] = []) {
	await page.addInitScript((planned) => {
		const view = window as unknown as PromptWindow;
		const permission = new EventTarget() as PermissionStatus & { state: PermissionState };
		Object.assign(permission, { state: 'prompt', onchange: null });
		let atPrompt: Array<() => void> = [];
		let waiting: Array<() => void> = [];
		view.nextRequests = planned;
		view.answerPrompt = (allow) => {
			Object.assign(permission, { state: allow ? 'granted' : 'denied' });
			permission.onchange?.(new Event('change'));
			const requests = atPrompt;
			atPrompt = [];
			for (const request of requests) request();
		};
		view.givePosition = () => {
			for (const give of waiting) give();
			waiting = [];
		};
		Object.defineProperty(navigator, 'permissions', {
			configurable: true,
			value: { query: async () => permission }
		});
		Object.defineProperty(navigator, 'geolocation', {
			configurable: true,
			value: {
				getCurrentPosition(success: (value: unknown) => void, failure: (error: unknown) => void) {
					const answer = () => {
						if (permission.state === 'denied') return failure({ code: 1, message: 'denied' });
						const give = () => success({ coords: { latitude: 43.6475, longitude: -79.4135 } });
						const next = view.nextRequests.shift() ?? 'position';
						if (next === 'unavailable') failure({ code: 2, message: 'unavailable' });
						else if (next === 'wait') waiting.push(give);
						else give();
					};
					if (permission.state === 'prompt') atPrompt.push(answer);
					else setTimeout(answer, 0);
				}
			}
		});
	}, requests);
	await page.reload();
	await waitForJourney(page);
}

const answerPrompt = (page: Page, allow: boolean) =>
	page.evaluate((allow) => (window as unknown as PromptWindow).answerPrompt(allow), allow);
const givePosition = (page: Page) =>
	page.evaluate(() => (window as unknown as PromptWindow).givePosition());

test('allowing location with the entry already open fills in the city', async ({ page }) => {
	await holdLocationPrompt(page);
	const editor = await openNewEntry(page);
	await editor.click();
	await editor.pressSequentially('Typed before answering');
	await expect(page.getByRole('button', { name: 'Finding you…' })).toBeVisible();
	await answerPrompt(page, true);
	await expect(
		page.getByRole('button', { name: /^Place: Toronto, where you are now/ })
	).toBeVisible();
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.getByRole('button', { name: /open journal entry/i })).toContainText('Toronto');
});

test('a first location request that fails is made again', async ({ page }) => {
	await holdLocationPrompt(page, ['unavailable', 'position']);
	await openNewEntry(page);
	await answerPrompt(page, true);
	await expect(
		page.getByRole('button', { name: /^Place: Toronto, where you are now/ })
	).toBeVisible();
});

test('a late location never replaces a place you picked or removed', async ({ page }) => {
	await holdLocationPrompt(page, ['wait']);
	await openNewEntry(page);
	await answerPrompt(page, true);
	await page.getByRole('button', { name: 'Finding you…' }).click();
	const picker = page.getByRole('dialog', { name: 'Where was this?' });
	await picker.getByRole('textbox', { name: 'Search places' }).fill('Harbourfront');
	await picker.getByRole('textbox', { name: 'Search places' }).press('Enter');
	const picked = page.getByRole('button', { name: /^Place: Harbourfront/ });
	await expect(picked).toBeVisible();
	await page.getByRole('button', { name: 'Remove place' }).click();
	await givePosition(page);
	// The picker names the city once it is known, so by then the answer has been handled.
	await page.getByRole('button', { name: 'Place', exact: true }).click();
	await expect(picker.getByRole('button', { name: /Use my location\s+Toronto/ })).toBeVisible();
	await picker.getByRole('button', { name: 'Close' }).click();
	await expect(page.getByRole('button', { name: 'Place', exact: true })).toBeVisible();
});

test('one failure turns the automatic location off until the switch turns it on', async ({
	page
}) => {
	await holdLocationPrompt(page);
	await openNewEntry(page);
	await expect(page.getByRole('button', { name: 'Finding you…' })).toBeVisible();
	await answerPrompt(page, false);
	const chip = page.getByRole('button', { name: 'Place', exact: true });
	await expect(chip).toBeVisible();
	await expect(page.getByRole('button', { name: 'Automatic location off' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Failed to get location.' })).toHaveCount(0);

	// Also after a reload, a new entry doesn't look again: here the prompt is open once more, so
	// looking would show.
	await page.reload();
	await waitForJourney(page);
	await openNewEntry(page);
	await page.waitForTimeout(700);
	await expect(chip).toBeVisible();
	await page.getByRole('button', { name: 'Close new entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);

	const setting = page.getByRole('switch', { name: 'Automatically set location' });
	await openSettings(page);
	await expect(setting).not.toBeChecked();
	await setting.check();
	await page.getByRole('button', { name: 'Done' }).click();
	await openNewEntry(page);
	await answerPrompt(page, true);
	await expect(page.getByRole('button', { name: /^Place: Toronto/ })).toBeVisible();
});

test('Use my location says when it fails, and picks the city when it works', async ({ page }) => {
	await page.evaluate(() => localStorage.setItem('ez-journey-auto-location', 'off'));
	await holdLocationPrompt(page);
	await openNewEntry(page);
	await page.getByRole('button', { name: 'Place', exact: true }).click();
	const picker = page.getByRole('dialog', { name: 'Where was this?' });
	const mine = picker.getByRole('button', { name: 'Use my location' });
	await mine.click();
	await expect(picker.getByRole('button', { name: 'Finding you…' })).toBeVisible();
	await answerPrompt(page, false);
	await expect(page.getByRole('button', { name: 'Failed to get location.' })).toBeVisible();
	await expect(mine).toBeVisible();

	await answerPrompt(page, true);
	await mine.click();
	await expect(picker).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^Place: Toronto/ })).toBeVisible();

	// It works, and still leaves the automatic location off.
	expect(await page.evaluate(() => localStorage.getItem('ez-journey-auto-location'))).toBe('off');
});

test('signed out, the picker finds cities on the device and more from the API', async ({
	page
}) => {
	const town = { label: 'Mississauga, Canada', lat: 43.58, lon: -79.65, zone: 'America/Toronto' };
	await page.route('**/places/cities?**', (route) => {
		const query = new URL(route.request().url()).searchParams.get('q') ?? '';
		return query.startsWith('Missi') ? route.fulfill({ json: { places: [town] } }) : route.abort();
	});
	await openNewEntry(page);
	await page.getByRole('button', { name: 'Place', exact: true }).click();
	const picker = page.getByRole('dialog', { name: 'Where was this?' });
	await expect(picker).toContainText('Sign in for more specific locations.');
	const search = picker.getByRole('textbox', { name: 'Search places' });
	await search.fill('Lisb');
	await expect(picker.getByRole('button', { name: /^Lisbon\s+Portugal$/ })).toBeVisible();
	await search.fill('Missi');
	await picker.getByRole('button', { name: /^Mississauga\s+Canada$/ }).click();
	await expect(page.getByRole('button', { name: /^Place: Mississauga/ })).toBeVisible();
});

test.describe('near you first', () => {
	test.use({ timezoneId: 'America/Toronto' });

	/** Types in the place search, with only the device's own cities to answer. */
	async function searchPlace(page: Page, text: string) {
		await page.route('**/places/cities?**', (route) => route.abort());
		await openNewEntry(page);
		await page.getByRole('button', { name: /^Place/ }).click();
		const picker = page.getByRole('dialog', { name: 'Where was this?' });
		await picker.getByRole('textbox', { name: 'Search places' }).fill(text);
		return picker.getByRole('button', { name: /^London\s/ });
	}

	test('without a position, London is the one in your country', async ({ page }) => {
		const found = await searchPlace(page, 'London');
		await expect(found.first()).toHaveText(/^\s*London\s+Canada\s*$/);
		await expect(found.nth(1)).toHaveText(/^\s*London\s+UK\s*$/);
		await page.keyboard.press('Enter');
		await expect(page.getByRole('button', { name: /^Place: London/ })).toBeVisible();
	});

	test('typing the country finds the far one', async ({ page }) => {
		const found = await searchPlace(page, 'London, UK');
		await expect(found).toHaveCount(1);
		await expect(found).toHaveText(/^\s*London\s+UK\s*$/);
	});

	test('your position counts for more than your time zone', async ({ page, context }) => {
		await context.grantPermissions(['geolocation']);
		await context.setGeolocation({ latitude: 51.5074, longitude: -0.1278 });
		await openNewEntry(page);
		await page.getByRole('button', { name: /^Place: London, where you are now/ }).click();
		const picker = page.getByRole('dialog', { name: 'Where was this?' });
		await picker.getByRole('textbox', { name: 'Search places' }).fill('London');
		await expect(picker.getByRole('button', { name: /^London\s/ }).first()).toHaveText(
			/^\s*London\s+UK\s*$/
		);
	});
});

/** Opens the place picker signed in, where Google's places join the cities. */
async function openPickerSignedIn(page: Page) {
	const user = {
		sessionId: 'session-a',
		userId: 'user-a',
		email: 'journey@example.com',
		username: 'journey-user',
		createdAt: 1,
		lastUsedAt: 1,
		active: true
	};
	const answers: Record<string, unknown> = {
		'/auth/session': { activeSession: user, sessions: [user] },
		'/journey/entries': { entries: [], nextCursor: null },
		'/places/cities': { places: [{ label: 'Toronto, Canada', lat: 43.7, lon: -79.4, zone: null }] },
		'/places/autocomplete': {
			suggestions: [
				{ placeId: 'city', name: 'Toronto', detail: 'ON, Canada' },
				{ placeId: 'zoo', name: 'Toronto Zoo', detail: 'Meadowvale Road, Toronto, ON, Canada' }
			]
		}
	};
	await page.route('**/v1/**', (route) => {
		const { pathname } = new URL(route.request().url());
		const path = Object.keys(answers).find((end) => pathname.endsWith(end));
		return route.fulfill({ json: path ? answers[path] : {} });
	});
	await page.evaluate(() => localStorage.setItem('ez-journey-auto-location', 'off'));
	await page.reload();
	await waitForJourney(page);
	await openNewEntry(page);
	const picker = page.getByRole('dialog', { name: 'Where was this?' });
	const search = picker.getByRole('textbox', { name: 'Search places' });
	// The picker reads whether you are signed in as it opens, so open it until the account is there.
	await expect(async () => {
		if (await picker.isVisible()) await picker.getByRole('button', { name: 'Close' }).click();
		await page.getByRole('button', { name: 'Place', exact: true }).click();
		await expect(search).toHaveAttribute('placeholder', 'Search places', { timeout: 500 });
	}).toPass();
	return { picker, search };
}

for (const scheme of ['light', 'dark'] as const) {
	test(`Google's results name their source, readably and with no link, in ${scheme} mode`, async ({
		page
	}) => {
		await page.evaluate((scheme) => localStorage.setItem('ez-journey-theme', scheme), scheme);
		const { picker, search } = await openPickerSignedIn(page);
		await expect(picker).not.toContainText('Google Maps');
		await search.fill('Toronto');
		await expect(picker.getByRole('button', { name: /^Toronto Zoo/ })).toBeVisible();
		// The city is on both lists and shows once.
		await expect(
			picker.getByRole('button', { name: /^Toronto\s+(Canada|ON, Canada)$/ })
		).toHaveCount(1);
		await expect(picker).not.toContainText('GeoNames');
		const google = picker.getByText('locations by Google Maps');
		await expect(google).toBeVisible();
		await expect(picker.getByRole('link')).toHaveCount(0);
		const size = await google.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
		expect(size).toBeGreaterThanOrEqual(12);
		const faint = await findLowContrastText(page, 4.5);
		expect(faint.filter(({ text }) => /Google Maps|locations by/.test(text))).toEqual([]);
	});
}

test('typing a place calls off Use my location', async ({ page }) => {
	await holdLocationPrompt(page, ['unavailable', 'wait']);
	await openNewEntry(page);
	await answerPrompt(page, true);
	await page.getByRole('button', { name: /^(Place|Finding you…)$/ }).click();
	const picker = page.getByRole('dialog', { name: 'Where was this?' });
	await picker.getByRole('button', { name: 'Use my location' }).click();
	await expect(picker.getByRole('button', { name: 'Finding you…' })).toBeVisible();
	// The second request, made a second after the first one failed, is the one that waits.
	await expect
		.poll(() => page.evaluate(() => (window as unknown as PromptWindow).nextRequests.length))
		.toBe(0);
	const search = picker.getByRole('textbox', { name: 'Search places' });
	await search.fill('Harbourfront');
	await givePosition(page);
	await search.press('Enter');
	await expect(page.getByRole('button', { name: /^Place: Harbourfront/ })).toBeVisible();
});

test('a quick photo also fills in the city once location is allowed', async ({ page }) => {
	await holdLocationPrompt(page, ['unavailable', 'position']);
	const chooserPromise = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Photo' }).click();
	await (await chooserPromise).setFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
	const dialog = page.getByRole('dialog', { name: 'New photo' });
	await expect(dialog).toBeVisible();
	await answerPrompt(page, true);
	await expect(
		dialog.getByRole('button', { name: /^Place: Toronto, where you are now/ })
	).toBeVisible();
});

test('Photo opens the picker with no camera-only capture, then saves a captioned photo', async ({
	page
}) => {
	const chooserPromise = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Photo' }).click();
	const chooser = await chooserPromise;
	expect(await chooser.element().getAttribute('capture')).toBeNull();
	await chooser.setFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
	// Named for screen readers; the photo says the rest.
	const dialog = page.getByRole('dialog', { name: 'New photo' });
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole('heading', { name: 'New photo' })).toHaveClass(/hidden/);
	await expect(dialog.getByRole('button', { name: /^For Today/ })).toBeVisible();
	// The placeholder says what the box is for; nothing else on the window repeats it.
	await expect(dialog.getByText('Caption', { exact: true })).toHaveCount(0);
	await dialog.getByRole('textbox', { name: 'Caption' }).fill('A tiny dot');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole('button', { name: /open journal entry/i })).toContainText(
		'A tiny dot'
	);
});

/** Presses Add, slides onto a choice and lets go. */
async function slideToAdd(page: Page, choice: 'Entry' | 'Photo') {
	const add = (await page.getByRole('button', { name: 'Add', exact: true }).boundingBox())!;
	await page.mouse.move(add.x + add.width / 2, add.y + add.height / 2);
	await page.mouse.down();
	const item = (await page.getByRole('menuitem', { name: choice }).boundingBox())!;
	await page.mouse.move(item.x + item.width / 2, item.y + item.height / 2, { steps: 4 });
	await page.mouse.up();
}

test('sliding from Add to Photo opens the picker in one move', async ({ page }) => {
	const chooser = page.waitForEvent('filechooser');
	await slideToAdd(page, 'Photo');
	await chooser;
	await expect(page.getByRole('menu', { name: 'Add' })).toHaveCount(0);
});

test('where a slide may not open the picker, Photo stays marked for one tap', async ({ page }) => {
	// iOS doesn't count a finger that slid as a tap, so the browser would ignore the request.
	await page.evaluate(() =>
		Object.defineProperty(navigator, 'userActivation', {
			value: { isActive: false, hasBeenActive: true }
		})
	);
	await slideToAdd(page, 'Photo');
	const photo = page.getByRole('menuitem', { name: 'Photo' });
	await expect(photo).toHaveClass(/hot/);
	const chooser = page.waitForEvent('filechooser');
	await photo.click();
	await chooser;
	await expect(page.getByRole('menu', { name: 'Add' })).toHaveCount(0);

	// Writing needs nothing from the device, so a slide still opens it.
	await slideToAdd(page, 'Entry');
	await expect(page.locator('.entry-editor')).toBeVisible();
});

test('the place picker draws a line between rows, none under the last', async ({ page }) => {
	await openNewEntry(page);
	await page.getByRole('button', { name: 'Place', exact: true }).click();
	const picker = page.getByRole('dialog', { name: 'Where was this?' });
	const rows = picker.locator('.row');
	await expect(rows).toHaveText(['Use my location']);
	await expect(rows).toHaveCSS('border-bottom-width', '0px');
	await picker.getByRole('textbox', { name: 'Search places' }).fill('Toronto');
	await expect(rows.nth(1)).toBeVisible();
	await expect(rows.first()).toHaveCSS('border-bottom-width', '1px');
	await expect(rows.last()).toHaveCSS('border-bottom-width', '0px');
});

test('the photo button sits in the top bar, and leaves the caret in the writing', async ({
	page
}) => {
	const editor = await openNewEntry(page);
	await editor.pressSequentially('Before');
	const chooserPromise = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'Add a photo' }).click();
	const chooser = await chooserPromise;
	expect(await chooser.element().getAttribute('capture')).toBeNull();
	await expect(editor).toBeFocused();
	await chooser.setFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
	await expect(editor.locator('img')).toHaveCount(1);
});

for (const viewport of [
	{ width: 1280, height: 720 },
	{ width: 390, height: 700 }
]) {
	test(`the entry follows the caret while typing at ${viewport.width}px`, async ({ page }) => {
		await page.setViewportSize(viewport);
		const editor = await openNewEntry(page);
		await editor.click();
		const spareRoom = () =>
			page.evaluate(() => {
				const { focusNode } = getSelection()!;
				const line = (focusNode instanceof Element ? focusNode : focusNode!.parentElement!).closest(
					'.line'
				)!;
				const scroller = document.querySelector('.entry-scroll')!;
				const save = document.querySelector('.entry-editor .action-button')!;
				// Save floats over the end of the writing; the line being written stays above it.
				return (
					Math.min(scroller.getBoundingClientRect().bottom, save.getBoundingClientRect().top) -
					line.getBoundingClientRect().bottom
				);
			});
		for (let line = 0; line < 30; line += 1) {
			await page.keyboard.type(`line ${line}`);
			await page.keyboard.press('Enter');
			await expect.poll(spareRoom, { timeout: 2000 }).toBeGreaterThanOrEqual(0);
		}
		for (let part = 0; part < 8; part += 1) {
			await page.keyboard.type('several words that wrap on to the next row of this line ');
			await expect.poll(spareRoom, { timeout: 2000 }).toBeGreaterThanOrEqual(0);
		}
		// Only the entry scrolls, not the timeline behind it.
		expect(await page.evaluate(() => window.scrollY)).toBe(0);
	});
}

test.describe('on a phone', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

	/**
	 * Chromium has no keyboard to open here, so the part of the page it leaves is made up: after a
	 * reload, what this returns shows that many pixels of a page slid up by that many.
	 */
	async function pretendKeyboard(page: Page) {
		await page.addInitScript(() => {
			const viewport = Object.assign(new EventTarget(), {
				scale: 1,
				width: 390,
				height: 844,
				offsetTop: 0,
				offsetLeft: 0
			});
			Object.defineProperty(window, 'visualViewport', { value: viewport });
		});
		return (height: number, offsetTop: number) =>
			page.evaluate(
				(part) => {
					Object.assign(window.visualViewport!, part);
					window.visualViewport!.dispatchEvent(new Event('resize'));
				},
				{ height, offsetTop }
			);
	}

	test('the top bar and Save stay above the keyboard while writing', async ({ page }) => {
		const showPart = await pretendKeyboard(page);
		await page.reload();
		await waitForJourney(page);
		const editor = await openNewEntry(page);
		const screen = page.locator('.entry-editor');
		await expect(screen).not.toHaveClass(/waiting|moving/);
		for (let line = 1; line <= 30; line += 1) {
			await editor.pressSequentially(`Line ${line}`);
			if (line < 30) await editor.press('Enter');
		}

		await showPart(360, 180);
		const box = async (name: string) =>
			(await page.getByRole('button', { name }).boundingBox()) ?? { x: 0, y: 0, height: 0 };
		for (const name of ['Close new entry', 'Add a photo']) {
			const button = await box(name);
			expect(button.y).toBeGreaterThanOrEqual(180);
			expect(button.y + button.height).toBeLessThan(180 + 100);
		}
		// The writing scrolls in what is left, under the bar.
		const writing = page.locator('.entry-scroll');
		expect((await writing.boundingBox())!.y).toBeGreaterThan((await box('Add a photo')).y);
		await writing.evaluate((element) => (element.scrollTop = element.scrollHeight));
		const end = (await editor.getByText('Line 30').last().boundingBox())!;
		// Save is in the corner, right above the keyboard, and the last line is above Save.
		const save = (await page.getByRole('button', { name: 'Save journal entry' }).boundingBox())!;
		expect(save.y + save.height).toBeCloseTo(180 + 360 - 12, 0);
		expect(save.x + save.width).toBeCloseTo(390 - 24, 0);
		expect(end.y + end.height).toBeLessThanOrEqual(save.y);

		// The keyboard goes, and the screen is whole again.
		await showPart(844, 180);
		expect(await screen.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
		await expect(page.getByRole('toolbar', { name: 'Writing tools' })).toHaveCount(0);
	});

	test('a new photo stays whole above the keyboard while its caption is written', async ({
		page
	}) => {
		const showPart = await pretendKeyboard(page);
		await page.reload();
		await waitForJourney(page);
		const chooserPromise = page.waitForEvent('filechooser');
		await page.getByRole('button', { name: 'Add', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Photo' }).click();
		await (await chooserPromise).setFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
		const dialog = page.getByRole('dialog', { name: 'New photo' });
		await expect(dialog.getByRole('img')).toBeVisible();
		const before = await dialog.boundingBox();

		await showPart(500, 180);
		const box = (await dialog.boundingBox())!;
		expect(box.y).toBeGreaterThanOrEqual(180);
		expect(box.y + box.height).toBeLessThanOrEqual(180 + 500);
		await expect(dialog.getByRole('img')).toBeInViewport({ ratio: 1 });
		await expect(dialog.getByRole('button', { name: 'Save' })).toBeInViewport({ ratio: 1 });

		// The keyboard goes, and the dialog is back in the middle.
		await showPart(844, 0);
		expect(await dialog.boundingBox()).toEqual(before);
	});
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
	await waitForJourney(page);
	await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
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
	await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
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

test('saved entries open as editable full-screen entries', async ({ page }) => {
	await page.evaluate(() => localStorage.setItem('ez-journey-theme', 'light'));
	await page.reload();
	await waitForJourney(page);
	await writeEntry(page, 'A moment worth keeping');

	const entryCard = page.getByRole('button', { name: /open journal entry/i });
	await expect(entryCard).toContainText('A moment worth keeping');
	const restingCardStyle = await entryCard.evaluate((element) => ({
		background: getComputedStyle(element).backgroundColor,
		border: getComputedStyle(element).borderTopColor
	}));
	expect(restingCardStyle.border).not.toBe(restingCardStyle.background);
	await expect(entryCard.locator('time')).toHaveCount(1);
	await expect(page.locator('.day-heading')).toHaveCount(1);
	await entryCard.click();

	const fullScreenEditor = page.locator('.entry-editor.fullscreen');
	await expect(fullScreenEditor).toBeVisible();
	const viewportWidth = page.viewportSize()?.width ?? 0;
	const editorWidth = Math.min(680, viewportWidth - 48);
	const entrySurfaceLocator = page.locator('.entry-content');
	await expect
		.poll(async () => (await entrySurfaceLocator.boundingBox())?.x ?? 0)
		.toBeCloseTo((viewportWidth - editorWidth) / 2, 0);
	const entryText = fullScreenEditor.getByRole('textbox', { name: 'Markdown editor' });
	await entryText.pressSequentially(' and more');
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(entryCard).toContainText('A moment worth keeping and more');
});

for (const width of [1280, 390]) {
	test(`the entry owns scrolling and saves an edit from a scrolled timeline at ${width}px`, async ({
		page
	}) => {
		await page.setViewportSize({ width, height: 700 });
		await page.emulateMedia({ reducedMotion: width === 390 ? 'reduce' : 'no-preference' });
		await page.goto('/?demo=journey');
		await expect(page.getByRole('button', { name: /open journal entry/i })).toHaveCount(30);
		const id = '00000000-0000-4000-8000-000000000005';
		const original = Array.from({ length: 80 }, (_, i) => `Synthetic line ${i + 1}`).join('\n');
		await page.evaluate(
			async ({ id, original }) => {
				const db = await new Promise<IDBDatabase>((resolve, reject) => {
					const request = indexedDB.open('journey', 3);
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
				const tx = db.transaction('entries', 'readwrite');
				const store = tx.objectStore('entries');
				const request = store.get(id);
				request.onsuccess = () => store.put({ ...request.result, text: original });
				await new Promise<void>((resolve, reject) => {
					tx.oncomplete = () => resolve();
					tx.onerror = () => reject(tx.error);
				});
				db.close();
			},
			{ id, original }
		);
		await page.reload();
		const card = page.locator(`[data-entry-id="${id}"]`).first();
		await expect(card).toContainText('Synthetic line 80');
		await card.scrollIntoViewIfNeeded();
		await card.click();
		const screen = page.getByRole('dialog', { name: 'Edit journal entry' });
		const close = screen.getByRole('button', { name: 'Close journal entry' });
		const save = screen.getByRole('button', { name: 'Save journal entry' });
		const editor = screen.getByRole('textbox', { name: 'Markdown editor' });
		const scroll = screen.locator('.entry-scroll');
		await expect(close).toBeInViewport();
		await expect(save).toBeInViewport();
		await expect(page.locator('.journey-background')).toHaveAttribute('inert', '');
		const backgroundY = await page.evaluate(() => window.scrollY);
		expect(backgroundY).toBeGreaterThan(0);
		await scroll.evaluate((el) => (el.scrollTop = 0));
		const closeY = (await close.boundingBox())!.y;
		const saveY = (await save.boundingBox())!.y;
		await scroll.hover();
		await page.mouse.wheel(0, 450);
		await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
		expect(await page.evaluate(() => window.scrollY)).toBe(backgroundY);
		expect((await close.boundingBox())!.y).toBeCloseTo(closeY, 0);
		expect((await save.boundingBox())!.y).toBeCloseTo(saveY, 0);

		await editor.press('Control+End');
		await editor.pressSequentially(' edited');
		await save.click();
		await expect(screen).toHaveCount(0);
		await expect(page.locator('.journey-background')).not.toHaveAttribute('inert', '');
		expect(await page.evaluate(() => window.scrollY)).toBe(backgroundY);
		await page.reload();
		await expect(card).toContainText('Synthetic line 80 edited');
	});
}

test('the calendar only scrolls the timeline, and an empty day offers to write for it', async ({
	page
}) => {
	const yesterday = await localDateAtOffset(page, -1);
	await writeEntry(page, 'Written today');
	await page.getByRole('button', { name: 'Open calendar' }).click();
	await page.locator(`.picker [data-date="${yesterday}"]`).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	const emptyDay = page.locator(`.day-group[data-date="${yesterday}"]`);
	await expect(emptyDay).toContainText('Nothing written this day');
	await emptyDay.getByRole('button', { name: 'Add entry' }).click();
	await expect(page.getByRole('button', { name: /^For Yesterday/ })).toBeVisible();
	await page.getByRole('button', { name: 'Close new entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	// Picking today takes the empty day away again.
	await page.getByRole('button', { name: 'Open calendar' }).click();
	const today = await localDateAtOffset(page, 0);
	if (!(await page.locator(`.picker [data-date="${today}"]`).count())) {
		await page.getByRole('button', { name: 'Next' }).click();
	}
	await page.locator(`.picker [data-date="${today}"]`).click();
	await expect(emptyDay).toHaveCount(0);
});

// Intent: "today" in the top bar follows how far the timeline is from its top, however it got there.
for (const { width, height } of [
	{ width: 1280, height: 800 },
	{ width: 390, height: 844 }
]) {
	test(`today shows past half a screen and goes back to the top, at ${width}px`, async ({
		page
	}) => {
		await page.setViewportSize({ width, height });
		await page.goto('/?demo=journey');
		await expect(page.getByRole('button', { name: /open journal entry/i })).toHaveCount(30);
		const today = page.getByRole('button', { name: 'today', exact: true });
		const scrollTo = (top: number) => page.evaluate((top) => window.scrollTo(0, top), top);
		const top = () => page.evaluate(() => window.scrollY);
		await expect(today).toHaveCount(0);

		// By hand, down and back up.
		await scrollTo(height / 2 + 20);
		await expect(today).toBeVisible();
		const drawerButton = (await page.getByRole('button', { name: 'Open pages' }).boundingBox())!;
		const todayBox = (await today.boundingBox())!;
		expect(todayBox.x).toBeGreaterThanOrEqual(drawerButton.x + drawerButton.width);
		expect(todayBox.x + todayBox.width).toBeLessThan(width / 2);
		expect(todayBox.y).toBeCloseTo(drawerButton.y, 0);
		await scrollTo(height / 2 - 20);
		await expect(today).toHaveCount(0);

		await scrollTo(2000);
		await today.click();
		await expect.poll(top).toBe(0);
		await expect(today).toHaveCount(0);

		// By the calendar, far enough back that the newest days are no longer loaded.
		const date = await localDateAtOffset(page, -100);
		await page.getByRole('button', { name: 'Open calendar' }).click();
		const day = page.locator(`.picker [data-date="${date}"]`);
		while (!(await day.count())) await page.getByRole('button', { name: 'Previous' }).click();
		await day.click();
		await expect(page.locator(`.timeline [data-date="${date}"]`)).toBeInViewport();
		await today.click();
		await expect.poll(top).toBe(0);
		await expect(today).toHaveCount(0);
		await expect(page.locator('.timeline [data-date]').first()).toHaveAttribute(
			'data-date',
			await localDateAtOffset(page, 0)
		);
	});
}

test('on a phone the first date starts where dates stick, right under the top bar', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/?demo=journey');
	await expect(page.getByRole('button', { name: /open journal entry/i })).toHaveCount(30);
	const bar = (await page.locator('.navbar-shell').boundingBox())!.height;
	const heading = page.locator('.timeline h2').first();
	expect(Math.abs((await heading.boundingBox())!.y - bar)).toBeLessThanOrEqual(1.5);
	await page.evaluate(() => window.scrollTo(0, 40));
	await expect
		.poll(async () => Math.abs((await heading.boundingBox())!.y - bar))
		.toBeLessThanOrEqual(1.5);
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
	const monthGrid = page.locator('.picker .months');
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
	await page.locator(`.picker [data-date="${selectedDate}"]`).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(page.locator(`.day-group[data-date="${selectedDate}"]`)).toBeInViewport();
	await expect(entryCards).toHaveCount(60);

	await page.evaluate(() => window.scrollTo(0, 0));
	await expect(entryCards).toHaveCount(90);
});

/** One photo entry a day, newest first; the photos themselves aren't on the device. */
async function photoDays(page: Page, count: number) {
	const days = await Promise.all(
		Array.from({ length: count }, (_, index) => localDateAtOffset(page, -index))
	);
	await putEntries(
		page,
		days.map((day, index) => ({
			id: `photo-day-${index}`,
			text: `![Photo ${index}](photo:${String(index).padStart(20, 'a')})`,
			createdAt: new Date(`${day}T12:00:00`).toISOString()
		}))
	);
	await page.reload();
	await waitForJourney(page);
	// Their boxes settle once each photo is known to be missing.
	await expect(page.locator('.timeline .photo.missing')).toHaveCount(Math.min(count, 30));
	return days;
}

async function openPage(page: Page, name: 'Timeline' | 'Photos') {
	await page.getByRole('button', { name: 'Open pages' }).click();
	await page
		.getByRole('complementary', { name: 'Pages' })
		.getByRole('button', { name, exact: true })
		.click();
}

for (const width of [1440, 390]) {
	test(`the top bar stays while a page scrolls, with the date stuck under it, at ${width}px`, async ({
		page
	}) => {
		await page.setViewportSize({ width, height: 800 });
		await photoDays(page, 20);
		const bar = page.locator('.navbar-shell');
		for (const name of ['Timeline', 'Photos'] as const) {
			await openPage(page, name);
			const day = page.locator(
				name === 'Photos' ? '.gallery [data-date]' : '.timeline [data-date]'
			);
			await expect(day).toHaveCount(20);
			const group = day.nth(9);
			const heading = group.locator('h2');
			const barBox = (await bar.boundingBox())!;
			expect(barBox.y).toBe(0);
			// Into the middle of a day, where its date would have scrolled away.
			await group.evaluate((element, barHeight) => {
				window.scrollTo(0, element.getBoundingClientRect().top + window.scrollY - barHeight + 45);
			}, barBox.height);
			await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
			expect((await bar.boundingBox())!.y).toBe(0);
			await expect
				.poll(async () => Math.abs((await heading.boundingBox())!.y - barBox.height))
				.toBeLessThanOrEqual(1.5);
			// Solid, so nothing scrolls past behind the buttons.
			await expect(bar).toHaveCSS('background-color', /^rgb\(/);
			await expect
				.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
				.toBeLessThanOrEqual(0);
			await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeInViewport();
			// Still usable from here.
			await page.getByRole('button', { name: 'Search Journey entries' }).click();
			await expect(page.getByRole('textbox', { name: 'Search Journey entries' })).toBeFocused();
			await page.keyboard.press('Escape');
			await page.getByRole('button', { name: 'Open app menu' }).click();
			await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeInViewport();
			await page.keyboard.press('Escape');
		}
	});
}

test('backing out of a changed journal entry asks before discarding edits', async ({ page }) => {
	await writeEntry(page, 'A saved moment');

	const entryCard = page.getByRole('button', { name: /open journal entry/i });
	await expect(entryCard).toContainText('A saved moment');
	await entryCard.click();

	const entryEditor = page
		.locator('.entry-editor')
		.getByRole('textbox', { name: 'Markdown editor' });
	await entryEditor.pressSequentially(' with an unsaved addition');
	await page.getByRole('button', { name: 'Close journal entry' }).click();

	const confirmation = page.getByRole('dialog', { name: 'Discard changes?' });
	await expect(confirmation.locator('p')).toHaveText('Your changes haven’t been saved.');
	await confirmation.getByRole('button', { name: 'Cancel' }).click();
	await expect(confirmation).toHaveCount(0);
	await expect(entryEditor).toContainText('with an unsaved addition');

	await page.getByRole('button', { name: 'Close journal entry' }).click();
	await page
		.getByRole('dialog', { name: 'Discard changes?' })
		.getByRole('button', { name: 'Discard', exact: true })
		.click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(entryCard).toContainText('A saved moment');
	await expect(entryCard).not.toContainText('unsaved addition');

	await entryCard.click();
	await page.getByRole('button', { name: 'Close journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(page.getByRole('dialog', { name: 'Discard changes?' })).toHaveCount(0);
});

test('closing a new entry with text asks before discarding it', async ({ page }) => {
	const editor = await openNewEntry(page);
	await editor.pressSequentially('Half a thought');
	await page.getByRole('button', { name: 'Close new entry' }).click();
	const confirmation = page.getByRole('dialog', { name: 'Discard this entry?' });
	await expect(confirmation.locator('p')).toHaveText('This entry hasn’t been saved.');
	await expect(confirmation.getByRole('button')).toHaveText(['Cancel', 'Discard']);
	await confirmation.getByRole('button', { name: 'Discard' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(page.getByRole('button', { name: /open journal entry/i })).toHaveCount(0);
});

test('development demo data loads more timeline pages on scroll', async ({ page }) => {
	await page.goto('/?demo=journey');
	const entryCards = page.getByRole('button', { name: /open journal entry/i });
	await expect(entryCards).toHaveCount(30);
	await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
	await expect(entryCards).toHaveCount(60);
	await expect(entryCards.first()).toContainText('I took the longer route home');
});

for (const width of [1440, 390]) {
	test(`the drawer slides open and shut, closing on its button, the scrim or Escape, at ${width}px`, async ({
		page
	}) => {
		await page.setViewportSize({ width, height: 844 });
		const drawer = page.getByRole('complementary', { name: 'Pages', includeHidden: true });
		const scrim = page.locator('.sidebar-scrim');
		// Closed, it is still there, off to the left, so opening it can slide.
		await expect(drawer).toHaveCount(1);
		await expect(drawer).toHaveAttribute('aria-hidden', 'true');
		expect(
			await drawer.evaluate((element) => getComputedStyle(element).transitionProperty)
		).toContain('transform');
		const closedX = await drawer.evaluate((element) => element.getBoundingClientRect().right);
		expect(closedX).toBeLessThanOrEqual(1);

		for (const close of [
			() => drawer.getByRole('button', { name: 'Close pages' }).click(),
			() => scrim.click({ position: { x: width - 20, y: 400 } }),
			() => page.keyboard.press('Escape')
		]) {
			await page.getByRole('button', { name: 'Open pages' }).click();
			await expect(drawer).toHaveAttribute('aria-hidden', 'false');
			await expect
				.poll(() => drawer.evaluate((element) => element.getBoundingClientRect().left))
				.toBe(0);
			await expect(scrim).toHaveCSS('opacity', '1');
			await close();
			await expect(drawer).toHaveAttribute('aria-hidden', 'true');
			await expect(scrim).toHaveCSS('opacity', '0');
		}
	});
}

test('the drawer switches between Timeline and Photos, and each keeps its place', async ({
	page
}) => {
	const days = await photoDays(page, 20);
	const timeline = page.locator('.timeline');
	const photos = page.getByRole('region', { name: 'Photos', exact: true });
	const drawer = page.getByRole('complementary', { name: 'Pages', includeHidden: true });
	await expect(photos).toHaveCount(0);
	await page.evaluate(() => window.scrollTo(0, 700));

	await page.getByRole('button', { name: 'Open pages' }).click();
	await expect(drawer.getByRole('button', { name: 'Timeline' })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await drawer.getByRole('button', { name: 'Photos' }).click();
	await expect(drawer).toHaveAttribute('aria-hidden', 'true');
	await expect(photos.getByRole('heading', { name: 'Photos', exact: true })).toBeInViewport();
	await expect(photos.locator('.gallery-photo')).toHaveCount(20);
	await expect(timeline).toBeHidden();
	expect(await page.evaluate(() => window.scrollY)).toBe(0);
	await page.evaluate(() => window.scrollTo(0, 500));

	// Back is the way out on a phone, and Forward the way in again.
	await page.goBack();
	await expect(photos).toHaveCount(0);
	await expect(timeline).toBeVisible();
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700);
	await page.goForward();
	await expect(photos).toBeVisible();
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(500);

	// A photo opens its entry over the page it is on.
	await photos.locator(`[data-date="${days[0]}"]`).getByRole('button').click();
	await expect(page.locator('.entry-editor')).toBeVisible();
	await page.getByRole('button', { name: 'Close journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(photos).toBeVisible();

	await openPage(page, 'Timeline');
	await expect(timeline).toBeVisible();
	await expect(photos).toHaveCount(0);
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700);
});

test('a calendar jump lands on the day, though photos on the way push it down', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 800 });
	await page.clock.setFixedTime(new Date('2026-10-31T15:00:00'));
	// The day is past the first page of entries, so its photos load while the timeline scrolls.
	await photoDays(page, 58);
	await page.getByRole('button', { name: 'Open calendar' }).click();
	await page.getByRole('button', { name: 'Previous' }).click();
	await page.locator('.picker [data-date="2026-09-20"]').click();
	const day = page.locator('.timeline [data-date="2026-09-20"]');
	const bar = (await page.locator('.navbar-shell').boundingBox())!.height;
	await expect
		.poll(async () => Math.abs(((await day.boundingBox())?.y ?? -9999) - bar))
		.toBeLessThanOrEqual(1.5);
	await expect(page.locator('.timeline .photo.missing')).toHaveCount(58);
	await expect
		.poll(async () => Math.abs((await day.boundingBox())!.y - bar))
		.toBeLessThanOrEqual(1.5);
});

test('the calendar on Photos moves the photos to that day, or the nearest one before it', async ({
	page
}) => {
	const days = await photoDays(page, 20);
	await openPage(page, 'Photos');
	// The month before may be the one with the day in it.
	const pick = async (date: string) => {
		await page.getByRole('button', { name: 'Open calendar' }).click();
		const day = page.locator(`.picker [data-date="${date}"]`);
		if (!(await day.count())) await page.getByRole('button', { name: 'Previous' }).click();
		await day.click();
	};
	await pick(days[8]);
	const bar = await page
		.locator('.navbar-shell')
		.evaluate((element) => element.getBoundingClientRect().bottom);
	await expect
		.poll(() =>
			page
				.locator(`.gallery [data-date="${days[8]}"]`)
				.evaluate((element) => element.getBoundingClientRect().top)
		)
		.toBeCloseTo(bar, 0);
	await expect(page.locator('.gallery')).toBeVisible();
	await expect(page.getByRole('button', { name: 'today', exact: true })).toHaveCount(0);
});

test('a calendar day has a dot per 200 words written for it, three at most', async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-10-20T15:00:00'));
	const words = (count: number) => Array.from({ length: count }, () => 'word').join(' ');
	const at = (day: number, hour = 12) => new Date(2026, 9, day, hour).toISOString();
	await putEntries(page, [
		{ id: 'short', text: 'Three words only', createdAt: at(5) },
		{ id: 'photo', text: `![](photo:${'a'.repeat(20)})`, createdAt: at(6) },
		{ id: 'two-a', text: words(150), createdAt: at(7, 9) },
		{ id: 'two-b', text: words(100), createdAt: at(7, 20) },
		{ id: 'three', text: words(1200), createdAt: at(8) }
	]);
	await page.reload();
	await waitForJourney(page);
	await page.getByRole('button', { name: 'Open calendar' }).click();
	const dots = (day: string) => page.locator(`.picker [data-date="2026-10-${day}"] .dots i`);
	await expect(dots('08')).toHaveCount(3);
	await expect(dots('07')).toHaveCount(2);
	await expect(dots('06')).toHaveCount(0);
	await expect(dots('05')).toHaveCount(1);
	await expect(dots('04')).toHaveCount(0);
});

test('entries are in the font chosen in Settings, sans at first, and keep it', async ({ page }) => {
	await writeEntry(page, 'Went for a long walk by the lake');
	const family = () =>
		page.locator('.entry-card .rendered').evaluate((text) => getComputedStyle(text).fontFamily);
	expect(await family()).not.toContain('Mono');

	await openSettings(page);
	const fonts = page.getByRole('radiogroup', { name: 'Font' });
	await expect(fonts.getByRole('radio', { name: 'Sans' })).toBeChecked();
	await fonts.getByRole('radio', { name: 'Mono' }).click();
	expect(await family()).toContain('Roboto Mono');

	await page.reload();
	await waitForJourney(page);
	await expect(page.locator('.entry-card')).toBeVisible();
	expect(await family()).toContain('Roboto Mono');
});

test('the app menu opens Settings, where the timeline sources live', async ({ page }) => {
	await page.goto('/');
	await waitForJourney(page);
	await page.getByRole('button', { name: 'Open app menu' }).click();
	await expect(page.getByRole('menuitem', { name: 'On your timeline' })).toHaveCount(0);
	await page.getByRole('menuitem', { name: 'Settings' }).click();
	const settings = page.getByRole('dialog', { name: 'Settings' });
	await expect(settings).toBeVisible();
	// Signed out there is nothing from connect or repeat to pick.
	await expect(settings.getByRole('switch')).toHaveCount(1);
	await expect(settings.getByRole('switch', { name: 'Automatically set location' })).toBeVisible();
	await expect(settings).not.toContainText(/connect|repeat|sign in/i);
	await expect(settings.getByRole('heading', { level: 3 })).toHaveCount(0);
});

test('signed in, a new person shows by name, and Settings has what connect and repeat bring', async ({
	page
}) => {
	const user = {
		sessionId: 'session-a',
		userId: 'user-a',
		email: 'journey@example.com',
		username: 'journey-user',
		createdAt: 1,
		lastUsedAt: 1,
		active: true
	};
	const now = new Date();
	const lastYear = new Date(now);
	lastYear.setFullYear(now.getFullYear() - 1);
	const contact = {
		id: 'c1',
		kind: 'contact',
		data: { firstName: 'Sam', lastName: 'Rivera', howWeMet: 'Climbing gym' },
		created_at: now.toISOString(),
		deleted_at: null
	};
	const answers: [string, unknown][] = [
		['/auth/session', { activeSession: user, sessions: [user] }],
		['/journey/entries', { entries: [], nextCursor: null }],
		['/repeat/habits', [{ id: 'gym', title: 'Gym', archived_at: null, deleted_at: null }]],
		['/repeat/completions', []],
		['/connect/records', { records: [contact], nextCursor: null }]
	];
	await page.route('**/v1/**', async (route) => {
		const { pathname } = new URL(route.request().url());
		if (route.request().method() === 'POST') {
			await route.fulfill({ json: route.request().postDataJSON() ?? {} });
			return;
		}
		await route.fulfill({ json: answers.find(([end]) => pathname.endsWith(end))?.[1] ?? {} });
	});
	await putEntries(
		page,
		[{ id: 'memory', text: 'First snow', createdAt: lastYear.toISOString() }],
		'user-a'
	);
	await page.setViewportSize({ width: 1400, height: 800 });
	await page.reload();
	await waitForJourney(page);

	const row = page.locator('.log-row[data-log-kind="person"]');
	await expect(row.locator('strong')).toHaveText('Sam Rivera');
	await expect(row.locator('.log-detail')).toHaveText('· Climbing gym');
	// Read out, it still says why the name is there.
	await expect(row).toContainText('New person: Sam Rivera');

	const today = page.getByRole('region', { name: 'Today at a glance' });
	await expect(today.getByText('On this day')).toHaveCount(1);
	await expect(today.locator('.memory-when')).toHaveText('1 year ago');

	await openSettings(page);
	const settings = page.getByRole('dialog', { name: 'Settings' });
	await expect(settings.getByRole('switch', { name: 'Meetups' })).toBeChecked();
	await expect(settings.getByRole('switch', { name: 'Gym' })).toBeChecked();
	await expect(settings).not.toContainText('Sign in');
});

for (const scheme of ['light', 'dark'] as const) {
	test(`the day picker is the shared menu, opaque with the theme's ink, in ${scheme} mode`, async ({
		page
	}) => {
		await page.goto('/');
		await page.evaluate((value) => localStorage.setItem('ez-journey-theme', value), scheme);
		await page.reload();
		await waitForJourney(page);
		await openNewEntry(page);
		await page.getByRole('button', { name: /^For Today/ }).click();
		const picker = page.getByRole('dialog', { name: 'Pick the day' });
		await expect(picker).toHaveClass(/floating-menu/);
		await expect(picker).toHaveCSS(
			'background-color',
			scheme === 'dark' ? 'rgb(26, 28, 30)' : 'rgb(255, 255, 255)'
		);
		await expect(picker.getByRole('button', { name: 'Previous' })).toHaveCSS(
			'color',
			scheme === 'dark' ? 'rgb(241, 241, 236)' : 'rgb(17, 17, 17)'
		);
		// It lines up with the chip's left edge and closes on Escape.
		const chipLeft = await page
			.getByRole('button', { name: /^For Today/ })
			.evaluate((element) => element.getBoundingClientRect().left);
		const pickerLeft = await picker.evaluate((element) => element.getBoundingClientRect().left);
		expect(Math.abs(pickerLeft - chipLeft)).toBeLessThan(1);
		await page.keyboard.press('Escape');
		await expect(picker).toHaveCount(0);
	});
}

for (const scheme of ['dark', 'light'] as const) {
	test(`the timeline, the Add menu and the writer have readable text in ${scheme} mode`, async ({
		page
	}) => {
		await page.emulateMedia({ colorScheme: scheme });
		// The first visit saved the browser's theme; forget it so this one follows the scheme.
		await page.evaluate(() => window.localStorage.removeItem('ez-journey-theme'));
		await page.reload();
		await waitForJourney(page);
		await expect(page.locator('body')).toHaveAttribute('data-theme', scheme);
		await expectReadableText(page, 'timeline');
		await page.getByRole('button', { name: 'Add', exact: true }).click();
		await expectReadableText(page, 'Add menu');
		await page.getByRole('menuitem', { name: 'Entry' }).click();
		await expect(page.locator('.entry-editor')).toBeVisible();
		// The writing fades in as the screen opens.
		await expect(page.locator('.entry-editor')).not.toHaveClass(/waiting|moving/);
		await expectReadableText(page, 'writer');
		await page.getByRole('button', { name: /^For Today/ }).click();
		await expect(page.getByRole('dialog', { name: 'Pick the day' })).toBeVisible();
		await expectReadableText(page, 'day picker');
	});

	test(`the drawer and the Photos page have readable text in ${scheme} mode`, async ({ page }) => {
		await page.evaluate((value) => localStorage.setItem('ez-journey-theme', value), scheme);
		await photoDays(page, 3);
		await page.getByRole('button', { name: 'Open pages' }).click();
		await expectReadableText(page, 'drawer');
		await page.keyboard.press('Escape');
		await openPage(page, 'Photos');
		await expectReadableText(page, 'Photos');
	});
}

/** A 900 x 1200 photo, taller than a card shows, so the card crops it and the open entry doesn't. */
async function tallPhoto(page: Page) {
	const base64 = await page.evaluate(async () => {
		const canvas = new OffscreenCanvas(900, 1200);
		const context = canvas.getContext('2d')!;
		const sky = context.createLinearGradient(0, 0, 0, 1200);
		sky.addColorStop(0, '#3b6ea5');
		sky.addColorStop(1, '#f2c288');
		context.fillStyle = sky;
		context.fillRect(0, 0, 900, 1200);
		const bytes = new Uint8Array(
			await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()
		);
		let text = '';
		for (const byte of bytes) text += String.fromCharCode(byte);
		return btoa(text);
	});
	return Buffer.from(base64, 'base64');
}

/** A small photo whose camera recorded `taken`, as `YYYY:MM:DD HH:MM:SS`. */
async function datedPhoto(page: Page, taken: string) {
	const base64 = await page.evaluate(() => {
		const canvas = document.createElement('canvas');
		canvas.width = 60;
		canvas.height = 40;
		canvas.getContext('2d')!.fillRect(0, 0, 60, 40);
		return canvas.toDataURL('image/jpeg').split(',')[1];
	});
	const jpeg = Buffer.from(base64, 'base64');
	// Big-endian TIFF: the first directory points at the Exif one, which holds DateTimeOriginal.
	const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8];
	tiff.push(0, 1, 0x87, 0x69, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0);
	tiff.push(0, 1, 0x90, 0x03, 0, 2, 0, 0, 0, 20, 0, 0, 0, 44, 0, 0, 0, 0);
	const exif = Buffer.concat([
		Buffer.from('Exif\0\0', 'latin1'),
		Buffer.from(tiff),
		Buffer.from(`${taken}\0`, 'latin1')
	]);
	const size = exif.length + 2;
	const marker = Buffer.from([0xff, 0xe1, size >> 8, size & 0xff]);
	return Buffer.concat([jpeg.subarray(0, 2), marker, exif, jpeg.subarray(2)]);
}

async function writePhotoEntry(page: Page, text: string) {
	const editor = await openNewEntry(page);
	await editor.click();
	const chooserPromise = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'Add a photo' }).click();
	const chooser = await chooserPromise;
	await chooser.setFiles({
		name: 'tall.png',
		mimeType: 'image/png',
		buffer: await tallPhoto(page)
	});
	await expect(page.locator('.entry-editor img')).toBeVisible();
	await editor.press('Control+End');
	await editor.pressSequentially(text);
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	const photo = page.getByRole('button', { name: /open journal entry/i }).locator('img');
	await expect(photo).toBeVisible();
	await expect
		.poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalHeight))
		.toBe(1200);
}

type MotionWindow = Window & {
	holdMotion: boolean;
	motion: { animation: Animation; properties: string[] }[];
};

/** Notes every scripted animation in the entry screen, and can stop each at its first frame. */
async function watchEntryMotion(page: Page) {
	await page.evaluate(() => {
		const view = window as unknown as MotionWindow;
		view.motion = [];
		view.holdMotion = true;
		const animate = Element.prototype.animate;
		Element.prototype.animate = function (keyframes, options) {
			const animation = animate.call(this, keyframes, options);
			if (this.closest('.entry-editor')) {
				const frames = (animation.effect as KeyframeEffect).getKeyframes();
				view.motion.push({
					animation,
					properties: frames.flatMap((frame) =>
						Object.keys(frame).filter(
							(key) => !['offset', 'computedOffset', 'easing', 'composite'].includes(key)
						)
					)
				});
				if (view.holdMotion) animation.pause();
			}
			return animation;
		};
	});
	return {
		started: () =>
			expect
				.poll(() => page.evaluate(() => (window as unknown as MotionWindow).motion.length))
				.toBeGreaterThan(0),
		properties: () =>
			page.evaluate(() =>
				[
					...new Set(
						(window as unknown as MotionWindow).motion.flatMap((entry) => entry.properties)
					)
				].sort()
			),
		at: (time: number) =>
			page.evaluate((time) => {
				for (const { animation } of (window as unknown as MotionWindow).motion) {
					animation.currentTime = time;
				}
			}, time),
		release: () =>
			page.evaluate(() => {
				const view = window as unknown as MotionWindow;
				for (const { animation } of view.motion) animation.play();
				view.motion = [];
			})
	};
}

function expectSameBox(
	actual: { x: number; y: number; width: number; height: number } | null,
	expected: { x: number; y: number; width: number; height: number } | null
) {
	for (const side of ['x', 'y', 'width', 'height'] as const) {
		expect(Math.abs(actual![side] - expected![side]), side).toBeLessThan(1);
	}
}

for (const width of [1280, 390]) {
	test(`an entry's photo travels between its card and the open entry at ${width}px`, async ({
		page
	}) => {
		await page.setViewportSize({ width, height: 844 });
		await writePhotoEntry(page, 'Up the stairs');
		const card = page.getByRole('button', { name: /open journal entry/i });
		// The card's own element, which stays findable while the page behind the entry is inert.
		const cardPhoto = page.locator('.entry-card img');
		const cardBox = await cardPhoto.boundingBox();
		const motion = await watchEntryMotion(page);
		const travelling = page.locator('.photo-travel > *');
		const picture = travelling.locator('img');
		const openPhoto = page.locator('.entry-scroll img');

		await card.click();
		await motion.started();
		// The keyboard belongs to the entry from the first frame.
		await page.keyboard.type(' before breakfast');
		// Moving and fading is all the browser can do without laying the page out on every frame.
		expect(await motion.properties()).toEqual(['opacity', 'transform']);
		await expect(travelling).toHaveCount(1);
		expectSameBox(await travelling.boundingBox(), cardBox);
		await motion.at(120);
		const midway = (await picture.boundingBox())!;
		expect(midway.width / midway.height).toBeCloseTo(900 / 1200, 2);
		await motion.at(359.9);
		const openBox = await openPhoto.boundingBox();
		expectSameBox(await travelling.boundingBox(), openBox);
		await motion.release();
		await expect(travelling).toHaveCount(0);
		await expect(openPhoto).toBeVisible();
		expectSameBox(await openPhoto.boundingBox(), openBox);
		await expect(page.locator('.entry-editor')).toContainText('Up the stairs before breakfast');

		await page.getByRole('button', { name: 'Save journal entry' }).click();
		await motion.started();
		expect(await motion.properties()).toEqual(['opacity', 'transform']);
		expectSameBox(await travelling.boundingBox(), openBox);
		await motion.at(359.9);
		expectSameBox(await travelling.boundingBox(), await cardPhoto.boundingBox());
		await motion.release();
		await expect(page.locator('.entry-editor')).toHaveCount(0);
		await expect(cardPhoto).toBeVisible();
		await expect(card).toContainText('Up the stairs before breakfast');
	});
}

test('closing an entry while it is still opening turns it round', async ({ page }) => {
	await writePhotoEntry(page, 'Up the stairs');
	const motion = await watchEntryMotion(page);
	const travelling = page.locator('.photo-travel > *');
	const card = page.getByRole('button', { name: /open journal entry/i });
	const cardPhoto = page.locator('.entry-card img');
	await card.click();
	await motion.started();
	await motion.at(120);
	const midway = await travelling.boundingBox();
	const before = await page.evaluate(() => (window as unknown as MotionWindow).motion.length);
	await page.evaluate(() => {
		// Hold the turn itself still too, to see that it starts from where the photo is.
		const reverse = Animation.prototype.reverse;
		Animation.prototype.reverse = function () {
			reverse.call(this);
			this.pause();
		};
	});
	await page.getByRole('button', { name: 'Close journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveAttribute('inert', '');
	expectSameBox(await travelling.boundingBox(), midway);
	// The same motion runs backwards; no second one starts.
	expect(await page.evaluate(() => (window as unknown as MotionWindow).motion.length)).toBe(before);
	await motion.release();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(cardPhoto).toBeVisible();
});

// Intent: a new entry starts with the time it is now, and the x takes it off for good. The time is
// apart from when the entry was written, and from its day and place.

/** Opens journey at 3:07:30 PM on October 20. */
async function startAtThree(page: Page) {
	await page.clock.setFixedTime(new Date('2026-10-20T15:07:30'));
	await page.reload();
	await waitForJourney(page);
}

async function setTime(page: Page, time: string) {
	await page.getByRole('button', { name: /^Time/ }).click();
	const picker = page.getByRole('dialog', { name: 'Set the time' });
	const field = picker.getByLabel('Time');
	await expect(field).toBeFocused();
	await field.fill(time);
	await field.press('Enter');
	await expect(picker).toHaveCount(0);
}

/** When the open entry says it was created, from its details. */
async function createdLabel(page: Page) {
	await page.getByRole('button', { name: 'Entry details' }).click();
	const details = page.getByRole('dialog', { name: 'Entry details' });
	const label = await details.locator('time').first().textContent();
	await page.keyboard.press('Escape');
	await expect(details).toHaveCount(0);
	return label;
}

test('a time can be set, changed and taken off, keeping when the entry was written', async ({
	page
}) => {
	const editor = await openNewEntry(page);
	const empty = page.getByRole('button', { name: 'Time', exact: true });
	const chip = page.getByRole('button', { name: /^Time: / });
	await expect(chip).toBeVisible();
	await page.getByRole('button', { name: 'Remove time' }).click();
	await expect(empty).toBeFocused();

	// Opening it and backing out sets nothing, and the keyboard goes back to the chip.
	await empty.click();
	await expect(page.getByRole('dialog', { name: 'Set the time' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: 'Set the time' })).toHaveCount(0);
	await expect(empty).toBeFocused();

	await setTime(page, '04:07');
	await expect(chip).toHaveAccessibleName(/^Time: 4:07\sAM\. Change it$/);
	await expect(chip).toBeFocused();
	await editor.click();
	await editor.pressSequentially('Up before the birds');
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	const card = page.getByRole('button', { name: /open journal entry/i });
	await expect(card.locator('time')).toHaveText(/^4:07\sAM$/);

	await card.click();
	const screen = page.locator('.entry-editor');
	const written = await createdLabel(page);
	await setTime(page, '16:45');
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(card.locator('time')).toHaveText(/^4:45\sPM$/);

	await card.click();
	expect(await createdLabel(page)).toBe(written);
	await page.getByRole('button', { name: 'Remove time' }).click();
	await expect(empty).toBeFocused();
	// Taking it off is a change like any other.
	await page.getByRole('button', { name: 'Close journal entry' }).click();
	const confirmation = page.getByRole('dialog', { name: 'Discard changes?' });
	await confirmation.getByRole('button', { name: 'Cancel' }).click();
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(screen).toHaveCount(0);
	await expect(card.locator('time')).toHaveCount(0);
	await card.click();
	await expect(empty).toBeVisible();
	expect(await createdLabel(page)).toBe(written);
});

test('a new entry starts with the time it is now, and taking it off sticks', async ({ page }) => {
	await startAtThree(page);
	const cards = page.getByRole('button', { name: /open journal entry/i });
	const chip = page.getByRole('button', { name: /^Time: 3:07\sPM/ });
	const empty = page.getByRole('button', { name: 'Time', exact: true });
	const editor = await openNewEntry(page);
	await expect(chip).toBeVisible();
	// The time is not a reason to ask about an entry with nothing in it.
	await page.getByRole('button', { name: 'Close new entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);

	// It is when the entry was opened, however long the writing takes.
	await openNewEntry(page);
	await page.clock.setFixedTime(new Date('2026-10-20T15:31:00'));
	await editor.click();
	await editor.pressSequentially('A walk');
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await expect(cards.locator('time')).toHaveText(/^3:07\sPM$/);
	await cards.click();
	await expect(chip).toBeVisible();
	await page.getByRole('button', { name: 'Close journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);

	await openNewEntry(page);
	await page.getByRole('button', { name: 'Remove time' }).click();
	await expect(empty).toBeVisible();
	await editor.click();
	await editor.pressSequentially('No time');
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	await page.reload();
	await waitForJourney(page);
	const untimed = cards.filter({ hasText: 'No time' });
	await expect(untimed).toHaveAccessibleName(/open journal entry/i);
	await expect(untimed.locator('time')).toHaveCount(0);
	await untimed.click();
	await expect(empty).toBeVisible();
});

test('an entry for an earlier day starts with no time, and one you set stays', async ({ page }) => {
	await startAtThree(page);
	const now = page.getByRole('button', { name: /^Time: 3:07\sPM/ });
	const empty = page.getByRole('button', { name: 'Time', exact: true });
	await openNewEntry(page);
	await expect(now).toBeVisible();
	await pickDay(page, -1);
	await expect(empty).toBeVisible();
	await pickDay(page, 0);
	await expect(now).toBeVisible();
	await setTime(page, '09:15');
	await pickDay(page, -1);
	await expect(page.getByRole('button', { name: /^Time: 9:15\sAM/ })).toBeVisible();
	await page.getByRole('button', { name: 'Remove time' }).click();
	await pickDay(page, 0);
	await expect(empty).toBeVisible();
});

test('a time, a day and a place are set apart, and the timeline sorts by the time', async ({
	page
}) => {
	const yesterday = await localDateAtOffset(page, -1);
	const editor = await openNewEntry(page);
	await setTime(page, '09:15');
	await pickDay(page, -1);
	await expect(page.getByRole('button', { name: /^Time: 9:15\sAM/ })).toBeVisible();
	await page.getByRole('button', { name: 'Place', exact: true }).click();
	await page.getByRole('textbox', { name: 'Search places' }).fill('Harbourfront');
	await page.getByRole('textbox', { name: 'Search places' }).press('Enter');
	await editor.click();
	await editor.pressSequentially('Breakfast');
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);

	// Written second, but about an earlier hour of the same day.
	const day = page.locator(`.day-group[data-date="${yesterday}"]`);
	await openNewEntry(page);
	await pickDay(page, -1);
	await setTime(page, '06:30');
	await editor.click();
	await editor.pressSequentially('Morning run');
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
	const cards = day.locator('.entry-card');
	await expect(cards).toHaveCount(2);
	await expect(cards.nth(0)).toContainText('Breakfast');
	await expect(cards.nth(0).locator('time')).toHaveText(/^9:15\sAM · Harbourfront$/);
	await expect(cards.nth(1)).toContainText('Morning run');
});

test('a quick photo has the time chip, and Enter in it doesn’t save the photo', async ({
	page
}) => {
	const chooserPromise = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Photo' }).click();
	const chooser = await chooserPromise;
	await chooser.setFiles({
		name: 'tall.png',
		mimeType: 'image/png',
		buffer: await tallPhoto(page)
	});
	const dialog = page.getByRole('dialog', { name: 'New photo' });
	await setTime(page, '18:20');
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toHaveCount(0);
	await expect(
		page.getByRole('button', { name: /open journal entry/i }).locator('time')
	).toHaveText(/^6:20\sPM$/);
});

test('a quick photo starts with the time its camera recorded, or now when it recorded none', async ({
	page
}) => {
	await startAtThree(page);
	const dialog = page.getByRole('dialog', { name: 'New photo' });
	async function pickPhoto(file: { name: string; mimeType: string; buffer: Buffer }) {
		const chooserPromise = page.waitForEvent('filechooser');
		await page.getByRole('button', { name: 'Add', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Photo' }).click();
		await (await chooserPromise).setFiles(file);
		await expect(dialog).toBeVisible();
	}
	await pickPhoto({ name: 'plain.png', mimeType: 'image/png', buffer: await tallPhoto(page) });
	await expect(dialog.getByRole('button', { name: /^Time: 3:07\sPM/ })).toBeVisible();
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toHaveCount(0);

	await pickPhoto({
		name: 'dated.jpg',
		mimeType: 'image/jpeg',
		buffer: await datedPhoto(page, '2026:10:18 08:42:11')
	});
	await expect(dialog.getByRole('button', { name: /^Time: 8:42\sAM/ })).toBeVisible();
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toHaveCount(0);
	const card = page.locator('.day-group[data-date="2026-10-18"] .entry-card');
	await expect(card.locator('time')).toHaveText(/^8:42\sAM$/);
});

for (const scheme of ['light', 'dark'] as const) {
	test(`the time picker is the shared menu, with readable text, in ${scheme} mode on a phone`, async ({
		page
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.evaluate((value) => localStorage.setItem('ez-journey-theme', value), scheme);
		await page.reload();
		await waitForJourney(page);
		await openNewEntry(page);
		await expect(page.locator('.entry-editor')).not.toHaveClass(/waiting|moving/);
		await page.getByRole('button', { name: /^Time: / }).click();
		const picker = page.getByRole('dialog', { name: 'Set the time' });
		await expect(picker).toHaveClass(/floating-menu/);
		await expect(picker).toBeInViewport({ ratio: 1 });
		await expectReadableText(page, 'time picker');
		// No title: the field sits evenly in the menu, and Done ends where the field does.
		await expect(picker).toHaveText('Done');
		const edges = await picker.evaluate((menu) => {
			const outer = menu.getBoundingClientRect();
			const field = menu.querySelector('input')!.getBoundingClientRect();
			const done = document.createRange();
			done.selectNodeContents(menu.querySelector('button')!);
			return {
				top: field.top - outer.top,
				left: field.left - outer.left,
				right: outer.right - field.right,
				doneRight: outer.right - done.getBoundingClientRect().right
			};
		});
		expect(edges.left).toBeCloseTo(edges.top, 0);
		expect(edges.right).toBeCloseTo(edges.top, 0);
		expect(edges.doneRight).toBeCloseTo(edges.right, 0);
		await picker.getByLabel('Time').fill('15:30');
		await picker.getByRole('button', { name: 'Done' }).click();
		await expect(page.getByRole('button', { name: 'Remove time' })).toBeInViewport({ ratio: 1 });
		await expectReadableText(page, 'set time');
	});
}

test.describe('entry details', () => {
	test.use({ locale: 'en-US', timezoneId: 'America/Toronto' });

	// Intent: when an entry was written and last changed is behind the info icon at every width,
	// and is about the writing, never the day the entry is for.

	const id = '00000000-0000-4000-8000-0000000000aa';

	async function storedEntry(page: Page) {
		return page.evaluate(async (id) => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open('journey', 3);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const request = db.transaction('entries').objectStore('entries').get(id);
			const entry = await new Promise<{ text: string; updatedAt: string }>((resolve, reject) => {
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			db.close();
			return entry;
		}, id);
	}

	/** Stores one entry and opens it. */
	async function openStoredEntry(
		page: Page,
		moments: { createdAt: string; updatedAt: string; writtenAt?: string }
	) {
		await page.evaluate(
			async (entry) => {
				const db = await new Promise<IDBDatabase>((resolve, reject) => {
					const request = indexedDB.open('journey', 3);
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
				const tx = db.transaction('entries', 'readwrite');
				tx.objectStore('entries').put(entry);
				await new Promise<void>((resolve, reject) => {
					tx.oncomplete = () => resolve();
					tx.onerror = () => reject(tx.error);
				});
				db.close();
			},
			{
				id,
				userId: 'anonymous',
				text: 'Dinner at the market',
				deletedAt: null,
				lastSyncedAt: null,
				lastRemoteChangeAt: null,
				...moments
			}
		);
		await page.reload();
		await waitForJourney(page);
		await page.locator(`[data-entry-id="${id}"]`).click();
		await expect(page.locator('.entry-editor')).not.toHaveClass(/waiting|moving/);
	}

	for (const width of [1440, 390]) {
		test(`the info icon opens created and last modified at ${width}px`, async ({ page }) => {
			await page.setViewportSize({ width, height: 844 });
			await openStoredEntry(page, {
				createdAt: '2026-10-14T16:35:00.000Z',
				updatedAt: '2026-10-16T01:20:00.000Z'
			});
			const screen = page.locator('.entry-editor');
			await expect(screen.locator('time')).toHaveCount(0);
			const icon = screen.getByRole('button', { name: 'Entry details' });
			await icon.click();
			const details = page.getByRole('dialog', { name: 'Entry details' });
			await expect(details.locator('dt')).toHaveText(['Created', 'Last modified']);
			await expect(details.locator('time')).toHaveText([
				'Oct 14, 2026, 12:35 PM',
				'Oct 15, 2026, 9:20 PM'
			]);
			const box = (await details.boundingBox())!;
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(width);

			// Escape and a tap elsewhere close the details, never the entry.
			await page.keyboard.press('Escape');
			await expect(details).toHaveCount(0);
			await expect(icon).toBeFocused();
			await icon.click();
			await expect(details).toBeVisible();
			await screen.getByRole('textbox', { name: 'Markdown editor' }).click();
			await expect(details).toHaveCount(0);
			await expect(screen).toBeVisible();
		});
	}

	test('an entry for an earlier day shows when it was written, and a dash when never modified', async ({
		page
	}) => {
		await openStoredEntry(page, {
			createdAt: '2026-10-10T22:30:00.000Z',
			writtenAt: '2026-10-14T01:14:00.000Z',
			updatedAt: '2026-10-14T01:14:00.000Z'
		});
		await page.getByRole('button', { name: 'Entry details' }).click();
		const details = page.getByRole('dialog', { name: 'Entry details' });
		await expect(details.locator('time')).toHaveText(['Oct 13, 2026, 9:14 PM']);
		await expect(details.locator('dd').last()).toContainText('Never');
	});

	test('saving without a change is not a modification, and a change is', async ({ page }) => {
		const updatedAt = '2026-10-14T16:35:00.000Z';
		await openStoredEntry(page, { createdAt: updatedAt, updatedAt });
		const save = page.getByRole('button', { name: 'Save journal entry' });
		await save.click();
		await expect(page.locator('.entry-editor')).toHaveCount(0);
		expect((await storedEntry(page)).updatedAt).toBe(updatedAt);

		await page.locator(`[data-entry-id="${id}"]`).click();
		await page
			.getByRole('textbox', { name: 'Markdown editor' })
			.pressSequentially(', then a walk home');
		await save.click();
		await expect(page.locator('.entry-editor')).toHaveCount(0);
		const saved = await storedEntry(page);
		expect(saved.text).toBe('Dinner at the market, then a walk home');
		expect(saved.updatedAt > updatedAt).toBe(true);
		await page.locator(`[data-entry-id="${id}"]`).click();
		await page.getByRole('button', { name: 'Entry details' }).click();
		await expect(page.getByRole('dialog', { name: 'Entry details' }).locator('time')).toHaveCount(
			2
		);
	});

	test('a new entry has no details until it is saved', async ({ page }) => {
		await openNewEntry(page);
		await expect(page.getByRole('button', { name: 'Save journal entry' })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Entry details' })).toHaveCount(0);
	});

	for (const scheme of ['light', 'dark'] as const) {
		test(`the details are readable in ${scheme} mode`, async ({ page }) => {
			await page.evaluate((value) => localStorage.setItem('ez-journey-theme', value), scheme);
			await openStoredEntry(page, {
				createdAt: '2026-10-14T16:35:00.000Z',
				updatedAt: '2026-10-16T01:20:00.000Z'
			});
			await expect(page.locator('body')).toHaveAttribute('data-theme', scheme);
			await page.getByRole('button', { name: 'Entry details' }).click();
			await expect(page.getByRole('dialog', { name: 'Entry details' })).toBeVisible();
			await expectReadableText(page, 'entry details');
		});
	}
});

// Intent: minimized entries are read, not edited, so Markdown's marks are hidden there; opened, an
// entry has blank's two views.
test.describe('rendered entries', () => {
	const LONG = [
		'# A long day',
		'',
		'## Morning',
		'',
		'*early*, and **cold**',
		'',
		'> bring gloves',
		...Array.from({ length: 30 }, (_, n) => `line ${n}`)
	].join('\n');

	async function openWith(page: Page, text: string) {
		await putEntries(page, [{ id: 'entry-1', text, createdAt: new Date().toISOString() }]);
		await page.reload();
		await waitForJourney(page);
		const card = page.locator('.entry-card');
		await expect(card).toBeVisible();
		return card;
	}

	test('a minimized entry hides its marks, and a long one fades out', async ({ page }) => {
		const card = await openWith(page, LONG);
		await expect(card.locator('h1')).toHaveText('A long day');
		await expect(card.locator('h2')).toHaveText('Morning');
		await expect(card.locator('em')).toHaveText('early');
		await expect(card.locator('blockquote')).toHaveText('bring gloves');
		await expect(card).not.toContainText(/[#*>]/);
		await expect(card.locator('.entry-body')).toHaveClass(/\bcut\b/);
		expect((await card.boundingBox())!.height).toBeLessThan(440);
	});

	test('a short one shows whole', async ({ page }) => {
		const card = await openWith(page, 'one\ntwo\nthree');
		await expect(card).toContainText('three');
		await expect(card.locator('.entry-body')).not.toHaveClass(/\bcut\b/);
	});

	test('a cut that falls in empty lines still ends on words', async ({ page }) => {
		const card = await openWith(page, `${'line\n'.repeat(10)}last${'\n'.repeat(8)}more\n\nend`);
		await expect(card.locator('.entry-body')).toHaveClass(/\bcut\b/);
		const bottoms = await card.evaluate((element) => {
			const last = [...element.querySelectorAll('.row')].find((row) => row.textContent === 'last')!;
			const body = element.querySelector('.entry-body')!;
			return [last, body].map((part) => part.getBoundingClientRect().bottom);
		});
		expect(bottoms[0]).toBeCloseTo(bottoms[1], 0);
	});

	test('an open entry switches views with its button and Ctrl+E', async ({ page }) => {
		const card = await openWith(page, '## Morning\n\nearly');
		await card.click();
		const screen = page.locator('.entry-editor');
		const editor = screen.getByRole('textbox', { name: 'Markdown editor' });
		await expect(editor).toBeVisible();
		await screen.getByRole('button', { name: 'Rendered view' }).click();
		await expect(screen.locator('.rendered h2')).toHaveText('Morning');
		await expect(editor).toHaveCount(0);
		await page.keyboard.press('Control+e');
		await expect(editor).toBeFocused();
		await expect(screen.locator('.rendered')).toHaveCount(0);

		// The next entry opens the way the last one was read; a new one opens for writing.
		await page.keyboard.press('Control+e');
		await page.getByRole('button', { name: 'Close journal entry' }).click();
		await expect(screen).toHaveCount(0);
		await card.click();
		await expect(screen.locator('.rendered h2')).toBeVisible();
		await page.getByRole('button', { name: 'Close journal entry' }).click();
		await expect(screen).toHaveCount(0);
		await expect(await openNewEntry(page)).toBeVisible();
	});
});

// Intent: Escape closes an entry as it was before it was opened, without asking; Ctrl+Enter or
// Cmd+Enter saves and closes it. A menu or window on top takes the key first.
test.describe('Escape and Ctrl+Enter in an entry', () => {
	/** Every row in one of the app's stores, as it is on the device. */
	function stored(page: Page, database = 'journey', store = 'entries') {
		return page.evaluate(
			async ({ database, store }) => {
				const db = await new Promise<IDBDatabase>((resolve, reject) => {
					const request = indexedDB.open(database);
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
				const request = db.transaction(store).objectStore(store).getAll();
				const rows = await new Promise<{ id: string; text: string }[]>((resolve, reject) => {
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
				db.close();
				return rows;
			},
			{ database, store }
		);
	}

	const card = (page: Page) => page.getByRole('button', { name: /open journal entry/i });
	const screen = (page: Page) => page.locator('.entry-editor');
	const writing = (page: Page) => screen(page).getByRole('textbox', { name: 'Markdown editor' });

	test('Escape leaves an entry as it was: text, photo, day, time and place', async ({ page }) => {
		await writeEntry(page, 'A saved moment');
		const before = await stored(page);
		expect(before).toHaveLength(1);

		await card(page).click();
		await writing(page).click();
		await page.keyboard.press('Control+End');
		await page.keyboard.type(' with more');
		const chooserPromise = page.waitForEvent('filechooser');
		await page.getByRole('button', { name: 'Add a photo' }).click();
		await (
			await chooserPromise
		).setFiles({ name: 'tall.png', mimeType: 'image/png', buffer: await tallPhoto(page) });
		await expect(screen(page).locator('img')).toBeVisible();
		await pickDay(page, -1);
		await setTime(page, '04:07');
		await page.getByRole('button', { name: 'Place', exact: true }).click();
		await page.getByRole('textbox', { name: 'Search places' }).fill('Harbourfront');
		await page.getByRole('textbox', { name: 'Search places' }).press('Enter');
		await expect(page.getByRole('button', { name: /^Place: Harbourfront/ })).toBeVisible();

		await page.keyboard.press('Escape');
		await expect(screen(page)).toHaveCount(0);
		await expect(page.getByRole('dialog')).toHaveCount(0);
		expect(await stored(page)).toEqual(before);
		// The photo only this sitting added is binned, as with Discard.
		await expect
			.poll(async () => (await stored(page, 'ez-journey-photos', 'removals')).length)
			.toBe(1);
		await page.reload();
		await waitForJourney(page);
		await expect(card(page)).toContainText('A saved moment');
		await expect(card(page)).not.toContainText('with more');
	});

	test('Escape closes a new entry without making one', async ({ page }) => {
		const editor = await openNewEntry(page);
		await editor.pressSequentially('Half a thought');
		await page.keyboard.press('Escape');
		await expect(screen(page)).toHaveCount(0);
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect(card(page)).toHaveCount(0);
		expect(await stored(page)).toEqual([]);
		// Nothing of it is left in the next one.
		await expect(await openNewEntry(page)).toHaveText('');
	});

	for (const key of ['Control+Enter', 'Meta+Enter']) {
		test(`${key} saves and closes, adding no line in text, a list or a table`, async ({ page }) => {
			const texts = ['Two\nlines', '- one\n- two', '| a | b |\n| - | - |\n| c | d |'];
			await putEntries(
				page,
				texts.map((text, index) => ({
					id: `entry-${index}`,
					text,
					createdAt: new Date(Date.now() - index * 60_000).toISOString()
				}))
			);
			await page.reload();
			await waitForJourney(page);
			for (const [index, text] of texts.entries()) {
				await page.locator(`[data-entry-id="entry-${index}"]`).click();
				await writing(page).click();
				await page.keyboard.press('Control+End');
				if (index < 2) await page.keyboard.type('!');
				await page.keyboard.press(key);
				await expect(screen(page)).toHaveCount(0);
				const saved = (await stored(page)).find((entry) => entry.id === `entry-${index}`);
				expect(saved?.text).toBe(index < 2 ? `${text}!` : text);
			}

			const editor = await openNewEntry(page);
			// Nothing to save yet, like the Save button.
			await page.keyboard.press(key);
			await expect(screen(page)).toBeVisible();
			await editor.pressSequentially('A new one');
			await page.keyboard.press(key);
			await expect(screen(page)).toHaveCount(0);
			expect((await stored(page)).map((entry) => entry.text)).toContain('A new one');
		});
	}

	test('what is open on top takes the keys first, also while Escape is held', async ({ page }) => {
		const editor = await openNewEntry(page);
		await editor.pressSequentially('Still here');
		for (const [button, dialog] of [
			[/^For Today/, 'Pick the day'],
			[/^Time: /, 'Set the time'],
			['Place', 'Where was this?'],
			['Close new entry', 'Discard this entry?']
		] as const) {
			await page.getByRole('button', { name: button, exact: true }).click();
			const top = page.getByRole('dialog', { name: dialog });
			await expect(top).toBeVisible();
			await page.keyboard.down('Escape');
			await expect(top).toHaveCount(0);
			await page.keyboard.down('Escape');
			await page.keyboard.up('Escape');
			await expect(screen(page)).toBeVisible();
			await expect(screen(page)).not.toHaveAttribute('inert');
			await expect(editor).toHaveText('Still here');
		}
		await page.keyboard.press('Escape');
		await expect(screen(page)).toHaveCount(0);
	});

	test('keys pressed while composing belong to the input method', async ({ page, browserName }) => {
		test.skip(browserName !== 'chromium', 'Only Chromium lets a test type as a device does');
		const editor = await openNewEntry(page);
		await editor.click();
		const device = await page.context().newCDPSession(page);
		await device.send('Input.imeSetComposition', {
			text: 'ni',
			selectionStart: 2,
			selectionEnd: 2
		});
		await page.keyboard.press('Escape');
		await page.keyboard.press('Control+Enter');
		await expect(screen(page)).toBeVisible();
		await expect(screen(page)).not.toHaveAttribute('inert');
		await device.send('Input.insertText', { text: '你' });
		await expect(editor).toHaveText('你');
		await page.keyboard.press('Control+Enter');
		await expect(screen(page)).toHaveCount(0);
		expect((await stored(page)).map((entry) => entry.text)).toEqual(['你']);
	});
});

// Intent: Add and Save are the same button to the eye, an outline that fills in under the mouse. It is
// filled with the page's own color, so nothing shows through it.
for (const scheme of ['light', 'dark'] as const) {
	test(`Add and Save are outlines that fill in under the mouse, in ${scheme} mode`, async ({
		page
	}) => {
		await page.evaluate((value) => localStorage.setItem('ez-journey-theme', value), scheme);
		await page.reload();
		await waitForJourney(page);
		await expect(page.locator('body')).toHaveAttribute('data-theme', scheme);
		const colors = await page.evaluate(() => {
			const { color, backgroundColor } = getComputedStyle(document.body);
			return { ink: color, paper: backgroundColor };
		});
		const expectOutline = async (button: import('playwright/test').Locator) => {
			await page.mouse.move(5, 300);
			await expect(button).toHaveCSS('background-color', colors.paper);
			await expect(button).toHaveCSS('border-top-color', colors.ink);
			await expect(button).toHaveCSS('color', colors.ink);
			await button.hover();
			await expect(button).toHaveCSS('background-color', colors.ink);
			await expect(button).toHaveCSS('color', colors.paper);
		};
		await expectOutline(page.getByRole('button', { name: 'Add', exact: true }));
		const editor = await openNewEntry(page);
		await editor.pressSequentially('A moment');
		await expectOutline(page.getByRole('button', { name: 'Save journal entry' }));
	});
}

// Intent: an open entry can be deleted, after a question. It works offline, and the entry doesn't
// come back: not after a reload, not with a sync.
test.describe('deleting an entry', () => {
	const ID = '00000000-0000-4000-8000-000000000001';
	const OTHER = '00000000-0000-4000-8000-000000000002';
	const PHOTO = 'aaaaaaaaaaaaaaaaaaaa';
	const SHARED = 'bbbbbbbbbbbbbbbbbbbb';
	const card = (page: Page, id = ID) => page.locator(`.entry-card[data-entry-id="${id}"]`);
	const question = (page: Page) => page.getByRole('dialog', { name: 'Delete this entry?' });
	const trash = (page: Page) =>
		page.locator('.entry-editor').getByRole('button', { name: 'Delete journal entry' });

	async function read<T>(page: Page, database: string, store: string) {
		return page.evaluate(
			async ({ database, store }) => {
				const db = await new Promise<IDBDatabase>((resolve, reject) => {
					const request = indexedDB.open(database);
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
				const request = db.transaction(store).objectStore(store).getAll();
				const rows = await new Promise<unknown[]>((resolve, reject) => {
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
				db.close();
				return rows;
			},
			{ database, store }
		) as Promise<T[]>;
	}

	async function start(page: Page, userId?: string) {
		await putEntries(
			page,
			[
				{
					id: ID,
					text: `Coffee by the lake\n![](photo:${PHOTO})\n![](photo:${SHARED})`,
					createdAt: '2026-10-14T16:35:00.000Z'
				},
				{
					id: OTHER,
					text: `The same view again\n![](photo:${SHARED})`,
					createdAt: '2026-10-14T15:00:00.000Z'
				}
			],
			userId
		);
		await page.reload();
		await waitForJourney(page);
		await expect(card(page)).toBeVisible();
	}

	test('the trash icon is the last one at the top right, and asks first', async ({ page }) => {
		await start(page);
		await card(page).click();
		const screen = page.locator('.entry-editor');
		await expect(screen.locator('.entry-toolbar button').last()).toHaveAccessibleName(
			'Delete journal entry'
		);
		await expect(trash(page)).toHaveCSS(
			'color',
			await screen.evaluate((element) => getComputedStyle(element).color)
		);
		await trash(page).click();
		await expect(question(page).getByRole('button')).toHaveText(['Cancel', 'Delete']);
		await question(page).getByRole('button', { name: 'Cancel' }).click();
		await expect(question(page)).toHaveCount(0);
		await trash(page).click();
		await page.keyboard.press('Escape');
		await expect(question(page)).toHaveCount(0);
		await expect(screen).toBeVisible();
		await expect(screen).not.toHaveAttribute('inert');

		await trash(page).click();
		await question(page).getByRole('button', { name: 'Delete' }).click();
		await expect(screen).toHaveCount(0);
		await expect(card(page)).toHaveCount(0);
		await expect(card(page, OTHER)).toBeVisible();
		await page.reload();
		await waitForJourney(page);
		await expect(card(page, OTHER)).toBeVisible();
		await expect(card(page)).toHaveCount(0);
		// Only the photo no other entry shows is on its way out.
		const removals = await read<{ id: string }>(page, 'ez-journey-photos', 'removals');
		expect(removals.map(({ id }) => id)).toEqual([PHOTO]);

		await page.getByRole('button', { name: 'Search Journey entries' }).click();
		await page.getByRole('textbox', { name: 'Search Journey entries' }).fill('view');
		await expect(page.locator('.search-result')).toHaveCount(1);
		await page.getByRole('textbox', { name: 'Search Journey entries' }).fill('Coffee');
		await expect(page.locator('.search-result')).toHaveCount(0);
	});

	test('a new entry has nothing to delete', async ({ page }) => {
		await openNewEntry(page);
		await expect(page.getByRole('button', { name: 'Save journal entry' })).toBeVisible();
		await expect(trash(page)).toHaveCount(0);
	});

	test('a deletion made offline reaches the server later, and the entry stays gone', async ({
		page,
		context
	}) => {
		const rows = new Map<string, Record<string, unknown>>();
		const user = {
			sessionId: 'session-a',
			userId: 'user-a',
			email: 'journey@example.com',
			username: 'journey-user',
			createdAt: 1,
			lastUsedAt: 1,
			active: true
		};
		const binned: string[] = [];
		await page.route('**/v1/**', async (route) => {
			const request = route.request();
			const { pathname } = new URL(request.url());
			if (pathname.endsWith('/auth/session')) {
				await route.fulfill({ json: { activeSession: user, sessions: [user] } });
			} else if (pathname.endsWith('/journey/entries') && request.method() === 'POST') {
				const body = request.postDataJSON();
				const row = { ...body, sync_updated_at: new Date().toISOString() };
				rows.set(body.id, row);
				await route.fulfill({ json: row });
			} else if (pathname.endsWith('/journey/entries')) {
				await route.fulfill({ json: { entries: [...rows.values()], nextCursor: null } });
			} else if (pathname.includes('/photos/') && request.method() === 'DELETE') {
				binned.push(pathname.split('/').at(-1)!);
				await route.fulfill({ json: {} });
			} else {
				await route.fulfill({ json: {} });
			}
		});
		await start(page, 'user-a');
		await expect.poll(() => rows.size).toBe(2);

		await context.setOffline(true);
		await card(page).click();
		await trash(page).click();
		await question(page).getByRole('button', { name: 'Delete' }).click();
		await expect(card(page)).toHaveCount(0);
		expect(rows.get(ID)!.deleted_at).toBeNull();

		await context.setOffline(false);
		await expect.poll(() => rows.get(ID)!.deleted_at, { timeout: 10_000 }).not.toBeNull();
		await expect.poll(() => binned).toEqual([PHOTO]);
		await page.reload();
		await waitForJourney(page);
		await expect(card(page, OTHER)).toBeVisible();
		await expect(card(page)).toHaveCount(0);
	});
});

// Intent: on a phone, Add and Save are icons in the corner under the thumb, on the side chosen in
// Settings. They never cover the end of a list, and never end up in the corner anywhere else.
test.describe('Add and Save by hand', () => {
	const add = (page: Page) => page.getByRole('button', { name: 'Add', exact: true });
	const save = (page: Page) => page.getByRole('button', { name: 'Save journal entry' });
	const box = async (locator: import('playwright/test').Locator) => (await locator.boundingBox())!;

	async function chooseHand(page: Page, hand: 'Left' | 'Right') {
		await page.getByRole('button', { name: 'Open app menu' }).click();
		await page.getByRole('menuitem', { name: 'Settings' }).click();
		await page.getByRole('radiogroup', { name: 'Hand' }).getByRole('radio', { name: hand }).click();
		await page.getByRole('button', { name: 'Done' }).click();
	}

	test.describe('on a phone', () => {
		test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

		test('both sit in the corner of the chosen hand', async ({ page }) => {
			const inCorner = async (hand: 'left' | 'right') => {
				const expected = { x: hand === 'left' ? 24 : 390 - 24 - 56, y: 844 - 24 - 56 };
				await expect.poll(() => box(add(page))).toEqual({ ...expected, width: 56, height: 56 });
				await openNewEntry(page);
				await expect.poll(() => box(save(page))).toEqual({ ...expected, width: 56, height: 56 });
				await page.keyboard.press('Escape');
				await expect(page.locator('.entry-editor')).toHaveCount(0);
			};
			await inCorner('right');
			await chooseHand(page, 'Left');
			await inCorner('left');
			await page.reload();
			await waitForJourney(page);
			await inCorner('left');
			await chooseHand(page, 'Right');
			await inCorner('right');
		});

		test('the choice is on the page before the app has started', async ({ page }) => {
			await chooseHand(page, 'Left');
			await page.route(/\.(js|ts|svelte)(\?|$)|\/@/, (route) => route.abort());
			await page.reload({ waitUntil: 'commit' });
			await expect(page.locator('body')).toHaveAttribute('data-hand', 'left');
			await expect(page.locator('body')).not.toHaveAttribute('data-theme');
		});

		test('the choice outlives its cookie, and the later choice wins', async ({ page, context }) => {
			await chooseHand(page, 'Left');
			await context.clearCookies();
			await page.reload();
			await waitForJourney(page);
			await expect(page.locator('body')).toHaveAttribute('data-hand', 'left');
			const cookie = async () =>
				(await context.cookies()).find(({ name }) => name === 'ez-hand')?.value;
			await expect.poll(cookie).toMatch(/^left\./);

			// Another app was changed a minute later.
			const later = Date.now() + 60_000;
			await page.evaluate((at) => (document.cookie = `ez-hand=right.${at}; Path=/`), later);
			await page.reload();
			await waitForJourney(page);
			await expect(page.locator('body')).toHaveAttribute('data-hand', 'right');
			// And an old cookie that comes back doesn't undo it.
			await page.evaluate(() => (document.cookie = 'ez-hand=left.5; Path=/'));
			await page.reload();
			await waitForJourney(page);
			await expect(page.locator('body')).toHaveAttribute('data-hand', 'right');
		});

		for (const hand of ['Left', 'Right'] as const) {
			test(`the menu opens over the button and slides, ${hand}`, async ({ page }) => {
				if (hand === 'Left') await chooseHand(page, hand);
				const button = await box(add(page));
				const middle = { x: button.x + 28, y: button.y + 28 };
				await page.mouse.move(middle.x, middle.y);
				await page.mouse.down();
				const menu = await box(page.getByRole('menu', { name: 'Add' }));
				expect(menu.y + menu.height).toBeCloseTo(button.y - 12, 0);
				if (hand === 'Left') expect(menu.x).toBeCloseTo(24, 0);
				else expect(menu.x + menu.width).toBeCloseTo(390 - 24, 0);
				// Straight up from the button is Entry, the nearest choice.
				await page.mouse.move(middle.x, menu.y + menu.height - 20, { steps: 6 });
				await page.mouse.up();
				await expect(page.locator('.entry-editor')).toBeVisible();
			});

			test(`the last entry scrolls clear of the button, ${hand}`, async ({ page }) => {
				if (hand === 'Left') await chooseHand(page, hand);
				await putEntries(
					page,
					Array.from({ length: 12 }, (_, index) => ({
						id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
						text: `Entry ${index}\nwith a second line\nand a third`,
						createdAt: `2026-10-${String(index + 1).padStart(2, '0')}T16:35:00.000Z`
					}))
				);
				await page.reload();
				await waitForJourney(page);
				const last = page.locator('.entry-card').last();
				await expect(last).toContainText('Entry 0');
				await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
				await expect
					.poll(async () => {
						const card = await box(last);
						return (await box(add(page))).y - (card.y + card.height);
					})
					.toBeGreaterThanOrEqual(8);
			});
		}

		test('on its side the phone has the button in the middle', async ({ page }) => {
			await page.setViewportSize({ width: 844, height: 390 });
			await expect(add(page).getByText('Add')).toBeVisible();
			const button = await box(add(page));
			expect(button.x + button.width / 2).toBeCloseTo(422, 0);
		});
	});

	test('a narrow desktop window keeps the middle and the word, with no setting', async ({
		page
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		const inMiddle = async (button: import('playwright/test').Locator, word: string) => {
			expect((await box(button)).height).toBe(48);
			const { x, width } = await box(button);
			expect(x + width / 2).toBeCloseTo(195, 0);
			expect((await box(button.getByText(word))).width).toBeGreaterThan(20);
		};
		await inMiddle(add(page), 'Add');
		await page.getByRole('button', { name: 'Open app menu' }).click();
		await page.getByRole('menuitem', { name: 'Settings' }).click();
		await expect(page.getByText('Automatically set location')).toBeVisible();
		await expect(page.getByText('Hand', { exact: true })).toBeHidden();
		await page.getByRole('button', { name: 'Done' }).click();
		await openNewEntry(page);
		await inMiddle(save(page), 'Save');
	});
});

// Intent: what lies behind the open Add menu fades out of the way and back, instead of switching at
// once. It never gets in the way: a choice opens right away, and closing early turns the fade round.
test.describe('the fade behind the Add menu', () => {
	type Fade = { turnedAt: number | null; after: number[] };

	/** Opens the menu, closes it once the fade is `within` these bounds, and follows it to the end. */
	const openAndClose = (page: Page, within: [number, number]) =>
		page.evaluate(async ([low, high]) => {
			const frame = () => new Promise(requestAnimationFrame);
			const scrim = () => document.querySelector('.add-scrim');
			const shown = () => (scrim() ? Number(getComputedStyle(scrim()!).opacity) : 0);
			const result: Fade = { turnedAt: null, after: [] };
			// A slow machine can skip the frames in between; then it opens once more.
			for (let attempt = 0; attempt < 5 && result.turnedAt === null; attempt += 1) {
				document.querySelector<HTMLElement>('.action-button')!.click();
				await frame();
				while (shown() < low) await frame();
				if (shown() <= high) result.turnedAt = shown();
				window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
				while (scrim()) {
					await frame();
					if (result.turnedAt !== null) result.after.push(shown());
				}
			}
			return result;
		}, within);

	test('it fades in, and out again', async ({ page }) => {
		const { turnedAt, after } = await openAndClose(page, [1, 1]);
		expect(turnedAt).toBe(1);
		expect(after.some((opacity) => opacity > 0.05 && opacity < 0.95)).toBe(true);
		expect(after).toEqual([...after].sort((a, b) => b - a));
	});

	test('closing halfway turns it round from where it is', async ({ page, browserName }) => {
		test.skip(browserName !== 'chromium', 'WebKit in tests draws too few frames to time this');
		const { turnedAt, after } = await openAndClose(page, [0.1, 0.8]);
		expect(turnedAt).not.toBeNull();
		expect(Math.max(...after)).toBeLessThan(turnedAt! + 0.15);
	});

	test('a choice opens without waiting for it', async ({ page }) => {
		await page.getByRole('button', { name: 'Add', exact: true }).click();
		const entry = page.getByRole('menuitem', { name: 'Entry' });
		await expect(entry).toBeVisible();
		const opened = await entry.evaluate(async (element: HTMLElement) => {
			element.click();
			await new Promise(requestAnimationFrame);
			const add = document.querySelector<HTMLElement>('.add');
			return {
				writer: Boolean(document.querySelector('.entry-editor')),
				inTheWay: Boolean(add && !add.inert)
			};
		});
		expect(opened).toEqual({ writer: true, inTheWay: false });
		await expect(page.locator('.add')).toHaveCount(0);
	});

	test('with reduced motion it switches at once', async ({ page }) => {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		const add = page.getByRole('button', { name: 'Add', exact: true });
		const opacity = await add.evaluate(async (element: HTMLElement) => {
			element.click();
			await new Promise(requestAnimationFrame);
			return getComputedStyle(document.querySelector('.add-scrim')!).opacity;
		});
		expect(opacity).toBe('1');
		await page.keyboard.press('Escape');
		await expect(page.locator('.add-scrim')).toHaveCount(0);
	});
});
