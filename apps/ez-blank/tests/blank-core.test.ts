import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { createMemoryStore, type LocalStore } from '../src/lib/blank/local-store';
import { createMemoryHub } from '../src/lib/blank/tab-bus';
import { createMemoryLocks, type Locks } from '../src/lib/blank/locks';
import { Workspace } from '../src/lib/blank/workspace';
import { AccountSync } from '../src/lib/blank/sync';
import { FakeBlankServer } from './support/fake-blank-server';

/** Lets bus messages (delivered on a timer) and storage writes settle. */
async function settle(rounds = 4) {
	for (let index = 0; index < rounds; index += 1) {
		await new Promise((resolve) => setTimeout(resolve, 2));
	}
}

interface Tab {
	ws: Workspace;
	sync: AccountSync;
	close(): void;
}

/** One browser profile: a shared store, tab bus and locks, and any number of tabs. */
function device(server: FakeBlankServer | null, userId: string) {
	const store: LocalStore = createMemoryStore();
	const hub = createMemoryHub();
	const locks: Locks = createMemoryLocks();
	const tabs: Tab[] = [];
	const gone: string[] = [];
	function tab(scope = userId): Tab {
		const tabId = crypto.randomUUID();
		const bus = hub.connect();
		const ws = new Workspace({ scope, store, bus, tabId, onGone: (id) => gone.push(id) });
		const sync = new AccountSync({
			scope,
			store,
			bus,
			tabId,
			locks,
			api: server && scope !== 'anonymous' ? server.api(userId) : null,
			linkApi: (link) => server!.linkApi(link),
			deliver: (message) => ws.receive(message)
		});
		const entry = {
			ws,
			sync,
			close() {
				sync.stop();
				ws.destroy();
				bus.close();
			}
		};
		tabs.push(entry);
		return entry;
	}
	return {
		store,
		locks,
		tab,
		gone,
		closeAll() {
			for (const entry of tabs) entry.close();
		}
	};
}

function type(ws: Workspace, id: string, text: string) {
	assert.ok(ws.edit(id, { text, selectionStart: text.length, selectionEnd: text.length }));
}

/** Inserts at an index of the page text, as typing there would. */
function insertAt(ws: Workspace, id: string, index: number, value: string) {
	const content = ws.page(id)!.content;
	type(ws, id, content.slice(0, index) + value + content.slice(index));
}

test('an edit is stored on the device and survives a new tab', async () => {
	const phone = device(null, 'anonymous');
	const first = phone.tab('anonymous');
	await first.ws.hydrate();
	const id = first.ws.createDraft();
	type(first.ws, id, 'Hello offline world');
	await first.ws.flush();
	first.close();

	const second = phone.tab('anonymous');
	await second.ws.hydrate();
	assert.equal(second.ws.page(id)?.content, 'Hello offline world');
	assert.equal(second.ws.page(id)?.title, 'Hello offline world');
	assert.equal(second.ws.page(id)?.pending, true);
	phone.closeAll();
});

test('a new page is not stored until someone types in it', async () => {
	const laptop = device(null, 'anonymous');
	const tab = laptop.tab('anonymous');
	await tab.ws.hydrate();
	const id = tab.ws.createDraft();
	assert.equal(tab.ws.page(id)?.draft, true);
	await tab.ws.flush();
	assert.equal(await laptop.store.getMeta('anonymous', id), null);
	tab.ws.discardEmptyDrafts(null);
	assert.equal(tab.ws.page(id), null);
	laptop.closeAll();
});

test('a new page is kept when another opens while its first words are being stored', async () => {
	const laptop = device(null, 'anonymous');
	const tab = laptop.tab('anonymous');
	await tab.ws.hydrate();
	const store = laptop.store.addLocalUpdate.bind(laptop.store);
	let finish!: () => void;
	const slow = new Promise<void>((done) => (finish = done));
	laptop.store.addLocalUpdate = async (...update) => {
		await slow;
		return store(...update);
	};
	const id = tab.ws.createDraft();
	type(tab.ws, id, 'Hello');
	await settle();
	tab.ws.discardEmptyDrafts(null);
	assert.equal(tab.ws.page(id)?.content, 'Hello');
	// Typed while the first words are on their way.
	type(tab.ws, id, 'Hello again');
	finish();
	await tab.ws.flush();
	assert.equal(tab.ws.page(id)?.draft, false);

	const other = laptop.tab('anonymous');
	await other.ws.hydrate();
	assert.equal(other.ws.page(id)?.content, 'Hello again');
	laptop.closeAll();
});

