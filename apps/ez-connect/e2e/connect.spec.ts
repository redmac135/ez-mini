import { expect, test, type Page } from 'playwright/test';
import { expectReadableText } from '../../../e2e-contrast';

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

test('add a contact with a city from the list, a company and a usual channel', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	await expect(page.getByText('No contacts yet.')).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Contacts' })).toHaveCount(0);

	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'New contact' }).click();
	const close = await page.getByRole('button', { name: 'Close without saving' }).boundingBox();
	expect(close!.x).toBeLessThan(16);
	await page.getByLabel('First name').fill('Maya');
	await page.getByLabel('Last name').fill('Okafor');
	await page.getByLabel('Company').fill('Studio Norte');
	await page.getByRole('combobox', { name: 'City' }).fill('Lisb');
	await page.getByRole('option', { name: /Lisbon, Portugal/ }).click();
	await expect(page.getByText('Time zone Lisbon ·')).toBeVisible();
	await page.getByLabel('How you met').fill('HBA, 2024');

	await page.getByRole('button', { name: '+ Add channel' }).click();
	await page.getByRole('menuitemradio', { name: 'WhatsApp' }).click();
	await page.getByLabel('WhatsApp number').fill('+351 912 000 000');
	await page.getByRole('button', { name: '1 month' }).click();
	await page.getByRole('button', { name: 'Save' }).click();

	await expect(page.getByRole('heading', { name: 'Maya Okafor' })).toBeVisible();
	await expect(page.getByText('Studio Norte')).toBeVisible();
	await expect(page.getByRole('button', { name: /Message on WhatsApp/ })).toBeVisible();
	await expect(page.getByText('Check in · monthly')).toBeVisible();
	await expect(page.getByText('HBA, 2024')).toBeVisible();

	await page.getByRole('button', { name: 'Back to contacts' }).click();
	await expect(page.getByRole('heading', { name: 'O', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: /Maya\s+Okafor/ })).toContainText(
		'Lisbon, Portugal · Studio Norte'
	);

	await page.reload();
	await expect(page.getByRole('button', { name: /Maya\s+Okafor/ })).toBeVisible();
});

test('tags, a spaced phone number and an iMessage picked from it, then the list by tag', async ({
	page
}) => {
	await mockSignedOut(page);
	await page.goto('/');
	// Wait for the app to start, so the Add button works.
	await expect(page.getByText('No contacts yet.')).toBeVisible();
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'New contact' }).click();
	await page.getByLabel('First name').fill('Maya');
	await page.getByLabel('Last name').fill('Okafor');

	const tags = page.getByRole('combobox', { name: 'Tags' });
	await tags.fill('hba');
	await tags.press('Enter');
	await expect(page.getByRole('button', { name: 'Remove tag hba' })).toBeVisible();
	await expect(tags).toHaveValue('');

	await page.getByRole('button', { name: '+ Add channel' }).click();
	await page.getByRole('menuitemradio', { name: 'Phone' }).click();
	await page.getByLabel('Phone number').fill('6475550142');
	await expect(page.getByLabel('Phone number')).toHaveValue('(647) 555-0142');

	await page.getByRole('button', { name: '+ Add channel' }).click();
	await page.getByRole('menuitemradio', { name: 'iMessage' }).click();
	const imessage = page.getByLabel('iMessage phone or email');
	await imessage.click();
	await page.getByRole('option', { name: /\+1 \(647\) 555-0142/ }).click();
	await expect(imessage).toHaveValue('+1 (647) 555-0142');

	await page.getByRole('button', { name: '1 week' }).click();
	await page.getByRole('button', { name: 'Save' }).click();

	await expect(page.getByRole('heading', { name: 'Maya Okafor' })).toBeVisible();
	await expect(page.getByText('+1 (647) 555-0142')).toHaveCount(2);
	await expect(page.getByText('Check in · weekly')).toBeVisible();
	await page.getByRole('button', { name: 'Show everyone tagged hba' }).click();
	await expect(page.getByRole('button', { name: 'Show everyone, not only hba' })).toBeVisible();
	await expect(page.getByText('1 person')).toBeVisible();
	await expect(page.getByRole('button', { name: /Maya\s+Okafor/ })).toBeVisible();
	await page.getByRole('button', { name: 'Show everyone, not only hba' }).click();
	await expect(page.getByText('1 person')).toHaveCount(0);
});

