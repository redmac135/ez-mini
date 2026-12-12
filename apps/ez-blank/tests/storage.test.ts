import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { DEFAULT_PREFERENCES } from '../src/lib/editor/core/preferences.ts';
import { createPage, type EditorSession } from '../src/lib/editor/core/session.ts';
import { EditorStorage, storedPageBehind } from '../src/lib/editor/persistence/storage.ts';
import { LOCAL_RECORD_FORMAT } from '../src/lib/editor/persistence/records.ts';
import { ANONYMOUS_USERID } from '../src/lib/editor/persistence/records.ts';
import { captureSessionCrdtEdits } from '../src/lib/editor/sync.ts';
import {
	bootstrapPageCrdt,
	createPageDoc,
	hasPendingChanges,
	readPageText
} from '../src/lib/editor/collab/page-doc.ts';

function createSession(userId: string, activePageId = 'page-a'): EditorSession {
	const pageA = createPage('alpha', {
		id: 'page-a',
		userId,
		now: '2026-04-14T00:00:00.000Z',
		isEphemeral: false
	});
	pageA.title = 'A';
	pageA.updatedAt = '2026-04-14T00:00:00.000Z';

	const pageB = createPage('beta', {
		id: 'page-b',
		userId,
		now: '2026-04-15T00:00:00.000Z',
		isEphemeral: false
	});
	pageB.title = 'B';
	pageB.updatedAt = '2026-04-15T00:00:00.000Z';

	return {
		activePageId,
		pages: [pageA, pageB]
	};
}

test.beforeEach(() => {
	EditorStorage.resetForTests();
});

test('EditorStorage saves and loads anonymous state through the blank database shape', async () => {
	const session = createSession(ANONYMOUS_USERID, 'page-b');

	await EditorStorage.saveAnonymousState(session);

	const loaded = await EditorStorage.loadAnonymousState();
	assert.equal(loaded.activePageId, 'page-b');
	assert.equal(loaded.pages.length, session.pages.length);
	assert.equal(loaded.pages[0]?.id, 'page-b');
	assert.equal(loaded.pages[0]?.userId, ANONYMOUS_USERID);
	assert.equal(loaded.pages[0]?.isEphemeral, false);
});

test('EditorStorage keeps public-link drafts local across reloads', async () => {
	const session = createSession(ANONYMOUS_USERID);
	const page = session.pages[0]!;
	page.content = 'offline link draft';
	page.sharedRole = 'edit';
	page.link = {
		path: '/bob-marley/trip-plans?access=edit',
		role: 'edit'
	};
	page.syncStatus = 'dirty';

	await EditorStorage.saveAnonymousState(session);

	const loaded = await EditorStorage.loadAnonymousState();
	const restored = loaded.pages.find((entry) => entry.id === page.id);
	assert.equal(restored?.content, 'offline link draft');
	assert.equal(restored?.syncStatus, 'dirty');
	assert.deepEqual(restored?.link, page.link);
});

test('EditorStorage persists anonymous edits separately from signed-in accounts', async () => {
	const anonymousSession = createSession(ANONYMOUS_USERID, 'page-a');
	anonymousSession.pages[0]!.content = 'anonymous draft';
	const userSession = createSession('user-a', 'page-b');

	await EditorStorage.saveAnonymousState(anonymousSession);
	await EditorStorage.saveUserState('user-a', userSession);

	const loadedAnonymous = await EditorStorage.loadAnonymousState();
	const loadedUser = await EditorStorage.loadUserState('user-a');

	assert.equal(
		loadedAnonymous.pages.find((page) => page.id === 'page-a')?.content,
		'anonymous draft'
	);
	assert.equal(
		loadedAnonymous.pages.every((page) => page.userId === ANONYMOUS_USERID),
		true
	);
	assert.equal(
		loadedUser?.pages.every((page) => page.userId === 'user-a'),
		true
	);
	assert.equal(
		loadedUser?.pages.some((page) => page.content === 'anonymous draft'),
		false
	);
});

