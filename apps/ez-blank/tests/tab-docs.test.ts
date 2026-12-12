import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { createPage, updatePageState, type EditorPage } from '../src/lib/editor/core/session.ts';
import { EditorStorage } from '../src/lib/editor/persistence/storage.ts';
import { createTabDocs } from '../src/lib/editor/collab/tab-docs.ts';
import {
	bootstrapPageCrdt,
	createPageDoc,
	hasBootstrapBase,
	isBootstrapClient,
	readPageText
} from '../src/lib/editor/collab/page-doc.ts';

const USER = 'user-a';
const PAGE = 'page-a';

test.beforeEach(() => EditorStorage.resetForTests());

function newPage(content = '') {
	const page = createPage(content, { id: PAGE, userId: USER, isEphemeral: false });
	page.syncStatus = 'synced';
	return page;
}

/** What the editor reports for one keystroke at the end of the text. */
function type(page: EditorPage, text: string): EditorPage {
	const next = page.content + text;
	return updatePageState(page, {
		text: next,
		selectionStart: next.length,
		selectionEnd: next.length
	});
}

/** A tab's save path: record the edit in the tab's document, then store it. */
async function save(tab: ReturnType<typeof createTabDocs>, page: EditorPage, writerId: string) {
	const captured = tab.capture(tab.ensure(page));
	await EditorStorage.saveUserState(
		USER,
		{ pages: [captured], activePageId: captured.id },
		{ removedPageIds: [], writerId }
	);
	return captured;
}

test('a page without a document gets one built from its text, the same in every tab', () => {
	const left = createTabDocs({ writerId: 'left' });
	const right = createTabDocs({ writerId: 'right' });
	const page = newPage('alpha');
	assert.deepEqual(left.ensure(page).crdt!.state, right.ensure(page).crdt!.state);
	assert.equal(
		left.ensure(newPage('')).crdt!.lineage,
		undefined,
		'an empty page uses the empty base'
	);
});

test('two tabs typing into one page both keep every character, and the base text appears once', async () => {
	const base = newPage('alpha');
	const leftTab = createTabDocs({ writerId: 'left' });
	const rightTab = createTabDocs({ writerId: 'right' });
	// Each tab builds the page's document from its text before the first keystroke.
	let left = leftTab.ensure(base);
	let right = rightTab.ensure(base);
	// Neither tab hears about the other's edits: the worst case for a stale tab.
	for (const ch of 'LLLL') {
		left = type(left, ch);
		left = await save(leftTab, left, 'left');
	}
	for (const ch of 'RRRR') {
		right = type(right, ch);
		right = await save(rightTab, right, 'right');
	}
	const stored = (await EditorStorage.loadUserPage(USER, PAGE))!;
	assert.equal(stored.content.match(/alpha/g)?.length, 1);
	assert.equal(stored.content.match(/L/g)?.length, 4);
	assert.equal(stored.content.match(/R/g)?.length, 4);
});

test('every keystroke in a tab is written by one client, not one per keystroke', async () => {
	const tab = createTabDocs({ writerId: 'tab' });
	let page = tab.ensure(newPage(''));
	for (let index = 0; index < 300; index += 1) {
		page = type(page, 'x');
		page = tab.capture(tab.ensure(page));
	}
	const doc = createPageDoc(page.crdt);
	assert.equal(readPageText(doc).content.length, 300);
	assert.equal(Y.decodeStateVector(Y.encodeStateVector(doc)).size, 1);
	doc.destroy();
});

test('a stored copy merged into a tab keeps the text the tab typed after the copy was read', async () => {
	const tab = createTabDocs({ writerId: 'mine' });
	const other = createTabDocs({ writerId: 'other' });
	let mine = tab.ensure(newPage('note'));
	mine = tab.capture(type(mine, ' mine1'));
	await save(tab, mine, 'mine');

	// The other tab writes; this tab reads that copy, and types again before applying it.
	const theirs = type(other.ensure(newPage('note')), ' theirs');
	await save(other, theirs, 'other');
	const read = (await EditorStorage.loadUserPage(USER, PAGE))!;
	mine = tab.capture(type(mine, ' mine2'));
	const absorbed = tab.absorb(read, mine);

	assert.match(absorbed.content, /mine1/);
	assert.match(absorbed.content, /mine2/);
	assert.match(absorbed.content, /theirs/);
	assert.equal(absorbed.content.match(/note/g)?.length, 1);
});

test('a tab keeps its caret on the same text when a stored copy adds text before it', async () => {
	const tab = createTabDocs({ writerId: 'mine' });
	const other = createTabDocs({ writerId: 'other' });
	const base = newPage('hello world');
	const mine = tab.capture(
		tab.ensure({ ...base, selectionStart: 11, selectionEnd: 11, syncStatus: 'dirty' })
	);
	await save(other, type(other.ensure({ ...base }), '!'), 'other');
	await save(tab, mine, 'mine');
	const stored = (await EditorStorage.loadUserPage(USER, PAGE))!;
	const withPrefix = { ...stored, content: stored.content };
	const caretBefore = { ...mine, selectionStart: 5, selectionEnd: 5 };
	const absorbed = tab.absorb(withPrefix, caretBefore);
	assert.equal(absorbed.content.slice(0, absorbed.selectionStart), 'hello');
});

