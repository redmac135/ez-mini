import {
	UNTITLED_PAGE,
	createPage,
	ensureValidActivePage,
	sortPagesByRecency,
	type EditorPage,
	type EditorSession
} from './core/session';
import type { PageShareRole } from './persistence/records';
import type { PageAdoption } from './persistence/storage';
import { hasBootstrapBase } from './collab/page-doc';
import {
	AccountChangedError,
	captureCrdtEdits,
	rebaseCrdtPage,
	syncCrdtPage,
	type CrdtMerge,
	type CrdtSyncOutcome,
	type PageDocsApi
} from './collab/crdt-sync';

export type { CrdtMerge, PageDocsApi } from './collab/crdt-sync';

interface RemotePageRow {
	id: string;
	user_id: string;
	title: string;
	content: string;
	created_at: string;
	updated_at: string;
	deleted_at: string | null;
	revision: number;
	/** Set once the page's text is a CRDT document; title and content are then its projection. */
	crdt_enabled?: boolean;
	crdt_seq?: number | string;
}

interface RemoteUserSettingsRow {
	user_id: string;
	active_page_id: string | null;
	created_at?: string;
	updated_at?: string;
}

export interface RemoteSharedPage extends RemotePageRow {
	role: PageShareRole;
}

export interface SharedPagesSyncApi {
	listSharedPages(signal?: AbortSignal): Promise<{ pages: RemoteSharedPage[] }>;
	writeSharedPage(
		page: Pick<RemotePageRow, 'id' | 'title' | 'content' | 'updated_at'> & {
			expected_revision: number;
		},
		signal?: AbortSignal
	): Promise<{ page: RemoteSharedPage; conflict: boolean }>;
}

export interface PagesApi {
	shared?: SharedPagesSyncApi;
	/** CRDT document routes. Without them, pages sync as whole-text revisions only. */
	docs?: PageDocsApi;
	listPages(options?: {
		since?: string | null;
		signal?: AbortSignal;
	}): Promise<{ pages: RemotePageRow[]; cursor: string }>;
	upsertPage(
		page: Omit<RemotePageRow, 'revision' | 'crdt_enabled' | 'crdt_seq'> & {
			expected_revision: number | null;
		},
		options?: { signal?: AbortSignal }
	): Promise<{ page: RemotePageRow | null; conflict: boolean }>;
	getSettings(options?: { signal?: AbortSignal }): Promise<RemoteUserSettingsRow | null>;
	updateSettings(
		settings: { active_page_id: string | null },
		options?: { signal?: AbortSignal }
	): Promise<RemoteUserSettingsRow>;
}

export interface SyncRunResult {
	session: EditorSession;
	pushedCount: number;
	pulledCount: number;
	conflictCount: number;
	pushedIds: string[];
	pulledIds: string[];
	conflictIds: string[];
	sharedSyncFailed?: boolean;
	/** The first failure among the account's own pages. Each failed page stays unsent. */
	pageSyncError?: unknown;
	/** Pages merged as CRDT documents, for rebasing edits made during the pass. */
	crdtMerges?: CrdtMerge[];
	/** Pages whose local document this pass replaced with the server's, from the text sent. */
	adoptions?: PageAdoption[];
}

let syncInProgress = false;

export function isSyncInProgress() {
	return syncInProgress;
}