test('fifteen tabs typing in one page at once all end with the same text', async () => {
	const laptop = device(null, 'anonymous');
	const tabs = Array.from({ length: 15 }, () => laptop.tab('anonymous'));
	await Promise.all(tabs.map((tab) => tab.ws.hydrate()));
	const id = tabs[0]!.ws.createDraft();
	type(tabs[0]!.ws, id, 'shared base');
	await tabs[0]!.ws.flush();
	await settle();
	for (const tab of tabs) assert.equal(tab.ws.page(id)?.content, 'shared base');

	// Every tab types its own word at the start, without waiting for the others.
	tabs.forEach((tab, index) => insertAt(tab.ws, id, 0, `w${index} `));
	await Promise.all(tabs.map((tab) => tab.ws.flush()));
	await settle(6);
	const texts = new Set(tabs.map((tab) => tab.ws.page(id)!.content));
	assert.equal(texts.size, 1, [...texts].join('\n'));
	const [text] = texts;
	for (let index = 0; index < 15; index += 1) assert.ok(text!.includes(`w${index} `), text);
	assert.ok(text!.endsWith('shared base'));

	// A tab opened afterwards reads the same text from the device.
	const late = laptop.tab('anonymous');
	await late.ws.hydrate();
	assert.equal(late.ws.page(id)?.content, text);
	laptop.closeAll();
});

test('a tab that missed messages catches up from the device when it refreshes', async () => {
	const laptop = device(null, 'anonymous');
	const awake = laptop.tab('anonymous');
	const asleep = laptop.tab('anonymous');
	await Promise.all([awake.ws.hydrate(), asleep.ws.hydrate()]);
	const id = awake.ws.createDraft();
	type(awake.ws, id, 'one');
	await awake.ws.flush();
	await settle();
	asleep.close(); // stops listening, as a frozen tab would
	const revived = laptop.tab('anonymous');
	await revived.ws.hydrate();
	type(awake.ws, id, 'one two');
	await awake.ws.flush();
	await revived.ws.refresh();
	assert.equal(revived.ws.page(id)?.content, 'one two');
	laptop.closeAll();
});

test('coming back to a tab reads only what was stored since, and leaves unchanged pages alone', async () => {
	const laptop = device(null, 'anonymous');
	const typing = laptop.tab('anonymous');
	await typing.ws.hydrate();
	const ids = ['one', 'two', 'three'].map((text) => {
		const id = typing.ws.createDraft();
		type(typing.ws, id, text);
		return id;
	});
	await typing.ws.flush();

	const reads: number[] = [];
	const loadScope = laptop.store.loadScope.bind(laptop.store);
	laptop.store.loadScope = async (scope, afterKey) => {
		const pages = await loadScope(scope, afterKey);
		reads.push(pages.reduce((sum, page) => sum + page.updates.length, 0));
		return pages;
	};
	const asleep = laptop.tab('anonymous');
	await asleep.ws.hydrate();
	const before = asleep.ws.pages();
	await asleep.ws.refresh();
	assert.deepEqual(reads, [3, 0]);
	asleep.ws.pages().forEach((page, index) => assert.equal(page, before[index]));

	// Stored behind this tab's back, as if it had been frozen.
	const typed = new Y.Doc();
	Y.applyUpdate(typed, typing.ws.stateOf(ids[1]!)!);
	const vector = Y.encodeStateVector(typed);
	typed.getText('content').insert(3, ' more');
	await laptop.store.addLocalUpdate('anonymous', ids[1]!, Y.encodeStateAsUpdate(typed, vector));
	await asleep.ws.refresh();
	assert.deepEqual(reads, [3, 0, 1]);
	assert.equal(asleep.ws.page(ids[1]!)?.content, 'two more');
	laptop.closeAll();
});

test('sending edits does not read the page back', async () => {
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const tab = laptop.tab();
	await tab.ws.hydrate();
	const id = tab.ws.createDraft();
	type(tab.ws, id, 'Sent');
	await tab.ws.flush();
	let reads = 0;
	const loadPage = laptop.store.loadPage.bind(laptop.store);
	laptop.store.loadPage = (...args) => {
		reads += 1;
		return loadPage(...args);
	};
	await tab.sync.pushPage(id);
	await settle();
	assert.equal(reads, 0);
	assert.equal(tab.ws.page(id)?.pending, false);
	assert.equal(tab.ws.page(id)?.remote, true);
	assert.equal(tab.ws.page(id)?.content, 'Sent');
	laptop.closeAll();
});