test('same-profile tab saves merge independently captured CRDT drafts in IndexedDB state', async () => {
	const base = createSession('user-a');
	const seed = new Y.Doc({ gc: true });
	seed.clientID = 0;
	seed.getText('content').insert(0, 'shared');
	const page = base.pages.find((entry) => entry.id === 'page-a')!;
	page.content = 'shared';
	page.text = 'shared';
	page.title = 'shared';
	page.crdt = {
		state: Y.encodeStateAsUpdate(seed),
		serverVector: Y.encodeStateVector(seed),
		serverSeq: '0'
	};
	await EditorStorage.saveUserState('user-a', base);

	const left = (await EditorStorage.loadUserState('user-a'))!;
	const right = (await EditorStorage.loadUserState('user-a'))!;
	const leftPage = left.pages.find((entry) => entry.id === 'page-a')!;
	const rightPage = right.pages.find((entry) => entry.id === 'page-a')!;
	leftPage.content = leftPage.text = 'shared from left';
	leftPage.title = 'shared from left';
	leftPage.syncStatus = 'dirty';
	rightPage.content = rightPage.text = 'shared from right';
	rightPage.title = 'shared from right';
	rightPage.syncStatus = 'dirty';

	// Each tab starts from the same IndexedDB snapshot and persists offline in turn.
	await EditorStorage.saveUserState('user-a', captureSessionCrdtEdits(left), {
		removedPageIds: [],
		writerId: 'left-tab'
	});
	await EditorStorage.saveUserState('user-a', captureSessionCrdtEdits(right), {
		removedPageIds: [],
		writerId: 'right-tab'
	});

	const merged = (await EditorStorage.loadUserPage('user-a', 'page-a'))!;
	assert.match(merged.content, /from left/);
	assert.match(merged.content, /from right/);
	assert.equal(merged.syncStatus, 'dirty');
	const document = createPageDoc(merged.crdt);
	assert.equal(readPageText(document).content, merged.content);
	document.destroy();
	seed.destroy();
});

test('a tab saving its own synced page advances the stored server mark past its dirty draft', async () => {
	const doc = new Y.Doc({ gc: true });
	doc.clientID = 1;
	const serverAtZero = Y.encodeStateVector(doc);
	doc.getText('content').insert(0, 'draft');
	const session = createSession('user-a');
	const page = session.pages.find((entry) => entry.id === 'page-a')!;
	page.content = page.text = page.title = 'draft';
	page.syncStatus = 'dirty';
	page.crdt = { state: Y.encodeStateAsUpdate(doc), serverVector: serverAtZero, serverSeq: '0' };
	await EditorStorage.saveUserState('user-a', session, { removedPageIds: [], writerId: 'tab' });

	// The draft is pushed and a collaborator's update is pulled: the server is now at seq 2.
	const peer = new Y.Doc({ gc: true });
	peer.clientID = 2;
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
	peer.getText('content').insert(5, ' + peer');
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
	page.content = page.text = page.title = 'draft + peer';
	page.syncStatus = 'synced';
	page.crdt = {
		state: Y.encodeStateAsUpdate(doc),
		serverVector: Y.encodeStateVector(doc),
		serverSeq: '2'
	};
	await EditorStorage.saveUserState('user-a', session, { removedPageIds: [], writerId: 'tab' });

	const reloaded = (await EditorStorage.loadUserPage('user-a', 'page-a'))!;
	assert.equal(reloaded.crdt?.serverSeq, '2');
	assert.equal(reloaded.syncStatus, 'synced');
	assert.equal(reloaded.content, 'draft + peer');
	doc.destroy();
	peer.destroy();
});

test('a stale same-profile save of an unchanged CRDT page keeps the stored deletion', async () => {
	const doc = new Y.Doc({ gc: true });
	doc.getText('content').insert(0, 'shared');
	const base = createSession('user-a');
	const page = base.pages.find((entry) => entry.id === 'page-a')!;
	page.content = page.text = page.title = 'shared';
	page.syncStatus = 'synced';
	page.crdt = {
		state: Y.encodeStateAsUpdate(doc),
		serverVector: Y.encodeStateVector(doc),
		serverSeq: '1'
	};
	await EditorStorage.saveUserState('user-a', base);

	const deleting = (await EditorStorage.loadUserState('user-a'))!;
	const stale = (await EditorStorage.loadUserState('user-a'))!;
	const deleted = deleting.pages.find((entry) => entry.id === 'page-a')!;
	deleted.deletedAt = '2026-04-16T00:00:00.000Z';
	deleted.syncStatus = 'dirty';
	await EditorStorage.saveUserState('user-a', deleting, {
		removedPageIds: [],
		writerId: 'deleting-tab'
	});
	stale.pages.find((entry) => entry.id === 'page-b')!.content = 'beta edited';
	await EditorStorage.saveUserState('user-a', stale, { removedPageIds: [], writerId: 'stale-tab' });

	const saved = (await EditorStorage.loadUserPage('user-a', 'page-a'))!;
	assert.equal(saved.deletedAt, '2026-04-16T00:00:00.000Z');
	assert.equal(saved.syncStatus, 'dirty');
	doc.destroy();
});

