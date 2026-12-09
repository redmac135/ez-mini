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
import { mergeScopedLinkPages } from '../src/lib/editor/sharing.ts';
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

test('link pages remain scoped to their local account and retain unsynced drafts', () => {
	const oldAccountPage = createPage('saved value', {
		id: 'page-account-a',
		userId: 'account-a',
		isEphemeral: false
	});
	oldAccountPage.link = { path: '/alice/notes?access=edit', role: 'edit' };
	const currentAccountPage = { ...oldAccountPage, content: 'offline draft' };
	currentAccountPage.text = currentAccountPage.content;
	const loadedAccountBPage = createPage('account B content', {
		id: 'page-account-b',
		userId: 'account-b',
		isEphemeral: false
	});
	const loadedB: EditorSession = {
		pages: [loadedAccountBPage],
		activePageId: loadedAccountBPage.id
	};
	const bWithCurrent = mergeScopedLinkPages(
		loadedB,
		{ pages: [currentAccountPage], activePageId: currentAccountPage.id },
		'account-b'
	);
	assert.deepEqual(
		bWithCurrent.pages.map((page) => page.id),
		['page-account-b']
	);

	const carriedAnonymousLink = {
		...currentAccountPage,
		id: 'anonymous-link',
		userId: 'account-b',
		content: 'carried offline draft'
	};
	carriedAnonymousLink.text = carriedAnonymousLink.content;
	const bWithCarriedLink = mergeScopedLinkPages(
		loadedB,
		{ pages: [carriedAnonymousLink], activePageId: carriedAnonymousLink.id },
		'account-b'
	);
	assert.equal(
		bWithCarriedLink.pages.some((page) => page.id === carriedAnonymousLink.id),
		true
	);
	assert.equal(bWithCarriedLink.activePageId, carriedAnonymousLink.id);
	assert.equal(
		bWithCarriedLink.pages.find((page) => page.id === carriedAnonymousLink.id)?.content,
		'carried offline draft'
	);

	const loadedAccountA: EditorSession = {
		pages: [oldAccountPage],
		activePageId: oldAccountPage.id
	};
	const aWithDraft = mergeScopedLinkPages(
		loadedAccountA,
		{ pages: [currentAccountPage], activePageId: currentAccountPage.id },
		'account-a'
	);
	assert.equal(aWithDraft.pages[0]?.content, 'offline draft');
	assert.equal(aWithDraft.pages[0]?.userId, 'account-a');
});

