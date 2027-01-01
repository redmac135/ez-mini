import { expect, test } from 'playwright/test';
import { FakeServer, accountA } from '../e2e/support/fake-server';
import { startFakeApi } from '../e2e-native/fake-api';
import { runOnIphone } from './simulator';

const PAGE = '11111111-1111-4111-8111-111111111111';

test('a page typed right before leaving the app is there after iOS ended it, with no network', () =>
	runOnIphone('testKeepsWhatWasTypedLast'));

test('pulling the page down puts the keyboard away', () => runOnIphone('testPutsTheKeyboardAway'));

test('a link opens in Safari, and Blank stays where it is', () =>
	runOnIphone('testOpensALinkInSafari'));

test('an exported PDF goes to the share sheet', () => runOnIphone('testSharesAnExportedPage'));

test('the next start is in the chosen theme', () => runOnIphone('testOpensInTheDark'));

test('signing in with an emailed code syncs both ways, and lasts', async () => {
	const server = new FakeServer();
	server.register(accountA);
	server.addPage(accountA, PAGE, 'From another device');
	const api = await startFakeApi(server, accountA);
	try {
		await runOnIphone('testSignsInWithAnEmailedCode', { BLANK_API_URL: api.url });
		expect(server.text(PAGE)).toBe('From another device, and from a phone');
		// One device throughout, and the API is not told it is a website.
		expect(api.devices.size).toBe(1);
		expect([...api.origins]).toEqual([undefined]);
	} finally {
		await api.stop();
	}
});

test('signing in with a provider happens in a browser sheet and ends in Blank', async () => {
	const server = new FakeServer();
	server.register(accountA);
	server.addPage(accountA, PAGE, 'From the account');
	const api = await startFakeApi(server, accountA);
	try {
		await runOnIphone('testSignsInWithAProvider', { BLANK_API_URL: api.url });
		expect(api.browsers).toEqual([expect.stringContaining('Safari/')]);
	} finally {
		await api.stop();
	}
});