test('a later shared-role grant replaces the stored role for a CRDT page', async () => {
	const doc = new Y.Doc({ gc: true });
	doc.getText('content').insert(0, 'shared');
	const session = createSession('user-a');
	const page = session.pages.find((entry) => entry.id === 'page-a')!;
	page.content = page.text = page.title = 'shared';
	page.syncStatus = 'synced';
	page.sharedRole = 'view';
	page.crdt = {
		state: Y.encodeStateAsUpdate(doc),
		serverVector: Y.encodeStateVector(doc),
		serverSeq: '1'
	};
	await EditorStorage.saveUserState('user-a', session, { removedPageIds: [], writerId: 'tab' });

	page.sharedRole = 'edit';
	await EditorStorage.saveUserState('user-a', session, { removedPageIds: [], writerId: 'tab' });

	assert.equal((await EditorStorage.loadUserPage('user-a', 'page-a'))?.sharedRole, 'edit');
	doc.destroy();
});

test('reload edits continue a stored dirty draft without creating a duplicate local copy', async () => {
	const initial = createSession('user-a');
	const page = initial.pages.find((entry) => entry.id === 'page-a')!;
	page.content = page.text = 'persisted offline draft';
	page.title = 'persisted offline draft';
	page.syncStatus = 'dirty';
	await EditorStorage.saveUserState('user-a', initial, {
		removedPageIds: [],
		writerId: 'previous-tab'
	});

	const reloaded = (await EditorStorage.loadUserState('user-a'))!;
	const editedPage = reloaded.pages.find((entry) => entry.id === 'page-a')!;
	editedPage.content = editedPage.text = 'persisted offline draft continued';
	editedPage.title = 'persisted offline draft continued';
	editedPage.syncStatus = 'dirty';
	await EditorStorage.saveUserState('user-a', reloaded, {
		removedPageIds: [],
		writerId: 'new-tab-instance'
	});

	const saved = (await EditorStorage.loadUserState('user-a'))!;
	assert.equal(saved.pages.length, initial.pages.length);
	assert.equal(
		saved.pages.find((entry) => entry.id === 'page-a')?.content,
		'persisted offline draft continued'
	);
});

test('session writes keep database pages missing from a stale tab snapshot', async () => {
	const base = createSession('user-a');
	await EditorStorage.saveUserState('user-a', base);
	const left = (await EditorStorage.loadUserState('user-a'))!;
	const right = (await EditorStorage.loadUserState('user-a'))!;
	left.pages.push(
		createPage('added in left tab', {
			id: 'page-left',
			userId: 'user-a',
			isEphemeral: false
		})
	);

	await EditorStorage.saveUserState('user-a', left, {
		removedPageIds: [],
		writerId: 'left-tab'
	});
	await EditorStorage.saveUserState('user-a', right, {
		removedPageIds: [],
		writerId: 'right-tab'
	});

	const saved = (await EditorStorage.loadUserState('user-a'))!;
	assert.equal(saved.pages.find((entry) => entry.id === 'page-left')?.content, 'added in left tab');
});

test('explicit page removals still delete selected local records', async () => {
	const session = createSession('user-a');
	await EditorStorage.saveUserState('user-a', session);
	const next = (await EditorStorage.loadUserState('user-a'))!;
	next.pages = next.pages.filter((page) => page.id !== 'page-a');
	await EditorStorage.saveUserState('user-a', next, { removedPageIds: ['page-a'] });
	assert.equal(await EditorStorage.loadUserPage('user-a', 'page-a'), null);
	assert.ok(await EditorStorage.loadUserPage('user-a', 'page-b'));
});