test('deleting a page removes it from every tab, and a stale tab cannot save it back', async () => {
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const one = laptop.tab();
	const two = laptop.tab();
	await Promise.all([one.ws.hydrate(), two.ws.hydrate()]);
	const id = one.ws.createDraft();
	type(one.ws, id, 'to be deleted');
	await one.ws.flush();
	await one.sync.syncAll();
	await settle();
	assert.ok(two.ws.page(id));

	await one.ws.delete(id);
	// The stale tab types before it hears about the delete; its save is refused.
	type(two.ws, id, 'to be deleted, but typed later');
	await two.ws.flush();
	await settle();
	assert.equal(two.ws.page(id), null);
	assert.ok(laptop.gone.includes(id));

	await one.sync.syncAll();
	assert.equal(server.pages.get(id)?.deletedAt !== null, true);
	assert.equal(await laptop.store.getMeta('ann', id), null);
	laptop.closeAll();
});

test('a page written offline is created on the server and reaches the account on another device', async () => {
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const phone = device(server, 'ann');
	const onLaptop = laptop.tab();
	const onPhone = phone.tab();
	await Promise.all([onLaptop.ws.hydrate(), onPhone.ws.hydrate()]);

	server.offline = true;
	const id = onLaptop.ws.createDraft();
	type(onLaptop.ws, id, 'written on a plane');
	await onLaptop.ws.flush();
	await assert.rejects(onLaptop.sync.syncAll());
	assert.equal(onLaptop.ws.page(id)?.pending, true);

	server.offline = false;
	await onLaptop.sync.syncAll();
	await settle();
	assert.equal(server.text(id), 'written on a plane');
	assert.equal(onLaptop.ws.page(id)?.pending, false);
	assert.ok(server.requests.some((request) => request.includes(`POST doc ${id} create`)));

	await onPhone.sync.syncAll();
	await settle();
	assert.equal(onPhone.ws.page(id)?.content, 'written on a plane');
	assert.equal(onPhone.ws.page(id)?.access, 'owner');
	laptop.closeAll();
	phone.closeAll();
});

test('issue 69: a page the server refuses as too large stays on the device and does not stop the rest', async () => {
	const server = new FakeBlankServer();
	server.maxContentLength = 20;
	const laptop = device(server, 'ann');
	const tab = laptop.tab();
	await tab.ws.hydrate();
	const big = tab.ws.createDraft();
	type(tab.ws, big, 'a page that is longer than the limit');
	const small = tab.ws.createDraft();
	type(tab.ws, small, 'short page');
	await tab.ws.flush();

	await tab.sync.syncAll();
	await settle();
	assert.equal(server.text(small), 'short page', 'the other page still synced');
	assert.equal(tab.ws.page(big)?.pending, true, 'the long page keeps its edits');
	assert.deepEqual(tab.sync.state.oversized, [big]);
	assert.equal(tab.sync.state.error, null, 'the pass itself did not fail');

	// Shortened below the limit, it syncs and is no longer marked.
	type(tab.ws, big, 'now short');
	await tab.ws.flush();
	await tab.sync.pushPage(big);
	assert.equal(server.text(big), 'now short');
	assert.deepEqual(tab.sync.state.oversized, []);
	laptop.closeAll();
});

test('issue 69: an error from one failed request clears once a later request works', async () => {
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const tab = laptop.tab();
	await tab.ws.hydrate();
	const id = tab.ws.createDraft();
	type(tab.ws, id, 'first');
	await tab.ws.flush();
	await tab.sync.syncAll();

	server.offline = true;
	type(tab.ws, id, 'first and second');
	await tab.ws.flush();
	await tab.sync.syncNow();
	assert.notEqual(tab.sync.state.error, null);

	server.offline = false;
	await tab.sync.pushPage(id);
	assert.equal(tab.sync.state.error, null, 'syncing works again, so no error is shown');
	assert.equal(server.text(id), 'first and second');
	laptop.closeAll();
});

test('edits made offline on two devices merge instead of one replacing the other', async () => {
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const phone = device(server, 'ann');
	const onLaptop = laptop.tab();
	const onPhone = phone.tab();
	await Promise.all([onLaptop.ws.hydrate(), onPhone.ws.hydrate()]);
	const id = onLaptop.ws.createDraft();
	type(onLaptop.ws, id, 'middle');
	await onLaptop.ws.flush();
	await onLaptop.sync.syncAll();
	await onPhone.sync.syncAll();
	await settle();

	server.offline = true;
	insertAt(onLaptop.ws, id, 0, 'laptop ');
	insertAt(onPhone.ws, id, 'middle'.length, ' phone');
	await Promise.all([onLaptop.ws.flush(), onPhone.ws.flush()]);
	server.offline = false;
	await onLaptop.sync.syncAll();
	await onPhone.sync.syncAll();
	await onLaptop.sync.syncAll();
	await settle();
	assert.equal(server.text(id), 'laptop middle phone');
	assert.equal(onLaptop.ws.page(id)?.content, 'laptop middle phone');
	assert.equal(onPhone.ws.page(id)?.content, 'laptop middle phone');
	laptop.closeAll();
	phone.closeAll();
});

