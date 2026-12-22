import test from 'node:test';
import assert from 'node:assert/strict';
import {
	ROOT_FOLDER,
	SHARED_FOLDER,
	childFolders,
	createFolder,
	deleteFolder,
	emptyFolders,
	folderOfPage,
	folderPath,
	folderTree,
	mergeRemote,
	pagesInFolder,
	pendingFolders,
	pendingPlacements,
	placePage,
	readFolderState,
	renameFolder
} from '../src/lib/blank/folders.ts';

// Issue #52: folders for pages, each account's own, synced between its devices.

const T1 = '2026-12-22T10:00:00.000Z';
const T2 = '2026-12-22T11:00:00.000Z';
const T3 = '2026-12-22T12:00:00.000Z';
const WORK = '11111111-1111-4111-8111-111111111111';
const PROJECTS = '22222222-2222-4222-8222-222222222222';
const HOME = '33333333-3333-4333-8333-333333333333';

function sample() {
	let state = createFolder(emptyFolders(), { id: WORK, name: ' Work ', parentId: null }, T1);
	state = createFolder(state, { id: PROJECTS, name: 'Projects', parentId: WORK }, T1);
	state = createFolder(state, { id: HOME, name: 'Home', parentId: null }, T1);
	return state;
}

const pages = [
	{ id: 'a', access: 'owner' },
	{ id: 'b', access: 'owner' },
	{ id: 'c', access: 'edit' },
	{ id: 'd', access: 'view', link: { path: '/x' } }
];

test('folders nest, sort by name and list their pages', () => {
	let state = sample();
	assert.deepEqual(
		folderTree(state).map(({ folder, depth }) => [folder.name, depth]),
		[
			['Home', 0],
			['Work', 0],
			['Projects', 1]
		]
	);
	state = placePage(state, 'a', PROJECTS, T2);
	state = placePage(state, 'c', HOME, T2);
	const ids = (folder: string) => pagesInFolder(state, pages, folder).map((page) => page.id);
	assert.deepEqual(ids(ROOT_FOLDER), ['b']);
	assert.deepEqual(ids(SHARED_FOLDER), ['d'], 'a shared page shows in Shared with me until filed');
	assert.deepEqual(ids(PROJECTS), ['a']);
	assert.deepEqual(ids(HOME), ['c']);
	assert.deepEqual(
		folderPath(state, PROJECTS).map((folder) => folder.name),
		['Work', 'Projects']
	);
});

test('deleting a folder moves what was in it up to its parent', () => {
	let state = placePage(sample(), 'a', PROJECTS, T2);
	state = deleteFolder(state, WORK, T3);
	assert.deepEqual(
		childFolders(state, null).map((folder) => folder.name),
		['Home', 'Projects']
	);
	state = deleteFolder(state, PROJECTS, T3);
	assert.equal(folderOfPage(state, 'a'), null);
	assert.deepEqual(
		pagesInFolder(state, pages, ROOT_FOLDER).map((page) => page.id),
		['a', 'b']
	);
});

test('a loop between two devices shows both folders instead of losing them', () => {
	let state = sample();
	state = mergeRemote(state, {
		folders: [
			{
				id: WORK,
				parent_id: PROJECTS,
				name: 'Work',
				created_at: T1,
				updated_at: T2,
				sync_updated_at: T2,
				deleted_at: null
			}
		],
		placements: []
	});
	const names = folderTree(state).map(({ folder }) => folder.name);
	assert.ok(names.includes('Work') && names.includes('Projects'), names.join(','));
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
				parent_id: null,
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
				parent_id: null,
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
	const state = createFolder(emptyFolders(), { id: WORK, name: '   ', parentId: null }, T1);
	assert.deepEqual(state.folders, {});
	assert.equal(
		createFolder(emptyFolders(), { id: WORK, name: 'x'.repeat(200), parentId: null }, T1).folders[
			WORK
		]!.name.length,
		80
	);
});
