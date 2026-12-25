import * as Y from 'yjs';
import type { LocalStore, PageMeta } from '../../src/lib/blank/local-store';

/**
 * What every page store has to do, whatever it keeps pages in. Runs on the one in memory
 * (tests/store-contract.test.ts), and in the installed app's own web view on IndexedDB and on
 * the app's SQLite file (e2e-native/store.spec.ts). Each case has scopes of its own.
 */
export const storeContract: Record<string, (store: LocalStore, scope: string) => Promise<void>> = {
	async 'a page and its edits come back as they were stored, in order'(store, scope) {
		const id = 'page';
		const edits = typed('Hello', ' offline', ' world 🌍');
		same(await store.addLocalUpdate(scope, id, edits[0]!, meta(scope, id)), true);
		for (const edit of edits.slice(1)) await store.addLocalUpdate(scope, id, edit);
		const every = Uint8Array.from({ length: 256 }, (_, index) => index);
		await store.addLocalUpdate(scope, 'bytes', every, meta(scope, 'bytes'));

		const page = (await store.loadPage(scope, id))!;
		same(
			page.updates.map(({ pending }) => pending),
			[true, true, true]
		);
		same(read(page.updates.map(({ update }) => update)), 'Hello offline world 🌍');
		same(new Set(page.updates.map(({ key }) => key)).size, 3);
		const all = await store.loadScope(scope);
		same(all.map((entry) => entry.meta.id).sort(), ['bytes', id]);
		same(
			all.find((entry) => entry.meta.id === id),
			page
		);
		same([...all.find((entry) => entry.meta.id === 'bytes')!.updates[0]!.update], [...every]);
		same(await store.loadPage(scope, 'none'), null);
		same(await store.loadScope(`${scope}-other`), []);
	},

	async 'a second read brings only what was stored since, and says what is unsent'(store, scope) {
		const other = `${scope}-other`;
		await store.addLocalUpdate(scope, 'one', edit('1'), meta(scope, 'one'));
		await store.addLocalUpdate(scope, 'two', edit('2'), meta(scope, 'two'));
		await store.addLocalUpdate(other, 'three', edit('3'), meta(other, 'three'));
		const after = async (key?: number) =>
			Object.fromEntries(
				(await store.loadScope(scope, key)).map(({ meta: { id }, updates, pending }) => [
					id,
					[updates.map(({ update }) => new TextDecoder().decode(update)).join(), pending]
				])
			);
		const last = async () =>
			Math.max(
				...(await store.loadScope(scope)).flatMap((page) => page.updates.map(({ key }) => key))
			);
		same(await after(), { one: ['1', true], two: ['2', true] });
		const read = await last();
		same(await after(read), { one: ['', true], two: ['', true] });

		await store.markPushed(scope, 'one', (await store.readPending(scope, 'one')).keys);
		await store.addRemoteUpdates(scope, 'one', [edit('4')], '1');
		same(await after(read), { one: ['4', false], two: ['', true] });
		same((await store.getStatus(scope, 'one'))!.pending, false);
		same((await store.getStatus(scope, 'two'))!.pending, true);
		same((await store.getStatus(scope, 'two'))!.meta, await store.getMeta(scope, 'two'));
		same(await store.getStatus(scope, 'none'), null);

		// A page moved here is new here, however long ago it was written.
		const moved = await last();
		await store.addLocalUpdate(other, 'four', edit('5'), meta(other, 'four'));
		await store.removePage(scope, 'two');
		await store.addLocalUpdate(scope, 'one', edit('6'));
		const later = await last();
		same(later > moved, true);
		await store.movePages(other, scope, ['four']);
		same(await after(later), { one: ['', true], four: ['5', true] });
	},

	async 'a first save keeps the record it is given, and later ones move its time'(store, scope) {
		const created = { ...meta(scope, 'page'), title: 'Título', awaitingText: false };
		await store.addLocalUpdate(scope, 'page', edit(), created);
		same(await store.getMeta(scope, 'page'), created);
		await store.addLocalUpdate(scope, 'page', edit());
		const after = (await store.getMeta(scope, 'page'))!;
		same(after.updatedAt > created.updatedAt, true);
		same({ ...after, updatedAt: created.updatedAt }, created);
		same(await store.listPages(scope), [after]);
	},

	async 'a late edit never brings back a page that is gone, or changes one it may not'(
		store,
		scope
	) {
		same(await store.addLocalUpdate(scope, 'none', edit()), false);
		same(await store.getMeta(scope, 'none'), null);

		await store.addLocalUpdate(scope, 'deleted', edit(), meta(scope, 'deleted'));
		await store.updateMeta(scope, 'deleted', { deletedAt: '2026-02-01T00:00:00.000Z' });
		same(await store.addLocalUpdate(scope, 'deleted', edit(), meta(scope, 'deleted')), false);
		same(await store.addRemoteUpdates(scope, 'deleted', [edit()], '1'), 'gone');
		same((await store.loadPage(scope, 'deleted'))!.updates.length, 1);

		await store.putMeta({ ...meta(scope, 'view'), access: 'view' });
		same(await store.addLocalUpdate(scope, 'view', edit()), false);

		await store.addLocalUpdate(scope, 'removed', edit(), meta(scope, 'removed'));
		await store.removePage(scope, 'removed');
		same(await store.loadPage(scope, 'removed'), null);
		same(await store.addLocalUpdate(scope, 'removed', edit()), false);
		same((await store.readPending(scope, 'removed')).keys, []);
	},

	async 'updates from the server are stored once, and the position only moves forward'(
		store,
		scope
	) {
		same(await store.addRemoteUpdates(scope, 'page', [edit()], '1'), 'gone');
		await store.putMeta(meta(scope, 'page'));
		const at = (afterSeq: string, head: string) =>
			store.addRemoteUpdates(scope, 'page', [edit()], head, { afterSeq });
		same(await at('0', '9'), 'stored');
		same(await at('0', '9'), 'skipped');
		same(await at('9', '10'), 'stored');
		const big = '9007199254740993';
		same(await at('10', big), 'stored');
		same(await store.addRemoteUpdates(scope, 'page', [], '9007199254740992'), 'stored');
		const stored = (await store.loadPage(scope, 'page'))!;
		same(stored.meta.serverSeq, big);
		same(stored.meta.remote, true);
		same(
			stored.updates.map(({ pending }) => pending),
			[false, false, false]
		);

		await store.addRemoteUpdates(scope, 'page', [], '1', {
			patch: { access: 'edit', updatedAt: '2020-01-01T00:00:00.000Z' }
		});
		const kept = (await store.getMeta(scope, 'page'))!;
		same([kept.access, kept.updatedAt, kept.serverSeq], ['edit', stored.meta.updatedAt, big]);
		const later = '2099-01-01T00:00:00.000Z';
		await store.addRemoteUpdates(scope, 'page', [], '1', { patch: { updatedAt: later } });
		same((await store.getMeta(scope, 'page'))!.updatedAt, later);
	},

	async 'what the server does not have is listed, sent and settled'(store, scope) {
		for (const id of ['one', 'two']) {
			await store.addLocalUpdate(scope, id, edit(`${id} a`), meta(scope, id));
			await store.addLocalUpdate(scope, id, edit(`${id} b`));
		}
		await store.addRemoteUpdates(scope, 'one', [edit('server')], '5');
		same((await store.pendingPageIds(scope)).sort(), ['one', 'two']);
		const pending = await store.readPending(scope, 'one');
		same(pending.keys.length, 2);
		same([...pending.updates[1]!], [...edit('one b')]);

		await store.markPushed(scope, 'two', pending.keys);
		same((await store.readPending(scope, 'one')).keys, pending.keys);
		await store.markPushed(scope, 'one', [pending.keys[0]!, 1_000_000]);
		same((await store.readPending(scope, 'one')).keys, [pending.keys[1]]);
		await store.markPushed(scope, 'one', pending.keys);
		await store.markPushed(scope, 'one', []);
		same(await store.pendingPageIds(scope), ['two']);
		same((await store.loadPage(scope, 'one'))!.updates.length, 3);
	},

	async 'a merged log reads the same, and keeps sent and unsent apart'(store, scope) {
		const edits = typed('one ', 'two ', 'three ', 'four');
		await store.addLocalUpdate(scope, 'page', edits[0]!, meta(scope, 'page'));
		await store.addLocalUpdate(scope, 'page', edits[1]!);
		await store.markPushed(scope, 'page', (await store.readPending(scope, 'page')).keys);
		await store.addLocalUpdate(scope, 'page', edits[2]!);
		await store.addLocalUpdate(scope, 'page', edits[3]!);
		await store.compact(scope, 'page');
		const { updates } = (await store.loadPage(scope, 'page'))!;
		same(updates.map(({ pending }) => pending).sort(), [false, true]);
		same(read(updates.map(({ update }) => update)), 'one two three four');
		await store.compact(scope, 'page');
		same((await store.loadPage(scope, 'page'))!.updates, updates);
		await store.compact(scope, 'none');
	},

	async 'a record can lose a field, and a missing one is not made'(store, scope) {
		const link = { path: '/ann/notes', role: 'edit' as const };
		await store.putMeta({ ...meta(scope, 'page'), link });
		const next = await store.updateMeta(scope, 'page', { access: 'edit', link: undefined });
		const read = await store.getMeta(scope, 'page');
		same([read!.access, read!.link, next!.link], ['edit', undefined, undefined]);
		same(await store.updateMeta(scope, 'none', { access: 'edit' }), null);
		same(await store.getMeta(scope, 'none'), null);
	},

	async 'a link never takes the place of a page the account has'(store, scope) {
		const linked = {
			...meta(scope, 'page'),
			access: 'view' as const,
			link: { path: '/share', role: 'view' as const, key: 'k' }
		};
		same(await store.putLinkMeta(linked), true);
		await store.updateMeta(scope, 'page', { serverSeq: '7' });
		same(await store.putLinkMeta({ ...linked, access: 'edit' }), true);
		const again = (await store.getMeta(scope, 'page'))!;
		same([again.serverSeq, again.access], ['7', 'edit']);
		await store.putMeta(meta(scope, 'own'));
		same(await store.putLinkMeta({ ...linked, id: 'own' }), false);
		same((await store.getMeta(scope, 'own'))!.link, undefined);
	},

	async 'a page loaded again from the server starts from nothing'(store, scope) {
		await store.addLocalUpdate(scope, 'page', edit(), meta(scope, 'page'));
		await store.resetPage(scope, 'page', { access: 'view', serverSeq: '0' });
		const page = (await store.loadPage(scope, 'page'))!;
		same([page.updates.length, page.meta.access], [0, 'view']);
		await store.resetPage(scope, 'none', { access: 'view' });
		same(await store.getMeta(scope, 'none'), null);
	},

	async 'pages added to an account are its own, unsent, and leave the others alone'(store, scope) {
		const account = `${scope}-account`;
		await store.addLocalUpdate(scope, 'page', edit('mine'), {
			...meta(scope, 'page'),
			remote: true,
			serverSeq: '4'
		});
		await store.markPushed(scope, 'page', (await store.readPending(scope, 'page')).keys);
		await store.putMeta({ ...meta(scope, 'link'), link: { path: '/a/b', role: 'view' } });
		await store.putMeta(meta(scope, 'stays'));
		await store.movePages(scope, account, ['page', 'link', 'none']);
		same((await store.listPages(scope)).map(({ id }) => id).sort(), ['link', 'stays']);
		const moved = (await store.loadPage(account, 'page'))!;
		same(
			[moved.meta.scope, moved.meta.access, moved.meta.remote, moved.meta.serverSeq],
			[account, 'owner', false, '0']
		);
		same(
			moved.updates.map(({ pending }) => pending),
			[true]
		);
		same([...moved.updates[0]!.update], [...edit('mine')]);
		same(await store.pendingPageIds(scope), []);
		same(await store.pendingPageIds(account), ['page']);
	},

	async 'removing an account removes everything of it and nothing else'(store, scope) {
		const other = `${scope}-other`;
		for (const each of [scope, other]) {
			await store.addLocalUpdate(each, 'page', edit(), meta(each, 'page'));
			await store.putSetting(each, 'preferences', { themeMode: 'dark' });
		}
		await store.deleteScope(scope);
		same(await store.loadScope(scope), []);
		same(await store.pendingPageIds(scope), []);
		same(await store.getSetting(scope, 'preferences'), undefined);
		same((await store.loadScope(other)).length, 1);
		same(await store.getSetting(other, 'preferences'), { themeMode: 'dark' });
	},

	async 'settings come back as they were, and the last of several quick ones stays'(store, scope) {
		same(await store.getSetting(scope, 'none'), undefined);
		const value = { list: [1, 'two', null], nested: { yes: true } };
		await store.putSetting(scope, 'value', value);
		same(await store.getSetting(scope, 'value'), value);
		await store.putSetting(scope, 'off', false);
		same(await store.getSetting(scope, 'off'), false);
		await Promise.all(
			Array.from({ length: 30 }, (_, index) => store.putSetting(scope, 'quick', index))
		);
		same(await store.getSetting(scope, 'quick'), 29);
	}
};