test('EditorStorage persists revision, edit generation and account-scoped feed cursor', async () => {
	const session = createSession('user-a');
	session.syncCursor = '9007199254740993';
	session.pages[0]!.serverRevision = 7;
	session.pages[0]!.editGeneration = 11;
	await EditorStorage.saveUserState('user-a', session);
	await EditorStorage.saveUserState('user-b', createSession('user-b'));
	const loaded = await EditorStorage.loadUserState('user-a');
	assert.equal(loaded?.syncCursor, '9007199254740993');
	assert.equal(loaded?.pages.find((p) => p.id === 'page-a')?.serverRevision, 7);
	assert.equal(loaded?.pages.find((p) => p.id === 'page-a')?.editGeneration, 11);
	assert.equal((await EditorStorage.loadUserState('user-b'))?.syncCursor, null);
});

test('EditorStorage saves and loads user-scoped state separately per account', async () => {
	await EditorStorage.saveUserState('user-a', createSession('user-a', 'page-a'));
	await EditorStorage.saveUserState('user-b', createSession('user-b', 'page-b'));

	assert.equal((await EditorStorage.loadUserState('user-a'))?.activePageId, 'page-a');
	assert.equal((await EditorStorage.loadUserState('user-b'))?.activePageId, 'page-b');
	assert.equal((await EditorStorage.loadUserState('user-a'))?.pages[0]?.userId, 'user-a');
	assert.equal((await EditorStorage.loadUserState('user-b'))?.pages[0]?.userId, 'user-b');
});

test('EditorStorage deletes all local data for one account without touching others', async () => {
	await EditorStorage.saveUserState('user-a', createSession('user-a', 'page-a'));
	await EditorStorage.saveUserState('user-b', createSession('user-b', 'page-b'));
	await EditorStorage.savePreferences('user-a', {
		themeMode: 'dark',
		spellcheckEnabled: false,
		countVisibility: 'pinned'
	});

	await EditorStorage.deleteUserData('user-a');

	assert.equal(await EditorStorage.loadUserState('user-a'), null);
	assert.deepEqual(await EditorStorage.loadPreferences('user-a'), DEFAULT_PREFERENCES);
	assert.equal((await EditorStorage.loadUserState('user-b'))?.activePageId, 'page-b');
});

test('EditorStorage loads a single page without requiring full session consumers', async () => {
	const session = createSession('user-a', 'page-a');
	await EditorStorage.saveUserState('user-a', session);

	const page = await EditorStorage.loadUserPage('user-a', 'page-b');
	assert.equal(page?.id, 'page-b');
	assert.equal(page?.content, 'beta');
	assert.equal(page?.userId, 'user-a');
	assert.equal(page?.isEphemeral, false);
});

test('EditorStorage keeps page lookups in sync after hard removals are saved', async () => {
	const session = createSession(ANONYMOUS_USERID, 'page-a');
	await EditorStorage.saveAnonymousState(session);
	await EditorStorage.saveAnonymousState({
		activePageId: 'page-a',
		pages: [session.pages[0]!]
	});

	const deletedPage = await EditorStorage.loadAnonymousPage('page-b');
	assert.equal(deletedPage, null);
});

test('EditorStorage preserves ephemeral placeholders', async () => {
	const session: EditorSession = {
		activePageId: 'page-a',
		pages: [createPage('', { id: 'page-a', userId: ANONYMOUS_USERID, isEphemeral: true })]
	};
	await EditorStorage.saveAnonymousState(session);

	const loaded = await EditorStorage.loadAnonymousState();
	assert.equal(loaded.pages[0]?.isEphemeral, true);
});

test('EditorStorage preserves selection offsets across local session reloads', async () => {
	const session = createSession('user-a', 'page-b');
	session.pages[1]!.selectionStart = 2;
	session.pages[1]!.selectionEnd = 4;

	await EditorStorage.saveUserState('user-a', session);

	const loaded = await EditorStorage.loadUserState('user-a');
	assert.equal(loaded?.activePageId, 'page-b');
	assert.equal(loaded?.pages[0]?.id, 'page-b');
	assert.equal(loaded?.pages[0]?.selectionStart, 2);
	assert.equal(loaded?.pages[0]?.selectionEnd, 4);
});

test('EditorStorage returns default preferences when no settings are stored', async () => {
	assert.deepEqual(await EditorStorage.loadPreferences(ANONYMOUS_USERID), DEFAULT_PREFERENCES);
});

