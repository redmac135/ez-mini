import * as Y from 'yjs';
import type { LocalStore, PageMeta } from './local-store';
import type { Locks } from './locks';
import { DOC_CONTENT, DOC_TITLE, applyTextDiff, derivePageTitle, newPageDoc } from './doc';

/**
 * Brings the pages of Blank before version 4 into the device store. Those versions kept pages in
 * the `blank` IndexedDB database as whole-text records; Blank 4 starts `blank-pages` and never
 * reads `blank` again, so without this import every page that exists only there, or that the
 * server never learned as a document, would be unreachable.
 *
 * The old database is only read, never changed or deleted. The import is safe to repeat: it
 * stores a page only when the new store has none with its id, and does so in one transaction,
 * so a stopped import resumes on the next start and never duplicates or half-stores a page.
 */

export const LEGACY_DB_NAME = 'blank';
const LEGACY_PAGES = 'pages';
const IMPORT_SCOPE = '_device';
const IMPORT_DONE_KEY = 'legacyImportDone';

/** The parts of an old page record the import reads. */
export interface LegacyPage {
	id: string;
	userId: string;
	title: string;
	content: string;
	createdAt: string;
	updatedAt: string;
	deletedAt: string | null;
	sharedRole?: string;
	link?: unknown;
	isEphemeral?: boolean;
	crdt?: { state: Uint8Array; serverSeq: string };
}

/**
 * Reads every record of the old database, or none when the browser has no such database.
 * Opening a database that does not exist would create an empty one, so that open is aborted.
 */
export async function readLegacyPages(
	indexedDb: IDBFactory | undefined = globalThis.indexedDB
): Promise<LegacyPage[]> {
	if (!indexedDb) return [];
	return new Promise((resolve, reject) => {
		const open = indexedDb.open(LEGACY_DB_NAME);
		let absent = false;
		open.onupgradeneeded = () => {
			absent = true;
			open.transaction?.abort();
		};
		open.onerror = () => (absent ? resolve([]) : reject(open.error));
		open.onsuccess = () => {
			const db = open.result;
			if (!db.objectStoreNames.contains(LEGACY_PAGES)) {
				db.close();
				resolve([]);
				return;
			}
			const read = db.transaction(LEGACY_PAGES, 'readonly').objectStore(LEGACY_PAGES).getAll();
			read.onsuccess = () => {
				db.close();
				resolve(read.result as LegacyPage[]);
			};
			read.onerror = () => {
				db.close();
				reject(read.error);
			};
		};
	});
}

/** A page id that is the same every time for one old page, so a repeated import finds its work. */
async function importedId(scope: string, oldId: string): Promise<string> {
	const digest = new Uint8Array(
		await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`legacy:${scope}:${oldId}`))
	);
	const hex = [...digest.subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, '0'));
	hex[6] = '4' + hex[6]![1];
	hex[8] = ((parseInt(hex[8]!, 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
	const joined = hex.join('');
	return `${joined.slice(0, 8)}-${joined.slice(8, 12)}-${joined.slice(12, 16)}-${joined.slice(16, 20)}-${joined.slice(20, 32)}`;
}

function validTime(value: unknown): value is string {
	return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

/**
 * The document of an old page and whether the server already holds it as a document. A page
 * the server seeded keeps its id and its document, plus any text typed after the last sync, so
 * the server accepts its update. Any other page becomes a new document under a new id, because
 * the server has no document for the old id and refuses updates to it.
 */
async function documentFor(page: LegacyPage) {
	if (page.crdt?.state instanceof Uint8Array && /^(0|[1-9]\d*)$/.test(page.crdt.serverSeq)) {
		try {
			const doc = newPageDoc();
			Y.applyUpdate(doc, page.crdt.state);
			applyTextDiff(doc.getText(DOC_CONTENT), page.content);
			return { doc, id: page.id, serverSeq: page.crdt.serverSeq };
		} catch {
			// A record whose document cannot be read is imported as text.
		}
	}
	const doc = newPageDoc();
	doc.transact(() => {
		applyTextDiff(doc.getText(DOC_CONTENT), page.content);
		const custom = page.title.trim();
		if (custom && custom !== derivePageTitle(page.content)) {
			applyTextDiff(doc.getText(DOC_TITLE), custom);
		}
	});
	return { doc, id: await importedId(page.userId, page.id), serverSeq: null };
}

export interface LegacyImportResult {
	imported: number;
	skipped: number;
}

/** Stores the old pages the new store lacks, as this device's unsent pages. */
export async function importLegacyPages(
	store: LocalStore,
	pages: readonly LegacyPage[]
): Promise<LegacyImportResult> {
	let imported = 0;
	let skipped = 0;
	for (const page of pages) {
		const usable =
			typeof page.id === 'string' &&
			typeof page.userId === 'string' &&
			page.userId !== '' &&
			typeof page.content === 'string' &&
			page.deletedAt == null &&
			!page.isEphemeral &&
			!page.sharedRole &&
			!page.link &&
			(page.content !== '' || page.crdt !== undefined);
		if (!usable) {
			skipped += 1;
			continue;
		}
		const { doc, id, serverSeq } = await documentFor(page);
		if (await store.getMeta(page.userId, id)) {
			skipped += 1;
			continue;
		}
		const created = validTime(page.createdAt) ? page.createdAt : new Date().toISOString();
		const meta: PageMeta = {
			scope: page.userId,
			id,
			access: 'owner',
			createdAt: created,
			updatedAt: validTime(page.updatedAt) ? page.updatedAt : created,
			deletedAt: null,
			remote: false,
			serverSeq: '0'
		};
		// The whole document goes up as one unsent update: the server ignores what it has.
		const stored = await store.addLocalUpdate(page.userId, id, Y.encodeStateAsUpdate(doc), meta);
		if (!stored) {
			skipped += 1;
			continue;
		}
		if (serverSeq !== null) {
			await store.updateMeta(page.userId, id, { remote: true, serverSeq });
		}
		imported += 1;
	}
	return { imported, skipped };
}

/**
 * Runs the import once for this browser profile, after the device store is open. A failure
 * leaves the old database untouched and the import to run again at the next start.
 */
export async function importLegacyOnce(
	store: LocalStore,
	locks: Locks,
	read: () => Promise<LegacyPage[]> = () => readLegacyPages()
): Promise<LegacyImportResult | null> {
	if (!store.durable) return null;
	return locks.run('blank-legacy-import', async () => {
		if ((await store.getSetting(IMPORT_SCOPE, IMPORT_DONE_KEY)) === true) return null;
		const result = await importLegacyPages(store, await read());
		await store.putSetting(IMPORT_SCOPE, IMPORT_DONE_KEY, true);
		return result;
	});
}
