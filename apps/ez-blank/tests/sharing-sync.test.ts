import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createPage,
	getRemoteEligibleActivePageId,
	updatePageState,
	updatePageTitle,
	type EditorSession
} from '../src/lib/editor/core/session.ts';
import { EditorStorage } from '../src/lib/editor/persistence/storage.ts';
import {
	reconcileSyncResult,
	syncUserPages,
	type PagesApi,
	type RemoteSharedPage,
	type SharedPagesSyncApi
} from '../src/lib/editor/sync.ts';

const recipient = 'recipient-account';
const remote: RemoteSharedPage = {
	id: 'shared-page',
	user_id: 'owner-account',
	title: 'Plan',
	content: 'First version',
	created_at: '2026-06-01T00:00:00.000Z',
	updated_at: '2026-06-01T00:00:00.000Z',
	deleted_at: null,
	revision: 1,
	role: 'edit'
};
const blank = createPage('', { userId: recipient });
const empty: EditorSession = { pages: [blank], activePageId: blank.id };

function createApi(shared: Partial<SharedPagesSyncApi>): PagesApi {
	return {
		listPages: async () => ({ pages: [], cursor: '0' }),
		upsertPage: async () => assert.fail('Shared pages must not be pushed to owned sync.'),
		getSettings: async () => null,
		updateSettings: async () => assert.fail('Shared pages must not use remote settings.'),
		shared: {
			listSharedPages: async () => ({ pages: [remote] }),
			writeSharedPage: async () => assert.fail('Unexpected shared write.'),
			...shared
		}
	};
}

async function cachedShared(override: Partial<RemoteSharedPage> = {}) {
	const { session } = await syncUserPages(
		createApi({ listSharedPages: async () => ({ pages: [{ ...remote, ...override }] }) }),
		recipient,
		empty
	);
	return session.pages.find((page) => page.id === remote.id)!;
}

test('link-shared drafts stay local and do not enter account-based page sharing sync', async () => {
	const linked = createPage('offline edit', {
		id: 'linked-page',
		userId: recipient,
		now: '2026-06-02T00:00:00.000Z',
		isEphemeral: false
	});
	linked.sharedRole = 'edit';
	linked.link = {
		token: 'a'.repeat(64),
		ownerId: 'owner-account',
		path: '/bob-marley/trip-plans',
		role: 'edit'
	};
	linked.syncStatus = 'dirty';
	let sharedWrites = 0;
	const api = createApi({
		listSharedPages: async () => ({ pages: [] }),
		writeSharedPage: async () => {
			sharedWrites += 1;
			return assert.fail('Capability links must not use account-based sharing writes.');
		}
	});
	const result = await syncUserPages(api, recipient, {
		pages: [blank, linked],
		activePageId: linked.id
	});
	const preserved = result.session.pages.find((page) => page.id === linked.id);
	assert.equal(sharedWrites, 0);
	assert.deepEqual(preserved?.link, linked.link);
	assert.equal(preserved?.content, 'offline edit');
	assert.equal(preserved?.syncStatus, 'dirty');
});

test('view shares survive recipient hydration, are not owned, and reject local mutations', async () => {
	EditorStorage.resetForTests();
	const page = await cachedShared({ role: 'view' });
	const session = { pages: [page], activePageId: page.id };
	await EditorStorage.saveUserState(recipient, session);
	assert.equal(await EditorStorage.loadUserState(remote.user_id), null);
	const hydrated = (await EditorStorage.loadUserState(recipient))!;
	const loaded = hydrated.pages[0];
	assert.equal(loaded.sharedRole, 'view');
	assert.equal(getRemoteEligibleActivePageId(hydrated), null);
	assert.equal(
		updatePageState(loaded, { text: 'Changed', selectionStart: 0, selectionEnd: 0 }),
		loaded
	);
	assert.equal(updatePageTitle(loaded, 'Changed'), loaded);
});

test('edit shares write only through the shared CAS endpoint', async () => {
	const page = updatePageState(await cachedShared(), {
		text: 'Second version',
		selectionStart: 0,
		selectionEnd: 0
	});
	const result = await syncUserPages(
		createApi({
			async writeSharedPage(edit) {
				assert.deepEqual(edit, {
					id: remote.id,
					content: 'Second version',
					title: 'Plan',
					expected_revision: 1,
					updated_at: page.updatedAt
				});
				return {
					page: { ...remote, content: edit.content, revision: 2, updated_at: edit.updated_at },
					conflict: false
				};
			}
		}),
		recipient,
		{ pages: [page], activePageId: page.id }
	);
	assert.deepEqual(result.pushedIds, [remote.id]);
	assert.equal(result.session.pages[0].serverRevision, 2);
	assert.equal(result.session.pages[0].syncStatus, 'synced');
});

test('downgrading a grant preserves dirty work as a separate local conflict copy', async () => {
	const page = updatePageTitle(await cachedShared(), 'Unsynced title');
	const result = await syncUserPages(
		createApi({ listSharedPages: async () => ({ pages: [{ ...remote, role: 'view' }] }) }),
		recipient,
		{ pages: [page], activePageId: page.id }
	);
	const shared = result.session.pages.find((entry) => entry.id === remote.id);
	const fork = result.session.pages.find((entry) => entry.id !== remote.id);
	assert.equal(shared?.sharedRole, 'view');
	assert.equal(shared?.title, 'Plan');
	assert.equal(fork?.sharedRole, undefined);
	assert.match(fork!.title, /^Unsynced title \(Local conflict/);
});

test('edits made during revocation are preserved without restoring the grant', async () => {
	const page = await cachedShared();
	const source = { pages: [page], activePageId: page.id };
	const result = await syncUserPages(
		createApi({ listSharedPages: async () => ({ pages: [] }) }),
		recipient,
		source
	);
	const changed = updatePageState(page, { text: 'Late draft', selectionStart: 0, selectionEnd: 0 });
	const reconciled = reconcileSyncResult({ ...source, pages: [changed] }, source, result.session);
	assert.ok(!reconciled.pages.some((entry) => entry.id === remote.id));
	assert.ok(reconciled.pages.some((entry) => entry.content === 'Late draft' && !entry.sharedRole));
});

test('a failed shared fetch is not interpreted as revocation and does not break owned sync', async () => {
	const page = await cachedShared();
	const source = { pages: [page, blank], activePageId: page.id };
	const result = await syncUserPages(
		createApi({
			listSharedPages: async () => {
				throw new Error('Network unavailable');
			}
		}),
		recipient,
		source
	);
	assert.equal(result.sharedSyncFailed, true);
	assert.equal(result.session.syncCursor, '0');
	assert.deepEqual(
		result.session.pages.find((entry) => entry.id === page.id),
		page
	);
});