export function reconcileSyncResult(
	currentSession: EditorSession,
	syncSourceSession: EditorSession,
	syncedSession: EditorSession
): EditorSession {
	const sourceById = new Map(syncSourceSession.pages.map((page) => [page.id, page]));
	const syncedById = new Map(syncedSession.pages.map((page) => [page.id, page]));
	const mergedPages: EditorPage[] = [];
	const seenPageIds = new Set<string>();

	for (const currentPage of currentSession.pages) {
		const sourcePage = sourceById.get(currentPage.id) ?? null;
		const syncedPage = syncedById.get(currentPage.id) ?? null;

		if (currentPage.link) {
			if (syncedPage && !syncedPage.link) {
				if (
					currentPage.syncStatus !== 'synced' &&
					(!sourcePage || hasPageChangedSinceSource(currentPage, sourcePage))
				) {
					const earlierFork =
						sourcePage && sourcePage.syncStatus !== 'synced'
							? syncedSession.pages.find(
									(page) =>
										!sourceById.has(page.id) &&
										!page.link &&
										page.serverRevision == null &&
										page.syncStatus === 'dirty' &&
										page.content === sourcePage.content &&
										page.title.startsWith(sourcePage.title)
								)
							: undefined;
					if (earlierFork) seenPageIds.add(earlierFork.id);
					mergedPages.push(forkConflictPage(currentPage));
				}
				mergedPages.push(preserveLocalSelection(syncedPage, currentPage));
			} else {
				mergedPages.push(currentPage);
			}
			seenPageIds.add(currentPage.id);
			continue;
		}

		// Never restore a cached grant after a server-side removal or downgrade.
		if (sourcePage?.sharedRole && (!syncedPage || syncedPage.sharedRole === 'view')) {
			if (currentPage.sharedRole === 'edit' && hasPageChangedSinceSource(currentPage, sourcePage)) {
				mergedPages.push(forkConflictPage(currentPage));
			}
			if (syncedPage) mergedPages.push(preserveLocalSelection(syncedPage, currentPage));
			seenPageIds.add(currentPage.id);
			continue;
		}

		if (!sourcePage || !syncedPage) {
			// A page removed by the sync stays removed unless it was edited while
			// the request was in flight. In that case its old revision ensures the
			// next CAS preserves the new edit as a conflict.
			if (!sourcePage || hasPageChangedSinceSource(currentPage, sourcePage)) {
				mergedPages.push(currentPage);
			}
			seenPageIds.add(currentPage.id);
			continue;
		}

		if (!hasPageChangedSinceSource(currentPage, sourcePage)) {
			mergedPages.push(preserveLocalSelection(syncedPage, currentPage));
			seenPageIds.add(currentPage.id);
			continue;
		}

		if (pageStatesMatch(sourcePage, toRemoteShape(syncedPage))) {
			mergedPages.push(mergeSyncedBaselineIntoCurrentPage(currentPage, syncedPage));
			seenPageIds.add(currentPage.id);
			continue;
		}

		mergedPages.push(currentPage);
		seenPageIds.add(currentPage.id);
	}

	for (const syncedPage of syncedSession.pages) {
		if (seenPageIds.has(syncedPage.id) || syncedPage.link) {
			continue;
		}

		mergedPages.push(syncedPage);
	}

	return ensureValidActivePage({
		pages: sortPagesByRecency(mergedPages),
		syncCursor: syncedSession.syncCursor,
		activePageId: currentSession.activePageId
	});
}

