import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { createContact, createInteraction, updateContact } from '../src/lib/connect/records.ts';
import { ConnectStorage } from '../src/lib/connect/storage.ts';
import {
	syncConnectRecords,
	toLocalRecord,
	type ConnectApi,
	type RemoteConnectRecord
} from '../src/lib/connect/sync.ts';
import { emptyContactData, type StoredContact } from '../src/lib/connect/types.ts';

/** A server like the Worker: newer `updated_at` wins, every write moves `sync_updated_at`. */
class FakeServer implements ConnectApi {
	rows = new Map<string, RemoteConnectRecord>();
	pushes: RemoteConnectRecord[] = [];
	private clock = Date.parse('2026-12-21T00:00:00.000Z');

	private tick() {
		this.clock += 1000;
		return new Date(this.clock).toISOString();
	}

	async listRecords(options: { since?: string | null } = {}) {
		const since = options.since ? Date.parse(options.since) - 5000 : null;
		return [...this.rows.values()]
			.filter((row) => since === null || Date.parse(row.sync_updated_at) >= since)
			.map((row) => structuredClone(row));
	}

	async upsertRecord(record: RemoteConnectRecord) {
		this.pushes.push(structuredClone(record));
		const current = this.rows.get(record.id);
		if (current && Date.parse(record.updated_at) <= Date.parse(current.updated_at)) {
			return structuredClone(current);
		}
		// Postgres jsonb reorders keys; reverse them so tests catch order-sensitive comparisons.
		const data = Object.fromEntries(Object.entries(record.data).reverse());
		const stored = { ...record, data, sync_updated_at: this.tick() } as RemoteConnectRecord;
		this.rows.set(record.id, stored);
		return structuredClone(stored);
	}

	/** Another device's write. */
	write(record: RemoteConnectRecord) {
		this.rows.set(record.id, { ...record, sync_updated_at: this.tick() });
	}
}

function newContact(firstName: string, at: string) {
	return createContact(
		'user-a',
		{ ...emptyContactData(), firstName, lastName: 'Test' },
		{ now: () => at }
	);
}

test.beforeEach(() => ConnectStorage.resetForTests());

test('local contacts and interactions upload, then a second sync sends nothing', async () => {
	const server = new FakeServer();
	const maya = newContact('Maya', '2026-12-20T10:00:00.000Z');
	const meetup = createInteraction(
		'user-a',
		{
			type: 'meetup',
			contactIds: [maya.id],
			date: '2026-12-20',
			channel: null,
			place: 'Lisbon',
			note: ''
		},
		{ now: () => '2026-12-20T11:00:00.000Z' }
	);
	await ConnectStorage.saveRecords([maya, meetup]);

	const first = await syncConnectRecords(server, 'user-a');
	assert.equal(first.pushed, 2);
	assert.equal(server.rows.size, 2);
	assert.equal(server.rows.get(maya.id)?.user_id, 'user-a');
	assert.ok(first.items.every((record) => record.lastSyncedAt && record.lastRemoteChangeAt));

	server.pushes = [];
	const second = await syncConnectRecords(server, 'user-a');
	assert.equal(second.pushed, 0);
	assert.equal(second.conflicts, 0);
	assert.deepEqual(server.pushes, []);
});

test('another device’s contact and edits arrive, and the newer edit wins a conflict', async () => {
	const server = new FakeServer();
	const maya = newContact('Maya', '2026-12-20T10:00:00.000Z');
	await ConnectStorage.saveRecords([maya]);
	await syncConnectRecords(server, 'user-a');

	const kenji = newContact('Kenji', '2026-12-20T12:00:00.000Z');
	server.write({
		id: kenji.id,
		user_id: 'user-a',
		kind: 'contact',
		data: kenji.data,
		created_at: kenji.createdAt,
		updated_at: kenji.updatedAt,
		sync_updated_at: '',
		deleted_at: null
	});
	const [local] = (await ConnectStorage.loadRecords('user-a')) as StoredContact[];
	await ConnectStorage.saveRecords([
		updateContact(
			local!,
			{ ...local!.data, city: 'Lisbon' },
			{ now: () => '2026-12-21T09:00:00.000Z' }
		)
	]);
	const remoteMaya = server.rows.get(maya.id)!;
	server.write({
		...remoteMaya,
		data: { ...remoteMaya.data, city: 'Porto' },
		updated_at: '2026-12-21T08:00:00.000Z'
	});

	const result = await syncConnectRecords(server, 'user-a');
	const byName = new Map(
		result.items.map((record) => [
			(record as StoredContact).data.firstName,
			record as StoredContact
		])
	);
	assert.equal(byName.get('Kenji')?.data.lastName, 'Test');
	assert.equal(byName.get('Maya')?.data.city, 'Lisbon');
	assert.equal((server.rows.get(maya.id)!.data as { city: string }).city, 'Lisbon');
});