test('link-shared drafts stay local and do not enter account-based page sharing sync', async () => {
	const linked = createPage('offline edit', {
		id: 'linked-page',
		userId: recipient,
		now: '2026-06-02T00:00:00.000Z',
		isEphemeral: false
	});
	linked.sharedRole = 'edit';
	linked.link = {
		path: '/bob-marley/trip-plans?access=edit',
		role: 'edit'
	};
	linked.syncStatus = 'dirty';
	let sharedWrites = 0;
	const api = createApi({
		listSharedPages: async () => ({ pages: [] }),
		writeSharedPage: async () => {
			sharedWrites += 1;
			return assert.fail('Public-link pages must not use account-based sharing writes.');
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

test('a link page removed while account sync is in flight stays removed', async () => {
	const linked = createPage('cached shared text', {
		id: 'removed-link-page',
		userId: recipient,
		isEphemeral: false
	});
	linked.sharedRole = 'edit';
	linked.link = { path: '/bob-marley/trip-plans?access=edit', role: 'edit' };
	const source: EditorSession = { pages: [blank, linked], activePageId: linked.id };
	const result = await syncUserPages(
		createApi({ listSharedPages: async () => ({ pages: [] }) }),
		recipient,
		source
	);
	assert.ok(result.session.pages.some((page) => page.id === linked.id));
	const current: EditorSession = { pages: [blank], activePageId: blank.id };
	const reconciled = reconcileSyncResult(current, source, result.session);
	assert.equal(
		reconciled.pages.some((page) => page.id === linked.id),
		false
	);
});

test('an account share of a linked page replaces the link copy and keeps its unsynced draft', async () => {
	const linked = createPage('link draft', {
		id: remote.id,
		userId: recipient,
		isEphemeral: false
	});
	linked.sharedRole = 'edit';
	linked.link = { path: '/bob-marley/trip-plans?access=edit', role: 'edit' };
	linked.syncStatus = 'dirty';
	const result = await syncUserPages(createApi({}), recipient, {
		pages: [blank, linked],
		activePageId: linked.id
	});
	const copies = result.session.pages.filter((page) => page.id === remote.id);
	assert.equal(copies.length, 1);
	assert.equal(copies[0]?.link, undefined);
	assert.equal(copies[0]?.sharedRole, 'edit');
	assert.equal(copies[0]?.content, 'First version');
	const fork = result.session.pages.find(
		(page) => page.id !== remote.id && page.content === 'link draft'
	);
	assert.ok(fork);
	assert.equal(fork.link, undefined);
	assert.equal(fork.sharedRole, undefined);
});

test('editing a colliding link draft during sync keeps only the newest conflict copy', async () => {
	const linked = createPage('first draft', {
		id: remote.id,
		userId: recipient,
		isEphemeral: false
	});
	linked.sharedRole = 'edit';
	linked.link = { path: '/bob-marley/trip-plans?access=edit', role: 'edit' };
	linked.syncStatus = 'dirty';
	const source: EditorSession = { pages: [blank, linked], activePageId: linked.id };
	const result = await syncUserPages(createApi({}), recipient, source);
	const edited = updatePageState(linked, {
		text: 'second draft',
		selectionStart: 0,
		selectionEnd: 0
	});
	const reconciled = reconcileSyncResult(
		{ pages: [blank, edited], activePageId: edited.id },
		source,
		result.session
	);
	const drafts = reconciled.pages.filter((page) => page.id !== remote.id && page.id !== blank.id);
	assert.deepEqual(
		drafts.map((page) => page.content),
		['second draft']
	);
	assert.equal(drafts[0]?.link, undefined);
	const copies = reconciled.pages.filter((page) => page.id === remote.id);
	assert.equal(copies.length, 1);
	assert.equal(copies[0]?.link, undefined);
});

test('a link page refreshed while account sync is in flight keeps its refreshed copy', async () => {
	const stale = createPage('old shared text', {
		id: 'refreshed-link-page',
		userId: recipient,
		isEphemeral: false
	});
	stale.sharedRole = 'view';
	stale.link = { path: '/bob-marley/trip-plans', role: 'view' };
	stale.syncStatus = 'synced';
	const source: EditorSession = { pages: [blank, stale], activePageId: stale.id };
	const result = await syncUserPages(
		createApi({ listSharedPages: async () => ({ pages: [] }) }),
		recipient,
		source
	);
	const refreshed = {
		...stale,
		content: 'fresh shared text',
		sharedRole: 'edit' as const,
		link: { path: '/bob-marley/trip-plans?access=edit', role: 'edit' as const }
	};
	const reconciled = reconcileSyncResult(
		{ pages: [blank, refreshed], activePageId: refreshed.id },
		source,
		result.session
	);
	const page = reconciled.pages.find((entry) => entry.id === stale.id);
	assert.equal(page?.content, 'fresh shared text');
	assert.equal(page?.sharedRole, 'edit');
	assert.deepEqual(page?.link, refreshed.link);
});

test('account sync never uploads or carries public-link pages owned by another local account', async () => {
	const foreignLink = createPage('account A local draft', {
		id: 'account-a-link',
		userId: 'account-a',
		isEphemeral: false
	});
	foreignLink.link = { path: '/alice/notes?access=edit', role: 'edit' };
	let uploaded = false;
	const api = createApi({
		listSharedPages: async () => ({ pages: [] }),
		writeSharedPage: async () => {
			uploaded = true;
			return assert.fail('A foreign account link must never be uploaded.');
		}
	});
	const result = await syncUserPages(api, 'account-b', {
		pages: [blank, foreignLink],
		activePageId: blank.id
	});
	assert.equal(uploaded, false);
	assert.equal(
		result.session.pages.some((page) => page.id === foreignLink.id),
		false
	);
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