// One manual sync pass works against one remote snapshot.
// We pull once, decide everything against that snapshot, trust write responses,
// and only then build the next local session.
export async function syncUserPages(
	api: PagesApi,
	userId: string,
	localSession: EditorSession,
	now = new Date(),
	signal?: AbortSignal,
	options: { includeShared?: boolean } = {}
): Promise<SyncRunResult> {
	if (syncInProgress) {
		throw new Error('Sync already in progress.');
	}

	syncInProgress = true;

	try {
		let nextActivePageId = localSession.activePageId;
		const snapshot = await api.listPages({ since: localSession.syncCursor ?? null, signal });
		if (
			!snapshot ||
			!Array.isArray(snapshot.pages) ||
			typeof snapshot.cursor !== 'string' ||
			!/^\d+$/.test(snapshot.cursor)
		) {
			throw new Error('The server does not support safe page sync. Please update and retry.');
		}
		if (localSession.syncCursor && BigInt(snapshot.cursor) < BigInt(localSession.syncCursor))
			throw new Error('The server sync cursor moved backwards. Your local drafts were preserved.');
		const remoteById = new Map(
			snapshot.pages.map((page) => {
				validateRemotePage(page, userId);
				return [page.id, page] as const;
			})
		);
		const pages: EditorPage[] = [];
		const pushedIds: string[] = [];
		const pulledIds: string[] = [];
		const conflictIds: string[] = [];
		const crdtMerges: CrdtMerge[] = [];
		const adoptions: PageAdoption[] = [];
		const docs = api.docs;

		async function write(local: EditorPage) {
			const response = await api.upsertPage(
				{ ...toRemoteShape(local), expected_revision: local.serverRevision ?? null },
				{ signal }
			);
			if (!response || typeof response.conflict !== 'boolean')
				throw new Error('Invalid page sync response.');
			if (response.page) {
				validateRemotePage(response.page, userId);
				if (response.page.id !== local.id) throw new Error('Invalid page sync response.');
			}
			if (!response.conflict && !response.page) throw new Error('Missing page sync response.');
			if (!response.conflict) pushedIds.push(local.id);
			return response;
		}

		async function conflict(local: EditorPage, remote: RemotePageRow) {
			conflictIds.push(local.id);
			if (remote.deleted_at === null) pages.push(toSyncedLocalPage(remote, local));
			const fork = forkConflictPage(local, now);
			const written = await write(fork);
			if (written.conflict || !written.page)
				throw new Error('Could not save the conflict copy. Please retry.');
			pages.push(toSyncedLocalPage(written.page, fork));
			if (localSession.activePageId === local.id && remote.deleted_at !== null)
				nextActivePageId = fork.id;
		}

		function acceptCrdt(outcome: CrdtSyncOutcome) {
			pages.push(outcome.page);
			crdtMerges.push(outcome.merge);
			if (outcome.pushed) pushedIds.push(outcome.page.id);
			if (outcome.pulled) pulledIds.push(outcome.page.id);
		}

		async function forkDraft(local: EditorPage, replaceActive: boolean) {
			conflictIds.push(local.id);
			const fork = forkConflictPage(local, now);
			const written = await write(fork);
			if (written.conflict || !written.page)
				throw new Error('Could not save the conflict copy. Please retry.');
			pages.push(toSyncedLocalPage(written.page, fork));
			if (replaceActive && localSession.activePageId === local.id) nextActivePageId = fork.id;
		}

		// Text of a page with a CRDT document merges; only its tombstone is last-write-wins.
		async function syncCrdt(local: EditorPage, remote: RemotePageRow | undefined) {
			if (remote && remote.deleted_at !== null) {
				// Deleted elsewhere. Deletion wins, but keep unsynced local text as a copy.
				if (local.syncStatus !== 'synced' && local.deletedAt === null) await forkDraft(local, true);
				return;
			}
			if (local.deletedAt !== null) {
				await deleteCrdtPage(local, remote);
				return;
			}
			let outcome: CrdtSyncOutcome | null;
			try {
				outcome = await syncCrdtPage(docs!, local, remote ?? null, {
					canEdit: true,
					ownerId: userId,
					signal
				});
			} catch (error) {
				if (signal?.aborted || httpStatus(error) !== 404) throw error;
				// Deleted after this pass listed pages. Keep unsynced text as a copy.
				if (local.syncStatus !== 'synced') await forkDraft(local, true);
				return;
			}
			if (!outcome) {
				pages.push(local);
				return;
			}
			if (outcome.diverged) await forkDraft(local, false);
			acceptCrdt(outcome);
		}

		async function deleteCrdtPage(local: EditorPage, remote: RemotePageRow | undefined) {
			if (local.syncStatus === 'synced') {
				pages.push(local);
				return;
			}
			let expected = remote?.revision ?? local.serverRevision ?? null;
			// Document appends move the revision; retry once against the current one.
			for (let attempt = 0; attempt < 2; attempt += 1) {
				const response = await docs!.writePageMetadata(
					{
						id: local.id,
						created_at: local.createdAt,
						updated_at: local.updatedAt,
						deleted_at: local.deletedAt,
						expected_revision: expected
					},
					signal
				);
				if (!response || typeof response.conflict !== 'boolean')
					throw new Error('Invalid page sync response.');
				if (response.page) validateRemotePage(response.page, userId);
				if (!response.conflict) {
					pushedIds.push(local.id);
					return;
				}
				if (!response.page) break;
				if (response.page.deleted_at !== null) return;
				expected = response.page.revision;
			}
			pages.push(local);
		}

		/**
		 * A page created here is made on the server empty and seeded, and its document's changes
		 * follow. The server's document then starts from the same empty base as this one, so the
		 * two merge. Uploading the text first would seed the server from that text instead, a
		 * base this document does not share.
		 */
		async function createCrdtPage(local: EditorPage) {
			const created = await write({ ...local, title: UNTITLED_PAGE, content: '' });
			const row = created.page;
			if (!row) throw new Error('Missing page sync response.');
			await syncCrdtFromRow(local, row);
		}

		/**
		 * A page with a local document whose server row is still text. An empty row is seeded
		 * from the same empty base as the local document; a row with text is not ours to seed.
		 */
		async function syncCrdtFromRow(local: EditorPage, row: RemotePageRow) {
			if (row.content !== '' && !row.crdt_enabled) {
				// Someone already uploaded text for this page, so its base is not ours to seed.
				adoptions.push(adoptionOf(local));
				await syncOwnedWhole({ ...local, crdt: undefined }, row);
				return;
			}
			let revision = row.revision;
			if (!row.crdt_enabled) {
				let enabled = false;
				try {
					const seeded = await docs!.seedPageDoc(local.id, row.revision, signal);
					enabled = !!seeded && !seeded.conflict && seeded.enabled === true;
					if (enabled) revision = seeded.revision;
				} catch (error) {
					if (stopsSyncPass(error, signal)) throw error;
				}
				if (!enabled) {
					// A server that cannot keep this page as a document still keeps its text. The
					// row exists, empty; the text goes in as a whole revision.
					adoptions.push(adoptionOf(local));
					await syncOwnedWhole({ ...local, crdt: undefined, serverRevision: row.revision }, row);
					return;
				}
			}
			await syncCrdt(
				{ ...local, serverRevision: revision },
				{ ...row, revision, crdt_enabled: true }
			);
		}

		function adoptionOf(local: EditorPage): PageAdoption {
			return {
				pageId: local.id,
				fromLineage: local.crdt?.lineage ?? '',
				fromContent: local.content
			};
		}

		async function syncOwned(local: EditorPage, remote: RemotePageRow | undefined) {
			if (docs && local.crdt) {
				if (!remote && local.serverRevision == null) {
					// Never uploaded. A page deleted before that has nothing to merge, only a tombstone.
					if (local.deletedAt === null) return createCrdtPage(local);
					return syncOwnedWhole({ ...local, crdt: undefined }, remote);
				}
				if (hasBootstrapBase(local.crdt) && local.serverRevision != null) {
					// The server knows this page as text, and it was edited here before it was a
					// document. Its text goes through the usual text sync, which seeds the server's
					// document; that document then replaces this one.
					adoptions.push(adoptionOf(local));
					return syncOwnedWhole({ ...local, crdt: undefined }, remote);
				}
				if (
					remote &&
					!remote.crdt_enabled &&
					remote.deleted_at === null &&
					local.deletedAt === null
				)
					return syncCrdtFromRow(local, remote);
				if (
					!remote &&
					local.serverRevision != null &&
					local.crdt.serverSeq === '0' &&
					local.syncStatus !== 'synced' &&
					local.deletedAt === null
				) {
					return syncCrdtFromRow(local, {
						id: local.id,
						user_id: userId,
						title: UNTITLED_PAGE,
						content: '',
						created_at: local.createdAt,
						updated_at: local.updatedAt,
						deleted_at: null,
						revision: local.serverRevision
					});
				}
			}
			return syncOwnedWhole(local, remote);
		}

		async function syncOwnedWhole(local: EditorPage, remote: RemotePageRow | undefined) {
			if (docs && (local.crdt || remote?.crdt_enabled)) {
				await syncCrdt(local, remote);
				return;
			}
			if (remote && pageStatesMatch(local, remote)) {
				if (remote.deleted_at === null) pages.push(toSyncedLocalPage(remote, local));
				return;
			}
			const dirty = local.syncStatus !== 'synced';
			if (remote && (local.serverRevision == null || remote.revision !== local.serverRevision)) {
				if (dirty || local.serverRevision == null) await conflict(local, remote);
				else {
					if (remote.deleted_at === null) pages.push(toSyncedLocalPage(remote, local));
					pulledIds.push(local.id);
				}
				return;
			}
			if (!dirty && local.serverRevision != null) {
				pages.push(local);
				return;
			}
			const written = await write(local);
			if (written.conflict) {
				if (!written.page)
					throw new Error('The page changed or is unavailable. Your local draft was preserved.');
				if (docs && written.page.crdt_enabled) {
					await syncCrdt(local, written.page);
				} else if (pageStatesMatch(local, written.page)) {
					if (written.page.deleted_at === null) pages.push(toSyncedLocalPage(written.page, local));
				} else await conflict(local, written.page);
			} else if (written.page!.deleted_at === null)
				pages.push(toSyncedLocalPage(written.page!, local));
		}

		let pageSyncError: unknown;
		for (const local of localSession.pages.filter(
			(page) => page.userId === userId && !page.sharedRole
		)) {
			if (local.isEphemeral) {
				pages.push(local);
				continue;
			}
			const remote = remoteById.get(local.id);
			remoteById.delete(local.id);
			const settled = { pages: pages.length, conflicts: conflictIds.length };
			try {
				await syncOwned(local, remote);
			} catch (error) {
				if (stopsSyncPass(error, signal)) throw error;
				// Keep this page as it is for the next pass, and go on to the others.
				pages.length = settled.pages;
				conflictIds.length = settled.conflicts;
				pages.push(local);
				pageSyncError ??= error;
			}
		}
		for (const remote of remoteById.values()) {
			if (remote.deleted_at === null) {
				pages.push(toSyncedLocalPage(remote, null));
				pulledIds.push(remote.id);
			}
		}
		if (docs) {
			// Pages become CRDT documents lazily: the open page, and pages just saved.
			for (const [index, page] of pages.entries()) {
				if (
					!page.crdt &&
					!page.isEphemeral &&
					page.deletedAt === null &&
					page.syncStatus === 'synced' &&
					page.serverRevision != null &&
					(page.id === localSession.activePageId || pushedIds.includes(page.id))
				) {
					const outcome = await seedCrdtPage(docs, page, userId, true, signal);
					if (outcome) {
						pages[index] = outcome.page;
						crdtMerges.push(outcome.merge);
					}
				}
			}
		}
		const shared = localSession.pages.filter(
			(page) => page.userId === userId && page.sharedRole && !page.link
		);
		const linked = localSession.pages.filter((page) => page.userId === userId && page.link);
		let sharedSyncFailed = false;
		if (api.shared && options.includeShared !== false) {
			try {
				const result = await syncSharedPages(
					api.shared,
					docs,
					userId,
					shared,
					localSession.activePageId,
					now,
					signal
				);
				pages.push(...result.pages);
				pushedIds.push(...result.pushedIds);
				pulledIds.push(...result.pulledIds);
				conflictIds.push(...result.conflictIds);
				crdtMerges.push(...result.crdtMerges);
				nextActivePageId = result.replacements.get(nextActivePageId) ?? nextActivePageId;
				sharedSyncFailed = result.failed;
			} catch (error) {
				if (signal?.aborted || httpStatus(error) === 401) throw error;
				pages.push(...shared);
				sharedSyncFailed = true;
			}
		} else {
			pages.push(...shared);
		}
		const syncedPageIds = new Set(pages.map((page) => page.id));
		for (const page of linked) {
			if (!syncedPageIds.has(page.id)) pages.push(page);
			else if (page.syncStatus !== 'synced') pages.push(forkConflictPage(page, now));
		}
		if (!pages.some((page) => page.deletedAt === null)) {
			pages.push(createPage('', { userId, isEphemeral: true }));
		}
		return {
			session: ensureValidActivePage({
				pages: sortPagesByRecency(pages),
				activePageId: nextActivePageId,
				// A failed page's remote changes must be listed again by the next pass.
				syncCursor: pageSyncError === undefined ? snapshot.cursor : localSession.syncCursor
			}),
			pushedCount: pushedIds.length,
			pulledCount: pulledIds.length,
			conflictCount: conflictIds.length,
			pushedIds,
			pulledIds,
			conflictIds,
			...(sharedSyncFailed && { sharedSyncFailed }),
			...(pageSyncError !== undefined && { pageSyncError }),
			...(adoptions.length > 0 && { adoptions }),
			...(crdtMerges.length > 0 && { crdtMerges })
		};
	} finally {
		syncInProgress = false;
	}
}

