import { expect, test } from 'playwright/test';
import { startFakeRepeat } from './fake-repeat';
import { runOnIphone } from './iphone';

test('a habit done with no network is still done after iOS ended the app', () =>
	runOnIphone('testKeepsAHabitWithNoNetwork'));

test('a swipe to the right does a habit, and one to the left takes it back', () =>
	runOnIphone('testSwipes'));

test('the next start is in the chosen theme', () => runOnIphone('testOpensInTheDark'));

test('signing in with an emailed code syncs both ways, and lasts', async () => {
	const api = await startFakeRepeat();
	// More than a screen of them, to scroll.
	for (let number = 1; number <= 18; number += 1) api.add(`habit ${number}`);
	try {
		await runOnIphone('testSignsInWithAnEmailedCode', { api: api.url });
		expect(api.done()).toEqual({ 'habit 1': 1 });
		expect(api.titles()).toContain('from a phone');
		// One device throughout, and the API is not told it is a website.
		expect(api.devices.size).toBe(1);
		expect([...api.origins]).toEqual([undefined]);
		expect([...api.agents]).toEqual([expect.stringMatching(/^Repeat\/\d/)]);
	} finally {
		await api.stop();
	}
});

test('signing in with a provider happens in a browser sheet and ends in Repeat', async () => {
	const api = await startFakeRepeat();
	api.add('from the account');
	try {
		await runOnIphone('testSignsInWithAProvider', { api: api.url });
		expect(api.browsers).toEqual([expect.stringContaining('Safari/')]);
	} finally {
		await api.stop();
	}
});
