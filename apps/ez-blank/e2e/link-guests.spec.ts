import {
	devices,
	expect,
	test,
	type Browser,
	type BrowserContext,
	type Page
} from 'playwright/test';
import { accountA, FakeServer, PIXEL, rememberSignIn } from './support/fake-server';
import { editorOf } from './support/helpers';

// A page's owner and a friend who only has its link, each on a phone. The friend has no account.
// What either adds, photos included, shows for the other, and so does where they are.

const PAGE_ID = '57b177d2-4a84-42df-873d-dbb8e45def49';
const PHOTO_ID = 'a1b2c3d4e5f6g7h8i9j0';
const PHOTO_LINE = `![](photo:${PHOTO_ID})`;
const phone = devices['Pixel 7'];

async function ownerPhone(browser: Browser, server: FakeServer) {
	const context = await browser.newContext(phone);
	await server.attach(context, [accountA]);
	await rememberSignIn(context, accountA);
	const page = await context.newPage();
	await page.goto('/');
	await expect(editorOf(page)).toContainText('Recipes', { timeout: 20_000 });
	return page;
}

async function friendPhone(browser: Browser, server: FakeServer) {
	const context = await browser.newContext(phone);
	await server.attach(context);
	await context.addInitScript(() => {
		localStorage.setItem('ez.blank.anonymous-fruit-name.v1', 'Mango');
	});
	return context.newPage();
}

async function openLink(page: Page) {
	await page.goto('/ann/recipes');
	await expect(editorOf(page)).toContainText('Recipes', { timeout: 20_000 });
}

/** Pastes a picture where the caret is, as a phone's Paste does. */
async function pastePhoto(page: Page) {
	await editorOf(page).evaluate((editor, base64) => {
		const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
		const clipboardData = new DataTransfer();
		clipboardData.items.add(new File([bytes], 'dinner.png', { type: 'image/png' }));
		editor.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
		);
	}, PIXEL.toString('base64'));
}

/** The page's photo is drawn, not an empty box in its place. */
async function expectPhoto(page: Page, timeout = 15_000) {
	const photo = editorOf(page).locator('.image-frame img');
	await expect(photo).toHaveCount(1, { timeout });
	await expect
		.poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout })
		.toBeGreaterThan(0);
}

const close = (...pages: Page[]) =>
	Promise.all(pages.map((page): Promise<void> => (page.context() as BrowserContext).close()));

test('a friend with only the link pastes a photo, and each sees the other’s photo and cursor', async ({
	browser
}) => {
	const server = new FakeServer();
	server.addPage(accountA, PAGE_ID, 'Recipes\n');
	server.publish(PAGE_ID, 'ann/recipes', 'edit');
	const owner = await ownerPhone(browser, server);
	const friend = await friendPhone(browser, server);
	await openLink(friend);

	await editorOf(friend).tap();
	const friendCaret = owner.locator('[data-remote-cursor="Anonymous Mango"]');
	await expect(friendCaret).toBeVisible({ timeout: 15_000 });
	await expect(friendCaret).toBeInViewport();
	await editorOf(owner).tap();
	await expect(friend.locator('[data-remote-cursor="Page owner"]')).toBeVisible({
		timeout: 15_000
	});

	await pastePhoto(friend);
	await expectPhoto(owner);
	expect([...server.photos.keys()]).toHaveLength(1);
	expect([...server.photos.keys()][0]).toContain(accountA.userId);

	// The friend's typing arrives as well, and the owner's reaches the friend, without a reload.
	await friend.keyboard.type('Dinner');
	await expect(editorOf(owner)).toContainText('Dinner', { timeout: 10_000 });
	await owner.keyboard.type('Yum');
	await expect(editorOf(friend)).toContainText('Yum', { timeout: 10_000 });
	await close(owner, friend);
});

test('a photo that reaches the server later than its line appears without a reload', async ({
	browser
}) => {
	const server = new FakeServer();
	server.addPage(accountA, PAGE_ID, 'Recipes\n');
	server.publish(PAGE_ID, 'ann/recipes', 'edit');
	server.photosBlocked = true;
	const owner = await ownerPhone(browser, server);
	const friend = await friendPhone(browser, server);
	await openLink(friend);
	await editorOf(friend).tap();
	await pastePhoto(friend);
	const box = editorOf(owner).locator('.image-frame img');
	await expect(box).toHaveCount(1, { timeout: 15_000 });
	await expect(box).not.toHaveAttribute('src', /./);

	server.photosBlocked = false;
	await expectPhoto(owner, 30_000);
	await close(owner, friend);
});

test('a photo left on the friend’s phone by an earlier version goes up when they open the link again', async ({
	browser,
	browserName
}) => {
	test.skip(
		browserName !== 'chromium',
		'WebKit in tests is private, where earlier versions kept no photo'
	);
	const server = new FakeServer();
	server.addPage(accountA, PAGE_ID, `Recipes\n${PHOTO_LINE}\n`);
	server.publish(PAGE_ID, 'ann/recipes', 'edit');
	const friend = await friendPhone(browser, server);
	await friend.goto('/robots.txt');
	await friend.evaluate(
		({ id, base64 }) =>
			new Promise<void>((resolve, reject) => {
				const open = indexedDB.open('ez-blank-photos', 2);
				open.onupgradeneeded = () => {
					open.result.createObjectStore('photos', { keyPath: 'id' });
					open.result.createObjectStore('removals', { keyPath: 'id' });
				};
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
					const write = open.result.transaction('photos', 'readwrite');
					write.objectStore('photos').put({
						id,
						blob: new Blob([bytes], { type: 'image/png' }),
						contentType: 'image/png',
						width: 1,
						height: 1,
						takenAt: null,
						addedAt: '2026-12-26T00:17:53.000Z',
						uploadedAt: null
					});
					write.oncomplete = () => {
						open.result.close();
						resolve();
					};
					write.onerror = () => reject(write.error);
				};
			}),
		{ id: PHOTO_ID, base64: PIXEL.toString('base64') }
	);
	await openLink(friend);
	await expect
		.poll(() => [...server.photos.keys()], { timeout: 15_000 })
		.toEqual([`${accountA.userId}/${PHOTO_ID}`]);

	const owner = await ownerPhone(browser, server);
	await expectPhoto(owner);
	await close(owner, friend);
});

test('a view-only link shows the owner’s photos and takes no seat in live editing', async ({
	browser
}) => {
	const server = new FakeServer();
	server.addPage(accountA, PAGE_ID, `Recipes\n${PHOTO_LINE}\n`);
	server.publish(PAGE_ID, 'ann/recipes', 'view');
	server.photos.set(`${accountA.userId}/${PHOTO_ID}`, PIXEL);
	const owner = await ownerPhone(browser, server);
	await expect.poll(() => server.livePeers(PAGE_ID).length, { timeout: 15_000 }).toBe(1);
	const friend = await friendPhone(browser, server);
	await openLink(friend);
	await expectPhoto(friend);
	expect(server.livePeers(PAGE_ID)).toHaveLength(1);

	// A phone's top bar always shows, so the line above the text starts below it.
	const bar = (await friend.locator('.bar-background').boundingBox())!;
	const line = friend.getByText('View only', { exact: true });
	const textTop = await line.evaluate((element) => {
		const range = document.createRange();
		range.selectNodeContents(element);
		return range.getBoundingClientRect().top;
	});
	expect(textTop).toBeGreaterThanOrEqual(bar.y + bar.height);
	await close(owner, friend);
});
