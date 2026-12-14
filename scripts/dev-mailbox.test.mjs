import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createDevMailbox } from '../apps/api/scripts/dev-mailbox.mjs';

test('local mailbox captures only .test invitations and deduplicates retries', async () => {
	const server = createDevMailbox();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	try {
		const base = `http://127.0.0.1:${server.address().port}`;
		const send = (to, key = 'delivery-1') =>
			fetch(`${base}/emails`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'idempotency-key': key },
				body: JSON.stringify({ to: [to], subject: 'Invite', text: 'Open the page' })
			});
		assert.equal((await send('person@example.com')).status, 400);
		const first = await send('person@example.test');
		assert.equal(first.status, 200);
		assert.deepEqual(await first.json(), { id: 'dev-1' });
		assert.deepEqual(await (await send('person@example.test')).json(), { id: 'dev-1' });
		assert.equal((await send('different@example.test')).status, 409);
		assert.deepEqual(await (await fetch(`${base}/messages`)).json(), [
			{ id: 'dev-1', to: ['person@example.test'], subject: 'Invite', text: 'Open the page' }
		]);
	} finally {
		server.close();
		await once(server, 'close');
	}
});