test('a page deleted on one device disappears from another, even with edits it had not sent', async () => {
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const phone = device(server, 'ann');
	const onLaptop = laptop.tab();
	const onPhone = phone.tab();
	await Promise.all([onLaptop.ws.hydrate(), onPhone.ws.hydrate()]);
	const id = onLaptop.ws.createDraft();
	type(onLaptop.ws, id, 'shared list');
	await onLaptop.ws.flush();
	await onLaptop.sync.syncAll();
	await onPhone.sync.syncAll();
	await settle();
	server.offline = true;
	type(onPhone.ws, id, 'shared list, edited on the phone');
	await onPhone.ws.flush();
	server.offline = false;
	await onLaptop.ws.delete(id);
	await onLaptop.sync.syncAll();
	await onPhone.sync.syncAll();
	await settle();
	assert.equal(onPhone.ws.page(id), null);
	assert.equal(await phone.store.getMeta('ann', id), null);
	laptop.closeAll();
	phone.closeAll();
});

test('a new page deleted while its first push is in flight stays deleted everywhere', async () => {
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const phone = device(server, 'ann');
	const onLaptop = laptop.tab();
	const onPhone = phone.tab();
	await Promise.all([onLaptop.ws.hydrate(), onPhone.ws.hydrate()]);
	const id = onLaptop.ws.createDraft();
	type(onLaptop.ws, id, 'gone soon');
	await onLaptop.ws.flush();

	let release!: () => void;
	const held = new Promise<void>((resolve) => (release = resolve));
	server.beforeAnswer = (request) => (request.includes(`POST doc ${id} create`) ? held : undefined);
	const push = onLaptop.sync.pushPage(id);
	await settle();
	await onLaptop.ws.delete(id);
	server.beforeAnswer = null;
	release();
	await push;

	await onLaptop.sync.syncAll();
	await onPhone.sync.syncAll();
	await onLaptop.sync.syncAll();
	await settle();
	assert.notEqual(server.pages.get(id)?.deletedAt ?? null, null);
	assert.equal(onLaptop.ws.page(id), null);
	assert.equal(await laptop.store.getMeta('ann', id), null);
	assert.equal(onPhone.ws.page(id), null);
	laptop.closeAll();
	phone.closeAll();
});

test('a sync asked for while a pass runs runs again afterwards and sees what changed meanwhile', async () => {
	const server = new FakeBlankServer();
	const owner = device(server, 'owner');
	const ownerTab = owner.tab();
	await ownerTab.ws.hydrate();
	const id = ownerTab.ws.createDraft();
	type(ownerTab.ws, id, 'Plans');
	await ownerTab.ws.flush();
	await ownerTab.sync.syncAll();
	const bea = device(server, 'bea');
	const tab = bea.tab();
	await tab.ws.hydrate();

	let release!: () => void;
	const held = new Promise<void>((resolve) => (release = resolve));
	let reads = 0;
	server.afterShared = () => (++reads === 1 ? held : undefined);
	const first = tab.sync.syncNow();
	await settle();
	assert.equal(reads, 1);
	// Shared after the running pass read the list: only another pass can bring it.
	server.share(id, 'bea', 'edit');
	const second = tab.sync.syncNow();
	release();
	await Promise.all([first, second]);
	server.afterShared = null;
	await settle();
	assert.equal(reads, 2);
	assert.equal(tab.ws.page(id)?.content, 'Plans');
	owner.closeAll();
	bea.closeAll();
});

async function sharedPage(server: FakeBlankServer, role: 'view' | 'edit') {
	const owner = device(server, 'owner');
	const ownerTab = owner.tab();
	await ownerTab.ws.hydrate();
	const id = ownerTab.ws.createDraft();
	type(ownerTab.ws, id, 'Plans');
	await ownerTab.ws.flush();
	await ownerTab.sync.syncAll();
	server.share(id, 'bea', role);
	return { owner, ownerTab, id };
}

test('a page shared view only arrives read-only and cannot be edited here', async () => {
	const server = new FakeBlankServer();
	const { owner, id } = await sharedPage(server, 'view');
	const bea = device(server, 'bea');
	const tab = bea.tab();
	await tab.ws.hydrate();
	await tab.sync.syncAll();
	await settle();
	assert.equal(tab.ws.page(id)?.content, 'Plans');
	assert.equal(tab.ws.page(id)?.access, 'view');
	assert.equal(tab.ws.edit(id, { text: 'nope', selectionStart: 0, selectionEnd: 0 }), false);
	assert.equal(await bea.store.addLocalUpdate('bea', id, new Uint8Array([0, 0])), false);
	owner.closeAll();
	bea.closeAll();
});

