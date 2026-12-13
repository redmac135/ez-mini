<script lang="ts">
	import { browser } from '$app/environment';
	import { getSearchPreview, splitSearchMatch } from '$lib/search-preview';
	import { replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page as appPage } from '$app/state';
	import type { AuthSessionSummary } from '@ez/auth';
	import { createAccountDataController, type SignOutRequest } from '@ez/account';
	import { createOfflineAuthStore } from '$lib/auth/offline-auth-store';
	import { onDestroy, onMount, tick } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { fade } from 'svelte/transition';
	import { Editor, type EditorDocument } from '@ez/editor';
	import {
		APP_UPDATED_NOTICE,
		APP_UPDATED_NOTICE_EVENT,
		consumeQueuedAppUpdatedNotice
	} from '$lib/pwa-update-notice';
	import { loadEditorAuthState, type LoadedEditorAuthState } from '$lib/auth/editor-auth-state';
	import { downloadPdf } from '$lib/editor/pdf-download';
	import {
		clearCachedAuthSessionForUser as clearCachedAuthSessionForUserInStorage,
		readCachedAuthSession as readCachedAuthSessionFromStorage,
		writeCachedAuthSession as writeCachedAuthSessionToStorage
	} from '$lib/auth/session-cache';
	import {
		AccountLoading,
		AccountDialogs,
		AppShell,
		Button,
		ConfirmModal,
		FloatingMenu,
		Icon,
		Modal,
		Navbar,
		Sidebar,
		ToastStack,
		Workspace,
		createToastController
	} from '@ez/ui';
	import {
		getSettledAppSyncStatus as deriveSettledAppSyncStatus,
		type AppSyncStatus
	} from '$lib/editor/app-sync-status';
	import { createActivePageController } from '$lib/editor/active-page-controller';
	import {
		applyEditorStateUpdate,
		applyHydratedSession,
		applySessionUpdate,
		keepPreHydrationDrafts,
		type PageEditorUpdate
	} from '$lib/editor/core/app-state';
	import { createSyncController, getFailedSyncStatus, getSyncStatusLabel } from '@ez/sync';
	import {
		areEditorSessionsEquivalent,
		getChangedPageEvents,
		type ChangedPageEvent,
		type LocalPageEventType
	} from '$lib/editor/persistence/session-events';
	import {
		createPageBroadcastMessage,
		PAGES_CHANNEL_NAME,
		readPageBroadcastMessage
	} from '$lib/editor/persistence/page-broadcast';
	import { mergeEditorSelections } from '$lib/editor/persistence/session-selection';
	import { exportPages } from '$lib/editor/core/data-export';
	import { buildCountOptions, type CountDisplayMode } from '$lib/editor/core/metrics';
	import {
		cycleCountVisibility,
		DEFAULT_PREFERENCES,
		getCountVisibilityLabel,
		normalizePreferences,
		type EditorPreferences,
		type ThemeMode
	} from '$lib/editor/core/preferences';
	import { EditorStorage } from '$lib/editor/persistence/storage';
	import { ANONYMOUS_USERID, LOCAL_RECORD_FORMAT } from '$lib/editor/persistence/records';
	import { getAnonymousFruitName } from '$lib/editor/anonymous-name';
	import {
		applyCrdtMerges,
		forkConflictPage,
		pushRemoteActivePageId,
		reconcileSyncResult,
		syncUserPages
	} from '$lib/editor/sync';
	import {
		auth,
		getPageDocTopic,
		pagesApiForSession,
		setActiveSession,
		pageLinkApi,
		pageLinkSharingApi,
		pageLiveUrl,
		pagesApi,
		pageSharingApi
	} from '$lib/api';
	import { PUBLIC_SUPABASE_PUBLISHABLE_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public';
	import { connectSupabaseRealtime, createDoorbell } from '$lib/editor/collab/doorbell';
	import { syncCrdtPage } from '$lib/editor/collab/crdt-sync';
	import { createTabDocs } from '$lib/editor/collab/tab-docs';
	import { listenForUpdate, safeToReload } from '$lib/pwa/update-listener';
	import { lineageCompatible, textHash } from '$lib/editor/collab/page-doc';
	import {
		createTabCursors,
		type TabChannel,
		type TabCursors,
		type TabCursorSource
	} from '$lib/editor/collab/tab-cursors';
	import { createSaveQueue, type SaveJob } from '$lib/editor/persistence/save-queue';
	import { storedPageBehind, type PageAdoption } from '$lib/editor/persistence/storage';
	import type { RemoteCursorSource } from '$lib/editor/collab/live-page';
	import { createLiveRoom, type LiveJoin, type LivePeer } from '$lib/editor/collab/live-room';
	import { applyLiveUpdates } from '$lib/editor/collab/live-page';
	import ShareModal from '$lib/ShareModal.svelte';
	import { mergeScopedLinkPages } from '$lib/editor/sharing';
	import {
		clonePageForUser,
		createPage,
		createSession,
		markPageDeleted,
		ensureValidActivePage,
		getRemoteActivePageUpdateTarget,
		sortPagesByRecency,
		materializePage,
		type EditorPage,
		type EditorSession,
		updatePageTitle
	} from '$lib/editor/core/session';

	let session: EditorSession = { pages: [], activePageId: '' };
	let drawerOpen = false;
	let searchOpen = false;
	let searchQuery = '';
	let searchInput: HTMLInputElement | null = null;
	let loaded = false;
	let localReadFailed = false;
	// A later read in this tab can still succeed and would save whatever was entered here.
	$: editingBlocked = localReadFailed && !loaded;
	let menuPageId: string | null = null;
	let editingPageId: string | null = null;
	let deletePageId: string | null = null;
	let titleDraft = '';
	let countDisplayMode: CountDisplayMode = 'words';
	let chromeVisible = true;
	let isMobileViewport = false;
	let previousActiveText = '';

	let importPromptOpen = false;
	let authUser: AuthSessionSummary | null = null;
	let authBusy = false;
	let authMessage = '';
	let pendingAnonymousImportSession: EditorSession | null = null;
	let invitedPageId: string | null = null;
	let inviteStatus: 'waiting' | 'unavailable' | 'error' = 'waiting';
	let syncBusy = false;
	let activeSync: Promise<void> | null = null;
	// Every sync pass in this tab, for any account, runs after the one before it.
	let syncSlot: Promise<unknown> = Promise.resolve();
	let syncAbort: AbortController | null = null;
	let appSyncStatus: AppSyncStatus = 'synced';

	let titleInput: HTMLInputElement | null = null;
	let countButton: HTMLButtonElement | null = null;
	let settingsButton: HTMLButtonElement | null = null;
	let exportButton: HTMLButtonElement | null = null;
	let shareButton: HTMLButtonElement | null = null;
	let drawerToggleButton: HTMLButtonElement | null = null;
	let workspaceSection: HTMLElement | null = null;

	let countMenuOpen = false;
	let settingsMenuOpen = false;
	type ShareContext = {
		pageId: string;
		accountKey: string;
		mode: 'owner' | 'signed-out' | 'recipient';
	};
	type PublicLinkRoute = { usernameSlug: string; pageSlug: string; role: 'view' | 'edit' };
	let pendingPublicLink: PublicLinkRoute | null = null;
	let linkOpenedReadOnly = false;
	let linkState: 'idle' | 'loading' | 'offline' | 'error' | 'ready' = 'idle';
	let linkLoadError = '';
	let linkAuthorName = '';
	const linkSyncTimers = new SvelteMap<string, ReturnType<typeof setTimeout>>();
	const activeLinkSyncs = new SvelteMap<string, Promise<void>>();
	let shareContext: ShareContext | null = null;
	let exportOpen = false;
	const exportFormats = ['Formatted', 'Markdown'] as const;
	let exportFormat: (typeof exportFormats)[number] = 'Formatted';
	let exportBusy = false;
	let exportError = '';
	let exportDialog: HTMLDivElement | null = null;
	let editorDocument: EditorDocument | null = null;
	let editorDocumentPageId = '';
	let hideChromeTimeout: ReturnType<typeof setTimeout> | null = null;
	let preferences: EditorPreferences = DEFAULT_PREFERENCES;

	let toastNotices: Array<{ id: number; message: string }> = [];
	const toastController = createToastController((notices) => (toastNotices = notices));
	// This tab's identity. It names the tab as a writer of local data and as a collaborator,
	// and it is never an account or a Yjs client ID.
	const tabId = browser ? crypto.randomUUID() : 'prerender';
	const tabDocs = createTabDocs({ writerId: tabId });
	// Pages whose text this tab changed since their edits were last recorded in their document.
	const editedPageIds = new SvelteSet<string>();
	const saveQueue = createSaveQueue(runSave);
	let tabCursors: TabCursors | null = null;
	let tabCursorChannel: BroadcastChannel | null = null;
	let tabPeerVersion = 0;
	let suppressEditorFocus = false;
	// Pages this tab has written with the current record format. A stored copy of one that no
	// longer carries the stamp was rewritten by an older version of the app.
	const savedByThisTab = new SvelteSet<string>();
	// The text of each page as this tab last wrote it to the device or read it from there.
	const storedTexts = new SvelteMap<string, string>();
	const ACCOUNT_DATA_DELETED = 'account-data-deleted';
	let olderTabSeen = false;
	// A newer version is installed; this tab keeps running the one it loaded.
	let updateAvailable = false;
	// What each page has said in this tab, by hash. A stored text that is one of these is an old
	// copy written back by a stale tab; any other text holds something this tab never had.
	const heldTexts = new SvelteMap<string, SvelteSet<string>>();
	const HELD_TEXT_LIMIT = 4000;

	function rememberText(page: EditorPage) {
		let held = heldTexts.get(page.id);
		if (!held) heldTexts.set(page.id, (held = new SvelteSet()));
		held.add(textHash(page.content));
		if (held.size > HELD_TEXT_LIMIT) held.delete(held.values().next().value!);
	}

	function rememberChangedTexts(previous: EditorSession, next: EditorSession) {
		const before = new Map(previous.pages.map((page) => [page.id, page.content]));
		for (const page of next.pages) {
			if (before.get(page.id) !== page.content) rememberText(page);
		}
	}
	// The last write to this device's storage failed, so edits are only in memory.
	let localSaveFailed = false;
	let networkOnline = true;
	// Live notices for the open CRDT page. Joined only after load, while online and signed
	// in; a ring just starts a normal sync, so nothing ever waits on this socket.
	const doorbell = createDoorbell({
		getTopic: (pageId, signal) => getPageDocTopic(pageId, signal),
		connect: () => connectSupabaseRealtime(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY),
		onRing(pageId, headSeq) {
			const page = session.pages.find((entry) => entry.id === pageId);
			if (page?.crdt && BigInt(headSeq) <= BigInt(page.crdt.serverSeq)) return;
			requestImmediateSync();
		}
	});
	// Live editing on the open CRDT page: collaborators' cursors and their stored edits
	// arrive over the page's room, and this device's edits are pushed within a second.
	// Joined only after load, while online and signed in; the page never waits on it.
	let liveJoin: (LiveJoin & { pageId: string }) | null = null;
	let livePeers: LivePeer[] = [];
	const liveUpdates = new SvelteMap<string, SvelteMap<string, Uint8Array>>();
	let liveTask: Promise<void> | null = null;
	let liveQueued: { pageId: string; pull: boolean } | null = null;
	let liveAbort: AbortController | null = null;
	let livePushTimer: ReturnType<typeof setTimeout> | null = null;
	let livePushDeadline: ReturnType<typeof setTimeout> | null = null;
	let liveGapTimer: ReturnType<typeof setTimeout> | null = null;
	let liveCursorTimer: ReturnType<typeof setTimeout> | null = null;
	const liveRoom = createLiveRoom({
		url: pageLiveUrl,
		onJoined(pageId, join) {
			liveJoin = { ...join, pageId };
			const page = session.pages.find((entry) => entry.id === pageId);
			if (!page?.crdt) return;
			// The room checked access just now; refresh permissions if they moved.
			if ((page.sharedRole ?? 'owner') !== join.role) requestImmediateSync();
			requestLiveSync(pageId, { pull: true });
			queueLiveCursor();
		},
		onPeers(pageId, peers) {
			livePeers = liveJoin?.pageId === pageId || peers.length === 0 ? peers : livePeers;
		},
		onUpdate(pageId, seq, update) {
			let pending = liveUpdates.get(pageId);
			if (!pending) liveUpdates.set(pageId, (pending = new SvelteMap()));
			pending.set(seq, update);
			flushLiveUpdates(pageId);
		},
		onAccessChanged() {
			requestImmediateSync();
		},
		onLeft(pageId) {
			if (liveJoin?.pageId === pageId) {
				liveJoin = null;
				queueLiveCursor();
			}
			livePeers = [];
			liveUpdates.delete(pageId);
		}
	});
	const LIVE_PUSH_DELAY_MS = 250;
	const LIVE_PUSH_MAX_DELAY_MS = 1000;
	const LIVE_GAP_PULL_DELAY_MS = 1000;
	const LIVE_CURSOR_DELAY_MS = 80;
	let pagesChannel: BroadcastChannel | null = null;
	let editorIdleTimeout: ReturnType<typeof setTimeout> | null = null;
	let sidebarSwipeStart: { x: number; y: number } | null = null;
	let sidebarSwipeTracking = false;

	const LOCAL_PAGE_EVENT_TYPES: Set<LocalPageEventType> = new Set([
		'page-updated',
		'title-updated',
		'new-page',
		'deleted-page'
	]);

	const TOP_REVEAL_HEIGHT = 112;
	const CHROME_HIDE_DELAY = 1400;
	const MOBILE_VIEWPORT_QUERY = '(max-width: 720px)';
	const SIDEBAR_SWIPE_EDGE_PX = 28;
	const SIDEBAR_SWIPE_MIN_X = 72;
	const SIDEBAR_SWIPE_MAX_Y = 42;
	const EDIT_SYNC_DEBOUNCE_MS = 3000;
	const ACTIVE_PAGE_PUSH_DEBOUNCE_MS = 300;
	const syncController = createSyncController({
		delayMs: EDIT_SYNC_DEBOUNCE_MS,
		runSync: executeSync
	});
	const activePageController = createActivePageController({
		delayMs: ACTIVE_PAGE_PUSH_DEBOUNCE_MS,
		runPush: async (pageId: string) => {
			if (!authUser || !loaded) {
				return;
			}

			try {
				await pushRemoteActivePageId(pagesApi, pageId);
			} catch (error) {
				await account.handleAuthFailure(error);
			}
		}
	});
	const account = createAccountDataController<LoadedEditorAuthState>({
		authClient: auth,
		appName: 'blank',
		offlineStore: browser ? createOfflineAuthStore(window.localStorage) : undefined,
		adapter: {
			beforeSignOut: confirmSignOut,
			loadAnonymous: () => loadBlankAccountData(null),
			loadAccount: (user, options) => loadBlankAccountData(user, options),
			async restoreLocalContext(user) {
				applyLoadedBlankAccountData(await loadBlankAccountData(user));
			},
			deleteAccountData: (userId) => deleteLocalUserData(userId),
			onLoaded({ user, data }) {
				const previousSession = session;
				applyLoadedBlankAccountData(data);
				if (!user) return;
				if (data.initialSyncCompleted) {
					void persistWorkspaceState(previousSession, session, user.userId);
				}
				queueMicrotask(requestImmediateSync);
			}
		},
		getErrorMessage,
		replaceOAuthUrl: (url) => {
			replaceState(resolve(appRouteFor(new URL(url))), appPage.state);
		},
		onNotice(message) {
			showStatusNotice(message);
		},
		onAuthChanged(nextUser) {
			writeCachedAuthSession(nextUser);
			setActiveSession(nextUser?.sessionId ?? null);
		}
	});
	let accountState = account.getState();

	$: activePage = getActivePage(session);
	$: visiblePages = session.pages.filter((page) => page.deletedAt === null);
	$: activeText = activePage.content;
	$: hasDocumentContent = activeText.length > 0;
	$: countOptions = buildCountOptions(activeText);
	$: currentCountLabel =
		countOptions.find((option) => option.id === countDisplayMode)?.label ?? countOptions[0].label;
	$: countVisibleInChrome = preferences.countVisibility !== 'hidden';
	$: countPinnedVisible = preferences.countVisibility === 'pinned';
	$: countVisible =
		countVisibleInChrome &&
		!drawerOpen &&
		(isMobileViewport || chromeVisible || countPinnedVisible || countMenuOpen);
	$: countDockedRight = countPinnedVisible && !chromeVisible && !settingsMenuOpen;
	$: pageTheme = preferences.themeMode;
	$: deletePage = deletePageId
		? (session.pages.find((page) => page.id === deletePageId) ?? null)
		: null;
	$: syncStatusLabel = getSyncStatusLabel(appSyncStatus);
	$: accountState = $account;
	$: authUser = accountState.user;
	$: authBusy = accountState.authBusy;
	$: authMessage = accountState.authMessage;
	$: if (shareContext && !matchesShareContext(shareContext, activePage.id, accountState))
		closeShare();
	$: if (accountState.authBusy || accountState.contextTransition) {
		syncAbort?.abort();
		liveAbort?.abort();
		liveUpdates.clear();
	}

	$: if (!hasDocumentContent || drawerOpen || countMenuOpen || settingsMenuOpen || shareContext) {
		chromeVisible = true;
		clearHideChromeTimeout();
	}

	$: if (isMobileViewport) {
		chromeVisible = true;
		clearHideChromeTimeout();
	}

	$: if (activeText !== previousActiveText) {
		const textIsEmpty = activeText.length === 0;
		previousActiveText = activeText;

		if (isMobileViewport || textIsEmpty) {
			chromeVisible = true;
			clearHideChromeTimeout();
		} else if (!drawerOpen && !countMenuOpen && !shareContext) {
			chromeVisible = false;
			clearHideChromeTimeout();
		}
	}

	$: if (loaded) {
		applyTheme(pageTheme);
	}

	$: liveRoom.watch(
		loaded &&
			authUser &&
			networkOnline &&
			!accountState.contextTransition &&
			activePage.crdt &&
			activePage.deletedAt === null &&
			!activePage.isEphemeral &&
			!activePage.link
			? { key: `${authUser.sessionId}:${activePage.id}`, pageId: activePage.id }
			: null
	);

	// The live room already delivers each change; the doorbell covers pages without it.
	$: doorbell.watch(
		loaded &&
			authUser &&
			networkOnline &&
			activePage.crdt &&
			activePage.deletedAt === null &&
			liveJoin?.pageId !== activePage.id
			? activePage.id
			: null
	);

	$: liveOnActivePage = liveJoin !== null && liveJoin.pageId === activePage.id;
	// Other collaborators' carets: the live room's when it is joined, otherwise the other tabs'.
	$: tabPeers = readTabPeers(tabPeerVersion, activePage, authUser);
	$: cursorSources = mergeCursorSources(tabPeers, liveOnActivePage ? livePeers : []);
	$: remoteCursors =
		activePage?.crdt && cursorSources.some((peer) => peer.cursor)
			? tabDocs.resolve(activePage, cursorSources)
			: [];
	$: if (loaded && activePage) queueLiveCursor();

	function getActivePage(currentSession: EditorSession): EditorPage {
		const visiblePage =
			currentSession.pages.find(
				(page) => page.id === currentSession.activePageId && page.deletedAt === null
			) ?? currentSession.pages.find((page) => page.deletedAt === null);

		if (visiblePage) {
			return visiblePage;
		}

		return currentSession.pages[0] ?? createPage('', { userId: getScopedUserId() });
	}

	function getSettledAppSyncStatus(currentSession: EditorSession): AppSyncStatus {
		return deriveSettledAppSyncStatus(currentSession, isBrowserOnline());
	}

	function queueRemoteActivePageUpdate(previousSession: EditorSession, nextSession: EditorSession) {
		const pageId = getRemoteActivePageUpdateTarget(previousSession, nextSession);
		if (!pageId || !authUser || !loaded) {
			return;
		}

		activePageController.schedule(pageId);
	}

	function persistSession(nextSession: EditorSession) {
		const normalizedSession = ensureValidActivePage(nextSession);
		const previousSession = session;
		const transition = applySessionUpdate({ session, loaded }, normalizedSession);
		session = transition.state.session;
		queueRemoteActivePageUpdate(previousSession, transition.state.session);
		if (transition.persistedSession) {
			void persistWorkspaceState(previousSession, transition.persistedSession);
		}
	}

	/** Brings document state a sync pass or another tab produced into the tab's live documents. */
	function mergeIntoLiveDocs(next: EditorSession, previous: EditorSession): EditorSession {
		const before = new Map(previous.pages.map((page) => [page.id, page]));
		let changed = false;
		const pages = next.pages.map((page) => {
			const earlier = before.get(page.id);
			if (!page.crdt || !earlier || earlier.crdt === page.crdt || !tabDocs.has(page.id))
				return page;
			const merged = tabDocs.merge(page);
			changed ||= merged !== page;
			return merged;
		});
		return changed ? { ...next, pages } : next;
	}

	let baseChanges = 0;

	function replaceLocalSession(
		nextSession: EditorSession,
		options: {
			persist?: boolean;
			source?: string;
			details?: Record<string, unknown>;
			/** Pages whose local document the server's replaced on purpose. */
			adoptions?: PageAdoption[];
		} = {}
	) {
		const previousSession = session;
		if (options.adoptions?.length) baseChanges += 1;
		for (const adoption of options.adoptions ?? []) tabDocs.reset(adoption.pageId);
		const editingBefore = !!document.activeElement?.closest?.('.editable');
		const showsOtherPage = (next: EditorSession) =>
			next.activePageId !== previousSession.activePageId;
		const nextWithDocs = ensureValidActivePage(mergeIntoLiveDocs(nextSession, previousSession));
		// Another tab removed the page being typed in. The page shown instead must not take the
		// caret, or what is typed next lands in it unseen.
		if (
			showsOtherPage(nextWithDocs) &&
			editingBefore &&
			/^(refreshPageFromIndexedDb|recoverFromIndexedDb|executeSync|live)/.test(options.source ?? '')
		) {
			suppressEditorFocus = true;
			showStatusNotice('The page you were typing in was changed in another tab.');
			// Long enough for the page shown instead to mount without taking the caret.
			setTimeout(() => (suppressEditorFocus = false), 600);
		}
		session = nextWithDocs;
		rememberChangedTexts(previousSession, session);
		tabDocs.retain(new Set(session.pages.map((page) => page.id)));
		queueRemoteActivePageUpdate(previousSession, session);
		if (loaded && options.persist) {
			void persistWorkspaceState(previousSession, session, getScopedUserId(), options.adoptions);
		}
	}

	function updateActivePage(update: PageEditorUpdate) {
		if (!session.pages.some((page) => page.id === update.pageId && page.sharedRole !== 'view')) {
			return;
		}

		prepareEdit(update.pageId, update.state.text);
		const previousSession = session;
		const transition = applyEditorStateUpdate({ session, loaded }, update);
		session = {
			...transition.state.session,
			pages: sortPagesByRecency(transition.state.session.pages)
		};
		rememberChangedTexts(previousSession, session);
		queueRemoteActivePageUpdate(previousSession, transition.state.session);
		if (transition.persistedSession) {
			const previousPage = previousSession.pages.find(
				(page) => page.id === previousSession.activePageId
			);
			const nextPage = transition.state.session.pages.find(
				(page) => page.id === transition.state.session.activePageId
			);
			const changedNoteData =
				!!previousPage &&
				!!nextPage &&
				(previousPage.title !== nextPage.title ||
					previousPage.content !== nextPage.content ||
					previousPage.deletedAt !== nextPage.deletedAt);
			if (changedNoteData) {
				markSavedLocally();
				scheduleEditorIdleFlush();
				scheduleDebouncedSync();
				scheduleLivePush(update.pageId);
				if (nextPage.link?.role === 'edit') scheduleLinkSync(nextPage.id);
			}
			void persistWorkspaceState(previousSession, transition.persistedSession);
		}
	}

	/**
	 * A page becomes a document before its first change, from the text it has now, so every
	 * tab that starts editing it agrees on the same base. The change itself is recorded in the
	 * document when the page is saved.
	 */
	function prepareEdit(pageId: string, nextText?: string) {
		const page = session.pages.find((entry) => entry.id === pageId);
		if (!page || (nextText !== undefined && nextText === page.content)) return;
		const ensured = tabDocs.ensure(page);
		if (ensured !== page) {
			session = {
				...session,
				pages: session.pages.map((entry) => (entry.id === pageId ? ensured : entry))
			};
		}
		editedPageIds.add(pageId);
	}

	function handleEditorFocusChange(focused: boolean) {
		void focused;
	}

	function scheduleEditorIdleFlush() {
		clearEditorIdleFlush();
		editorIdleTimeout = setTimeout(() => {
			editorIdleTimeout = null;
		}, 900);
	}

	function clearEditorIdleFlush() {
		if (editorIdleTimeout) {
			clearTimeout(editorIdleTimeout);
			editorIdleTimeout = null;
		}
	}

	$: searchResults = (() => {
		const query = searchQuery.trim().toLocaleLowerCase();
		if (!query) return sortPagesByRecency(visiblePages);
		return sortPagesByRecency(
			visiblePages.filter(
				(page) =>
					page.title.toLocaleLowerCase().includes(query) ||
					page.content.toLocaleLowerCase().includes(query)
			)
		).sort((a, b) => {
			const aTitle = a.title.toLocaleLowerCase().includes(query);
			const bTitle = b.title.toLocaleLowerCase().includes(query);
			return Number(bTitle) - Number(aTitle);
		});
	})();

	async function openSearch() {
		searchOpen = true;
		drawerOpen = false;
		await tick();
		searchInput?.focus();
	}

	function selectSearchResult(pageId: string) {
		if (editingPageId) cancelTitleEdit();
		selectPage(pageId);
		searchOpen = false;
		searchQuery = '';
	}

	function selectPage(pageId: string) {
		if (editingPageId) return;
		const targetPage = session.pages.find((page) => page.id === pageId && page.deletedAt === null);
		if (!targetPage) return;
		persistSession({
			...session,
			activePageId: pageId
		});
		menuPageId = null;
		drawerOpen = false;
	}

	function addPage() {
		if (editingBlocked) return;
		const currentActivePageId = session.activePageId;
		const page = createPage('', { userId: getScopedUserId(), isEphemeral: true });
		persistSession({
			...session,
			pages: [
				...session.pages.map((existingPage) =>
					existingPage.id === currentActivePageId ? materializePage(existingPage) : existingPage
				),
				page
			],
			activePageId: page.id
		});
		markSavedLocally();
		menuPageId = null;
		drawerOpen = false;
	}

	function closePage(pageId: string) {
		const deletedPage = session.pages.find((page) => page.id === pageId);
		if (!deletedPage || (deletedPage.sharedRole && !deletedPage.link)) {
			menuPageId = null;
			deletePageId = null;
			return;
		}

		const nextPages = deletedPage.link
			? session.pages.filter((page) => page.id !== pageId)
			: session.pages.map((page) => (page.id === pageId ? markPageDeleted(page) : page));
		const nextVisiblePages = nextPages.filter((page) => page.deletedAt === null);
		if (nextVisiblePages.length === 0) {
			const replacementPage = createPage('', { userId: getScopedUserId(), isEphemeral: true });
			nextPages.push(replacementPage);
			persistSession({
				...session,
				pages: nextPages,
				activePageId: replacementPage.id
			});
		} else {
			const nextActivePageId =
				session.activePageId === pageId
					? (nextVisiblePages[0]?.id ?? session.activePageId)
					: session.activePageId;

			persistSession({
				...session,
				pages: nextPages,
				activePageId: nextActivePageId
			});
		}
		menuPageId = null;
		deletePageId = null;
		markSavedLocally();
		requestImmediateSync();
	}

	async function toggleMenu(pageId: string, button: HTMLButtonElement) {
		if (editingPageId === pageId) return;
		menuPageId = menuPageId === pageId ? null : pageId;
		if (menuPageId) {
			await tick();
			button.parentElement?.querySelector('[role="menu"]')?.scrollIntoView({ block: 'nearest' });
		}
	}

	async function startEditingTitle(pageId: string) {
		const page = session.pages.find((entry) => entry.id === pageId);
		if (!page || page.sharedRole === 'view') return;
		menuPageId = null;
		editingPageId = pageId;
		titleDraft = page.title;
		await tick();
		titleInput?.focus();
		titleInput?.select();
	}

	function confirmTitleEdit() {
		if (!editingPageId) return;

		const pageId = editingPageId;
		editingPageId = null;
		prepareEdit(pageId);
		persistSession({
			...session,
			pages: session.pages.map((entry) =>
				entry.id === pageId ? updatePageTitle(entry, titleDraft) : entry
			)
		});
		markSavedLocally();
		requestImmediateSync();
	}

	function cancelTitleEdit() {
		editingPageId = null;
		titleDraft = '';
	}

	function openDeleteModal(pageId: string) {
		menuPageId = null;
		deletePageId = pageId;
	}

	function closeDeleteModal() {
		deletePageId = null;
	}

	async function openLoginOrAccountList() {
		await account.openLoginOrAccountList();
	}

	async function switchAccount() {
		await account.openLoginOrAccountList();
	}

	async function logoutCurrentAccount() {
		if (!authUser || authBusy || syncBusy) return;

		await account.logoutCurrentAccount();
		settingsMenuOpen = false;
	}

	async function logoutAccountSession(sessionId: string, userId: string) {
		clearAllToasts();
		await account.logoutAccountSession(sessionId, userId);
	}

	// Signing out removes the account's pages from this device, so the pages that never reached
	// the account are saved first. Only when that cannot be done is the person asked.
	let signOutPrompt: {
		offline: boolean;
		pages: number;
		resolve: (proceed: boolean) => void;
	} | null = null;

	/** Pages with changes the account does not have, and that are worth keeping. */
	function unsyncedPages(pages: EditorPage[], userId: string) {
		return pages.filter(
			(page) =>
				page.userId === userId &&
				!page.isEphemeral &&
				page.syncStatus !== 'synced' &&
				// A page deleted or emptied before it ever reached the account holds nothing.
				!(page.serverRevision == null && (page.deletedAt !== null || page.content.trim() === ''))
		);
	}

	async function countUnsynced(userId: string, active: boolean): Promise<number> {
		if (active) return unsyncedPages(session.pages, userId).length;
		const stored = await EditorStorage.loadUserState(userId).catch(() => null);
		return stored ? unsyncedPages(stored.pages, userId).length : 0;
	}

	async function confirmSignOut(request: SignOutRequest): Promise<boolean> {
		await saveQueue.idle();
		let unsynced = await countUnsynced(request.userId, request.active);
		if (unsynced === 0) return true;
		if (request.online) {
			// Always try to save first.
			if (request.active) await executeSync({ showSuccessNotice: false });
			else {
				const target = (accountState.sessions ?? []).find(
					(entry) => entry.userId === request.userId
				);
				if (target) await syncInactiveAccount(target);
			}
			unsynced = await countUnsynced(request.userId, request.active);
			if (unsynced === 0) return true;
		}
		return new Promise<boolean>((resolve) => {
			signOutPrompt = { offline: !request.online, pages: unsynced, resolve };
		});
	}

	function answerSignOutPrompt(proceed: boolean) {
		const prompt = signOutPrompt;
		signOutPrompt = null;
		prompt?.resolve(proceed);
	}

	function describeUnsynced(pages: number) {
		return `${pages} ${pages === 1 ? 'page' : 'pages'}`;
	}

	function inSyncSlot<T>(pass: () => Promise<T>): Promise<T> {
		const run = syncSlot.then(pass, pass);
		syncSlot = run.catch(() => {});
		return run;
	}

	/** Syncs a signed-in account that is not the one on screen, from what this device stored. */
	function syncInactiveAccount(target: AuthSessionSummary): Promise<boolean> {
		return inSyncSlot(async () => {
			if (!isBrowserOnline()) return false;
			try {
				const stored = await EditorStorage.loadUserState(target.userId);
				if (!stored || unsyncedPages(stored.pages, target.userId).length === 0) return true;
				const result = await syncUserPages(
					pagesApiForSession(target.sessionId),
					target.userId,
					stored,
					new Date(),
					undefined,
					{ includeShared: false }
				);
				await saveQueue.enqueue({
					userId: target.userId,
					snapshot: result.session,
					removedPageIds: [],
					adoptions: result.adoptions ?? [],
					events: []
				});
				return result.pageSyncError === undefined;
			} catch (error) {
				console.error('Could not sync an account that is not active:', error);
				return false;
			}
		});
	}

	// Accounts that are signed in but not shown keep syncing in the background, and say so when
	// they cannot.
	let inactiveUnsynced: Array<{ userId: string; label: string; pages: number }> = [];
	let inactiveSyncing = false;
	let inactiveSyncTimer: ReturnType<typeof setTimeout> | null = null;

	function scheduleInactiveSync(delayMs = 800) {
		if (!browser) return;
		if (inactiveSyncTimer) clearTimeout(inactiveSyncTimer);
		inactiveSyncTimer = setTimeout(() => {
			inactiveSyncTimer = null;
			void syncInactiveAccounts();
		}, delayMs);
	}

	async function syncInactiveAccounts() {
		if (!loaded || inactiveSyncing || accountState.contextTransition) return;
		inactiveSyncing = true;
		try {
			const remaining: typeof inactiveUnsynced = [];
			for (const other of (accountState.sessions ?? []).filter(
				(entry) => entry.userId !== authUser?.userId
			)) {
				let pages = await countUnsynced(other.userId, false);
				if (pages > 0 && isBrowserOnline()) {
					await syncInactiveAccount(other);
					pages = await countUnsynced(other.userId, false);
				}
				if (pages > 0) {
					remaining.push({
						userId: other.userId,
						label: other.displayName || other.email || 'Another account',
						pages
					});
				}
			}
			inactiveUnsynced = remaining;
		} finally {
			inactiveSyncing = false;
		}
	}

	// An account signed in again is saved again; signing it out stopped its saves in this tab.
	let signedInUserIds = new Set<string>();
	$: allowSignedInSaves(accountState.sessions ?? []);

	function allowSignedInSaves(sessions: AuthSessionSummary[]) {
		const next = new Set(sessions.map((entry) => entry.userId));
		for (const userId of next) if (!signedInUserIds.has(userId)) saveQueue.allow(userId);
		signedInUserIds = next;
	}

	// Re-checked when the set of signed-in accounts, or the one on screen, changes.
	$: inactiveSyncKey = `${(accountState.sessions ?? []).map((entry) => entry.sessionId).join(',')}|${authUser?.sessionId ?? ''}`;
	$: if (loaded && inactiveSyncKey) scheduleInactiveSync();

	async function resolveAnonymousImport(addAnonymousToAccount: boolean) {
		if (authUser && pendingAnonymousImportSession) {
			await EditorStorage.markPromptedForAnonymousImport(authUser.userId);
		}

		if (addAnonymousToAccount && pendingAnonymousImportSession) {
			const targetUserId = getScopedUserId(authUser?.userId);
			const nextSession: EditorSession = {
				...session,
				pages: [
					...session.pages,
					...pendingAnonymousImportSession.pages
						.filter((page) => !page.link)
						.map((page) => clonePageForUser(page, targetUserId))
				],
				activePageId: session.activePageId
			};

			replaceLocalSession(nextSession, {
				persist: true
			});
		}

		pendingAnonymousImportSession = null;
		importPromptOpen = false;
	}

	function clearHideChromeTimeout() {
		if (hideChromeTimeout) {
			clearTimeout(hideChromeTimeout);
			hideChromeTimeout = null;
		}
	}

	function scheduleChromeHide() {
		clearHideChromeTimeout();
		if (
			isMobileViewport ||
			!hasDocumentContent ||
			drawerOpen ||
			countMenuOpen ||
			settingsMenuOpen ||
			shareContext
		) {
			return;
		}

		hideChromeTimeout = setTimeout(() => {
			chromeVisible = false;
			hideChromeTimeout = null;
		}, CHROME_HIDE_DELAY);
	}

	function revealChrome(persist = false) {
		chromeVisible = true;
		if (persist || isMobileViewport) {
			clearHideChromeTimeout();
			return;
		}

		scheduleChromeHide();
	}

	function toggleCountMenu() {
		countMenuOpen = !countMenuOpen;
		settingsMenuOpen = false;
		if (countMenuOpen) {
			revealChrome(true);
			return;
		}

		scheduleChromeHide();
	}

	function selectCountDisplay(nextMode: CountDisplayMode) {
		countDisplayMode = nextMode;
		countMenuOpen = false;
		scheduleChromeHide();
	}

	async function downloadAccountPages() {
		if (!authUser || !loaded || accountState.contextTransition) return;
		const accountId = authUser.userId;
		const activeSessionId = authUser.sessionId;
		try {
			const offline = !isBrowserOnline();
			const remote = offline ? undefined : await pagesApi.listPages({ since: null });
			if (
				authUser?.userId !== accountId ||
				authUser.sessionId !== activeSessionId ||
				accountState.contextTransition
			) {
				showStatusNotice('Account changed. Please retry the export.');
				return;
			}
			if (remote && !Array.isArray(remote.pages)) throw new Error('Invalid page export response.');
			const data = exportPages(session.pages, accountId, remote?.pages);
			const url = URL.createObjectURL(
				new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
			);
			const link = document.createElement('a');
			link.href = url;
			link.download = 'ez-blank-pages.json';
			link.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
			if (offline)
				showStatusNotice('Exported locally available pages. Reconnect to include remote changes.');
		} catch (error) {
			showStatusNotice(getErrorMessage(error, 'Unable to export pages. Please retry.'));
		}
	}

	function publicLinkPath(route: PublicLinkRoute) {
		return `/${route.usernameSlug}/${route.pageSlug}${route.role === 'edit' ? '?access=edit' : ''}`;
	}

	function linkAuthorLabel() {
		if (authUser) return 'Account user';
		return linkAuthorName || getAnonymousFruitName(window.localStorage);
	}

	async function openPageLink(route: PublicLinkRoute) {
		if (!browser || !(loaded || localReadFailed) || !route || linkState === 'loading') return;
		if (!isBrowserOnline()) {
			linkState = 'offline';
			linkLoadError = 'You are offline. Reconnect and retry to open this shared page.';
			return;
		}
		linkState = 'loading';
		linkLoadError = '';
		const readOnlyFallback = !loaded;
		try {
			const resolved = await pageLinkApi.resolve(route.usernameSlug, route.pageSlug, route.role);
			if (resolved.role !== route.role)
				throw new Error('This page link no longer has that access level.');
			const remote = readOnlyFallback ? { ...resolved, role: 'view' as const } : resolved;
			if (!remote.crdt_enabled)
				throw new Error(
					'This page is not ready to open with a link. Ask the owner to retry sharing.'
				);

			const existing = session.pages.find((page) => page.id === remote.page_id);
			if (existing && !existing.link) {
				// Never replace an owned or account-shared page with a public-link copy.
				replaceLocalSession({ ...session, activePageId: existing.id });
				linkState = 'ready';
				return;
			}

			const link = { path: publicLinkPath(route), role: remote.role } as const;
			const local: EditorPage = existing
				? {
						...existing,
						userId: getScopedUserId(),
						sharedRole: remote.role,
						link,
						serverRevision: existing.serverRevision ?? remote.revision
					}
				: {
						...createPage(remote.content, {
							id: remote.page_id,
							userId: getScopedUserId(),
							isEphemeral: false
						}),
						title: remote.title,
						serverRevision: remote.revision,
						updatedAt: remote.updated_at,
						lastKnownRemoteUpdatedAt: remote.updated_at,
						sharedRole: remote.role,
						link,
						syncStatus: 'synced',
						isEphemeral: false
					};
			const outcome = await syncCrdtPage(
				pageLinkApi.docs(link, linkAuthorLabel()),
				local,
				{ revision: remote.revision, updated_at: remote.updated_at },
				{ canEdit: remote.role === 'edit', ownerId: null }
			);
			if (!outcome) throw new Error('This page is unavailable. Ask the owner to try again.');
			if (outcome.diverged && local.syncStatus !== 'synced') {
				linkLoadError =
					'The shared page changed while you were offline. Your local draft was kept; retry to merge it.';
				linkState = 'error';
				return;
			}
			const current = session.pages.find((entry) => entry.id === remote.page_id);
			if (current && !current.link) {
				replaceLocalSession({ ...session, activePageId: current.id });
				linkState = 'ready';
				return;
			}
			const page = { ...outcome.page, userId: getScopedUserId(), sharedRole: remote.role, link };
			const pages = session.pages.some((entry) => entry.id === page.id)
				? session.pages.map((entry) => (entry.id === page.id ? page : entry))
				: [...session.pages, page];
			replaceLocalSession(ensureValidActivePage({ ...session, pages, activePageId: page.id }), {
				persist: !readOnlyFallback
			});
			linkState = 'ready';
			linkOpenedReadOnly = readOnlyFallback;
			if (linkOpenedReadOnly && loaded) retryPageLink();
		} catch (error) {
			linkState = isBrowserOnline() ? 'error' : 'offline';
			linkLoadError = getErrorMessage(error, 'Could not open this page link. Retry when online.');
		}
	}

	function retryPageLink() {
		if (pendingPublicLink) {
			linkState = 'idle';
			linkLoadError = '';
			void openPageLink(pendingPublicLink);
		}
	}

	function scheduleLinkSync(pageId: string) {
		if (!isBrowserOnline()) return;
		const oldTimer = linkSyncTimers.get(pageId);
		if (oldTimer) clearTimeout(oldTimer);
		linkSyncTimers.set(
			pageId,
			setTimeout(() => {
				linkSyncTimers.delete(pageId);
				void syncLinkedPage(pageId);
			}, 500)
		);
	}

	function syncLinkedPage(pageId: string): Promise<void> {
		const active = activeLinkSyncs.get(pageId);
		if (active) return active;
		const task = performLinkSync(pageId)
			.then((synced) => {
				const page = session.pages.find((entry) => entry.id === pageId);
				if (
					synced &&
					page?.link?.role === 'edit' &&
					page.syncStatus !== 'synced' &&
					isBrowserOnline()
				) {
					scheduleLinkSync(pageId);
				}
			})
			.finally(() => activeLinkSyncs.delete(pageId));
		activeLinkSyncs.set(pageId, task);
		return task;
	}

	async function performLinkSync(pageId: string): Promise<boolean> {
		if (!isBrowserOnline()) return false;
		const original = session.pages.find((page) => page.id === pageId);
		if (!original?.link || original.link.role !== 'edit') return false;
		const sourceSession = session;
		const local = sourceSession.pages.find((page) => page.id === pageId);
		if (!local?.link) return false;
		try {
			const outcome = await syncCrdtPage(
				pageLinkApi.docs(local.link, linkAuthorLabel()),
				local,
				{
					revision: local.serverRevision ?? 1,
					updated_at: local.updatedAt,
					crdt_seq: local.crdt?.serverSeq
				},
				{ canEdit: true, ownerId: null }
			);
			if (!outcome)
				throw new Error('The shared page is unavailable. Your local draft remains saved.');
			const nextSession = {
				...session,
				pages: session.pages.map((page) => (page.id === pageId ? outcome.page : page))
			};
			const merged = applyCrdtMerges(nextSession, session, sourceSession, [outcome.merge]);
			replaceLocalSession(merged.session, { persist: true });
			linkLoadError = '';
			return true;
		} catch (error) {
			linkLoadError =
				(error as { status?: unknown } | null)?.status === 404
					? 'This shared link is no longer available. Your local copy is kept; remove it from the page menu when you no longer need it.'
					: getErrorMessage(
							error,
							'Could not sync this shared page. Your local draft remains saved.'
						);
			return false;
		}
	}

	function sharingAccountKey(user: AuthSessionSummary | null) {
		return user ? JSON.stringify([user.userId, user.sessionId, user.email]) : '';
	}

	function matchesShareContext(
		context: ShareContext,
		pageId: string,
		account: typeof accountState
	) {
		return (
			!account.contextTransition &&
			(context.mode === 'signed-out' || context.pageId === pageId) &&
			context.accountKey === sharingAccountKey(account.user)
		);
	}

	function isShareCurrent(context: ShareContext) {
		return (
			shareContext === context &&
			matchesShareContext(context, getActivePage(session).id, account.getState())
		);
	}

	function openShare() {
		settingsMenuOpen = false;
		countMenuOpen = false;
		revealChrome(true);
		shareContext = {
			pageId: activePage.id,
			accountKey: sharingAccountKey(authUser),
			mode: activePage.link
				? 'recipient'
				: !authUser
					? 'signed-out'
					: activePage.sharedRole
						? 'recipient'
						: 'owner'
		};
	}

	function closeShare(restoreFocus = true) {
		shareContext = null;
		if (restoreFocus) shareButton?.focus();
		scheduleChromeHide();
	}

	function goToShareLogin() {
		closeShare(false);
		account.openLoginFlow();
	}

	function isSharePagePublished(pageId: string) {
		return session.pages.some(
			(page) =>
				page.id === pageId &&
				page.deletedAt === null &&
				!page.sharedRole &&
				page.serverRevision != null
		);
	}

	async function publishSharePage(context: ShareContext, signal: AbortSignal) {
		function currentPage() {
			const page = session.pages.find((entry) => entry.id === context.pageId);
			if (
				!page ||
				!isShareCurrent(context) ||
				page.deletedAt !== null ||
				page.sharedRole ||
				page.userId !== authUser?.userId
			) {
				throw new Error('This page is no longer available to share.');
			}
			signal.throwIfAborted();
			if (!isBrowserOnline()) throw new Error("You're offline. Sharing needs a connection.");
			return page;
		}
		let page = currentPage();
		const { title, content } = page;
		if (page.serverRevision != null && page.syncStatus === 'synced' && page.crdt) return;
		if (page.isEphemeral) {
			const saved = materializePage(page);
			persistSession({
				...session,
				pages: session.pages.map((entry) => (entry.id === saved.id ? saved : entry))
			});
		}
		if (activeSync) await activeSync;
		page = currentPage();
		if (page.serverRevision == null || page.syncStatus !== 'synced' || !page.crdt) {
			await executeSync({ showSuccessNotice: false });
			page = currentPage();
		}
		if (
			page.serverRevision == null ||
			page.syncStatus !== 'synced' ||
			page.title !== title ||
			page.content !== content
		) {
			throw new Error('Could not save this version for sharing. Review the page and try again.');
		}
	}

	async function openExport() {
		settingsMenuOpen = false;
		countMenuOpen = false;
		exportFormat = 'Formatted';
		exportError = '';
		exportOpen = true;
		revealChrome(true);
		await tick();
		exportDialog?.querySelector<HTMLInputElement>('input:checked')?.focus();
	}

	function closeExport() {
		if (exportBusy) return;
		exportOpen = false;
		exportButton?.focus();
		scheduleChromeHide();
	}

	async function saveExportPdf() {
		if (
			!editorDocument ||
			editorDocumentPageId !== activePage.id ||
			editorDocument.text !== activeText
		) {
			exportError = 'The page is still updating. Please try again.';
			return;
		}
		exportBusy = true;
		exportError = '';
		try {
			await downloadPdf(editorDocument, activePage.title, exportFormat === 'Formatted');
		} catch (error) {
			exportError =
				error instanceof Error ? error.message : 'Could not create the PDF. Please try again.';
			return;
		} finally {
			exportBusy = false;
		}
		closeExport();
	}

	function toggleSettingsMenu() {
		settingsMenuOpen = !settingsMenuOpen;
		countMenuOpen = false;
		if (settingsMenuOpen) {
			revealChrome(true);
			return;
		}

		scheduleChromeHide();
	}

	function updatePreferences(nextPreferences: EditorPreferences) {
		preferences = nextPreferences;
		applyTheme(nextPreferences.themeMode);
		if (loaded) void savePreferences(nextPreferences);
	}

	function toggleThemeMode() {
		updatePreferences({
			...preferences,
			themeMode: preferences.themeMode === 'dark' ? 'light' : 'dark'
		});
	}

	function toggleSpellcheck() {
		updatePreferences({
			...preferences,
			spellcheckEnabled: !preferences.spellcheckEnabled
		});
	}

	function cycleWordCountVisibility() {
		if (isMobileViewport) {
			updatePreferences({
				...preferences,
				countVisibility: preferences.countVisibility === 'hidden' ? 'auto' : 'hidden'
			});
			return;
		}

		updatePreferences({
			...preferences,
			countVisibility: cycleCountVisibility(preferences.countVisibility)
		});
	}

	function handleMouseMove(event: MouseEvent) {
		if (isMobileViewport) return;
		if (event.clientY <= TOP_REVEAL_HEIGHT) {
			revealChrome();
		}
	}

	function handleWindowPointerDown(event: MouseEvent) {
		const target = event.target;
		if (!(target instanceof Node)) return;

		if (countMenuOpen) {
			if (
				countButton?.contains(target) ||
				(target instanceof Element && target.closest('.count-control'))
			) {
				return;
			}
			countMenuOpen = false;
		}

		if (settingsMenuOpen) {
			if (
				settingsButton?.contains(target) ||
				(target instanceof Element && target.closest('.settings-control'))
			) {
				return;
			}
			settingsMenuOpen = false;
		}

		scheduleChromeHide();
	}

	function handleTouchStart(event: TouchEvent) {
		if (!isMobileViewport || drawerOpen || event.touches.length !== 1) {
			sidebarSwipeStart = null;
			sidebarSwipeTracking = false;
			return;
		}

		const touch = event.touches[0];
		if (!touch || touch.clientX > SIDEBAR_SWIPE_EDGE_PX) {
			sidebarSwipeStart = null;
			sidebarSwipeTracking = false;
			return;
		}

		sidebarSwipeStart = {
			x: touch.clientX,
			y: touch.clientY
		};
		sidebarSwipeTracking = true;
	}

	function handleTouchMove(event: TouchEvent) {
		if (!sidebarSwipeTracking || !sidebarSwipeStart || drawerOpen || event.touches.length !== 1) {
			return;
		}

		const touch = event.touches[0];
		if (!touch) return;

		const deltaX = touch.clientX - sidebarSwipeStart.x;
		const deltaY = Math.abs(touch.clientY - sidebarSwipeStart.y);

		if (deltaY > SIDEBAR_SWIPE_MAX_Y && deltaY > deltaX) {
			sidebarSwipeStart = null;
			sidebarSwipeTracking = false;
			return;
		}

		if (deltaX >= SIDEBAR_SWIPE_MIN_X && deltaY <= SIDEBAR_SWIPE_MAX_Y) {
			drawerOpen = true;
			sidebarSwipeStart = null;
			sidebarSwipeTracking = false;
		}
	}

	function handleTouchEnd() {
		sidebarSwipeStart = null;
		sidebarSwipeTracking = false;
	}

	function handleWindowKeydown(event: KeyboardEvent) {
		if (shareContext) return;
		if (exportOpen) {
			if (event.key === 'Escape') {
				event.preventDefault();
				closeExport();
			} else if (event.key === 'Tab' && exportDialog) {
				const focusable = Array.from(
					exportDialog.querySelectorAll<HTMLElement>(
						'[role="dialog"] :is(input:checked, button):not(:disabled)'
					)
				);
				const current = focusable.findIndex((element) => element === document.activeElement);
				if (current === -1 || current === (event.shiftKey ? 0 : focusable.length - 1)) {
					event.preventDefault();
					focusable[event.shiftKey ? focusable.length - 1 : 0]?.focus();
				}
			}
			return;
		}
		if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
			event.preventDefault();
			void openSearch();
			return;
		}

		if (event.key === 'Escape' && searchOpen) {
			searchOpen = false;
			searchQuery = '';
			event.preventDefault();
			return;
		}

		const isCtrlShiftShortcut = event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey;

		if (isCtrlShiftShortcut && event.key.toLowerCase() === 'n') {
			event.preventDefault();
			addPage();
			return;
		}

		if (isCtrlShiftShortcut && event.key.toLowerCase() === 's') {
			event.preventDefault();
			requestImmediateSync({ showSuccessNotice: true });
			return;
		}

		if (event.key !== 'Escape') return;

		let handled = false;

		if (countMenuOpen) {
			countMenuOpen = false;
			scheduleChromeHide();
			handled = true;
		}

		if (settingsMenuOpen) {
			settingsMenuOpen = false;
			scheduleChromeHide();
			handled = true;
		}

		if (drawerOpen) {
			drawerOpen = false;
			menuPageId = null;
			handled = true;
		}

		if (focusAwayFromEditor()) {
			handled = true;
		}

		if (handled) {
			event.preventDefault();
		}
	}

	function focusAwayFromEditor() {
		if (!browser) {
			return false;
		}

		const activeElement = document.activeElement;
		if (!(activeElement instanceof HTMLElement) || !activeElement.closest('.editable')) {
			return false;
		}

		activeElement.blur();
		const fallbackTarget =
			drawerToggleButton ??
			(drawerOpen ? document.querySelector('.page-tab') : null) ??
			settingsButton ??
			countButton ??
			workspaceSection;
		if (fallbackTarget instanceof HTMLElement) {
			fallbackTarget.focus();
		}

		return true;
	}

	function handleDocumentVisibilityChange() {
		if (!browser) return;
		if (document.visibilityState === 'hidden') requestImmediateSync();
		else void recoverFromIndexedDb();
	}

	/** Saves everything this tab holds, then says whether reloading now would lose any of it. */
	async function readyToReload() {
		await saveQueue.idle();
		return safeToReload({
			loaded,
			localSaveFailed,
			savingBlocked,
			promptOpen: signOutPrompt !== null
		});
	}

	function markUpdateAvailable() {
		updateAvailable = true;
	}

	async function reloadToUpdate() {
		if (!(await readyToReload())) {
			showStatusNotice('Blank has changes it could not save yet. Fix that before reloading.');
			return;
		}
		location.reload();
	}

	function handleWindowOffline() {
		networkOnline = false;
		appSyncStatus = 'offline';
	}

	onMount(() => {
		// An editor to type in while local storage is read. Nothing here is saved until
		// hydration, which keeps any text typed into it.
		session = createSession();

		const mobileViewportMedia = window.matchMedia(MOBILE_VIEWPORT_QUERY);
		const syncMobileViewport = () => {
			isMobileViewport = mobileViewportMedia.matches;
			if (isMobileViewport) {
				chromeVisible = true;
				clearHideChromeTimeout();
			}
		};
		syncMobileViewport();
		mobileViewportMedia.addEventListener('change', syncMobileViewport);

		document.addEventListener('visibilitychange', handleDocumentVisibilityChange);
		networkOnline = isBrowserOnline();

		const cachedAuthSession = readCachedAuthSession();
		const currentUrl = new URL(window.location.href);
		const pathSegments = currentUrl.pathname.split('/').filter(Boolean);
		const requestedRole = currentUrl.searchParams.get('access') ?? 'view';
		if (
			pathSegments.length === 2 &&
			pathSegments.every((part) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(part)) &&
			(requestedRole === 'view' || requestedRole === 'edit')
		) {
			pendingPublicLink = {
				usernameSlug: pathSegments[0]!,
				pageSlug: pathSegments[1]!,
				role: requestedRole
			};
			linkAuthorName = getAnonymousFruitName(window.localStorage);
		}
		const invite = new URL(window.location.href).searchParams.get('invite');
		if (invite && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(invite)) {
			invitedPageId = invite.toLowerCase();
			if (!isBrowserOnline()) appSyncStatus = 'offline';
		}
		showQueuedAppUpdatedNotice();
		const stopListeningForUpdate = navigator.serviceWorker
			? listenForUpdate(navigator.serviceWorker, {
					readyToReload,
					updateReady: markUpdateAvailable
				})
			: () => {};
		setupNotesChannel();
		setupTabCursors();
		EditorStorage.onSuperseded = () =>
			showStatusNotice('Blank was updated in another tab. Reload this tab to keep saving.');
		setTimeout(() => void account.initialize({ initialUser: cachedAuthSession }), 0);

		window.addEventListener(APP_UPDATED_NOTICE_EVENT, handleAppUpdatedNotice);
		const inactiveRetry = setInterval(() => {
			if (inactiveUnsynced.length > 0 && isBrowserOnline()) void syncInactiveAccounts();
		}, 45_000);

		return () => {
			clearInterval(inactiveRetry);
			stopListeningForUpdate();
			mobileViewportMedia.removeEventListener('change', syncMobileViewport);
		};
	});

	onDestroy(() => {
		clearHideChromeTimeout();
		clearEditorIdleFlush();
		for (const timer of linkSyncTimers.values()) clearTimeout(timer);
		linkSyncTimers.clear();
		syncController.cancel();
		syncAbort?.abort();
		activePageController.cancel();
		clearAllToasts();
		if (browser) {
			document.removeEventListener('visibilitychange', handleDocumentVisibilityChange);
			window.removeEventListener(APP_UPDATED_NOTICE_EVENT, handleAppUpdatedNotice);
		}
		pagesChannel?.close();
		pagesChannel = null;
		tabCursors?.close();
		tabCursors = null;
		if (inactiveSyncTimer) clearTimeout(inactiveSyncTimer);
		tabDocs.destroy();
		doorbell.close();
		liveRoom.close();
		liveAbort?.abort();
		clearLivePushTimers();
		for (const timer of [liveGapTimer, liveCursorTimer]) if (timer) clearTimeout(timer);
		account.destroy();
	});

	async function loadBlankAccountData(
		user: AuthSessionSummary | null,
		options: { signal?: AbortSignal } = {}
	) {
		const sourceSession = session;
		const sourceWasAnonymous = authUser === null;
		const anonymousLinksToCarry =
			user && sourceWasAnonymous
				? sourceSession.pages
						.filter((page) => page.link && page.userId === ANONYMOUS_USERID)
						.map((page) => ({ ...page, userId: user.userId }))
				: [];
		if (user) {
			appSyncStatus = isBrowserOnline() ? 'syncing' : 'offline';
		}

		const targetUserId = user?.userId ?? ANONYMOUS_USERID;
		saveQueue.allow(targetUserId);
		let preHydrationSession: EditorSession | null = null;
		const loadedState = loadEditorAuthState({
			user,
			loader: {
				loadUserState: (userId) => EditorStorage.loadUserState(userId),
				loadAnonymousState: () => EditorStorage.loadAnonymousState(),
				hasPromptedForAnonymousImport: (userId) =>
					EditorStorage.hasPromptedForAnonymousImport(userId),
				loadPreferences
			},
			// The account being loaded may not be the one the tab shows yet; its first sync acts as
			// itself, not as the account that is still on screen.
			pagesApi: user ? pagesApiForSession(user.sessionId) : pagesApi,
			queueSync: inSyncSlot,
			isOnline: isBrowserOnline(),
			signal: options.signal,
			onLocalStateLoaded({
				session: localSession,
				preferences: localPreferences,
				appSyncStatus: localSyncStatus
			}) {
				for (const page of localSession.pages) storedTexts.set(page.id, page.content);
				const hydrated = applyHydratedSession(localSession);
				const localIds = new Set(hydrated.session.pages.map((page) => page.id));
				const carried = anonymousLinksToCarry.filter((page) => !localIds.has(page.id));
				const withCarriedLinks = {
					...hydrated.session,
					pages: [...hydrated.session.pages, ...carried]
				};
				const stored = mergeEditorSelections(withCarriedLinks, sourceSession);
				preHydrationSession = loaded ? null : session;
				session = preHydrationSession
					? keepPreHydrationDrafts(stored, preHydrationSession, targetUserId)
					: stored;
				rememberChangedTexts({ pages: [], activePageId: '' }, session);
				loaded = hydrated.loaded;
				localReadFailed = false;
				if (session !== stored) void persistWorkspaceState(stored, session, targetUserId);
				if (loaded && linkOpenedReadOnly) retryPageLink();
				else if (loaded && pendingPublicLink && linkState === 'idle')
					void openPageLink(pendingPublicLink);
				preferences = localPreferences;
				appSyncStatus = localSyncStatus;
				applyTheme(localPreferences.themeMode);
			}
		});
		try {
			const data = await loadedState;
			// The stored snapshot predates the drafts, so applying it must not drop them.
			return preHydrationSession
				? {
						...data,
						session: keepPreHydrationDrafts(data.session, preHydrationSession, targetUserId)
					}
				: data;
		} catch (error) {
			if (!loaded) {
				localReadFailed = true;
				if (pendingPublicLink && linkState === 'idle') void openPageLink(pendingPublicLink);
			}
			throw error;
		}
	}

	function applyLoadedBlankAccountData(loadedAuthState: LoadedEditorAuthState) {
		appSyncStatus = loadedAuthState.appSyncStatus;
		preferences = loadedAuthState.preferences;
		applyTheme(preferences.themeMode);

		const targetUserId = loadedAuthState.user?.userId ?? ANONYMOUS_USERID;
		const accountSessionWithLinks = mergeScopedLinkPages(
			loadedAuthState.session,
			session,
			targetUserId
		);
		if (!areEditorSessionsEquivalent(accountSessionWithLinks, session)) {
			replaceLocalSession(mergeEditorSelections(accountSessionWithLinks, session), {
				persist: true,
				source: loadedAuthState.user
					? 'accountController:authenticated-session'
					: 'accountController:anonymous-session'
			});
		}
		pendingAnonymousImportSession = loadedAuthState.pendingAnonymousImportSession;
		importPromptOpen = loadedAuthState.importPromptOpen;
	}

	async function loadPreferences(userId = getScopedUserId()) {
		const loadedPreferences = await EditorStorage.loadPreferences(userId);
		return normalizePreferences(loadedPreferences);
	}

	async function savePreferences(nextPreferences: EditorPreferences) {
		await EditorStorage.savePreferences(getScopedUserId(), nextPreferences);
	}

	function applyTheme(themeMode: ThemeMode) {
		if (!browser) {
			return;
		}

		document.body.dataset.theme = themeMode;
	}

	function isBrowserOnline() {
		return !browser || navigator.onLine;
	}

	function showQueuedAppUpdatedNotice() {
		if (!browser) {
			return;
		}

		try {
			const message = consumeQueuedAppUpdatedNotice();
			if (message) {
				showStatusNotice(message);
			}
		} catch (error) {
			void error;
		}
	}

	function readCachedAuthSession(): AuthSessionSummary | null {
		if (!browser) {
			return null;
		}

		return readCachedAuthSessionFromStorage(window.localStorage);
	}

	function writeCachedAuthSession(nextUser: AuthSessionSummary | null) {
		if (!browser) {
			return;
		}

		writeCachedAuthSessionToStorage(window.localStorage, nextUser);
	}

	function clearCachedAuthSessionForUser(userId: string) {
		if (!browser) {
			return;
		}

		clearCachedAuthSessionForUserInStorage(window.localStorage, userId);
	}

	function handleAppUpdatedNotice() {
		showQueuedAppUpdatedNotice();
		if (toastNotices.length === 0) {
			showStatusNotice(APP_UPDATED_NOTICE);
		}
	}

	async function deleteLocalUserData(userId: string) {
		// A save that is already running finishes first and none is left waiting, so nothing
		// writes the account's pages back after they are deleted.
		saveQueue.discard(userId);
		pagesChannel?.postMessage({ type: ACCOUNT_DATA_DELETED, userId });
		await saveQueue.idle();
		await EditorStorage.deleteUserData(userId);
		clearCachedAuthSessionForUser(userId);
	}

	/** Records the text this tab changed in each page's own document before it is stored. */
	function captureEditedPages(snapshot: EditorSession): EditorSession {
		if (editedPageIds.size === 0) return snapshot;
		let changed = false;
		const pages = snapshot.pages.map((page) => {
			if (!editedPageIds.has(page.id)) return page;
			const captured = tabDocs.capture(page);
			changed ||= captured !== page;
			return captured;
		});
		editedPageIds.clear();
		return changed ? { ...snapshot, pages } : snapshot;
	}

	async function persistWorkspaceState(
		previousSession: EditorSession,
		nextSession: EditorSession,
		targetUserId = getScopedUserId(),
		adoptions: PageAdoption[] = []
	): Promise<ChangedPageEvent[]> {
		const sessionSnapshot: EditorSession = {
			activePageId: nextSession.activePageId,
			syncCursor: nextSession.syncCursor,
			pages: nextSession.pages.map((page) => ({ ...page, userId: targetUserId }))
		};
		// Edits become document changes before the IndexedDB write. The write then merges this
		// tab's document with a sibling tab's stored one instead of replacing it.
		const persistedSnapshot = captureEditedPages(sessionSnapshot);
		const changedEvents = getChangedPageEvents(previousSession, persistedSnapshot);
		const nextPageIds = new Set(persistedSnapshot.pages.map((page) => page.id));
		const removedPageIds =
			targetUserId === getScopedUserId()
				? previousSession.pages
						.filter((page) => page.userId === targetUserId && !nextPageIds.has(page.id))
						.map((page) => page.id)
				: [];

		if (targetUserId === getScopedUserId() && persistedSnapshot !== sessionSnapshot) {
			const capturedPages = new Map(persistedSnapshot.pages.map((page) => [page.id, page]));
			let updated = false;
			const pages = session.pages.map((page) => {
				const captured = capturedPages.get(page.id);
				if (
					!captured ||
					page.content !== captured.content ||
					page.title !== captured.title ||
					page.crdt === captured.crdt
				)
					return page;
				updated = true;
				return { ...page, crdt: captured.crdt };
			});
			if (updated) session = { ...session, pages };
		}

		try {
			await saveQueue.enqueue({
				userId: targetUserId,
				snapshot: persistedSnapshot,
				removedPageIds,
				adoptions,
				events: changedEvents
			});
			localSaveFailed = false;
		} catch (error) {
			localSaveFailed = true;
			console.error('Failed to persist editor workspace:', error);
		}

		return changedEvents;
	}

	/** Writes one saved snapshot, then tells the other tabs. Runs one at a time, in order. */
	async function runSave(job: SaveJob) {
		const options = {
			removedPageIds: job.removedPageIds,
			writerId: tabId,
			adoptions: job.adoptions
		};
		const result =
			job.userId === ANONYMOUS_USERID
				? await EditorStorage.saveAnonymousState(job.snapshot, options)
				: await EditorStorage.saveUserState(job.userId, job.snapshot, options);
		for (const page of job.snapshot.pages) {
			if (page.crdt) savedByThisTab.add(page.id);
			storedTexts.set(page.id, page.content);
		}
		broadcastPageUpdates(
			[...job.events, ...result.forkedIds.map((id) => ({ type: 'new-page' as const, id }))],
			job.userId
		);
		// A save that met a document on another base kept both texts; show the copy here too.
		for (const id of result.forkedIds) void refreshPageFromIndexedDb('new-page', id);
	}

	/**
	 * Every other collaborator's caret: the other tabs of this browser, and the live room's
	 * peers. A tab also in the room is listed by both, so the room's entry for it is dropped and
	 * it keeps the name of its own tab.
	 */
	function mergeCursorSources(
		tabs: TabCursorSource[],
		room: RemoteCursorSource[]
	): RemoteCursorSource[] {
		const inRoomAsTab = new Set(tabs.map((peer) => peer.roomPeerId).filter(Boolean));
		return [...tabs, ...room.filter((peer) => !inRoomAsTab.has(peer.id))];
	}

	function readTabPeers(
		version: number,
		page: EditorPage,
		user: AuthSessionSummary | null
	): TabCursorSource[] {
		void version;
		return tabCursors && page
			? tabCursors.peers(getScopedUserId(user?.userId ?? null), page.id)
			: [];
	}

	function setupTabCursors() {
		if (!browser) return;
		tabCursorChannel =
			typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('ez-blank-tab-cursors');
		const channel = tabCursorChannel;
		const adapter: TabChannel | null = channel
			? {
					onmessage: null,
					postMessage: (message) => channel.postMessage(message),
					close: () => channel.close()
				}
			: null;
		if (channel && adapter)
			channel.onmessage = (event) => adapter.onmessage?.({ data: event.data });
		tabCursors = createTabCursors({
			tabId,
			channel: adapter,
			onChange: () => {
				tabPeerVersion += 1;
			}
		});
	}

	function setupNotesChannel() {
		if (!browser || typeof BroadcastChannel === 'undefined') {
			return;
		}

		pagesChannel?.close();
		pagesChannel = new BroadcastChannel(PAGES_CHANNEL_NAME);
		pagesChannel.onmessage = (event) => {
			// Another Blank tab is deleting this account's pages from the device; saves of them
			// still waiting here must not write them back.
			if (event.data?.type === ACCOUNT_DATA_DELETED && typeof event.data.userId === 'string') {
				saveQueue.discard(event.data.userId);
				return;
			}
			const message = readPageBroadcastMessage(
				event.data,
				LOCAL_PAGE_EVENT_TYPES,
				getScopedUserId()
			);
			if (!message) {
				return;
			}

			void refreshPageFromIndexedDb(message.type, message.id);
		};
	}

	function broadcastPageUpdates(events: ChangedPageEvent[], userId: string) {
		if (!pagesChannel || events.length === 0) {
			return;
		}

		for (const event of events) {
			pagesChannel.postMessage(createPageBroadcastMessage(event, userId));
		}
	}

	/**
	 * Reads the stored pages once what this tab holds is stored, so a stored copy is never older
	 * than the pages it is merged into. What the tab is still writing is read back with the copy,
	 * not overtaken by it. A document the tab moved to another base while the read was in flight
	 * is newer than the copy read, so it is read again; undefined when that keeps happening.
	 */
	async function readSettledStore<T>(read: () => Promise<T>): Promise<T | undefined> {
		for (let attempt = 0; attempt < 3; attempt += 1) {
			await saveQueue.idle();
			const bases = baseChanges;
			const value = await read();
			if (baseChanges === bases) return value;
		}
		return undefined;
	}

	async function refreshPageFromIndexedDb(eventType: LocalPageEventType, noteId: string) {
		const { user } = account.getState();
		const key = sharingAccountKey(user);
		const page = await readSettledStore(() =>
			EditorStorage.loadUserPage(getScopedUserId(user?.userId ?? null), noteId)
		);
		if (page === undefined) return;
		if (key !== sharingAccountKey(account.getState().user) || account.getState().contextTransition)
			return;
		if (!page) {
			if (eventType !== 'deleted-page') {
				return;
			}
			// This version marks a page deleted and keeps its record; only a shared-page link is
			// ever removed outright. A missing record of a page this tab wrote means an older tab
			// removed it, so the tab that still holds it writes it back.
			const removed = session.pages.find((entry) => entry.id === noteId);
			if (removed && wasRemovedByOlderTab(removed)) {
				olderTabSeen = true;
				replaceLocalSession(session, {
					persist: true,
					source: 'refreshPageFromIndexedDb:restore',
					details: { eventType, noteId }
				});
				return;
			}

			const nextSession = {
				...session,
				pages: session.pages.filter((entry) => entry.id !== noteId)
			};
			if (areEditorSessionsEquivalent(nextSession, session)) {
				return;
			}

			replaceLocalSession(nextSession, {
				persist: false,
				source: 'refreshPageFromIndexedDb:deleted-page',
				details: { eventType, noteId }
			});
			return;
		}

		const existingPage = session.pages.find((entry) => entry.id === noteId) ?? null;
		if (isNewOlderText(page, existingPage)) {
			waitForOlderTab(noteId);
			return;
		}
		const copies: EditorPage[] = [];
		if (!existingPage) storedTexts.set(page.id, page.content);
		const merged = existingPage ? absorbStoredPage(page, existingPage, copies) : { ...page };
		const repair = checkStoredCopy(page, merged) || copies.length > 0;
		const nextSession: EditorSession = existingPage
			? {
					...session,
					pages: [
						...session.pages.map((entry) => (entry.id === noteId ? merged : entry)),
						...copies
					]
				}
			: {
					...session,
					pages: [...session.pages, merged]
				};

		if (!repair && areEditorSessionsEquivalent(nextSession, session)) {
			return;
		}

		replaceLocalSession(nextSession, {
			persist: repair,
			source: 'refreshPageFromIndexedDb:page-load',
			details: { eventType, noteId }
		});
	}

	/**
	 * Whether the stored copy is plain text an older tab saved in place of this tab's document,
	 * holding something this tab never had. An old copy of the page, written back unchanged by a
	 * stale tab, holds nothing new.
	 */
	function isNewOlderText(stored: EditorPage, current: EditorPage | null) {
		if (!current?.crdt || stored.crdt || stored.format === LOCAL_RECORD_FORMAT) return false;
		if (!savedByThisTab.has(stored.id) || stored.deletedAt !== null) return false;
		if (stored.content.trim() === '' || stored.content === current.content) return false;
		return !heldTexts.get(stored.id)?.has(textHash(stored.content));
	}

	// An older tab types one character at a time, and each save is a new text. Acting on every one
	// would put the document back, and the older tab's screen with it, after every keystroke. The
	// tab waits until the older one goes quiet, then puts the document back and keeps what the
	// older tab wrote, once, as a copy of the page.
	const olderTextTimers = new SvelteMap<string, ReturnType<typeof setTimeout>>();
	const OLDER_TEXT_QUIET_MS = 1500;

	function waitForOlderTab(pageId: string) {
		const earlier = olderTextTimers.get(pageId);
		if (earlier) clearTimeout(earlier);
		olderTextTimers.set(
			pageId,
			setTimeout(() => {
				olderTextTimers.delete(pageId);
				void settleOlderText(pageId);
			}, OLDER_TEXT_QUIET_MS)
		);
	}

	async function settleOlderText(pageId: string) {
		const { user } = account.getState();
		const key = sharingAccountKey(user);
		const stored = await EditorStorage.loadUserPage(getScopedUserId(user?.userId ?? null), pageId);
		if (olderTextTimers.has(pageId) || !stored) return;
		if (key !== sharingAccountKey(account.getState().user) || account.getState().contextTransition)
			return;
		const current = session.pages.find((entry) => entry.id === pageId) ?? null;
		if (!current || !isNewOlderText(stored, current)) {
			await refreshPageFromIndexedDb('page-updated', pageId);
			return;
		}
		olderTabSeen = true;
		const copy = forkConflictPage({ ...stored, title: current.title }, new Date());
		replaceLocalSession(
			{ ...session, pages: [...session.pages, copy] },
			{ persist: true, source: 'refreshPageFromIndexedDb:older-text', details: { pageId } }
		);
	}

	function wasRemovedByOlderTab(page: EditorPage) {
		return !page.link && !page.isEphemeral && savedByThisTab.has(page.id);
	}

	/**
	 * Whether the stored copy of a page lost what this tab holds, which another tab never does.
	 * An older version of the app can: it rebuilds records without the stamp and replaces a
	 * document with plain text. The tab then writes its copy back, and says what happened.
	 */
	function checkStoredCopy(stored: EditorPage, merged: EditorPage) {
		if (stored.format !== LOCAL_RECORD_FORMAT && savedByThisTab.has(stored.id)) {
			olderTabSeen = true;
		}
		return storedPageBehind(stored, merged);
	}

	/**
	 * A stored copy of a page this tab shows. Documents merge, so text typed here after the copy
	 * was read is kept, and the caret stays on its text. A page held as plain text takes the copy.
	 * A stored document on another base, which another tab's sync adopted, replaces this tab's;
	 * text that is not on the device yet is kept once, in `copies`.
	 */
	function absorbStoredPage(
		stored: EditorPage,
		current: EditorPage,
		copies: EditorPage[]
	): EditorPage {
		if (current.crdt && stored.crdt && !lineageCompatible(current.crdt, stored.crdt)) {
			baseChanges += 1;
			if (current.content !== stored.content && storedTexts.get(current.id) !== current.content)
				copies.push(forkConflictPage(current, new Date()));
		}
		storedTexts.set(stored.id, stored.content);
		if (!stored.crdt && !current.crdt) {
			return {
				...stored,
				selectionStart: Math.min(current.selectionStart, stored.content.length),
				selectionEnd: Math.min(current.selectionEnd, stored.content.length)
			};
		}
		return tabDocs.absorb(stored, current);
	}

	let recovering = false;

	// Signed out, nothing reaches an account: the pages live only in this browser context, and
	// a private window or cleared site data takes them. Said while that is true.
	let anonymousNoticeDismissed = false;
	if (browser) {
		try {
			anonymousNoticeDismissed = sessionStorage.getItem('blank-anonymous-notice') === 'dismissed';
		} catch {
			anonymousNoticeDismissed = false;
		}
	}
	$: anonymousUnsaved =
		loaded &&
		!authUser &&
		!accountState.contextTransition &&
		!anonymousNoticeDismissed &&
		session.pages.some(
			(page) =>
				!page.isEphemeral && !page.link && page.deletedAt === null && page.content.trim() !== ''
		);
	// Without IndexedDB nothing is kept; the in-memory fallback lives only as long as the tab.
	const storageDurable = !browser || typeof indexedDB !== 'undefined';

	function dismissAnonymousNotice() {
		anonymousNoticeDismissed = true;
		try {
			sessionStorage.setItem('blank-anonymous-notice', 'dismissed');
		} catch {
			// The notice stays dismissed for this page load.
		}
	}

	// Typing before the saved pages are read is kept in memory only, and says so.
	$: savingBlocked = !loaded && !localReadFailed && editedPageIds.size > 0;

	function retryLocalSave() {
		void persistWorkspaceState(session, session);
	}

	/**
	 * Reads every stored page back in and merges it. Notices from other tabs are only a hint;
	 * a tab that was asleep, frozen or offline missed them, so it catches up here when it is
	 * shown again. Nothing it typed is replaced.
	 */
	async function recoverFromIndexedDb() {
		if (!loaded || recovering || account.getState().contextTransition) return;
		recovering = true;
		try {
			const user = account.getState().user;
			const key = sharingAccountKey(user);
			const userId = getScopedUserId(user?.userId ?? null);
			const stored = await readSettledStore(() => EditorStorage.loadUserState(userId));
			if (!stored || key !== sharingAccountKey(account.getState().user)) return;
			if (account.getState().contextTransition) return;
			const current = new Map(session.pages.map((page) => [page.id, page]));
			let repair = false;
			const copies: EditorPage[] = [];
			const pages = session.pages.map((page) => {
				const copy = stored.pages.find((entry) => entry.id === page.id);
				if (!copy) return page;
				if (isNewOlderText(copy, page)) {
					waitForOlderTab(page.id);
					return page;
				}
				const merged = absorbStoredPage(copy, page, copies);
				repair = checkStoredCopy(copy, merged) || repair;
				return merged;
			});
			pages.push(...copies);
			repair ||= copies.length > 0;
			for (const copy of stored.pages) {
				if (!current.has(copy.id) && copy.userId === userId) {
					storedTexts.set(copy.id, copy.content);
					pages.push({ ...copy });
				}
			}
			const storedIds = new Set(stored.pages.map((entry) => entry.id));
			for (const page of session.pages) {
				if (!storedIds.has(page.id) && wasRemovedByOlderTab(page)) {
					olderTabSeen = true;
					repair = true;
				}
			}
			const nextSession = { ...session, pages };
			if (repair || !areEditorSessionsEquivalent(nextSession, session)) {
				replaceLocalSession(nextSession, { persist: repair, source: 'recoverFromIndexedDb' });
			}
		} catch (error) {
			console.error('Failed to catch up with stored pages:', error);
		} finally {
			recovering = false;
		}
	}

	function showStatusNotice(message: string) {
		toastController.show(message);
	}

	function dismissToast(id: number) {
		toastController.dismiss(id);
	}

	function clearAllToasts() {
		toastController.clear();
	}

	function getErrorMessage(error: unknown, fallback: string) {
		if (error instanceof Error && error.message) {
			return error.message;
		}

		if (
			typeof error === 'object' &&
			error &&
			'message' in error &&
			typeof error.message === 'string'
		) {
			return error.message;
		}

		return fallback;
	}

	function getScopedUserId(userId: string | null = authUser?.userId ?? null) {
		return userId ?? ANONYMOUS_USERID;
	}

	function markSavedLocally() {
		if (!authUser) {
			return;
		}

		appSyncStatus = getSettledAppSyncStatus(session);
	}

	function scheduleDebouncedSync() {
		if (!authUser || !loaded) {
			return;
		}
		if (!isBrowserOnline()) {
			appSyncStatus = 'offline';
			return;
		}

		syncController.scheduleDebounced();
	}

	function requestImmediateSync(options: { showSuccessNotice?: boolean } = {}) {
		if (!authUser || !loaded || authBusy) {
			return;
		}
		if (!isBrowserOnline()) {
			appSyncStatus = 'offline';
			return;
		}

		syncController.requestImmediate({ showSuccessNotice: options.showSuccessNotice ?? false });
	}

	function executeSync(options: { showSuccessNotice: boolean }): Promise<void> {
		if (!activeSync)
			activeSync = (async () => {
				// One pass at a time: a live push finishes before a full sync starts.
				await liveTask?.catch(() => {});
				await performSync(options);
			})().finally(() => {
				activeSync = null;
				resumeLiveWork();
			});
		return activeSync;
	}

	function scheduleLivePush(pageId: string) {
		if (!liveJoin || liveJoin.pageId !== pageId || liveJoin.role === 'view') return;
		const push = () => {
			clearLivePushTimers();
			requestLiveSync(pageId, { pull: false });
		};
		if (livePushTimer) clearTimeout(livePushTimer);
		livePushTimer = setTimeout(push, LIVE_PUSH_DELAY_MS);
		// Keep collaborators current during continuous typing too.
		livePushDeadline ??= setTimeout(push, LIVE_PUSH_MAX_DELAY_MS);
	}

	function clearLivePushTimers() {
		if (livePushTimer) clearTimeout(livePushTimer);
		if (livePushDeadline) clearTimeout(livePushDeadline);
		livePushTimer = livePushDeadline = null;
	}

	function requestLiveSync(pageId: string, options: { pull: boolean }) {
		liveQueued =
			liveQueued?.pageId === pageId
				? { pageId, pull: liveQueued.pull || options.pull }
				: { pageId, pull: options.pull };
		startLiveSync();
	}

	function startLiveSync() {
		if (liveTask || activeSync || !liveQueued) return;
		const { pageId, pull } = liveQueued;
		liveQueued = null;
		liveTask = performLiveSync(pageId, pull)
			.catch(() => {
				// Unsaved edits stay in the session; the scheduled full sync retries.
			})
			.finally(() => {
				liveTask = null;
				resumeLiveWork();
			});
	}

	function resumeLiveWork() {
		for (const pageId of liveUpdates.keys()) flushLiveUpdates(pageId);
		startLiveSync();
	}

	/** Pushes and pulls only the open page's document, without a full sync pass. */
	async function performLiveSync(pageId: string, pull: boolean) {
		const user = authUser;
		const join = liveJoin;
		const docs = pagesApi.docs;
		if (!user || !loaded || authBusy || !docs || !join || join.pageId !== pageId) return;
		if (!isBrowserOnline()) return;
		const page = session.pages.find((entry) => entry.id === pageId);
		if (!page?.crdt || page.deletedAt !== null) return;
		// Edits are recorded in the page's document as they are typed, and saved with it.
		const sourceSession = session;
		const local = sourceSession.pages.find((entry) => entry.id === pageId);
		if (!local?.crdt || local.deletedAt !== null) return;
		const accountKey = sharingAccountKey(user);
		const controller = new AbortController();
		liveAbort = controller;
		const current = () =>
			!controller.signal.aborted && accountKey === sharingAccountKey(account.getState().user);
		try {
			const outcome = await syncCrdtPage(docs, local, null, {
				canEdit: join.role !== 'view' && local.sharedRole !== 'view',
				ownerId: join.ownerId,
				signal: controller.signal,
				pull
			});
			if (!outcome || !current()) return;
			if (outcome.diverged) {
				requestImmediateSync();
				return;
			}
			const nextSession = {
				...session,
				pages: session.pages.map((entry) => (entry.id === pageId ? outcome.page : entry))
			};
			const merged = applyCrdtMerges(nextSession, session, sourceSession, [outcome.merge]);
			replaceLocalSession(mergeEditorSelections(merged.session, session, merged.mappedIds), {
				persist: true,
				source: 'live:sync'
			});
			if (!syncBusy) appSyncStatus = getSettledAppSyncStatus(session);
			queueLiveCursor();
		} catch (error) {
			if (!current()) return;
			if (await account.handleAuthFailure(error)) return;
			const status = error && typeof error === 'object' && 'status' in error ? error.status : null;
			// Lost access or a moved page: the full sync keeps unsent work as a copy.
			if (status === 403 || status === 404 || status === 409) requestImmediateSync();
			// Anything else: the scheduled full sync retries and reports it.
		} finally {
			if (liveAbort === controller) liveAbort = null;
		}
	}

	/** Applies stored updates the room relayed, in order, once no sync pass is running. */
	function flushLiveUpdates(pageId: string) {
		const pending = liveUpdates.get(pageId);
		if (!pending?.size || liveTask || activeSync) return;
		const page = session.pages.find((entry) => entry.id === pageId);
		if (!page?.crdt || page.deletedAt !== null) {
			liveUpdates.delete(pageId);
			return;
		}
		const result = applyLiveUpdates(page, pending, page.sharedRole !== 'view');
		const serverSeq = BigInt(result.page.crdt!.serverSeq);
		for (const seq of pending.keys()) if (BigInt(seq) <= serverSeq) pending.delete(seq);
		if (result.page !== page) {
			replaceLocalSession(
				{
					...session,
					pages: session.pages.map((entry) => (entry.id === pageId ? result.page : entry))
				},
				{ persist: true, source: 'live:update' }
			);
			if (!syncBusy) appSyncStatus = getSettledAppSyncStatus(session);
		}
		if (pending.size > 0 && result.gap && !liveGapTimer) {
			// A missed update: wait briefly for it, then pull through the document route.
			liveGapTimer = setTimeout(() => {
				liveGapTimer = null;
				if (liveUpdates.get(pageId)?.size) requestLiveSync(pageId, { pull: true });
			}, LIVE_GAP_PULL_DELAY_MS);
		}
	}

	function queueLiveCursor() {
		if (liveCursorTimer) return;
		liveCursorTimer = setTimeout(() => {
			liveCursorTimer = null;
			// Null while edits are not yet in the document; the next one sends it.
			const cursor = activePage.deletedAt === null ? tabDocs.cursor(activePage) : null;
			// Other tabs of this account show where this one is, with or without a connection.
			const roomPeerId = liveJoin && liveJoin.pageId === activePage.id ? liveJoin.self : null;
			tabCursors?.setCursor(getScopedUserId(), activePage.id, cursor, roomPeerId);
			if (!liveJoin || liveJoin.role === 'view' || liveJoin.pageId !== activePage.id) return;
			if (cursor) liveRoom.sendCursor(cursor);
		}, LIVE_CURSOR_DELAY_MS);
	}

	function dismissInvite() {
		invitedPageId = null;
		const url = new URL(window.location.href);
		url.searchParams.delete('invite');
		replaceState(resolve(appRouteFor(url)), appPage.state);
	}

	function appRouteFor(url: URL): `/${string}` {
		const path: `/${string}` = pendingPublicLink
			? `/${pendingPublicLink.usernameSlug}/${pendingPublicLink.pageSlug}`
			: '/';
		return `${path}${url.search}${url.hash}`;
	}

	function openInvitedPage(fresh: EditorSession, sharedSyncFailed: boolean) {
		if (!invitedPageId) return;
		if (sharedSyncFailed) {
			inviteStatus = 'error';
			return;
		}
		// Only open from a fresh, authorized shared-page pull, not a cached page
		// or a matching UUID in the account's own workspace.
		if (
			!fresh.pages.some((page) => page.id === invitedPageId && page.sharedRole && !page.deletedAt)
		) {
			inviteStatus = 'unavailable';
			return;
		}
		selectPage(invitedPageId);
		if (session.activePageId === invitedPageId) dismissInvite();
	}

	async function performSync(options: { showSuccessNotice: boolean }) {
		if (!authUser || !loaded || authBusy) {
			return;
		}
		if (!isBrowserOnline()) {
			appSyncStatus = 'offline';
			return;
		}

		// Edits are recorded in their documents as they are typed and saved with them, so a
		// retry re-sends the same document changes rather than duplicating text.
		await saveQueue.idle();
		if (!authUser || !loaded || authBusy) return;
		const syncSourceSession = session;
		const user = authUser;
		const accountKey = sharingAccountKey(user);
		const controller = new AbortController();
		syncAbort = controller;
		const current = () =>
			!controller.signal.aborted && accountKey === sharingAccountKey(account.getState().user);
		syncBusy = true;
		appSyncStatus = isBrowserOnline() ? 'syncing' : 'offline';
		authMessage = '';

		try {
			const result = await inSyncSlot(() =>
				syncUserPages(pagesApi, user.userId, syncSourceSession, new Date(), controller.signal)
			);
			if (!current()) return;

			if (!areEditorSessionsEquivalent(session, syncSourceSession)) {
				const merged = applyCrdtMerges(
					reconcileSyncResult(session, syncSourceSession, result.session),
					session,
					syncSourceSession,
					result.crdtMerges
				);
				replaceLocalSession(mergeEditorSelections(merged.session, session, merged.mappedIds), {
					persist: true,
					adoptions: result.adoptions,
					source: 'executeSync:reconciled-result'
				});
				openInvitedPage(result.session, !!result.sharedSyncFailed);
				// Let the in-flight promise settle before the controller starts the next pass.
				void activeSync?.then(() => syncController.queueFollowUp(options));
				return;
			}

			const merged = applyCrdtMerges(result.session, session, syncSourceSession, result.crdtMerges);
			replaceLocalSession(mergeEditorSelections(merged.session, session, merged.mappedIds), {
				persist: true,
				adoptions: result.adoptions,
				source: 'executeSync:result'
			});

			openInvitedPage(result.session, !!result.sharedSyncFailed);
			if (result.pageSyncError !== undefined || result.sharedSyncFailed) {
				appSyncStatus = isBrowserOnline() ? 'error' : 'offline';
				authMessage =
					result.pageSyncError !== undefined
						? getErrorMessage(result.pageSyncError, 'Unable to sync pages.')
						: 'Could not sync shared pages. Try syncing again.';
				return;
			}
			if (options.showSuccessNotice) {
				if (result.conflictCount > 0) {
					showStatusNotice(
						result.conflictCount === 1
							? 'Sync complete with 1 conflict fork'
							: `Sync complete with ${result.conflictCount} conflict forks`
					);
				} else if (result.pushedCount === 0 && result.pulledCount === 0) {
					showStatusNotice('Sync complete (no changes)');
				} else {
					showStatusNotice('Sync complete');
				}
			}
			appSyncStatus = getSettledAppSyncStatus(session);
		} catch (error) {
			if (!current()) return;
			if (await account.handleAuthFailure(error)) {
				appSyncStatus = getSettledAppSyncStatus(session);
				return;
			}
			appSyncStatus = getFailedSyncStatus(error, isBrowserOnline());
			if (invitedPageId) inviteStatus = 'error';
			authMessage = getErrorMessage(error, 'Unable to sync pages.');
		} finally {
			syncAbort = null;
			syncBusy = false;
		}
	}

	function handleWindowBlur() {
		requestImmediateSync();
	}

	function handleWindowPageShow() {
		void recoverFromIndexedDb();
	}

	function handleWindowFocus() {
		void recoverFromIndexedDb();
		// Grants can change while this account is away; refresh in the background.
		if (session.pages.some((page) => page.sharedRole)) requestImmediateSync();
	}

	function handleWindowOnline() {
		networkOnline = true;
		void account.connectionReturned();
		scheduleInactiveSync(0);
		void recoverFromIndexedDb();
		appSyncStatus = getSettledAppSyncStatus(session);
		requestImmediateSync();
		liveRoom.retry();
		if (linkState === 'offline') retryPageLink();
		for (const page of session.pages) {
			if (page.link?.role === 'edit' && page.syncStatus !== 'synced') scheduleLinkSync(page.id);
		}
	}

	function handleWindowBeforeUnload() {
		if (loaded) void persistWorkspaceState(session, session);
		requestImmediateSync();
	}
