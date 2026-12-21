import { expect, test, type Page } from 'playwright/test';

test.use({ baseURL: 'http://127.0.0.1:1355', viewport: { width: 390, height: 844 } });

type SeedRecord = Record<string, unknown> & { id: string };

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

async function seed(page: Page, records: SeedRecord[]) {
	await page.evaluate(async (records) => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('connect', 1);
			request.onupgradeneeded = () => {
				const database = request.result;
				const store = database.createObjectStore('records', { keyPath: 'id' });
				store.createIndex('userId', 'userId');
				database.createObjectStore('settings', { keyPath: ['userId', 'key'] });
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const tx = db.transaction('records', 'readwrite');
		for (const record of records) tx.objectStore('records').put(record);
		await new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
		});
		db.close();
	}, records);
}

async function dayOffset(page: Page, offset: number) {
	return page.evaluate((offset) => {
		const date = new Date();
		date.setDate(date.getDate() + offset);
		return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
	}, offset);
}

let counter = 0;
function uuid() {
	counter += 1;
	return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
}

function contact(
	firstName: string,
	lastName: string,
	addedOn: string,
	extra: Record<string, unknown> = {}
) {
	const at = `${addedOn}T12:00:00.000Z`;
	return {
		id: uuid(),
		userId: 'anonymous',
		kind: 'contact',
		data: {
			firstName,
			lastName,
			channels: [],
			pinnedChannelId: null,
			checkInDays: 90,
			meetupDays: 365,
			birthday: null,
			city: '',
			timeZone: null,
			notes: '',
			snoozedUntil: null,
			...extra
		},
		createdAt: at,
		updatedAt: at,
		deletedAt: null,
		lastSyncedAt: null,
		lastRemoteChangeAt: null
	};
}

function meetup(contactIds: string[], date: string) {
	const at = `${date}T20:00:00.000Z`;
	return {
		id: uuid(),
		userId: 'anonymous',
		kind: 'interaction',
		data: {
			type: 'meetup',
			contactIds,
			date,
			channel: null,
			place: '',
			note: '',
			source: 'manual',
			status: 'confirmed'
		},
		createdAt: at,
		updatedAt: at,
		deletedAt: null,
		lastSyncedAt: null,
		lastRemoteChangeAt: null
	};
}

test('cold offline start shows saved contacts and the login dialog stays local', async ({
	page,
	context
}) => {
	await mockSignedOut(page);
	await page.goto('/');
	await seed(page, [contact('Maya', 'Okafor', await dayOffset(page, -10))]);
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

	await expect(offlinePage.getByRole('button', { name: /Maya\s+Okafor/ })).toBeVisible();
	await offlinePage.getByRole('button', { name: 'Open app menu' }).click();
	await offlinePage.getByRole('menuitem', { name: 'Login' }).click();
	const login = offlinePage.getByRole('dialog', { name: 'Login' });
	await expect(login).toBeVisible();
	await expect(
		login.getByText("You're offline. Connect to the internet to continue.")
	).toBeVisible();
	await expect.poll(() => accountRequests).toEqual([]);
});

test('add a contact with a usual channel and see it in its letter section', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	await expect(page.getByText('No contacts yet.')).toBeVisible();

	await page.getByRole('button', { name: 'New contact' }).click();
	await page.getByLabel('First name').fill('Maya');
	await page.getByLabel('Last name').fill('Okafor');
	await page.getByLabel('City', { exact: true }).fill('Lisbon, Portugal');
	await expect(page.getByLabel('Time zone')).toHaveValue('Europe/Lisbon');
	await page.getByRole('button', { name: '+ WhatsApp' }).click();
	await page.getByLabel('WhatsApp handle').fill('+351 912 000 000');
	await page.getByRole('button', { name: '1 month' }).click();
	await page.getByRole('button', { name: 'Save' }).click();

	await expect(page.getByRole('heading', { name: 'Maya Okafor' })).toBeVisible();
	await expect(page.getByRole('button', { name: /Message on WhatsApp/ })).toBeVisible();
	await expect(page.getByText('every month')).toBeVisible();
	await expect(page.getByText('Europe/Lisbon ·')).toBeVisible();

	await page.getByRole('button', { name: 'Back to contacts' }).click();
	await expect(page.getByRole('heading', { name: 'O', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: /Maya\s+Okafor/ })).toBeVisible();

	await page.reload();
	await expect(page.getByRole('button', { name: /Maya\s+Okafor/ })).toBeVisible();
});