test('an editor and the owner edit a shared page together', async () => {
	const server = new FakeBlankServer();
	const { owner, ownerTab, id } = await sharedPage(server, 'edit');
	const bea = device(server, 'bea');
	const tab = bea.tab();
	await tab.ws.hydrate();
	await tab.sync.syncAll();
	await settle();
	insertAt(tab.ws, id, 'Plans'.length, ' and notes');
	await tab.ws.flush();
	await tab.sync.pushPage(id);
	insertAt(ownerTab.ws, id, 0, 'Our ');
	await ownerTab.ws.flush();
	await ownerTab.sync.syncAll();
	await tab.sync.syncAll();
	await ownerTab.sync.syncAll();
	await settle();
	assert.equal(server.text(id), 'Our Plans and notes');
	assert.equal(ownerTab.ws.page(id)?.content, 'Our Plans and notes');
	assert.equal(tab.ws.page(id)?.content, 'Our Plans and notes');
	owner.closeAll();
	bea.closeAll();
});

test('revoked access deletes the page on the next sync, including edits not sent, and a re-grant brings back the server copy', async () => {
	const server = new FakeBlankServer();
	const { owner, id } = await sharedPage(server, 'edit');
	const bea = device(server, 'bea');
	const syncing = bea.tab();
	const stale = bea.tab();
	await Promise.all([syncing.ws.hydrate(), stale.ws.hydrate()]);
	await syncing.sync.syncAll();
	await settle();
	assert.equal(stale.ws.page(id)?.content, 'Plans');

	server.offline = true;
	type(stale.ws, id, 'Plans, edited while offline');
	await stale.ws.flush();
	server.offline = false;
	server.unshare(id, 'bea');
	// Offline the page stays readable here; the revoke takes effect when this device syncs.
	await syncing.sync.syncAll();
	await settle();
	assert.equal(syncing.ws.page(id), null);
	assert.equal(stale.ws.page(id), null);
	assert.equal(await bea.store.getMeta('bea', id), null);
	assert.equal(server.text(id), 'Plans');

	// A tab that never heard about the revoke cannot store the page again.
	const zombie = bea.tab();
	await zombie.ws.hydrate();
	assert.equal(zombie.ws.page(id), null);
	assert.equal(await bea.store.addLocalUpdate('bea', id, new Uint8Array([0, 0])), false);

	server.share(id, 'bea', 'view');
	await stale.sync.syncAll();
	await settle();
	assert.equal(stale.ws.page(id)?.content, 'Plans');
	assert.equal(stale.ws.page(id)?.access, 'view');
	owner.closeAll();
	bea.closeAll();
});

test('two tabs syncing at once apply a revoke and a re-grant in the order the server gave them', async () => {
	const server = new FakeBlankServer();
	const { owner, id } = await sharedPage(server, 'edit');
	const bea = device(server, 'bea');
	const one = bea.tab();
	const two = bea.tab();
	await Promise.all([one.ws.hydrate(), two.ws.hydrate()]);
	await one.sync.syncAll();
	await settle();

	// The first pass reads the shared list just after the revoke, and its answer is slow to
	// arrive. Meanwhile the page is shared again. Passes hold the account's lock, so the second
	// pass starts only after the first has applied its older answer, and then applies the newer
	// one; the page ends up shared, as the server says.
	let calls = 0;
	server.beforeAnswer = (request) => {
		if (request === 'bea GET shared' && ++calls === 1) server.unshare(id, 'bea');
	};
	server.afterShared = async () => {
		if (calls !== 1) return;
		server.share(id, 'bea', 'edit');
		await new Promise((resolve) => setTimeout(resolve, 40));
	};
	await Promise.all([one.sync.syncAll(), two.sync.syncAll()]);
	server.beforeAnswer = null;
	server.afterShared = null;
	assert.equal(calls, 2);
	await settle();
	assert.equal(one.ws.page(id)?.content, 'Plans');
	assert.equal(two.ws.page(id)?.content, 'Plans');
	assert.equal((await bea.store.getMeta('bea', id))?.access, 'edit');
	owner.closeAll();
	bea.closeAll();
});