test('EditorStorage saves and loads preferences through settings records', async () => {
	await EditorStorage.savePreferences('user-a', {
		themeMode: 'dark',
		spellcheckEnabled: false,
		countVisibility: 'pinned'
	});

	assert.deepEqual(await EditorStorage.loadPreferences('user-a'), {
		themeMode: 'dark',
		spellcheckEnabled: false,
		countVisibility: 'pinned'
	});
});

test('EditorStorage tracks whether an account has been prompted to import anonymous data', async () => {
	assert.equal(await EditorStorage.hasPromptedForAnonymousImport('user-a'), false);

	await EditorStorage.markPromptedForAnonymousImport('user-a');
	await EditorStorage.markPromptedForAnonymousImport('user-a');

	assert.equal(await EditorStorage.hasPromptedForAnonymousImport('user-a'), true);
	assert.equal(await EditorStorage.hasPromptedForAnonymousImport('user-b'), false);
});

function documentOf(text: string, serverSeq = '1') {
	const doc = new Y.Doc({ gc: true });
	doc.clientID = 0;
	doc.getText('content').insert(0, text);
	const crdt = {
		state: Y.encodeStateAsUpdate(doc),
		serverVector: Y.encodeStateVector(doc),
		serverSeq
	};
	doc.destroy();
	return crdt;
}

function edit(session: EditorSession, id: string, text: string) {
	const page = session.pages.find((entry) => entry.id === id)!;
	page.content = page.text = page.title = text;
	page.syncStatus = 'dirty';
	page.editGeneration = (page.editGeneration ?? 0) + 1;
}

test('a tab holding a page as plain text cannot replace its stored document or unsent edits', async () => {
	// Regression for the stale-tab overwrite: tab B seeded the page and has an unsent edit,
	// tab A still holds it without a document and saves.
	const base = createSession('user-a');
	await EditorStorage.saveUserState('user-a', base);
	const stale = (await EditorStorage.loadUserState('user-a'))!;
	const seeded = (await EditorStorage.loadUserState('user-a'))!;
	seeded.pages.find((entry) => entry.id === 'page-a')!.crdt = documentOf('alpha');
	edit(seeded, 'page-a', 'alpha plus B-UNSENT');
	await EditorStorage.saveUserState('user-a', captureSessionCrdtEdits(seeded), {
		removedPageIds: [],
		writerId: 'tab-b'
	});

	edit(stale, 'page-a', 'alpha plus A');
	await EditorStorage.saveUserState('user-a', stale, { removedPageIds: [], writerId: 'tab-a' });

	const saved = (await EditorStorage.loadUserPage('user-a', 'page-a'))!;
	assert.equal(saved.content, 'alpha plus B-UNSENT');
	assert.ok(saved.crdt, 'the stored document stays');
	assert.equal(saved.syncStatus, 'dirty');
});

test('a stale save without a document does not revert a sibling edit to another page', async () => {
	const base = createSession('user-a');
	for (const page of base.pages) page.crdt = documentOf(page.content);
	await EditorStorage.saveUserState('user-a', base);
	const left = (await EditorStorage.loadUserState('user-a'))!;
	const stale = (await EditorStorage.loadUserState('user-a'))!;
	edit(left, 'page-a', 'alpha edited in the other tab');
	await EditorStorage.saveUserState('user-a', captureSessionCrdtEdits(left), {
		removedPageIds: [],
		writerId: 'left'
	});

	// The stale tab only switches pages.
	stale.activePageId = 'page-b';
	await EditorStorage.saveUserState('user-a', stale, { removedPageIds: [], writerId: 'stale' });

	assert.equal(
		(await EditorStorage.loadUserPage('user-a', 'page-a'))?.content,
		'alpha edited in the other tab'
	);
});

test('pages start as documents on the same base in every tab, so edits to their text merge', async () => {
	const first = createSession('user-a');
	const second = createSession('user-a');
	for (const session of [first, second]) {
		for (const page of session.pages) page.crdt = bootstrapPageCrdt(page);
	}
	assert.deepEqual(
		first.pages[0]!.crdt!.state,
		second.pages[0]!.crdt!.state,
		'the same text gives the same document'
	);
	edit(first, 'page-a', 'alpha one');
	edit(second, 'page-a', 'alpha two');
	await EditorStorage.saveUserState('user-a', captureSessionCrdtEdits(first), {
		removedPageIds: [],
		writerId: 'first'
	});
	await EditorStorage.saveUserState('user-a', captureSessionCrdtEdits(second), {
		removedPageIds: [],
		writerId: 'second'
	});

	const saved = (await EditorStorage.loadUserPage('user-a', 'page-a'))!;
	assert.equal(saved.content.match(/alpha/g)?.length, 1, 'the base text is not added twice');
	assert.match(saved.content, /one/);
	assert.match(saved.content, /two/);
});

