import { expect, test } from 'playwright/test';
import { accountA, rememberSignIn, summary } from './support/fake-server';
import { editorOf, openSettings, readStored } from './support/helpers';

test('an unsupported client reports Update required and keeps local edits', async ({
	context,
	page
}) => {
	const refused: string[] = [];
	await context.route(/supabase\.co|127\.0\.0\.1:54321/, (route) => route.abort());
	await context.routeWebSocket(
		(url) => url.port === '1350',
		(socket) => socket.close()
	);
	await context.route('http://localhost:1350/v1/**', (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts')) {
			return route.fulfill({
				json: { activeSession: summary(accountA, true), sessions: [summary(accountA, true)] }
			});
		}
		refused.push(pathname);
		return route.fulfill({
			status: 426,
			json: {
				error:
					'This version of the app can no longer sync. Reload the app to update. Your edits remain saved on this device.',
				code: 'client_unsupported'
			}
		});
	});
	await rememberSignIn(context, accountA);
	await page.goto('/');
	await editorOf(page).pressSequentially('kept on this device');
	await expect.poll(() => refused.length).toBeGreaterThan(0);

	await openSettings(page);
	await expect(page.getByRole('button', { name: 'Update required' })).toBeVisible();
	await expect
		.poll(async () => (await readStored(page)).map((entry) => [entry.content, entry.pending]))
		.toEqual([['kept on this device', true]]);

	await page.reload();
	await expect(editorOf(page)).toHaveText('kept on this device');
});