async function syncSharedPages(
	api: SharedPagesSyncApi,
	docs: PageDocsApi | undefined,
	userId: string,
	localPages: EditorPage[],
	activePageId: string,
	now: Date,
	signal?: AbortSignal
) {
	const snapshot = await api.listSharedPages(signal);
	if (!Array.isArray(snapshot?.pages)) throw new Error('Invalid shared pages response.');
	const byId = new Map<string, RemoteSharedPage>();
	for (const remote of snapshot.pages) {
		validateSharedPage(remote, userId);
		byId.set(remote.id, remote);
	}
	const byOwner = new Map([...byId.values()].map((remote) => [remote.id, remote.user_id]));
	const pages: EditorPage[] = [];
	const pulledIds: string[] = [];
	const pushedIds: string[] = [];
	const conflictIds: string[] = [];
	const replacements = new Map<string, string>();
	const crdtMerges: CrdtMerge[] = [];
	let failed = false;

	function preserveDraft(local: EditorPage, replaceActive = false) {
		const fork = forkConflictPage(local, now);
		pages.push(fork);
		conflictIds.push(local.id);
		if (replaceActive) replacements.set(local.id, fork.id);
	}

	function accept(remote: RemoteSharedPage, local: EditorPage | null) {
		pages.push({ ...toSyncedLocalPage(remote, local), userId, sharedRole: remote.role });
		if (!local || remote.revision !== local.serverRevision || remote.role !== local.sharedRole) {
			pulledIds.push(remote.id);
		}
	}

	function isAccessError(error: unknown) {
		const status = httpStatus(error);
		if (signal?.aborted || status === 401) throw error;
		return status === 403 || status === 404;
	}

	async function syncCrdt(local: EditorPage, remote: RemoteSharedPage, dirty: boolean) {
		const canEdit = remote.role === 'edit';
		// Lost edit access: keep unsynced work as an owned copy.
		if (dirty && !canEdit) preserveDraft(local);
		try {
			const outcome = await syncCrdtPage(docs!, local, remote, {
				canEdit,
				ownerId: remote.user_id,
				signal
			});
			if (!outcome) {
				accept(remote, local);
				return;
			}
			if (outcome.diverged && canEdit) preserveDraft(local);
			pages.push({ ...outcome.page, userId, sharedRole: remote.role });
			crdtMerges.push(outcome.merge);
			if (outcome.pushed) pushedIds.push(local.id);
			if (outcome.pulled || remote.role !== local.sharedRole) pulledIds.push(local.id);
		} catch (error) {
			if (isAccessError(error)) {
				if (dirty && canEdit) preserveDraft(local, true);
			} else {
				pages.push(local);
				failed = true;
			}
		}
	}

	for (const local of localPages) {
		const remote = byId.get(local.id);
		byId.delete(local.id);
		const dirty = local.sharedRole === 'edit' && local.syncStatus !== 'synced';
		if (!remote) {
			if (dirty) preserveDraft(local, true);
			continue;
		}
		if (docs && (local.crdt || remote.crdt_enabled)) {
			await syncCrdt(local, remote, dirty);
			continue;
		}
		if (!dirty || pageStatesMatch(local, remote)) {
			accept(remote, local);
			continue;
		}
		if (remote.role !== 'edit' || remote.revision !== local.serverRevision) {
			preserveDraft(local);
			accept(remote, local);
			continue;
		}

		try {
			const result = await api.writeSharedPage(
				{
					id: local.id,
					title: local.title,
					content: local.content,
					updated_at: local.updatedAt,
					expected_revision: remote.revision
				},
				signal
			);
			validateSharedPage(result?.page, userId);
			if (
				typeof result.conflict !== 'boolean' ||
				result.page.id !== local.id ||
				result.page.user_id !== remote.user_id
			) {
				throw new Error('Invalid shared page write response.');
			}
			if (result.conflict && docs && result.page.crdt_enabled) {
				await syncCrdt(local, result.page, dirty);
				continue;
			}
			if (result.conflict && !pageStatesMatch(local, result.page)) preserveDraft(local);
			if (!result.conflict) pushedIds.push(local.id);
			accept(result.page, local);
		} catch (error) {
			const status = httpStatus(error);
			if (signal?.aborted || status === 401) throw error;
			if (status === 403 || status === 404) {
				// Permission changed after the pull. Keep unsynced work as an owned fork,
				// not an editable copy of a page we may no longer be allowed to see.
				preserveDraft(local, true);
			} else {
				pages.push(local);
				failed = true;
			}
		}
	}
	for (const remote of byId.values()) accept(remote, null);
	if (docs) {
		const index = pages.findIndex((page) => page.id === activePageId);
		const page = pages[index];
		if (
			page &&
			!page.crdt &&
			page.sharedRole === 'edit' &&
			page.syncStatus === 'synced' &&
			page.serverRevision != null
		) {
			const ownerId = byOwner.get(page.id);
			try {
				const outcome = ownerId ? await seedCrdtPage(docs, page, ownerId, true, signal) : null;
				if (outcome) {
					pages[index] = { ...outcome.page, userId, sharedRole: page.sharedRole };
					crdtMerges.push(outcome.merge);
				}
			} catch (error) {
				if (!isAccessError(error)) failed = true;
			}
		}
	}
	return { pages, pulledIds, pushedIds, conflictIds, replacements, crdtMerges, failed };
}