/** Runs every case and returns what failed, one line each. */
export async function runStoreContract(open: () => Promise<LocalStore>): Promise<string[]> {
	const failures: string[] = [];
	const store = await open();
	for (const [name, run] of Object.entries(storeContract)) {
		try {
			await run(store, crypto.randomUUID());
		} catch (error) {
			failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return failures;
}

function meta(scope: string, id: string): PageMeta {
	return {
		scope,
		id,
		access: 'owner',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		deletedAt: null,
		remote: false,
		serverSeq: '0'
	};
}

const edit = (text = 'edit') => new TextEncoder().encode(text);

/** One update for each piece, typed one after the other. */
function typed(...pieces: string[]) {
	const doc = new Y.Doc();
	const updates: Uint8Array[] = [];
	doc.on('update', (update: Uint8Array) => updates.push(update));
	for (const piece of pieces) doc.getText('content').insert(doc.getText('content').length, piece);
	doc.destroy();
	return updates;
}

function read(updates: Uint8Array[]) {
	const doc = new Y.Doc();
	for (const update of updates) Y.applyUpdate(doc, update);
	const text = doc.getText('content').toString();
	doc.destroy();
	return text;
}

/** Compares by value. A field that is `undefined` is the same as one that is not there. */
function same(actual: unknown, expected: unknown) {
	const [left, right] = [actual, expected].map(describe);
	if (left !== right) throw new Error(`expected ${right}, got ${left}`);
}

function describe(value: unknown): string {
	return (
		JSON.stringify(value, (_, entry: unknown) => {
			if (entry instanceof Uint8Array) return [...entry];
			if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
				return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1)));
			}
			return entry;
		}) ?? 'undefined'
	);
}