test('capturing an unchanged page hands back the same page', () => {
	const tab = createTabDocs({ writerId: 'tab' });
	const captured = tab.capture(type(tab.ensure(newPage('a')), 'b'));
	assert.equal(tab.capture(captured), captured);
});

test('a stored document on another base replaces the one in the tab, which continues on it', () => {
	const tab = createTabDocs({ writerId: 'tab' });
	const mine = tab.capture(type(tab.ensure(newPage('base one')), '!'));
	const stored = {
		...newPage('base two'),
		crdt: bootstrapPageCrdt({ id: PAGE, content: 'base two', title: 'base two' })
	};
	const absorbed = tab.absorb(stored, mine);
	assert.equal(absorbed.content, 'base two');
	assert.equal(absorbed.crdt, stored.crdt);
	const next = tab.capture(type(absorbed, '?'));
	assert.equal(readPageText(createPageDoc(next.crdt)).content, 'base two?');
});

test('a tab still on the old base after a sibling adopted the server document makes no copy per save', async () => {
	const tabA = createTabDocs({ writerId: 'a' });
	const tabB = createTabDocs({ writerId: 'b' });
	let a = tabA.ensure(newPage('seed'));
	let b = tabB.ensure(newPage('seed'));
	const fromLineage = a.crdt!.lineage!;
	// Tab B types while tab A's sync pass, which started from 'seed', is on its way.
	b = await save(tabB, type(b, ' b1'), 'b');

	// Tab A's pass replaces the page's document with the server's, built from the text it sent.
	const server = new Y.Doc({ gc: true });
	server.clientID = 0;
	server.getText('content').insert(0, 'seed');
	a = {
		...a,
		crdt: {
			state: Y.encodeStateAsUpdate(server),
			serverVector: Y.encodeStateVector(server),
			serverSeq: '1'
		}
	};
	server.destroy();
	tabA.reset(PAGE);
	await EditorStorage.saveUserState(
		USER,
		{ pages: [a], activePageId: PAGE },
		{
			removedPageIds: [],
			writerId: 'a',
			adoptions: [{ pageId: PAGE, fromLineage, fromContent: 'seed' }]
		}
	);

	// Tab B hears of it, takes the stored page in, and keeps typing.
	b = tabB.absorb((await EditorStorage.loadUserPage(USER, PAGE))!, b);
	for (const word of [' b2', ' b3', ' b4']) b = await save(tabB, type(b, word), 'b');

	const state = (await EditorStorage.loadUserState(USER))!;
	const pages = state.pages.filter((page) => page.deletedAt === null);
	const copies = pages.filter((page) => /Local conflict/.test(page.title));
	assert.ok(copies.length <= 1, `${copies.length} copies of the same tab's text`);
	const all = pages.map((page) => page.content).join('\n');
	for (const word of ['b1', 'b2', 'b3', 'b4']) assert.match(all, new RegExp(word));
	assert.equal((await EditorStorage.loadUserPage(USER, PAGE))!.content, 'seed b2 b3 b4');
});

test('a tab never reuses a client ID for a different change after its page state is replaced', async () => {
	const tab = createTabDocs({ writerId: 'tab' });
	let page = tab.capture(type(tab.ensure(newPage('')), 'one'));
	const stale = page.crdt!;
	page = tab.capture(type(page, ' two'));
	// Something hands the tab an older state of the page; its own later edits must not collide.
	page = tab.capture(tab.ensure({ ...page, crdt: stale }));
	page = tab.capture(type(page, ' three'));
	const doc = createPageDoc(page.crdt);
	assert.equal(readPageText(doc).content, 'one two three');
	doc.destroy();
});

test('documents a tab writes to never use the client IDs reserved for bases built from text', () => {
	for (let index = 0; index < 3000; index += 1) {
		const doc = createPageDoc();
		assert.equal(isBootstrapClient(doc.clientID), false);
		doc.destroy();
	}
	const based = bootstrapPageCrdt({ id: PAGE, content: 'base text', title: 'base text' });
	const doc = createPageDoc(based);
	const clients = [...Y.decodeStateVector(Y.encodeStateVector(doc)).keys()];
	assert.equal(clients.length, 1);
	assert.equal(isBootstrapClient(clients[0]!), true);
	doc.destroy();
});

test('a document built from text is still recognised after an older version erased its base name', () => {
	const based = bootstrapPageCrdt({ id: PAGE, content: 'base text', title: 'base text' });
	assert.equal(hasBootstrapBase(based), true);
	const unnamed = { ...based };
	delete (unnamed as { lineage?: string }).lineage;
	assert.equal(hasBootstrapBase(unnamed), true, 'recognised by its changes');

	// A document that grew from the server's seed or from an empty page is not.
	const seed = new Y.Doc({ gc: true });
	seed.clientID = 0;
	seed.getText('content').insert(0, 'from the server');
	const fromServer = { ...based, state: Y.encodeStateAsUpdate(seed) };
	delete (fromServer as { lineage?: string }).lineage;
	assert.equal(hasBootstrapBase(fromServer), false);
	const tab = createTabDocs({ writerId: 'tab' });
	const typed = tab.capture(type(tab.ensure(newPage('')), 'typed on an empty page'));
	assert.equal(hasBootstrapBase(typed.crdt!), false);
	seed.destroy();
});