/**
 * Moves unsynced text edits of CRDT pages into their documents. Persist the returned
 * session before syncing it. Returns the same session when nothing changed.
 */
export function captureSessionCrdtEdits(session: EditorSession): EditorSession {
	let changed = false;
	const pages = session.pages.map((page) => {
		const captured = captureCrdtEdits(page);
		changed ||= captured !== page;
		return captured;
	});
	return changed ? { ...session, pages } : session;
}

/**
 * Asks the server to turn a synced page into a CRDT document, then loads it. Seeding is
 * best effort: an older API or a concurrent edit leaves the page on whole-text sync.
 */
async function seedCrdtPage(
	docs: PageDocsApi,
	page: EditorPage,
	ownerId: string,
	canEdit: boolean,
	signal?: AbortSignal
) {
	try {
		const seeded = await docs.seedPageDoc(page.id, page.serverRevision!, signal);
		if (!seeded || seeded.conflict || seeded.enabled !== true) return null;
		const outcome = await syncCrdtPage(docs, page, null, { canEdit, ownerId, signal });
		return outcome && !outcome.diverged ? outcome : null;
	} catch (error) {
		const status = httpStatus(error);
		if (signal?.aborted || status === 401) throw error;
		return null;
	}
}

/**
 * Applies a pass's CRDT merges to the live session: edits typed while the pass ran are
 * replayed on top of the merged documents, and carets follow the text they were in.
 * Returns the session and the IDs whose selections were already mapped.
 */