test('losing edit access drops the edits the server cannot take and shows the server text', async () => {
	const server = new FakeBlankServer();
	const { owner, id } = await sharedPage(server, 'edit');
	const bea = device(server, 'bea');
	const tab = bea.tab();
	await tab.ws.hydrate();
	await tab.sync.syncAll();
	await settle();
	server.offline = true;
	type(tab.ws, id, 'Plans plus my unsent words');
	await tab.ws.flush();
	server.offline = false;
	server.share(id, 'bea', 'view');
	await tab.sync.syncAll();
	await settle();
	assert.equal(tab.ws.page(id)?.access, 'view');
	assert.equal(tab.ws.page(id)?.content, 'Plans');
	assert.equal(tab.ws.page(id)?.pending, false);
	assert.equal(server.text(id), 'Plans');
	owner.closeAll();
	bea.closeAll();
});

test('a live update is stored once by many tabs and a gap is fetched in order', async () => {
	const server = new FakeBlankServer();
	const { owner, ownerTab, id } = await sharedPage(server, 'edit');
	const bea = device(server, 'bea');
	const tabs = [bea.tab(), bea.tab(), bea.tab()];
	await Promise.all(tabs.map((tab) => tab.ws.hydrate()));
	await tabs[0]!.sync.syncAll();
	await settle();
	const before = (await bea.store.loadPage('bea', id))!.updates.length;

	// The owner types; the live room relays the stored update to every tab of Bea's.
	const ownerDoc = new Y.Doc();
	Y.applyUpdate(ownerDoc, ownerTab.ws.stateOf(id)!);
	const vector = Y.encodeStateVector(ownerDoc);
	ownerDoc.getText('content').insert(5, '!');
	const update = Y.encodeStateAsUpdate(ownerDoc, vector);
	const seq = server.appendAs(id, update);
	const results = await Promise.all(tabs.map((tab) => tab.sync.storeLiveUpdate(id, seq, update)));
	assert.deepEqual(results.sort(), ['skipped', 'skipped', 'stored']);
	assert.equal((await bea.store.loadPage('bea', id))!.updates.length, before + 1);
	assert.equal((await bea.store.getMeta('bea', id))!.serverSeq, seq);

	// An update after a missed one is not stored out of order.
	server.appendAs(id, Y.encodeStateAsUpdate(ownerDoc, Y.encodeStateVector(ownerDoc)));
	ownerDoc.getText('content').insert(0, '>');
	const later = Y.encodeStateAsUpdate(ownerDoc, vector);
	const laterSeq = server.appendAs(id, later);
	assert.equal(await tabs[1]!.sync.storeLiveUpdate(id, laterSeq, later), 'skipped');
	await tabs[1]!.sync.pullPage(id);
	await settle();
	for (const tab of tabs) assert.equal(tab.ws.page(id)?.content, '>Plans!');
	owner.closeAll();
	bea.closeAll();
});

test('signed-out pages move into an account and are sent from there', async () => {
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const anonymous = laptop.tab('anonymous');
	await anonymous.ws.hydrate();
	const id = anonymous.ws.createDraft();
	type(anonymous.ws, id, 'before signing in');
	await anonymous.ws.flush();
	await laptop.store.movePages('anonymous', 'ann', [id]);
	const account = laptop.tab('ann');
	await account.ws.hydrate();
	assert.equal(account.ws.page(id)?.pending, true);
	await account.sync.syncAll();
	assert.equal(server.text(id), 'before signing in');
	assert.equal(server.pages.get(id)?.owner, 'ann');
	laptop.closeAll();
});

test('a public edit link page syncs through the link and goes away when the link is revoked', async () => {
	const server = new FakeBlankServer();
	const { owner, ownerTab, id } = await sharedPage(server, 'view');
	const link = { path: '/owner/plans', role: 'edit' as const };
	server.links.set(id, link);
	const visitor = device(server, 'anonymous');
	const tab = visitor.tab('anonymous');
	await tab.ws.hydrate();
	await visitor.store.putMeta({
		scope: 'anonymous',
		id,
		access: 'edit',
		link,
		createdAt: '2030-01-01T00:00:00.000Z',
		updatedAt: '2030-01-01T00:00:00.000Z',
		deletedAt: null,
		remote: true,
		serverSeq: '0'
	});
	await tab.sync.syncAll();
	await settle();
	assert.equal(tab.ws.page(id)?.content, 'Plans');
	insertAt(tab.ws, id, 0, 'Visitor: ');
	await tab.ws.flush();
	await tab.sync.syncAll();
	await ownerTab.sync.syncAll();
	await settle();
	assert.equal(ownerTab.ws.page(id)?.content, 'Visitor: Plans');

	server.links.delete(id);
	await tab.sync.syncAll();
	await settle();
	assert.equal(tab.ws.page(id), null);
	owner.closeAll();
	visitor.closeAll();
});