test('import contacts from a contacts file: goals off, people already here skipped', async ({
	page
}) => {
	await mockSignedOut(page);
	await page.goto('/');
	await expect(page.getByText('No contacts yet.')).toBeVisible();
	const file = [
		'BEGIN:VCARD',
		'VERSION:3.0',
		'N:Okafor;Maya;;;',
		'TEL;type=CELL:(416) 555-0142',
		'END:VCARD',
		'BEGIN:VCARD',
		'VERSION:3.0',
		'N:Kim;Hana;;;',
		'EMAIL:hana@example.com',
		'END:VCARD',
		'BEGIN:VCARD',
		'VERSION:3.0',
		'N:Okafor;Maya;;;',
		'END:VCARD'
	].join('\r\n');

	await page.getByRole('button', { name: 'Open app menu' }).click();
	await page.getByRole('menuitem', { name: 'Import…' }).click();
	await page.getByRole('button', { name: /Phone contacts/ }).click();
	await page.locator('input[type="file"]').setInputFiles({
		name: 'contacts.vcf',
		mimeType: 'text/vcard',
		buffer: Buffer.from(file)
	});
	await expect(
		page.getByText('Added 2 people. Skipped 1 person already in connect.')
	).toBeVisible();
	await page.getByRole('button', { name: 'Done' }).click();

	await page.getByRole('button', { name: /Maya\s+Okafor/ }).click();
	await expect(page.getByText('Check in · off')).toBeVisible();
	await expect(page.getByText('Meet up · off')).toBeVisible();
	await expect(page.getByText('+1 (416) 555-0142')).toBeVisible();
});

test('channels reorder by dragging, and dropping one on the remove zone removes it', async ({
	page
}) => {
	await mockSignedOut(page);
	await page.goto('/');
	await seed(page, [
		contact('Hana', 'Kim', await dayOffset(page, -10), {
			channels: [
				{ id: 'c1', type: 'email', value: 'hana@example.com' },
				{ id: 'c2', type: 'discord', value: 'hanak' }
			],
			pinnedChannelId: 'c1'
		})
	]);
	await page.reload();
	await page.getByRole('button', { name: /Hana\s+Kim/ }).click();
	await expect(page.getByRole('heading', { name: 'Hana Kim' })).toBeVisible();
	// Nothing logged yet: just the goals, no timeline.
	await expect(page.getByText('Check in · every 3 months')).toBeVisible();
	await expect(page.getByText('Nothing logged yet')).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'Timeline' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Contact menu' }).click();
	await page.getByRole('menuitem', { name: 'Edit contact' }).click();

	const grip = (name: string) => page.getByRole('button', { name: new RegExp(`^Move ${name}`) });
	const emailBox = await page.getByLabel('Email handle').boundingBox();
	const discordGrip = await grip('Discord').boundingBox();
	await page.mouse.move(discordGrip!.x + 8, discordGrip!.y + 8);
	await page.mouse.down();
	await page.mouse.move(discordGrip!.x + 8, emailBox!.y + 4, { steps: 6 });
	await page.mouse.up();
	const values = page.locator('[data-channel-id]');
	await expect(values.first()).toHaveValue('hanak');

	const emailGrip = await grip('Email').boundingBox();
	await page.mouse.move(emailGrip!.x + 8, emailGrip!.y + 8);
	await page.mouse.down();
	await page.mouse.move(emailGrip!.x + 8, emailGrip!.y + 40, { steps: 4 });
	const zone = await page.getByText('Drop here to remove').boundingBox();
	await page.mouse.move(zone!.x + 20, zone!.y + zone!.height / 2, { steps: 6 });
	await page.mouse.up();
	await expect(page.getByText('Email removed')).toBeVisible();
	await expect(values).toHaveCount(1);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(values).toHaveCount(2);

	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByRole('button', { name: /Message on Discord/ })).toBeVisible();
});