export function applyCrdtMerges(
	nextSession: EditorSession,
	currentSession: EditorSession,
	sourceSession: EditorSession,
	merges: readonly CrdtMerge[] | undefined
): { session: EditorSession; mappedIds: Set<string> } {
	const mappedIds = new Set<string>();
	if (!merges?.length) return { session: nextSession, mappedIds };
	const currentById = new Map(currentSession.pages.map((page) => [page.id, page]));
	const sourceById = new Map(sourceSession.pages.map((page) => [page.id, page]));
	const mergeById = new Map(merges.map((merge) => [merge.pageId, merge]));
	const pages: EditorPage[] = [];
	for (const page of nextSession.pages) {
		const merge = mergeById.get(page.id);
		const current = currentById.get(page.id);
		if (!merge || !current || current.userId !== page.userId) {
			pages.push(page);
			continue;
		}
		const rebased = rebaseCrdtPage(current, sourceById.get(page.id) ?? null, page, merge);
		if (rebased.fork) pages.push(forkConflictPage(current));
		pages.push(rebased.page);
		mappedIds.add(page.id);
	}
	return { session: ensureValidActivePage({ ...nextSession, pages }), mappedIds };
}

function validateSharedPage(page: RemoteSharedPage, recipientId: string) {
	if (
		!page ||
		typeof page.user_id !== 'string' ||
		page.user_id === recipientId ||
		(page.role !== 'view' && page.role !== 'edit') ||
		page.deleted_at !== null
	) {
		throw new Error('Invalid shared page response.');
	}
	validateRemotePage(page, page.user_id);
}