test('logging a meetup suggests who usually comes along and counts as a check-in', async ({
	page
}) => {
	await mockSignedOut(page);
	await page.goto('/');
	const longAgo = await dayOffset(page, -200);
	const daniel = contact('Daniel', 'Reyes', longAgo);
	const priya = contact('Priya', 'Raman', longAgo);
	const jonah = contact('Jonah', 'Feld', longAgo);
	await seed(page, [
		daniel,
		priya,
		jonah,
		meetup([daniel.id, priya.id], await dayOffset(page, -150)),
		meetup([daniel.id, priya.id], await dayOffset(page, -120))
	]);
	await page.reload();

	await expect(page.getByRole('button', { name: /3 to catch up with/ })).toBeVisible();
	await page.getByRole('button', { name: 'Log meetup' }).click();
	await page.getByLabel('Add a person').fill('Dan');
	await page.getByRole('option', { name: /Daniel Reyes/ }).click();
	await expect(page.getByText('Usually with Daniel')).toBeVisible();
	await page.getByRole('button', { name: /\+ Priya Raman/ }).click();
	await page.getByLabel('Where · optional').fill('Toronto');
	await page.getByLabel('What you did · optional').fill('Dinner with friends.');
	await page.getByRole('button', { name: 'Log meetup with 2 people' }).click();

	await expect(page.getByText('Logged a meetup with 2 people')).toBeVisible();
	await expect(page.getByRole('button', { name: /1 to catch up with/ })).toBeVisible();
	await page.getByRole('button', { name: /Daniel\s+Reyes/ }).click();
	await expect(page.getByText('Dinner with friends. With Priya Raman.')).toBeVisible();
	await expect(page.getByText(/Last .* in Toronto/).first()).toBeVisible();
});

test('Next up puts overdue people first, and Catch up can mark them done', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	await seed(page, [
		contact('Amara', 'Diallo', await dayOffset(page, -5)),
		contact('Kenji', 'Watanabe', await dayOffset(page, -120))
	]);
	await page.reload();
	await expect(page.getByRole('button', { name: /Kenji\s+Watanabe/ })).toBeVisible();

	await page.getByRole('radio', { name: 'Next up' }).click();
	const sections = page.locator('.section-label');
	await expect(sections.first()).toHaveText('Overdue');
	await expect(page.getByRole('img', { name: 'Overdue' })).toHaveCount(1);

	await page.getByRole('button', { name: /1 to catch up with/ }).click();
	await expect(page.getByRole('heading', { name: 'Catch up' })).toBeVisible();
	await page.getByRole('button', { name: 'Log a check-in with Kenji Watanabe today' }).click();
	await expect(page.getByText('Logged a check-in with Kenji')).toBeVisible();
	await expect(page.getByText("You're all caught up.")).toBeVisible();
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(page.getByText('Kenji Watanabe')).toBeVisible();

	await page.goBack();
	await expect(page.getByRole('heading', { name: 'Contacts' })).toBeVisible();
	await expect(page.getByRole('radio', { name: 'Next up' })).toHaveAttribute(
		'aria-checked',
		'true'
	);
});

test('a check-in logged from the contact page appears on the timeline', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	await seed(page, [
		contact('Hana', 'Kim', await dayOffset(page, -100), {
			channels: [{ id: 'c1', type: 'discord', value: 'hanak' }],
			pinnedChannelId: 'c1'
		})
	]);
	await page.reload();
	await expect(page.getByRole('button', { name: /Hana\s+Kim/ })).toBeVisible();

	await page.getByRole('button', { name: /Hana\s+Kim/ }).click();
	await expect(page.getByText(/Check-in .* over/)).toBeVisible();
	await page.getByRole('button', { name: 'Log check-in' }).click();
	const dialog = page.getByRole('dialog', { name: 'Check-in with Hana Kim' });
	await expect(dialog.getByRole('button', { name: 'Discord' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await dialog.getByLabel('What you talked about · optional').fill('Her trip to Busan');
	await dialog.getByRole('button', { name: 'Log check-in' }).click();

	await expect(page.getByText('Her trip to Busan')).toBeVisible();
	await expect(page.getByText(/Check-in .* over/)).toHaveCount(0);
	await page.getByRole('button', { name: /^Delete Discord/ }).click();
	await page
		.getByRole('dialog', { name: 'Delete check-in?' })
		.getByRole('button', { name: 'Delete' })
		.click();
	await expect(page.getByText('Her trip to Busan')).toHaveCount(0);
});
