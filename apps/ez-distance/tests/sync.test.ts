import assert from 'node:assert/strict';
import test from 'node:test';
import { DistanceStorage } from '../src/lib/distance/storage.ts';
import { syncDistancePages, type RemotePage } from '../src/lib/distance/sync.ts';
import type { StoredPage } from '../src/lib/distance/types.ts';

const at = (minute: number) => `2027-01-01T10:0${minute}:00.000Z`;

test('two edits of one page are both kept, and moved people alone make no copy', async () => {
	const rows = new Map<string, RemotePage>();
	const api = {
		listPages: async () => [...rows.values()],
		upsertPage: async (page: RemotePage) => {
			const stored = { ...page, sync_updated_at: at(9) };
			rows.set(page.id, stored);
			return stored;
		}
	};
	const local: StoredPage = {
		id: 'page',
		userId: 'user-a',
		kind: 'page',
		data: { name: 'Friends', text: 'ana -- ben', positions: {} },
		createdAt: at(0),
		updatedAt: at(3),
		deletedAt: null,
		lastSyncedAt: at(1),
		lastRemoteChangeAt: at(1)
	};
	const remote: RemotePage = {
		id: 'page',
		user_id: 'user-a',
		data: { ...local.data, positions: { ana: { x: 1, y: 2 } } },
		created_at: at(0),
		updated_at: at(2),
		sync_updated_at: at(2),
		deleted_at: null
	};
	rows.set('page', remote);
	await DistanceStorage.savePages([local]);
	assert.equal((await syncDistancePages(api, 'user-a')).items.length, 1);

	rows.set('page', {
		...remote,
		data: { ...remote.data, text: 'ana --- cy' },
		updated_at: at(4)
	});
	await DistanceStorage.savePages([
		{ ...local, data: { ...local.data, text: 'ana -- dee' }, updatedAt: at(5) }
	]);
	const { items } = await syncDistancePages(api, 'user-a');
	assert.deepEqual(items.map(({ data }) => `${data.name}: ${data.text}`).sort(), [
		'Friends (copy): ana --- cy',
		'Friends: ana -- dee'
	]);
});