test('a delete on one device removes the record on the next sync of another', async () => {
	const server = new FakeServer();
	const maya = newContact('Maya', '2026-12-20T10:00:00.000Z');
	await ConnectStorage.saveRecords([maya]);
	await syncConnectRecords(server, 'user-a');

	const remote = server.rows.get(maya.id)!;
	server.write({
		...remote,
		updated_at: '2026-12-21T10:00:00.000Z',
		deleted_at: '2026-12-21T10:00:00.000Z'
	});
	const result = await syncConnectRecords(server, 'user-a');
	assert.equal(result.items.length, 1);
	assert.equal(result.items[0]!.deletedAt, '2026-12-21T10:00:00.000Z');
});

test('an edit made while a sync runs is kept, not replaced by the sync result', async () => {
	const server = new FakeServer();
	const maya = newContact('Maya', '2026-12-20T10:00:00.000Z');
	await ConnectStorage.saveRecords([maya]);
	const slowServer: ConnectApi = {
		listRecords: (options) => server.listRecords(options),
		async upsertRecord(record) {
			await ConnectStorage.saveRecords([
				updateContact(
					maya,
					{ ...maya.data, city: 'Typed during sync' },
					{ now: () => '2026-12-21T11:00:00.000Z' }
				)
			]);
			return server.upsertRecord(record);
		}
	};
	await syncConnectRecords(slowServer, 'user-a');
	const [stored] = (await ConnectStorage.loadRecords('user-a')) as StoredContact[];
	assert.equal(stored!.data.city, 'Typed during sync');
	assert.equal(stored!.lastSyncedAt, null);
});

test('records keep their kind and fields through the API shape', () => {
	const local = toLocalRecord({
		id: 'id-1',
		user_id: 'user-a',
		kind: 'interaction',
		data: {
			type: 'checkin',
			contactIds: ['c'],
			date: '2026-12-01',
			channel: 'whatsapp',
			place: '',
			note: 'Talked about her new job',
			source: 'auto',
			status: 'pending'
		},
		created_at: '2026-12-01T00:00:00.000Z',
		updated_at: '2026-12-01T00:00:00.000Z',
		sync_updated_at: '2026-12-01T00:00:01.000Z',
		deleted_at: null
	});
	assert.equal(local.kind, 'interaction');
	assert.equal(local.lastRemoteChangeAt, '2026-12-01T00:00:01.000Z');
});

test('signing in can claim contacts saved while signed out', async () => {
	const maya = createContact(null, { ...emptyContactData(), firstName: 'Maya' });
	await ConnectStorage.saveRecords([maya]);
	assert.equal((await ConnectStorage.loadRecords(null)).length, 1);
	await ConnectStorage.claimAnonymousRecords('user-a');
	assert.equal((await ConnectStorage.loadRecords(null)).length, 0);
	assert.equal((await ConnectStorage.loadRecords('user-a'))[0]!.userId, 'user-a');
	assert.equal(await ConnectStorage.hasPromptedForAnonymousImport('user-a'), false);
	await ConnectStorage.markPromptedForAnonymousImport('user-a');
	assert.equal(await ConnectStorage.hasPromptedForAnonymousImport('user-a'), true);
});

test('the app installs as a PWA with a manifest, icons and a service worker', async () => {
	const html = await readFile(resolve('src/app.html'), 'utf8');
	assert.match(html, /manifest\.webmanifest/);
	assert.match(html, /apple-touch-icon\.png/);
	const manifest = JSON.parse(await readFile(resolve('static/manifest.webmanifest'), 'utf8'));
	assert.equal(manifest.display, 'standalone');
	assert.equal(manifest.start_url, '/');
	assert.ok(manifest.icons.some((icon: { sizes: string }) => icon.sizes === '512x512'));
	const worker = await readFile(resolve('src/service-worker.ts'), 'utf8');
	assert.match(worker, /connect-\$\{version\}/);
});