function httpStatus(error: unknown) {
	return error && typeof error === 'object' && 'status' in error ? error.status : null;
}

/**
 * Failures no other page could get past: cancellation, sign-in, an unsupported client,
 * another account answering, or no response at all.
 */
function stopsSyncPass(error: unknown, signal?: AbortSignal) {
	const status = httpStatus(error);
	return (
		signal?.aborted ||
		status === 401 ||
		status === 426 ||
		error instanceof AccountChangedError ||
		error instanceof TypeError ||
		(error instanceof DOMException &&
			(error.name === 'TimeoutError' || error.name === 'AbortError'))
	);
}

export async function fetchRemoteActivePageId(
	api: PagesApi,
	signal?: AbortSignal
): Promise<string | null> {
	return (await api.getSettings({ signal }))?.active_page_id ?? null;
}

export function forkConflictPage(page: EditorPage, now = new Date()): EditorPage {
	const timestamp = now.toISOString();
	const fork = createPage(page.content, {
		userId: page.userId,
		now: timestamp,
		isEphemeral: false
	});
	return {
		...fork,
		title: `${page.title} ${buildConflictSuffix(now)}`.trim(),
		content: page.content,
		text: page.content,
		selectionStart: page.selectionStart,
		selectionEnd: page.selectionEnd,
		deletedAt: null,
		syncStatus: 'dirty',
		isEphemeral: false
	};
}

