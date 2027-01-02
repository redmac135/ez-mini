import { expect, test } from 'playwright/test';
import { startFakeJourney } from './fake-journey';
import { runOnIphone } from './iphone';

test('an entry saved with no network is there after iOS ended the app', () =>
	runOnIphone('testKeepsAnEntryWithNoNetwork'));

test('holding Add, sliding to Photo and letting go opens the photo menu, as a tap does', () =>
	runOnIphone('testSlidesToAPhoto'));

// TEMP
// eslint-disable-next-line
test.only('slides again and again', () => runOnIphone('testSlidesAgainAndAgain'));

test('the phone asks for the location once, and an entry gets its city', () =>
	runOnIphone('testNotesTheCity', { asks: true }));

test('the next start is in the chosen theme', () => runOnIphone('testOpensInTheDark'));

test('signing in with an emailed code syncs entries and photos, and lasts', async () => {
	const api = await startFakeJourney();
	api.add('From another device');
	try {
		await runOnIphone('testSignsInWithAnEmailedCode', { api: api.url });
		expect(api.texts()).toEqual([
			'From another device',
			'From a phone',
			expect.stringMatching(/^!\[A view\]\(photo:\w+\)$/)
		]);
		expect([...api.photos.values()]).toEqual([
			{ body: expect.any(Buffer), contentType: 'image/jpeg' }
		]);
		// One device throughout, and the API is not told it is a website.
		expect(api.devices.size).toBe(1);
		expect([...api.origins]).toEqual([undefined]);
		expect([...api.agents]).toEqual([expect.stringMatching(/^Journey\/\d/)]);
	} finally {
		await api.stop();
	}
});

test('signing in with a provider happens in a browser sheet and ends in Journey', async () => {
	const api = await startFakeJourney();
	api.add('From the account');
	try {
		await runOnIphone('testSignsInWithAProvider', { api: api.url });
		expect(api.browsers).toEqual([expect.stringContaining('Safari/')]);
	} finally {
		await api.stop();
	}
});
