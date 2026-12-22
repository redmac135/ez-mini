import test from 'node:test';
import assert from 'node:assert/strict';
import {
	ROOT_FOLDER,
	SHARED_FOLDER,
	createFolder,
	deleteFolder,
	emptyFolders,
	folderContents,
	folderList,
	folderOfPage,
	mergeRemote,
	pagesInFolder,
	pendingFolders,
	pendingPlacements,
	placePage,
	readFolderState,
	renameFolder
} from '../src/lib/blank/folders.ts';

// Issue #52: one level of folders, each account's own, synced between its devices. A page is
// in one folder at most; a page shared with you always stays in Shared with me.

const T1 = '2026-12-22T10:00:00.000Z';
const T2 = '2026-12-22T11:00:00.000Z';
const T3 = '2026-12-22T12:00:00.000Z';
const WORK = '11111111-1111-4111-8111-111111111111';
const RECIPES = '22222222-2222-4222-8222-222222222222';
const HOME = '33333333-3333-4333-8333-333333333333';

function sample() {
	let state = createFolder(emptyFolders(), { id: WORK, name: ' Work ' }, T1);
	state = createFolder(state, { id: RECIPES, name: 'recipes' }, T1);
	state = createFolder(state, { id: HOME, name: 'Home 10' }, T1);
	return state;
}

const pages = [
	{ id: 'a', access: 'owner', editedAt: '2026-12-20T09:00:00Z' },
	{ id: 'b', access: 'owner', editedAt: '2026-12-22T09:00:00Z' },
	{ id: 'c', access: 'edit', editedAt: '2026-12-21T09:00:00Z' },
	{ id: 'd', access: 'view', link: { path: '/x' }, editedAt: '2026-12-19T09:00:00Z' },
	{ id: 'e', access: 'owner', editedAt: '2026-12-21T12:00:00Z' }
];
const edited = (page: (typeof pages)[number]) => page.editedAt;
const ids = (list: { id: string }[]) => list.map((page) => page.id);

test('folders sort by name and pages by their last edit', () => {
	const state = sample();
	assert.deepEqual(
		folderList(state).map((folder) => folder.name),
		['Home 10', 'recipes', 'Work']
	);
	assert.deepEqual(ids(pagesInFolder(state, pages, ROOT_FOLDER, edited)), ['b', 'e', 'a']);
});

test('a page is in one folder, and a shared page stays in Shared with me too', () => {
	let state = placePage(sample(), 'a', WORK, T2);
	state = placePage(state, 'e', WORK, T2);
	state = placePage(state, 'c', WORK, T2);
	state = placePage(state, 'a', RECIPES, T3);
	assert.equal(folderOfPage(state, 'a'), RECIPES, 'filing again moves the page');
	assert.deepEqual(ids(pagesInFolder(state, pages, WORK, edited)), ['e', 'c']);
	assert.deepEqual(ids(pagesInFolder(state, pages, RECIPES, edited)), ['a']);
	assert.deepEqual(ids(pagesInFolder(state, pages, ROOT_FOLDER, edited)), ['b']);
	assert.deepEqual(ids(pagesInFolder(state, pages, SHARED_FOLDER, edited)), ['c', 'd']);
});

test('deleting a folder names what it deletes, and empties it everywhere', () => {
	let state = placePage(sample(), 'a', WORK, T2);
	state = placePage(state, 'c', WORK, T2);
	const contents = folderContents(state, pages, WORK);
	assert.deepEqual(ids(contents.deleted), ['a'], 'your own pages are deleted');
	assert.deepEqual(ids(contents.unfiled), ['c'], 'a shared page only leaves the folder');

	state = deleteFolder(state, WORK, T3);
	assert.deepEqual(
		folderList(state).map((folder) => folder.name),
		['Home 10', 'recipes']
	);
	assert.equal(folderOfPage(state, 'c'), null);
	assert.equal(state.placements.c!.pending, true, 'the unfiling syncs too');
	assert.equal(state.folders[WORK]!.deletedAt, T3, 'the delete is a tombstone that syncs');
});

test('a page filed in a folder deleted on another device is in no folder', () => {
	let state = placePage(sample(), 'b', HOME, T2);
	state = mergeRemote(state, {
		folders: [
			{
				id: HOME,
				name: 'Home 10',
				created_at: T1,
				updated_at: T3,
				sync_updated_at: T3,
				deleted_at: T3
			}
		],
		placements: []
	});
	assert.equal(folderOfPage(state, 'b'), null);
	assert.deepEqual(ids(pagesInFolder(state, pages, ROOT_FOLDER, edited)), ['b', 'e', 'a']);
});

test('changes are pending until the server has them, and the newer change wins', () => {
	let state = renameFolder(sample(), WORK, 'Job', T2);
	state = placePage(state, 'a', WORK, T2);
	assert.equal(pendingFolders(state).length, 3);
	assert.equal(pendingPlacements(state).length, 1);

	// The server echoes the rename: it stops pending.
	state = mergeRemote(state, {
		folders: [
			{
				id: WORK,
				name: 'Job',
				created_at: T1,
				updated_at: T2,
				sync_updated_at: '2026-12-22T11:00:01.000Z',
				deleted_at: null
			}
		],
		placements: [{ page_id: 'a', folder_id: null, updated_at: T1, sync_updated_at: T1 }]
	});
	assert.equal(state.folders[WORK]!.pending, false);
	assert.equal(state.placements.a!.folderId, WORK, 'an older filing from the server loses');
	assert.equal(state.placements.a!.pending, true);
	assert.equal(state.cursor, '2026-12-22T11:00:01.000Z');

	// A newer rename from another device replaces this one.
	state = mergeRemote(state, {
		folders: [
			{
				id: WORK,
				name: 'Office',
				created_at: T1,
				updated_at: T3,
				sync_updated_at: T3,
				deleted_at: null
			}
		],
		placements: []
	});
	assert.equal(state.folders[WORK]!.name, 'Office');
});

test('stored state is read safely, and blank names are refused', () => {
	assert.deepEqual(readFolderState(null), emptyFolders());
	assert.deepEqual(readFolderState({ folders: { x: { nope: 1 } } }).folders, {});
	assert.deepEqual(createFolder(emptyFolders(), { id: WORK, name: '   ' }, T1).folders, {});
	const long = createFolder(emptyFolders(), { id: WORK, name: 'x'.repeat(200) }, T1);
	assert.equal(long.folders[WORK]!.name.length, 80);
});