/** Batch reads at once, as AccountSync makes them. */
const BATCH_CONCURRENCY = 3;

/** Pages made on one device, oldest first, each in its own sync so their times differ. */
async function makePages(on: Tab, count: number, text = (index: number) => `page ${index}`) {
	const ids: string[] = [];
	for (let index = 0; index < count; index += 1) {
		const id = on.ws.createDraft();
		type(on.ws, id, text(index));
		ids.push(id);
		await on.ws.flush();
		await on.sync.syncAll();
	}
	return ids;
}

test('a device that was away lists every page at once by title, then fetches them in a batch', async () => {
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const phone = device(server, 'ann');
	const onLaptop = laptop.tab();
	const onPhone = phone.tab();
	await Promise.all([onLaptop.ws.hydrate(), onPhone.ws.hydrate()]);
	const ids = await makePages(onLaptop, 10);

	const docRequests: string[] = [];
	let listed: Array<[string, string, boolean]> | null = null;
	server.beforeAnswer = async (request) => {
		if (!request.includes(' doc')) return;
		docRequests.push(request);
		// When the text is asked for, the page list already shows every page, newest first.
		await settle();
		listed ??= onPhone.ws.pages().map((page) => [page.title, page.content, page.loading]);
	};
	await onPhone.sync.syncAll();
	await settle();
	assert.deepEqual(
		listed,
		[...ids].reverse().map((_, index) => [`page ${9 - index}`, '', true]),
		'listed by title, as loading, before any text arrives'
	);
	assert.deepEqual(docRequests, [`ann POST docs ${[...ids].reverse().join(',')}`]);
	assert.deepEqual(
		onPhone.ws.pages().map((page) => [page.id, page.content, page.loading]),
		[...ids].reverse().map((id, index) => [id, `page ${9 - index}`, false])
	);

	// A page edited on the laptop moves to the top on the phone too.
	server.beforeAnswer = null;
	type(onLaptop.ws, ids[0]!, 'page 0, edited');
	await onLaptop.ws.flush();
	await onLaptop.sync.syncAll();
	await onPhone.sync.syncAll();
	await settle();
	assert.equal(onPhone.ws.pages()[0]?.id, ids[0]);
	assert.equal(onPhone.ws.pages()[0]?.content, 'page 0, edited');
	laptop.closeAll();
	phone.closeAll();
});

test('edits the editor reports as spans go into the page as those spans', async () => {
	const phone = device(null, 'anonymous');
	const tab = phone.tab('anonymous');
	await tab.ws.hydrate();
	const id = tab.ws.createDraft();
	let text = 'first line\nsecond line';
	type(tab.ws, id, text);
	let state = 11;
	const random = (limit: number) => {
		state = (state * 1103515245 + 12345) & 0x7fffffff;
		return state % limit;
	};
	for (let step = 0; step < 200; step += 1) {
		const from = random(text.length + 1);
		const to = Math.min(text.length, from + random(4));
		const insert = ['', 'x', '\n', 'yz', 'é'][random(5)]!;
		const next = text.slice(0, from) + insert + text.slice(to);
		assert.ok(
			tab.ws.edit(
				id,
				{ text: next, selectionStart: from, selectionEnd: from },
				{ from, to, insert }
			)
		);
		text = next;
		assert.equal(tab.ws.page(id)?.content, text);
	}
	await tab.ws.flush();
	// A second tab reads the stored updates back to the same text.
	const other = phone.tab('anonymous');
	await other.ws.hydrate();
	assert.equal(other.ws.page(id)?.content, text);

	// A span that does not fit the page falls back to comparing the texts.
	const next = `${text}!`;
	assert.ok(
		tab.ws.edit(
			id,
			{ text: next, selectionStart: 0, selectionEnd: 0 },
			{ from: 0, to: 0, insert: '?' }
		)
	);
	assert.equal(tab.ws.page(id)?.content, next);
	phone.closeAll();
});