export async function pushRemoteActivePageId(api: PagesApi, activePageId: string) {
	await api.updateSettings({ active_page_id: activePageId });
}

function toSyncedLocalPage(remote: RemotePageRow, localPage: EditorPage | null): EditorPage {
	const base =
		localPage ??
		createPage(remote.content, {
			id: remote.id,
			userId: remote.user_id,
			now: remote.created_at,
			isEphemeral: false
		});

	return {
		...base,
		id: remote.id,
		userId: remote.user_id,
		title: remote.title,
		content: remote.content,
		text: remote.content,
		createdAt: remote.created_at,
		updatedAt: remote.updated_at,
		deletedAt: remote.deleted_at,
		lastSyncedAt: remote.updated_at,
		serverRevision: remote.revision,
		lastKnownRemoteUpdatedAt: remote.updated_at,
		lastKnownRemoteDeletedAt: remote.deleted_at,
		syncStatus: 'synced',
		isEphemeral: false
	};
}

function preserveLocalSelection(page: EditorPage, selectionSource: EditorPage): EditorPage {
	return {
		...page,
		selectionStart: Math.max(0, Math.min(selectionSource.selectionStart, page.content.length)),
		selectionEnd: Math.max(0, Math.min(selectionSource.selectionEnd, page.content.length))
	};
}

function toRemoteShape(page: EditorPage): Omit<RemotePageRow, 'revision'> {
	return {
		id: page.id,
		user_id: page.userId,
		title: page.title,
		content: page.content,
		created_at: page.createdAt,
		updated_at: page.updatedAt,
		deleted_at: page.deletedAt
	};
}

function hasPageChangedSinceSource(currentPage: EditorPage, sourcePage: EditorPage) {
	return (
		currentPage.editGeneration !== sourcePage.editGeneration ||
		currentPage.title !== sourcePage.title ||
		currentPage.content !== sourcePage.content ||
		currentPage.deletedAt !== sourcePage.deletedAt ||
		currentPage.updatedAt !== sourcePage.updatedAt ||
		currentPage.isEphemeral !== sourcePage.isEphemeral
	);
}

function mergeSyncedBaselineIntoCurrentPage(
	currentPage: EditorPage,
	syncedPage: EditorPage
): EditorPage {
	const nextPage: EditorPage = {
		...currentPage,
		userId: syncedPage.userId,
		createdAt: syncedPage.createdAt,
		lastSyncedAt: syncedPage.lastSyncedAt,
		serverRevision: syncedPage.serverRevision,
		lastKnownRemoteUpdatedAt: syncedPage.lastKnownRemoteUpdatedAt,
		lastKnownRemoteDeletedAt: syncedPage.lastKnownRemoteDeletedAt
	};

	return { ...nextPage, syncStatus: 'dirty' };
}

function pageStatesMatch(localPage: EditorPage, remote: Omit<RemotePageRow, 'revision'>) {
	return (
		localPage.title === remote.title &&
		localPage.content === remote.content &&
		(localPage.deletedAt ?? null) === (remote.deleted_at ?? null)
	);
}

function validateRemotePage(page: RemotePageRow, userId: string) {
	if (page && typeof page.user_id === 'string' && page.user_id !== userId)
		throw new AccountChangedError();
	if (
		!page ||
		page.user_id !== userId ||
		typeof page.id !== 'string' ||
		!Number.isSafeInteger(page.revision) ||
		page.revision < 1 ||
		typeof page.content !== 'string' ||
		typeof page.title !== 'string' ||
		typeof page.created_at !== 'string' ||
		typeof page.updated_at !== 'string' ||
		(page.deleted_at !== null && typeof page.deleted_at !== 'string')
	) {
		throw new Error('Invalid page sync response. Your local drafts were preserved.');
	}
}

function buildConflictSuffix(now: Date) {
	const label = new Intl.DateTimeFormat(undefined, {
		dateStyle: 'medium',
		timeStyle: 'short'
	}).format(now);

	return `(Local conflict ${label})`;
}
