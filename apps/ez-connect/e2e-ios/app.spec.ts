import { expect, test } from 'playwright/test';
import { startFakeConnect } from './fake-connect';
import { runOnIphone } from './iphone';

test('a person added with no network is there after iOS ended the app', () =>
	runOnIphone('testKeepsAPersonWithNoNetwork'));

test('the phone asks for the location once, to sort by distance', () =>
	runOnIphone('testSortsByDistance', { asks: true }));

test('the next start is in the chosen theme', () => runOnIphone('testOpensInTheDark'));

test('signing in with an emailed code syncs both ways, and lasts', async () => {
	const api = await startFakeConnect();
	// More than a screen of them, to scroll.
	for (let number = 10; number < 30; number += 1) api.add(`Person${number}`, 'Example');
	try {
		await runOnIphone('testSignsInWithAnEmailedCode', { api: api.url });
		expect(api.checkIns()).toEqual([['Person10']]);
		// One device throughout, and the API is not told it is a website.
		expect(api.devices.size).toBe(1);
		expect([...api.origins]).toEqual([undefined]);
		expect([...api.agents]).toEqual([expect.stringMatching(/^Connect\/\d/)]);
	} finally {
		await api.stop();
	}
});

test('signing in with a provider ends in Connect, and its ways to reach someone open their apps', async () => {
	const api = await startFakeConnect();
	api.add('Maya', 'Okafor', [
		{ id: 'message', type: 'imessage', value: '+1 416 555 0100' },
		{ id: 'site', type: 'website', value: 'https://example.com' }
	]);
	try {
		await runOnIphone('testSignsInWithAProvider', { api: api.url });
		expect(api.browsers).toEqual([expect.stringContaining('Safari/')]);
	} finally {
		await api.stop();
	}
});