test('press Add, slide to Log a meetup and let go; the meetup suggests who comes along', async ({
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
	const add = await page.getByRole('button', { name: 'Add', exact: true }).boundingBox();
	await page.mouse.move(add!.x + add!.width / 2, add!.y + add!.height / 2);
	await page.mouse.down();
	const option = await page.getByRole('menuitem', { name: 'Log a meetup' }).boundingBox();
	await page.mouse.move(option!.x + 30, option!.y + option!.height / 2, { steps: 8 });
	await page.mouse.up();

	await expect(page.getByRole('heading', { name: 'Log a meetup' })).toBeVisible();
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
	await expect(page.getByText(/· Toronto$/).first()).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Timeline' })).toBeVisible();
});

test('the sort menu puts overdue people first, and Catch up can mark them done', async ({
	page
}) => {
	await mockSignedOut(page);
	await page.goto('/');
	await seed(page, [
		contact('Amara', 'Diallo', await dayOffset(page, -5)),
		contact('Kenji', 'Watanabe', await dayOffset(page, -120))
	]);
	await page.reload();
	await expect(page.getByRole('button', { name: /Kenji\s+Watanabe/ })).toBeVisible();

	await page.getByRole('button', { name: 'Sort contacts' }).click();
	await page.getByRole('menuitemradio', { name: 'Due date' }).click();
	const sections = page.locator('.section-label');
	await expect(sections.first()).toHaveText('Overdue');
	await expect(sections.nth(1)).toHaveText('Coming up');
	await expect(page.getByRole('img', { name: 'Overdue' })).toHaveCount(1);

	await page.getByRole('button', { name: /1 to catch up with/ }).click();
	await expect(page.getByRole('heading', { name: 'Catch up' })).toBeVisible();
	await page.getByRole('button', { name: 'Log a check-in with Kenji Watanabe today' }).click();
	await expect(page.getByText('Logged a check-in with Kenji')).toBeVisible();
	await expect(page.getByText("You're all caught up.")).toBeVisible();
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(page.getByText('Kenji Watanabe')).toBeVisible();

	await page.goBack();
	await page.getByRole('button', { name: 'Sort contacts' }).click();
	await expect(page.getByRole('menuitemradio', { name: 'Due date' })).toHaveAttribute(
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
	await page.getByRole('button', { name: 'Check in', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Check in' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Remove Hana Kim' })).toBeVisible();
	await expect(page.getByRole('radio', { name: 'Discord' })).toHaveAttribute(
		'aria-checked',
		'true'
	);
	await page.getByLabel('Note · optional').fill('Her trip to Busan');
	await page.getByRole('button', { name: 'Save check-in' }).click();

	await expect(page.getByText('Her trip to Busan')).toBeVisible();
	await expect(page.getByText(/Check-in .* over/)).toHaveCount(0);
	await page.getByRole('button', { name: /^Delete Check-in/ }).click();
	await page
		.getByRole('dialog', { name: 'Delete check-in?' })
		.getByRole('button', { name: 'Delete' })
		.click();
	await expect(page.getByText('Her trip to Busan')).toHaveCount(0);
});

test('a check-in can be logged in person from the Add menu for anyone', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	await seed(page, [contact('Leo', 'Brandt', await dayOffset(page, -120))]);
	await page.reload();
	await expect(page.getByRole('button', { name: /1 to catch up with/ })).toBeVisible();

	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Log a check-in' }).click();
	await page.getByRole('button', { name: 'Save check-in' }).click();
	await expect(page.getByText('Pick who you checked in with.')).toBeVisible();
	await page.getByRole('combobox').fill('leo');
	await page.getByRole('option', { name: /Leo Brandt/ }).click();
	await expect(page.getByRole('radio', { name: 'In person' })).toHaveAttribute(
		'aria-checked',
		'true'
	);
	await page.getByRole('button', { name: 'Save check-in' }).click();
	await expect(page.getByText('Logged a check-in with Leo')).toBeVisible();
	await expect(page.getByRole('button', { name: /to catch up with/ })).toHaveCount(0);
});