</script>

<svelte:window
	on:beforeunload={handleWindowBeforeUnload}
	on:pageshow={handleWindowPageShow}
	on:blur={handleWindowBlur}
	on:focus={handleWindowFocus}
	on:online={handleWindowOnline}
	on:offline={handleWindowOffline}
	on:mousemove={handleMouseMove}
	on:mousedown={handleWindowPointerDown}
	on:touchstart={handleTouchStart}
	on:touchmove={handleTouchMove}
	on:touchend={handleTouchEnd}
	on:touchcancel={handleTouchEnd}
	on:keydown={handleWindowKeydown}
/>

<AppShell>
	<div class="top-chrome">
		{#if (loaded || localReadFailed) && (chromeVisible || drawerOpen)}
			<button
				bind:this={drawerToggleButton}
				class="drawer-toggle"
				type="button"
				aria-label={drawerOpen ? 'Close pages' : 'Open pages'}
				aria-expanded={drawerOpen}
				on:click={() => (drawerOpen = !drawerOpen)}
			>
				<Icon name={drawerOpen ? 'x-mark' : 'bars-3'} />
			</button>
		{/if}

		<div
			class:count-visible={countVisible}
			class:docked-right={countDockedRight}
			class="count-shell"
		>
			{#if countVisibleInChrome}
				<div class="count-control" transition:fade={{ duration: 160 }}>
					<button
						bind:this={countButton}
						class="count-toggle"
						type="button"
						aria-haspopup="menu"
						aria-expanded={countMenuOpen}
						aria-label={`Open count menu, currently showing ${currentCountLabel}`}
						tabindex={countVisible ? 0 : -1}
						on:click={toggleCountMenu}
					>
						{currentCountLabel}
					</button>
					{#if countMenuOpen}
						<FloatingMenu label="Count display options" verticalOffset="var(--space-2)">
							{#each countOptions as option (option.id)}
								<button
									type="button"
									role="menuitemradio"
									aria-checked={option.id === countDisplayMode}
									on:click={() => selectCountDisplay(option.id)}
								>
									{option.label}
								</button>
							{/each}
						</FloatingMenu>
					{/if}
				</div>
			{/if}
		</div>

		<Navbar visible={chromeVisible && !drawerOpen}>
			<div class="settings-control">
				<button
					bind:this={shareButton}
					class="action-toggle"
					type="button"
					aria-label="Share page"
					aria-haspopup="dialog"
					on:click={openShare}
				>
					<Icon name="share" />
				</button>
				<button
					bind:this={exportButton}
					class="action-toggle"
					type="button"
					aria-label="Export PDF"
					aria-haspopup="dialog"
					on:click={openExport}
				>
					<Icon name="export" />
				</button>
				<button
					bind:this={settingsButton}
					class="action-toggle"
					type="button"
					aria-haspopup="menu"
					aria-expanded={settingsMenuOpen}
					aria-label="Open editor settings"
					on:click={toggleSettingsMenu}
				>
					<Icon name="ellipsis-horizontal" />
				</button>
				{#if settingsMenuOpen}
					<FloatingMenu label="Editor settings" verticalOffset="var(--space-2)">
						<button type="button" disabled={!loaded} on:click={toggleThemeMode}>
							{preferences.themeMode === 'dark' ? 'Light mode' : 'Dark mode'}
						</button>
						<button type="button" disabled={!loaded} on:click={toggleSpellcheck}>
							{preferences.spellcheckEnabled ? 'Spellcheck on' : 'Spellcheck off'}
						</button>
						<button
							type="button"
							disabled={!loaded}
							aria-label={`Cycle word count visibility, currently ${getCountVisibilityLabel(preferences.countVisibility).toLowerCase()}`}
							on:click={cycleWordCountVisibility}
						>
							{isMobileViewport
								? preferences.countVisibility === 'hidden'
									? 'Count hidden'
									: 'Count shown'
								: getCountVisibilityLabel(preferences.countVisibility)}
						</button>
						{#if authUser}
							<button
								type="button"
								disabled={authBusy || syncBusy || appSyncStatus === 'offline'}
								on:click={() => requestImmediateSync()}
							>
								{syncStatusLabel}
							</button>
							<button type="button" disabled={authBusy || syncBusy} on:click={switchAccount}>
								Switch Account
							</button>
							<button
								type="button"
								disabled={authBusy || syncBusy}
								on:click={() => void account.openConnectedAccounts()}
							>
								Profile
							</button>
							<button type="button" disabled={authBusy || syncBusy} on:click={logoutCurrentAccount}>
								Logout
							</button>
							<div class="menu-stat">{accountState.displayName}</div>
						{:else}
							<button type="button" disabled={authBusy} on:click={openLoginOrAccountList}>
								Login
							</button>
						{/if}
						{#if authMessage && !accountState.loginModalOpen}
							<div class="menu-stat">{authMessage}</div>
						{/if}
					</FloatingMenu>
				{/if}
			</div>
		</Navbar>
	</div>

	{#if localSaveFailed || savingBlocked || inactiveUnsynced.length > 0 || olderTabSeen || anonymousUnsaved || updateAvailable || !storageDurable}
		<div class="save-warnings">
			{#if localSaveFailed}
				<div class="save-warning" role="alert">
					This device could not save your latest changes, so they exist only in this tab. Keep it
					open and copy anything important.
					<Button size="sm" onclick={retryLocalSave}>Retry saving</Button>
				</div>
			{:else if savingBlocked}
				<div class="save-warning" role="alert">
					Your saved pages are still loading. What you type now is not saved yet.
				</div>
			{/if}
			{#if !storageDurable}
				<div class="save-warning" role="alert">
					This browser is not letting Blank keep pages on this device, so what you write is lost
					when this tab closes.
				</div>
			{/if}
			{#if olderTabSeen}
				<div class="save-warning" role="alert">
					A tab running an older version of Blank changed your pages. This tab put back its latest
					changes. Reload the older tab so it stops overwriting them.
				</div>
			{/if}
			{#if updateAvailable}
				<!-- A status, not an alert: nothing is wrong, and nothing is lost by waiting. -->
				<div class="save-warning" role="status">
					A new version of Blank is ready. This tab keeps running the version it loaded, and your
					pages are saved on this device. Reload to update.
					<Button size="sm" onclick={() => void reloadToUpdate()}>Reload</Button>
				</div>
			{/if}
			{#if anonymousUnsaved}
				<!-- A standing notice, not an interruption: a status, where the rest are alerts. -->
				<div class="save-warning" role="status">
					Not saved to an account. You are signed out, so these pages are kept only in this browser;
					clearing site data or closing a private window deletes them.
					<Button size="sm" onclick={() => void openLoginOrAccountList()}>Sign in</Button>
					<Button size="sm" onclick={dismissAnonymousNotice}>Dismiss</Button>
				</div>
			{/if}
			{#if inactiveUnsynced.length > 0}
				<div class="save-warning" role="alert">
					{inactiveUnsynced
						.map((entry) => `${entry.label} (${describeUnsynced(entry.pages)})`)
						.join(', ')}
					{inactiveUnsynced.length === 1 ? 'has' : 'have'} changes that are not saved to
					{inactiveUnsynced.length === 1 ? 'that account' : 'those accounts'} yet. They are kept on this
					device and nothing is being sent while
					{networkOnline ? 'the server cannot be reached' : "you're offline"}; they sync as soon as
					that changes.
					{#if networkOnline}
						<Button size="sm" onclick={() => scheduleInactiveSync(0)}>Try now</Button>
					{/if}
				</div>
			{/if}
		</div>
	{/if}

	{#if signOutPrompt}
		<ConfirmModal
			title="Sign out without saving?"
			message={signOutPrompt.offline
				? `You're offline, so changes to ${describeUnsynced(signOutPrompt.pages)} in this account cannot be saved to it first. Signing out now removes the account from this device, and those changes will be lost.`
				: `Changes to ${describeUnsynced(signOutPrompt.pages)} in this account could not be saved to it just now. Signing out now removes the account from this device, and those changes will be lost.`}
			actionLabel="Sign out anyway"
			danger
			onCancel={() => answerSignOutPrompt(false)}
			onConfirm={() => answerSignOutPrompt(true)}
		/>
	{/if}

	{#if pendingPublicLink && (linkState === 'loading' || linkState === 'offline' || linkState === 'error' || linkState === 'ready')}
		<div
			class="page-link-status"
			role={linkState === 'error' || linkState === 'offline' ? 'alert' : 'status'}
		>
			{#if linkState === 'loading'}Opening shared page…
			{:else if linkState === 'offline'}{linkLoadError}<Button size="sm" onclick={retryPageLink}
					>Retry</Button
				>
			{:else if linkState === 'error'}{linkLoadError}<Button size="sm" onclick={retryPageLink}
					>Retry</Button
				>
			{:else if activePage.link}
				{activePage.sharedRole === 'edit'
					? `Editing as ${linkAuthorLabel()}`
					: 'Viewing shared page'}
				{#if linkLoadError}<span role="alert">{linkLoadError}</span><Button
						size="sm"
						onclick={() => scheduleLinkSync(activePage.id)}>Retry sync</Button
					>{/if}
			{:else}This page is already in your workspace.{/if}
		</div>
	{/if}

	{#if drawerOpen}
		<button
			class="scrim"
			type="button"
			aria-label="Close pages"
			on:click={() => {
				drawerOpen = false;
				menuPageId = null;
			}}
		></button>
	{/if}

	{#if shareContext}
		{@const context = shareContext}
		<ShareModal
			pageId={context.pageId}
			mode={context.mode}
			api={pageSharingApi}
			linkApi={pageLinkSharingApi}
			pageTitle={session.pages.find((page) => page.id === context.pageId)?.title ?? ''}
			linkAccess={session.pages.find((page) => page.id === context.pageId)?.link ?? null}
			isPublished={() => isSharePagePublished(context.pageId)}
			publish={(signal) => publishSharePage(context, signal)}
			isCurrent={() => isShareCurrent(context)}
			onClose={() => closeShare()}
			onLogin={goToShareLogin}
		/>
	{/if}

	{#if exportOpen}
		<div bind:this={exportDialog}>
			<Modal title="Export PDF" dismissible={!exportBusy} onClose={closeExport}>
				<div class="export-formats" role="radiogroup" aria-label="PDF format">
					{#each exportFormats as format (format)}
						<label>
							<input
								type="radio"
								name="pdf-format"
								value={format}
								bind:group={exportFormat}
								disabled={exportBusy}
							/>
							<span>{format}</span>
						</label>
					{/each}
				</div>
				{#if exportError}<p class="export-error" role="alert">{exportError}</p>{/if}
				<svelte:fragment slot="actions">
					<Button disabled={exportBusy} onclick={closeExport}>Cancel</Button>
					<Button variant="primary" disabled={exportBusy} onclick={saveExportPdf}>
						{exportBusy ? 'Saving…' : 'Save as PDF'}
					</Button>
				</svelte:fragment>
			</Modal>
		</div>
	{/if}

	{#if deletePage}
		<ConfirmModal
			title={deletePage.link ? 'Remove shared page?' : 'Delete page?'}
			message={deletePage.link && deletePage.syncStatus !== 'synced'
				? `${deletePage.title}: edits not yet synced to the shared page will be removed from this device.`
				: deletePage.title}
			actionLabel={deletePage.link ? 'Remove' : 'Delete'}
			danger
			onCancel={closeDeleteModal}
			onConfirm={() => closePage(deletePage.id)}
		/>
	{/if}

	<AccountDialogs
		controller={account}
		onExportData={downloadAccountPages}
		exportDataDisabled={!loaded || !authUser || Boolean(accountState.contextTransition)}
		{syncBusy}
		onLogoutAccount={(sessionId, userId) => void logoutAccountSession(sessionId, userId)}
	/>

	{#if accountState.contextTransition}
		<AccountLoading
			canceling={accountState.contextTransition.canceling}
			errorMessage={accountState.contextTransition.errorMessage}
			cancelable={accountState.contextTransition.cancelable}
			onCancel={() => void account.cancelContextTransition()}
		/>
	{/if}

	{#if importPromptOpen && pendingAnonymousImportSession}
		<Modal title="Add local data to this account?" dismissible={false}>
			<p>
				Do you want the notes already stored on this device added to this account's local workspace?
			</p>
			<svelte:fragment slot="actions">
				<Button disabled={authBusy} onclick={() => resolveAnonymousImport(false)}>No</Button>
				<Button variant="primary" disabled={authBusy} onclick={() => resolveAnonymousImport(true)}>
					Yes
				</Button>
			</svelte:fragment>
		</Modal>
	{/if}

	<Sidebar
		open={drawerOpen}
		label="Pages"
		mobileFullScreen
		ariaHidden={!drawerOpen}
		inert={!drawerOpen}
	>
		<div class="drawer-content">
			<div class="drawer-header">
				<h1>Pages</h1>
				<div class="drawer-actions">
					<button
						type="button"
						class="add-page"
						aria-label="Search pages"
						on:click={() => void openSearch()}><Icon name="magnifying-glass" /></button
					>
					<button
						type="button"
						class="add-page"
						aria-label="New page"
						disabled={editingBlocked}
						on:click={addPage}>+</button
					>
				</div>
			</div>

			<nav class="page-list" aria-label="Page tabs">
				{#each visiblePages as page (page.id)}
					<div class:active={page.id === session.activePageId} class="page-row">
						{#if editingPageId === page.id}
							<div class="page-tab page-tab-editing">
								<input
									bind:this={titleInput}
									bind:value={titleDraft}
									class="title-input"
									type="text"
									aria-label="Edit page title"
									on:blur={cancelTitleEdit}
									on:keydown={(event) => {
										if (event.key === 'Enter') {
											event.preventDefault();
											confirmTitleEdit();
										}
										if (event.key === 'Escape') {
											event.preventDefault();
											cancelTitleEdit();
										}
									}}
								/>
								<button
									type="button"
									class="confirm-title"
									aria-label="Confirm title"
									on:mousedown|preventDefault={() => {}}
									on:click={confirmTitleEdit}
								>
									✓
								</button>
							</div>
						{:else}
							<button type="button" class="page-tab" on:click={() => selectPage(page.id)}>
								<span class="page-title">{page.title}</span>
								{#if page.sharedRole}<span class="shared-label"
										>{page.sharedRole === 'view' ? 'View only' : 'Shared'}</span
									>{/if}
							</button>
						{/if}
						{#if !editingBlocked && (page.sharedRole !== 'view' || page.link)}
							<div class="page-actions">
								<button
									type="button"
									class="menu-toggle"
									aria-label={`Page menu for ${page.title}`}
									aria-expanded={menuPageId === page.id}
									on:click={(event) => void toggleMenu(page.id, event.currentTarget)}
								>
									<Icon name="ellipsis-horizontal" />
								</button>
								{#if menuPageId === page.id}
									<FloatingMenu label={`Page menu for ${page.title}`}>
										{#if page.sharedRole !== 'view'}<button
												type="button"
												on:click={() => startEditingTitle(page.id)}>Edit title</button
											>{/if}
										{#if !page.sharedRole || page.link}<button
												type="button"
												on:click={() => openDeleteModal(page.id)}
												>{page.link ? 'Remove' : 'Delete'}</button
											>{/if}
									</FloatingMenu>
								{/if}
							</div>
						{/if}
					</div>
				{/each}
			</nav>
		</div>
	</Sidebar>

	<section class="workspace" bind:this={workspaceSection} tabindex="-1">
		<Workspace maxWidth="calc(680px + var(--space-5) + var(--space-5))" topPadding="none">
			{#if editingBlocked}
				<p class="local-read-status" role="alert">
					Couldn't read your saved pages. They haven't been changed, and editing is off. Reload to
					try again.
				</p>
			{/if}
			{#if session.pages.length > 0}
				<!-- Keep a departing editor's blur/selection events tied to its own page ID. -->
				{#each [activePage] as page (page.id)}
					{#if page.sharedRole === 'view'}
						<p class="view-only" role="status">View only</p>
					{/if}
					<Editor
						autofocus={!suppressEditorFocus}
						readOnly={editingBlocked || page.sharedRole === 'view'}
						resetHistoryOnExternalText
						remoteCursors={page.id === activePage.id ? remoteCursors : []}
						initialState={{
							text: page.content,
							selectionStart: page.selectionStart,
							selectionEnd: page.selectionEnd
						}}
						spellcheckEnabled={preferences.spellcheckEnabled}
						onFocusChange={handleEditorFocusChange}
						onChange={(state) => updateActivePage({ pageId: page.id, state })}
						onDocumentChange={(document) => {
							editorDocument = document;
							editorDocumentPageId = page.id;
						}}
					/>
				{/each}
			{/if}
		</Workspace>
	</section>

	{#if searchOpen}
		<div
			class="search-backdrop"
			role="presentation"
			on:click={(event) => {
				if (event.target === event.currentTarget) searchOpen = false;
			}}
		>
			<div class="search-dialog" role="dialog" aria-modal="true" aria-label="Search pages">
				<div class="search-field">
					<Icon name="magnifying-glass" /><input
						bind:this={searchInput}
						bind:value={searchQuery}
						placeholder="Search your pages..."
						aria-label="Search your pages"
					/><kbd>ESC</kbd>
				</div>
				<div class="search-results" aria-live="polite">
					{#if searchResults.length === 0}
						<p class="search-empty">No pages found</p>
					{:else}
						{#each searchResults as result (result.id)}
							{@const titleParts = splitSearchMatch(result.title || 'Untitled', searchQuery)}
							{@const bodyPreview = getSearchPreview(result.content, searchQuery)}
							{@const previewLines = bodyPreview?.lines ?? [
								result.content.split(/\r?\n/).find((line) => line.trim()) || 'No content'
							]}
							<button
								type="button"
								class="search-result"
								on:click={() => selectSearchResult(result.id)}
							>
								<strong>
									{#each titleParts as part, partIndex (partIndex)}{#if part.matched}<mark
												class="search-match">{part.text}</mark
											>{:else}{part.text}{/if}{/each}
								</strong>
								<span class:search-context={bodyPreview !== null}>
									{#each previewLines as line, lineIndex (lineIndex)}
										<span class="search-preview-line">
											{#each splitSearchMatch(line || '\u00a0', searchQuery) as part, partIndex (partIndex)}{#if part.matched}<mark
														class="search-match">{part.text}</mark
													>{:else}{part.text}{/if}{/each}
										</span>
									{/each}
								</span>
							</button>
						{/each}
					{/if}
				</div>
				<footer>Search across all pages <span>Ctrl K / ⌘ K</span></footer>
			</div>
		</div>
	{/if}
	{#if invitedPageId}
		<section class="invite-notice" aria-label="Page invitation">
			<p role="status">
				{#if appSyncStatus === 'offline'}
					You're offline. Reconnect to open the invited page.
				{:else if !authUser}
					Log in or create an ez account with the invited email to open this page.
				{:else if syncBusy || inviteStatus === 'waiting'}
					Looking for the shared page…
				{:else if inviteStatus === 'unavailable'}
					This page isn't available to this account. Switch to the account with the invited email.
				{:else}
					Could not open the shared page. Try again.
				{/if}
			</p>
			<div class="invite-actions">
				<Button size="sm" onclick={dismissInvite}>Dismiss</Button>
				{#if !authUser}
					<Button size="sm" variant="primary" onclick={() => account.openLoginFlow()}>Login</Button>
				{:else if !syncBusy && appSyncStatus !== 'offline'}
					<Button size="sm" onclick={() => requestImmediateSync()}>Retry</Button>
					{#if inviteStatus === 'unavailable'}
						<Button size="sm" variant="primary" onclick={openLoginOrAccountList}
							>Switch account</Button
						>
					{/if}
				{/if}
			</div>
		</section>
	{/if}
	<ToastStack notices={toastNotices} onDismiss={dismissToast} />
</AppShell>

<style>
	.save-warnings {
		position: fixed;
		z-index: 29;
		inset-inline: var(--space-3);
		bottom: var(--space-3);
		max-width: 36rem;
		margin-inline: auto;
		display: grid;
		gap: var(--space-2);
	}

	.save-warning {
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
		box-shadow: var(--shadow-2);
		font-size: var(--font-size-sm);
	}

	.page-link-status {
		position: fixed;
		z-index: 28;
		inset-inline: var(--space-3);
		bottom: var(--space-3);
		max-width: 36rem;
		margin-inline: auto;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
		box-shadow: var(--shadow-2);
		font-size: var(--font-size-sm);
	}
	.save-warning :global(button),
	.page-link-status :global(button) {
		margin-inline-start: var(--space-2);
	}
	.invite-notice {
		position: fixed;
		z-index: 29;
		inset-inline: var(--space-3);
		bottom: var(--space-3);
		max-width: 30rem;
		margin-inline: auto;
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
		font-size: var(--font-size-sm);
	}
	.invite-notice p {
		margin: 0 0 var(--space-2);
	}
	.invite-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--space-1);
	}
	.export-formats {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: var(--space-1);
		padding: var(--space-1);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
	}
	.export-formats label {
		position: relative;
	}
	.export-formats input {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		margin: 0;
		opacity: 0;
	}
	.export-formats span {
		display: block;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-1);
		text-align: center;
	}
	.export-formats input:checked + span {
		background: var(--color-hover);
	}
	.export-formats input:hover:not(:disabled) + span {
		color: var(--color-fg);
	}
	.export-formats input:focus-visible + span {
		outline: 2px solid var(--color-border);
		outline-offset: -2px;
	}
	.export-formats input:disabled + span {
		opacity: 0.55;
	}
	.export-formats + .export-error {
		color: var(--color-danger);
		margin-top: var(--space-2);
	}
	.top-chrome {
		position: fixed;
		--chrome-action-size: 2rem;
		--chrome-actions-width: calc(3 * var(--chrome-action-size) + 2 * var(--space-1));
		top: 0;
		right: 0;
		left: 0;
		z-index: 30;
		pointer-events: none;
	}

	.top-chrome .drawer-toggle {
		pointer-events: auto;
	}

	.top-chrome :global(.navbar-shell),
	.top-chrome :global(.navbar) {
		pointer-events: none;
	}

	:global(body) {
		margin: 0;
		background-color: var(--color-bg);
		color: var(--color-fg);
		font-family: var(--font-family-mono);
		transition: var(--theme-transition);
	}

	.settings-control,
	.count-shell {
		position: absolute;
		top: 0;
		right: 0;
	}

	.settings-control {
		display: flex;
		gap: var(--space-1);
		pointer-events: auto;
	}

	.count-control {
		position: relative;
		min-width: 0;
	}

	.count-shell {
		z-index: 21;
		padding: max(var(--space-3), env(safe-area-inset-top))
			max(var(--space-3), env(safe-area-inset-right)) 0
			max(var(--space-3), env(safe-area-inset-left));
		opacity: 0;
		pointer-events: none;
		transform: translateX(calc(-1 * var(--chrome-actions-width)));
		transition:
			opacity var(--duration-normal) var(--ease-standard),
			transform var(--duration-slow) var(--ease-standard);
	}

	.count-shell.count-visible {
		opacity: 1;
	}

	.count-shell.count-visible .count-control {
		pointer-events: auto;
	}

	.count-shell.docked-right {
		transform: translateX(0);
	}

	.count-toggle,
	.action-toggle {
		position: static;
		border: 0;
		background: transparent;
		color: inherit;
		cursor: pointer;
	}

	.count-toggle {
		display: block;
		min-height: 2rem;
		max-width: min(12rem, calc(100vw - 3.5rem - var(--chrome-actions-width)));
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-1);
		font: inherit;
		font-size: var(--font-size-sm);
		letter-spacing: var(--letter-spacing-count);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.count-control :global(.floating-menu) {
		min-width: max-content;
	}

	.count-control :global(.floating-menu button),
	.count-control :global(.floating-menu .menu-stat) {
		text-align: right;
	}

	.count-control :global(.floating-menu button[aria-checked='true']) {
		color: var(--color-subtle);
	}

	.drawer-toggle {
		position: absolute;
		top: max(var(--space-3), env(safe-area-inset-top));
		left: max(var(--space-3), env(safe-area-inset-left));
		z-index: 22;
		width: 2rem;
		height: 2rem;
		padding: 0;
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: inherit;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}

	.drawer-toggle :global(svg) {
		width: 1.1rem;
		height: 1.1rem;
		color: var(--color-fg);
	}

	.action-toggle {
		width: var(--chrome-action-size);
		height: var(--chrome-action-size);
		padding: 0;
		border-radius: var(--radius-1);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-1);
	}

	.drawer-toggle:hover,
	.drawer-toggle:focus-visible,
	.count-toggle:hover,
	.count-toggle:focus-visible,
	.action-toggle:not(:disabled):hover,
	.action-toggle:focus-visible {
		background-color: var(--color-hover);
	}

	.action-toggle :global(svg) {
		width: 1rem;
		height: 1rem;
	}

	.action-toggle:disabled {
		color: var(--color-subtle);
		cursor: default;
	}

	.scrim {
		position: fixed;
		inset: 0;
		z-index: 10;
		border: 0;
		background-color: var(--color-scrim);
		transition: var(--theme-transition);
	}

	.drawer-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: var(--space-4);
	}

	.drawer-header h1 {
		margin: 0;
		font-size: var(--font-size-lg);
		font-weight: var(--font-weight-normal);
	}

	.add-page,
	.page-tab,
	.menu-toggle,
	.confirm-title {
		border: 0;
		background: transparent;
		font: inherit;
		color: inherit;
		cursor: pointer;
	}

	.drawer-actions {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}

	.add-page,
	.menu-toggle {
		width: 1.75rem;
		height: 1.75rem;
		padding: 0;
		border-radius: var(--radius-1);
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}

	.drawer-content {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
	}

	.page-list {
		padding-bottom: 6rem;
		min-height: 0;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	/* Chromium ignores ::-webkit-scrollbar rules (and draws arrow buttons) once the
	   standard properties are set, so only use them where the pseudo-elements are unsupported. */
	@supports not selector(::-webkit-scrollbar) {
		.page-list {
			scrollbar-width: thin;
			scrollbar-color: #a8a8ad transparent;
		}
	}

	.page-list::-webkit-scrollbar {
		width: 4px;
	}

	.page-list::-webkit-scrollbar-track {
		background: transparent;
	}

	.page-list::-webkit-scrollbar-thumb {
		background-color: #a8a8ad;
		border-radius: 999px;
	}

	.page-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		border-radius: var(--radius-1);
	}

	.page-row.active {
		background-color: var(--color-hover);
		transition: var(--theme-transition);
	}

	.page-tab {
		min-width: 0;
		padding: var(--space-2) var(--space-3);
		text-align: left;
	}

	.page-tab-editing {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		padding: var(--space-3) var(--space-2) var(--space-3) var(--space-3);
		gap: var(--space-1);
	}

	.shared-label,
	.local-read-status,
	.view-only {
		color: var(--color-muted);
		font-size: var(--font-size-xs);
	}

	.page-title {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--font-size-md);
	}

	.page-actions {
		position: relative;
		display: flex;
		align-items: center;
	}

	.menu-toggle {
		border-radius: var(--radius-1);
	}

	.add-page:hover,
	.add-page:focus-visible,
	.menu-toggle:hover,
	.menu-toggle:focus-visible {
		background-color: var(--color-hover);
	}

	.menu-toggle :global(svg) {
		color: var(--color-fg);
		fill: currentColor;
	}

	.search-backdrop {
		position: fixed;
		inset: 0;
		z-index: 1000;
		display: flex;
		align-items: flex-start;
		justify-content: center;
		padding: min(18vh, 9rem) var(--space-4) var(--space-4);
		background: color-mix(in srgb, var(--color-bg) 55%, transparent);
	}

	.search-dialog {
		width: min(100%, 38rem);
		max-height: min(70vh, 36rem);
		display: flex;
		flex-direction: column;
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		color: var(--color-fg);
	}

	.search-field {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-4);
		border-bottom: 1px solid var(--color-border);
	}

	.search-field input {
		flex: 1;
		min-width: 0;
		border: 0;
		outline: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: var(--font-size-lg);
	}

	.search-field kbd,
	.search-dialog footer span {
		color: var(--color-muted);
		font-size: var(--font-size-sm);
	}
	.search-results {
		overflow-y: auto;
		padding: var(--space-2);
	}
	.search-result {
		width: 100%;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding: var(--space-3);
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}
	.search-result:hover,
	.search-result:focus-visible {
		background: var(--color-hover);
		outline: 0;
	}
	.search-result > span,
	.search-empty {
		color: var(--color-muted);
		font-size: var(--font-size-sm);
	}
	.search-result > span {
		display: block;
		width: 100%;
	}
	.search-result > span:not(.search-context) {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.search-preview-line {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.search-match {
		padding: 0;
		border-radius: 0;
		background: transparent;
		color: inherit;
		text-decoration: underline;
		text-decoration-color: var(--color-accent, currentColor);
		text-decoration-thickness: 1px;
		text-underline-offset: 2px;
	}
	.search-empty {
		padding: var(--space-3);
		text-align: center;
	}
	.search-dialog footer {
		display: flex;
		justify-content: space-between;
		padding: var(--space-3) var(--space-4);
		border-top: 1px solid var(--color-border);
		color: var(--color-muted);
		font-size: var(--font-size-sm);
	}

	.title-input {
		min-width: 0;
		border: 0;
		outline: none;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: var(--font-size-md);
	}

	.confirm-title {
		width: 1.5rem;
		height: 1.5rem;
		padding: 0;
		border-radius: var(--radius-round);
	}

	.workspace {
		min-height: 100vh;
	}
</style>