test('documents built on different bases are never merged: the later text becomes a copy', async () => {
	const stored = createSession('user-a');
	stored.pages[0]!.crdt = bootstrapPageCrdt({ id: 'page-a', content: 'alpha', title: 'A' });
	await EditorStorage.saveUserState('user-a', stored);

	const other = createSession('user-a');
	const page = other.pages[0]!;
	page.content = page.text = 'alpha from another base';
	page.crdt = bootstrapPageCrdt({ id: 'page-a', content: page.content, title: 'A' });
	page.syncStatus = 'dirty';
	const result = await EditorStorage.saveUserState('user-a', other, {
		removedPageIds: [],
		writerId: 'other'
	});

	assert.equal((await EditorStorage.loadUserPage('user-a', 'page-a'))?.content, 'alpha');
	assert.equal(result.forkedIds.length, 1);
	const copy = (await EditorStorage.loadUserPage('user-a', result.forkedIds[0]!))!;
	assert.equal(copy.content, 'alpha from another base');
	assert.equal(copy.syncStatus, 'dirty');
	assert.match(copy.title, /Local conflict/);
});

test('a sync pass that adopts the server document replaces the local one and keeps newer tab text', async () => {
	const stored = createSession('user-a');
	const local = bootstrapPageCrdt({ id: 'page-a', content: 'alpha', title: 'A' });
	stored.pages[0]!.crdt = local;
	await EditorStorage.saveUserState('user-a', stored);

	const synced = createSession('user-a');
	const page = synced.pages[0]!;
	page.crdt = documentOf('alpha');
	page.syncStatus = 'synced';
	const adoption = { pageId: 'page-a', fromLineage: local.lineage!, fromContent: 'alpha' };
	const result = await EditorStorage.saveUserState('user-a', synced, {
		removedPageIds: [],
		adoptions: [adoption]
	});
	const adopted = (await EditorStorage.loadUserPage('user-a', 'page-a'))!;
	assert.equal(result.forkedIds.length, 0);
	assert.equal(adopted.crdt?.lineage, undefined);
	assert.equal(adopted.syncStatus, 'synced');

	// Another tab typed into the old document while the pass ran: its text is kept as a copy.
	const typed = createSession('user-a');
	typed.pages[0]!.crdt = local;
	typed.pages[0]!.content = typed.pages[0]!.text = 'alpha typed meanwhile';
	await EditorStorage.resetForTests();
	await EditorStorage.saveUserState('user-a', typed);
	const again = await EditorStorage.saveUserState('user-a', synced, {
		removedPageIds: [],
		adoptions: [adoption]
	});
	assert.equal(again.forkedIds.length, 1);
	const kept = (await EditorStorage.loadUserPage('user-a', again.forkedIds[0]!))!;
	assert.equal(kept.content, 'alpha typed meanwhile');
});

test('an unsent document edit is still pending after a sibling tab saves a synced mark', async () => {
	const doc = new Y.Doc({ gc: true });
	const stored = createSession('user-a');
	stored.pages[0]!.crdt = {
		state: Y.encodeStateAsUpdate(doc),
		serverVector: Y.encodeStateVector(doc),
		serverSeq: '1'
	};
	await EditorStorage.saveUserState('user-a', stored);
	const tab = (await EditorStorage.loadUserState('user-a'))!;
	edit(tab, 'page-a', 'typed offline');
	await EditorStorage.saveUserState('user-a', captureSessionCrdtEdits(tab), {
		removedPageIds: [],
		writerId: 'typing'
	});
	const clean = (await EditorStorage.loadUserState('user-a'))!;
	await EditorStorage.saveUserState('user-a', clean, { removedPageIds: [], writerId: 'clean' });

	const saved = (await EditorStorage.loadUserPage('user-a', 'page-a'))!;
	assert.equal(saved.content, 'typed offline');
	assert.ok(hasPendingChanges(createPageDoc(saved.crdt), saved.crdt!));
	doc.destroy();
});