test('search finds people by city or company and can narrow to one city', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	const added = await dayOffset(page, -10);
	await seed(page, [
		contact('Ravi', 'Mehta', added, { city: 'London, UK', company: 'Longbow Partners' }),
		contact('Arjun', 'Patel', added, { city: 'London, UK', company: 'Northwind' }),
		contact('Lonnie', 'Shaw', added, { city: 'Toronto, Canada', company: 'Mapleworks' }),
		contact('Chloe', 'Martin', added, { city: 'Vancouver, Canada', company: 'Northwind' })
	]);
	await page.reload();
	// Local records render once the app has started, so the buttons work from here.
	await expect(page.getByRole('button', { name: /Ravi\s+Mehta/ })).toBeVisible();

	await page.getByRole('button', { name: 'Search contacts' }).click();
	await page.getByRole('searchbox', { name: 'Search contacts' }).fill('lon');
	await expect(page.getByRole('heading', { name: 'Cities' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Companies' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'People · 3' })).toBeVisible();

	await page.getByRole('radio', { name: 'Name' }).click();
	await expect(page.getByRole('heading', { name: 'People · 1' })).toBeVisible();
	await expect(page.getByRole('button', { name: /Lonnie\s+Shaw/ })).toBeVisible();

	await page.getByRole('radio', { name: 'All' }).click();
	await page.getByRole('button', { name: /London, UK\s*2 people/ }).click();
	await expect(page.getByRole('button', { name: 'Stop limiting to London, UK' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'People · 2' })).toBeVisible();

	await page.getByRole('searchbox', { name: 'Search contacts' }).fill('north');
	await expect(page.getByRole('heading', { name: 'People · 1' })).toBeVisible();
	await expect(page.getByRole('button', { name: /Arjun\s+Patel/ })).toBeVisible();

	await page.getByRole('radio', { name: 'Company' }).click();
	await page.getByRole('button', { name: 'Stop limiting to London, UK' }).click();
	await expect(page.getByRole('heading', { name: 'People · 2' })).toBeVisible();
});

test('the map shows a pin per city and lists who lives there', async ({ page }) => {
	await mockSignedOut(page);
	await page.goto('/');
	const added = await dayOffset(page, -10);
	await seed(page, [
		contact('Ravi', 'Mehta', added, {
			city: 'London, UK',
			location: { lat: 51.5, lon: -0.12 }
		}),
		contact('Arjun', 'Patel', added, { city: 'London, UK' }),
		contact('Maya', 'Okafor', await dayOffset(page, -400), { city: 'Lisbon, Portugal' }),
		contact('An', 'Nguyen', added)
	]);
	await page.reload();
	await expect(page.getByRole('button', { name: /An\s+Nguyen/ })).toBeVisible();

	await page.getByRole('button', { name: 'Open views' }).click();
	await page.getByRole('button', { name: /^Map/ }).click();
	await expect(page.getByRole('button', { name: 'London, UK, 2 people' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Lisbon, Portugal, 1 person' })).toBeVisible();

	await expect(page.getByText('1 person has no location')).toBeVisible();

	// The panel stays closed until a city is tapped.
	await expect(page.getByRole('region', { name: /^People in/ })).toHaveCount(0);
	await page.getByRole('button', { name: 'Lisbon, Portugal, 1 person' }).click();
	await expect(page.getByRole('heading', { name: 'Lisbon, Portugal' })).toBeVisible();
	await page.getByRole('button', { name: 'Close Lisbon, Portugal' }).click();
	await expect(page.getByRole('region', { name: /^People in/ })).toHaveCount(0);
	await page.getByRole('button', { name: 'London, UK, 2 people' }).click();
	await expect(page.getByRole('heading', { name: 'London, UK' })).toBeVisible();
	await page.getByRole('button', { name: /Arjun\s+Patel/ }).click();
	await expect(page.getByRole('heading', { name: 'Arjun Patel' })).toBeVisible();

	await page.goBack();
	await expect(page.getByRole('heading', { name: 'London, UK' })).toBeVisible();
	await page.getByRole('button', { name: 'Open views' }).click();
	await expect(page.getByRole('button', { name: /^Map/ })).toHaveAttribute('aria-current', 'page');
});

test('the map drags and zooms by itself, and an empty map shows nothing but the map', async ({
	page
}) => {
	await mockSignedOut(page);
	await page.goto('/');
	await expect(page.getByText('No contacts yet.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Add someone' })).toHaveCount(0);

	await page.getByRole('button', { name: 'Open views' }).click();
	await page.getByRole('button', { name: /^Map/ }).click();
	await expect(page.getByRole('button', { name: 'Zoom in' })).toBeVisible();
	await expect(page.getByRole('region', { name: /^People/ })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeVisible();

	const scroller = page.locator('.scroller');
	const canvas = page.locator('.canvas');
	const box = (await scroller.boundingBox())!;
	const startLeft = await scroller.evaluate((element) => element.scrollLeft);
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2, { steps: 6 });
	await page.mouse.up();
	await expect
		.poll(() => scroller.evaluate((element) => element.scrollLeft))
		.toBeGreaterThan(startLeft + 60);

	const startWidth = (await canvas.boundingBox())!.width;
	await page.keyboard.down('Control');
	await page.mouse.wheel(0, -300);
	await page.keyboard.up('Control');
	await expect
		.poll(async () => (await canvas.boundingBox())!.width)
		.toBeGreaterThan(startWidth * 1.5);
});

test('distance sort measures from the city you pick', async ({ page }) => {
	await mockSignedOut(page);
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'geolocation', {
			configurable: true,
			value: {
				getCurrentPosition: (_ok: unknown, fail: (error: unknown) => void) =>
					fail({ code: 1, message: 'denied' })
			}
		});
	});
	await page.goto('/');
	const added = await dayOffset(page, -10);
	await seed(page, [
		contact('Ravi', 'Mehta', added, { city: 'London, UK' }),
		contact('Daniel', 'Reyes', added, { city: 'Toronto, Canada' }),
		contact('Jonah', 'Feld', added, { city: 'New York, USA' })
	]);
	await page.reload();
	await expect(page.getByRole('button', { name: /Jonah\s+Feld/ })).toBeVisible();

	await page.getByRole('button', { name: 'Sort contacts' }).click();
	await page.getByRole('menuitemradio', { name: 'Distance from you' }).click();
	const dialog = page.getByRole('dialog', { name: 'Where are you?' });
	await expect(dialog.getByText("Couldn't get your location.")).toBeVisible();
	await dialog.getByRole('combobox', { name: 'Your city' }).fill('Toronto');
	await dialog.getByRole('option', { name: /Toronto, Canada/ }).click();

	const sections = page.locator('.section-label');
	await expect(sections.first()).toHaveText('Toronto, Canada · near you');
	await expect(sections.nth(1)).toHaveText(/New York, USA · 5\d0 km/);
	await expect(sections.nth(2)).toHaveText(/London, UK · 5,\d00 km/);
	await expect(page.getByText('Distance from Toronto, Canada')).toBeVisible();
});

for (const scheme of ['dark', 'light'] as const) {
	test(`contacts, the Add menu and a new contact have readable text in ${scheme} mode`, async ({
		page
	}) => {
		await page.emulateMedia({ colorScheme: scheme });
		await mockSignedOut(page);
		await page.goto('/');
		await expect(page.getByText('No contacts yet.')).toBeVisible();
		await expect(page.locator('body')).toHaveAttribute('data-theme', scheme);
		await expectReadableText(page, 'contacts');
		await page.getByRole('button', { name: 'Add', exact: true }).click();
		await expectReadableText(page, 'Add menu');
		await page.getByRole('menuitem', { name: 'New contact' }).click();
		await expect(page.getByLabel('First name')).toBeVisible();
		await expectReadableText(page, 'new contact');
	});
}

// Intent: connect's Add button is journey's, and so is the hand that decides its corner on a phone.
// One choice counts in both.
test.describe('the Add button by hand', () => {
	const add = (page: Page) => page.getByRole('button', { name: 'Add', exact: true });
	const box = async (page: Page) => (await add(page).boundingBox())!;

	test.describe('on a phone', () => {
		test.use({ hasTouch: true, isMobile: true });

		test('it sits in the chosen corner, in journey too', async ({ page }) => {
			await mockSignedOut(page);
			await page.goto('/');
			await expect(page.getByText('No contacts yet.')).toBeVisible();
			const right = { x: 390 - 24 - 56, y: 844 - 24 - 56, width: 56, height: 56 };
			const left = { ...right, x: 24 };
			expect(await box(page)).toEqual(right);

			await page.getByRole('button', { name: 'Open app menu' }).click();
			await page.getByRole('menuitem', { name: 'Settings' }).click();
			await page.getByRole('radio', { name: 'Left' }).click();
			await page.getByRole('button', { name: 'Done' }).click();
			expect(await box(page)).toEqual(left);

			await add(page).click();
			const menu = (await page.getByRole('menu', { name: 'Add' }).boundingBox())!;
			expect(menu.x).toBeCloseTo(24, 0);
			expect(menu.x + menu.width).toBeLessThan(390 - 24);
			await page.keyboard.press('Escape');

			// The apps have their own addresses here as well: another port.
			await page.goto('http://127.0.0.1:1353/');
			await expect(page.locator('body')).toHaveAttribute('data-theme', /^(light|dark)$/);
			expect(await box(page)).toEqual(left);
		});

		test('the last contact scrolls clear of it', async ({ page }) => {
			await mockSignedOut(page);
			await page.goto('/');
			await expect(page.getByText('No contacts yet.')).toBeVisible();
			const today = await dayOffset(page, 0);
			const names = ['Ana', 'Ben', 'Cleo', 'Dev', 'Eli', 'Fay', 'Gus', 'Hana', 'Ivo', 'Zoe'];
			await seed(
				page,
				names.map((name) => contact(name, '', today))
			);
			await page.reload();
			const last = page.getByRole('button', { name: 'Zoe' });
			await expect(last).toBeVisible();
			await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
			await expect
				.poll(async () => {
					const row = (await last.boundingBox())!;
					return (await box(page)).y - (row.y + row.height);
				})
				.toBeGreaterThanOrEqual(8);
		});
	});

	test('a desktop window keeps it in the middle, an outline with its word', async ({ page }) => {
		await mockSignedOut(page);
		await page.goto('/');
		await expect(page.getByText('No contacts yet.')).toBeVisible();
		const button = await box(page);
		expect(button.x + button.width / 2).toBeCloseTo(195, 0);
		expect(button.width).toBeGreaterThan(80);
		const paper = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
		await expect(add(page)).toHaveCSS('background-color', paper);
		await page.getByRole('button', { name: 'Open app menu' }).click();
		await expect(page.getByText('Import…')).toBeVisible();
		await expect(page.getByText('Settings')).toBeHidden();
	});
});