test('the open page is fetched first, on its own, even partway through a long catch-up', async () => {
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const phone = device(server, 'ann');
	const onLaptop = laptop.tab();
	const onPhone = phone.tab();
	await Promise.all([onLaptop.ws.hydrate(), onPhone.ws.hydrate()]);
	const ids = await makePages(onLaptop, 60);

	// Opened before the pass: it goes alone in the first request.
	onPhone.sync.setOpenPage(ids[3]!);
	const docRequests: string[] = [];
	server.beforeAnswer = (request) => {
		if (request.includes(' doc')) docRequests.push(request);
	};
	await onPhone.sync.syncAll();
	await settle();
	assert.equal(docRequests[0], `ann POST docs ${ids[3]}`);
	assert.ok(docRequests.length <= 5, docRequests.join('\n'));
	assert.equal(onPhone.ws.page(ids[3]!)?.content, 'page 3');

	// Opened during a pass: it jumps every batch still waiting.
	const tablet = device(server, 'ann');
	const onTablet = tablet.tab();
	await onTablet.ws.hydrate();
	const order: string[] = [];
	let opened = false;
	server.beforeAnswer = async (request) => {
		if (!request.includes(' doc')) return;
		order.push(request);
		if (!opened) {
			opened = true;
			onTablet.sync.setOpenPage(ids[0]!);
		}
		await new Promise((resolve) => setTimeout(resolve, 5));
	};
	await onTablet.sync.syncAll();
	await settle();
	assert.ok(order.indexOf(`ann GET doc ${ids[0]} 0`) <= BATCH_CONCURRENCY, order.join('\n'));
	assert.equal(
		order.filter((request) => request.includes(ids[0]!)).length,
		1,
		'fetched once, not again in a batch'
	);
	assert.equal(onTablet.ws.page(ids[0]!)?.content, 'page 0');
	laptop.closeAll();
	phone.closeAll();
	tablet.closeAll();
});

test('a device behind a compaction sends its state vector and downloads only what it lacks', async () => {
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const phone = device(server, 'ann');
	const onLaptop = laptop.tab();
	const onPhone = phone.tab();
	await Promise.all([onLaptop.ws.hydrate(), onPhone.ws.hydrate()]);
	const long = 'x'.repeat(20_000);
	const [id] = await makePages(onLaptop, 1, () => long);
	await onPhone.sync.syncAll();
	await settle();
	assert.equal(onPhone.ws.page(id!)?.content, long);

	insertAt(onLaptop.ws, id!, 0, 'new ');
	await onLaptop.ws.flush();
	await onLaptop.sync.syncAll();
	server.compact(id!);
	const before = server.batchAnswers.length;
	await onPhone.sync.syncAll();
	await settle();
	assert.equal(onPhone.ws.page(id!)?.content, `new ${long}`);
	const sent = server.batchAnswers.slice(before);
	assert.equal(sent.length, 1);
	assert.ok(sent[0]! < 200, `downloaded ${sent[0]} bytes for a 4-character edit`);
	laptop.closeAll();
	phone.closeAll();
});

test('pages that do not fit in one batch answer are asked for again', async () => {
	const server = new FakeBlankServer();
	server.batchBytes = 1;
	const laptop = device(server, 'ann');
	const phone = device(server, 'ann');
	const onLaptop = laptop.tab();
	const onPhone = phone.tab();
	await Promise.all([onLaptop.ws.hydrate(), onPhone.ws.hydrate()]);
	const ids = await makePages(onLaptop, 4);
	const before = server.batchAnswers.length;
	await onPhone.sync.syncAll();
	await settle();
	assert.deepEqual(
		ids.map((id) => onPhone.ws.page(id)?.content),
		['page 0', 'page 1', 'page 2', 'page 3']
	);
	assert.equal(
		server.batchAnswers.length - before,
		4,
		'one page per answer under a one-byte budget'
	);
	laptop.closeAll();
	phone.closeAll();
});

test('timing: a 100-page sign-in on a slow connection', async (t) => {
	const latencyMs = 30;
	const server = new FakeBlankServer();
	const laptop = device(server, 'ann');
	const onLaptop = laptop.tab();
	await onLaptop.ws.hydrate();
	await makePages(onLaptop, 100, (index) => `page ${index}\n${'some text '.repeat(200)}`);
	let docRequests = 0;
	server.beforeAnswer = async (request) => {
		if (request.includes(' doc')) docRequests += 1;
		await new Promise((resolve) => setTimeout(resolve, latencyMs));
	};
	const phone = device(server, 'ann');
	const onPhone = phone.tab();
	await onPhone.ws.hydrate();
	const started = performance.now();
	await onPhone.sync.syncAll();
	await settle();
	const ms = performance.now() - started;
	assert.equal(onPhone.ws.pages().filter((page) => !page.loading).length, 100);
	laptop.closeAll();
	phone.closeAll();
	t.diagnostic(
		`100 pages at ${latencyMs} ms per request: ${docRequests} requests in ${ms.toFixed(0)} ms`
	);
	// One request per page, six at a time (before v0.2.17), took 100 requests and about 630 ms here.
	assert.ok(docRequests <= 4, `${docRequests} requests`);
	assert.ok(ms < (100 / 6) * latencyMs, `${ms} ms`);
});