test('a failed indexedDB.open is tried again by the next read or write', async () => {
	let opens = 0;
	const target = globalThis as unknown as { indexedDB?: unknown };
	const original = target.indexedDB;
	target.indexedDB = {
		open() {
			opens += 1;
			const request: Record<string, unknown> = {};
			queueMicrotask(() => {
				request.error = new Error('UnknownError (simulated transient failure)');
				(request.onerror as () => void)();
			});
			return request;
		}
	};
	try {
		EditorStorage.resetForTests();
		await assert.rejects(EditorStorage.loadUserState('user-a'));
		await assert.rejects(EditorStorage.loadUserState('user-a'));
		assert.equal(opens, 2, 'each call opened the database again');
	} finally {
		if (original === undefined) delete target.indexedDB;
		else target.indexedDB = original;
		EditorStorage.resetForTests();
	}
});

// An older version of the app merges documents without keeping the name of their base, and
// writes records without the format stamp. These cover what a newer tab must then do.

test('a document whose base lost its name by an older version still merges with its own base', async () => {
	const stored = createSession('user-a');
	const based = bootstrapPageCrdt({ id: 'page-a', content: 'alpha', title: 'A' });
	stored.pages[0]!.crdt = based;
	stored.pages[0]!.content = stored.pages[0]!.text = 'alpha';
	await EditorStorage.saveUserState('user-a', stored);

	// What an older tab writes back after merging: the same changes, the base unnamed.
	const rewritten = createSession('user-a');
	const unnamed = { ...based, lineage: undefined };
	delete (unnamed as { lineage?: string }).lineage;
	rewritten.pages[0]!.crdt = unnamed;
	rewritten.pages[0]!.content = rewritten.pages[0]!.text = 'alpha';
	const result = await EditorStorage.saveUserState('user-a', rewritten, {
		removedPageIds: [],
		writerId: 'older'
	});

	assert.deepEqual(result.forkedIds, [], 'no conflict copy for the same base');
	const saved = (await EditorStorage.loadUserPage('user-a', 'page-a'))!;
	assert.equal(saved.content, 'alpha');
	assert.equal(saved.crdt?.lineage, based.lineage, 'the base keeps its name');
});

test('a stored page that lost the document, its changes, or its stamp is behind the tab that has them', () => {
	const doc = new Y.Doc({ gc: true });
	doc.getText('content').insert(0, 'kept');
	const full = {
		state: Y.encodeStateAsUpdate(doc),
		serverVector: Y.encodeStateVector(new Y.Doc()),
		serverSeq: '0'
	};
	const older = new Y.Doc({ gc: true });
	older.clientID = doc.clientID;
	older.getText('content').insert(0, 'ke');
	const fewer = { ...full, state: Y.encodeStateAsUpdate(older) };
	const page = (crdt: typeof full | undefined, format: number | undefined) => ({
		...createPage('kept', { id: 'p', userId: 'u', isEphemeral: false }),
		...(crdt && { crdt }),
		...(format !== undefined && { format })
	});

	assert.equal(
		storedPageBehind(page(full, LOCAL_RECORD_FORMAT), page(full, LOCAL_RECORD_FORMAT)),
		false
	);
	assert.equal(
		storedPageBehind(page(undefined, LOCAL_RECORD_FORMAT), page(full, LOCAL_RECORD_FORMAT)),
		true,
		'document replaced by text'
	);
	assert.equal(
		storedPageBehind(page(fewer, LOCAL_RECORD_FORMAT), page(full, LOCAL_RECORD_FORMAT)),
		true,
		'changes missing'
	);
	assert.equal(
		storedPageBehind(page(full, undefined), page(full, LOCAL_RECORD_FORMAT)),
		true,
		'stamp lost'
	);
	assert.equal(
		storedPageBehind(page(full, LOCAL_RECORD_FORMAT), page(undefined, undefined)),
		false,
		'nothing to restore'
	);
	doc.destroy();
	older.destroy();
});

test('every record this version writes carries the format stamp', async () => {
	await EditorStorage.saveUserState('user-a', createSession('user-a'));
	const page = (await EditorStorage.loadUserPage('user-a', 'page-a'))!;
	assert.equal(page.format, LOCAL_RECORD_FORMAT);
});
