import { call, type Message } from '@ez/native/wire';
import * as Y from 'yjs';
import type {
	LocalStore,
	PageMeta,
	RemoteWrite,
	StoredPage,
	StoredUpdate
} from '../blank/local-store';

type Send = <T>(operation: unknown, blobs?: readonly Uint8Array[]) => Promise<Message<T>>;

interface UpdateRow {
	key: number;
	pending: boolean;
	/** Which of the message's byte strings is the update. */
	blob: number;
}

interface PageRow {
	meta: PageMeta;
	updates: UpdateRow[];
	pending: boolean;
}

/**
 * The installed app's page store: a SQLite file the app owns (src-tauri/src/store.rs), so pages
 * don't depend on the web view's storage. Each operation is one transaction there.
 */
export function createNativeStore(
	send: Send = (operation, blobs) => call('store', operation, blobs)
): LocalStore {
	// One at a time and in order, as IndexedDB runs transactions on the same records.
	let last: Promise<unknown> = Promise.resolve();
	const run: Send = <T>(operation: unknown, blobs?: readonly Uint8Array[]) => {
		const next = last.then(() => send<T>(operation, blobs));
		last = next.catch(() => {});
		return next;
	};
	const ask = async <T>(operation: unknown, blobs?: readonly Uint8Array[]) =>
		(await run<T>(operation, blobs)).head;

	const page = ({ meta, updates, pending }: PageRow, blobs: Uint8Array[]): StoredPage => ({
		meta,
		updates: updates.map(({ key, pending, blob }) => ({ key, pending, update: blobs[blob]! })),
		pending
	});

	async function loadPage(scope: string, id: string) {
		const { head, blobs } = await run<PageRow | null>({ op: 'loadPage', scope, id });
		return head ? page(head, blobs) : null;
	}

	return {
		durable: true,
		async loadScope(scope, afterKey) {
			const { head, blobs } = await run<PageRow[]>({ op: 'loadScope', scope, afterKey });
			return head.map((row) => page(row, blobs));
		},
		loadPage,
		listPages: (scope) => ask({ op: 'listPages', scope }),
		getMeta: (scope, id) => ask({ op: 'getMeta', scope, id }),
		getStatus: (scope, id) => ask({ op: 'getStatus', scope, id }),
		addLocalUpdate: (scope, id, update, create) =>
			ask({ op: 'addLocalUpdate', scope, id, now: new Date().toISOString(), create }, [update]),
		addRemoteUpdates: (scope, id, updates, headSeq, { afterSeq, patch } = {}) =>
			ask<RemoteWrite>(
				{ op: 'addRemoteUpdates', scope, id, headSeq, afterSeq, patch: toPatch(patch) },
				updates
			),
		putMeta: (meta) => ask({ op: 'putMeta', meta }),
		putLinkMeta: (meta) => ask({ op: 'putLinkMeta', meta }),
		updateMeta: (scope, id, patch) => ask({ op: 'updateMeta', scope, id, patch: toPatch(patch) }),
		removePage: (scope, id) => ask({ op: 'removePage', scope, id }),
		resetPage: (scope, id, patch) => ask({ op: 'resetPage', scope, id, patch: toPatch(patch) }),
		pendingPageIds: (scope) => ask({ op: 'pendingPageIds', scope }),
		async readPending(scope, id) {
			const { head, blobs } = await run<number[]>({ op: 'readPending', scope, id });
			return { keys: head, updates: blobs };
		},
		markPushed: (scope, id, keys) => ask({ op: 'markPushed', scope, id, keys }),
		async compact(scope, id) {
			// Only Yjs can merge updates, so the page merges them and the app swaps them in,
			// unless the log changed in between; then the next start tries again.
			const updates = (await loadPage(scope, id))?.updates ?? [];
			const merged = [false, true]
				.map((pending) => updates.filter((update) => update.pending === pending))
				.filter((group) => group.length > 1);
			if (merged.length === 0) return;
			await ask(
				{
					op: 'replaceUpdates',
					scope,
					id,
					merged: merged.map((group) => ({
						keys: group.map(({ key }) => key),
						pending: group[0]!.pending
					}))
				},
				merged.map((group: StoredUpdate[]) => Y.mergeUpdates(group.map(({ update }) => update)))
			);
		},
		movePages: (from, to, ids) => ask({ op: 'movePages', from, to, ids }),
		deleteScope: (scope) => ask({ op: 'deleteScope', scope }),
		async getSetting<T>(scope: string, key: string) {
			return (await ask<{ value?: T }>({ op: 'getSetting', scope, key })).value;
		},
		putSetting: (scope, key, value) => ask({ op: 'putSetting', scope, key, value: value ?? null })
	};
}

/** JSON has no `undefined`, which a patch uses to take a field away. */
function toPatch(patch: Partial<PageMeta> = {}) {
	const unset = Object.entries(patch).flatMap(([name, value]) => (value === undefined ? name : []));
	return { set: patch, unset };
}
