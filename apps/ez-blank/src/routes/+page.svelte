<script lang="ts">
	import { browser } from '$app/environment';
	import { getSearchPreview, splitSearchMatch } from '$lib/search-preview';
	import { pushState, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page as appPage } from '$app/state';
	import type { AuthSessionSummary } from '@ez/auth';
	import { createAccountDataController, type SignOutRequest } from '@ez/account';
	import { createOfflineAuthStore } from '$lib/auth/offline-auth-store';
	import { onDestroy, onMount, tick } from 'svelte';
	import { toStore } from 'svelte/store';
	import { fade } from 'svelte/transition';
	import {
		Editor,
		EditorViews,
		rememberView,
		rememberedView,
		matchPages,
		findLinkedPage,
		pageIdFromLinkTarget,
		pageLinkTarget,
		rebaseText,
		type DocumentStats,
		type EditorView,
		type LinkSuggestion,
		type LiveDocument,
		type TextEdit,
		type TextFont
	} from '@ez/editor';
	import { GLOBAL_SHORTCUTS, appShortcutFor } from '$lib/editor/shortcuts';
	import {
		clearCachedAuthSessionForUser as clearCachedAuthSessionForUserInStorage,
		readCachedAuthSession as readCachedAuthSessionFromStorage,
		writeCachedAuthSession as writeCachedAuthSessionToStorage
	} from '$lib/auth/session-cache';
	import {
		AccountLoading,
		AccountDialogs,
		AppShell,
		AppUpdate,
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
	import { type AppSyncStatus } from '@ez/sync';
	import { exportPages } from '$lib/editor/core/data-export';
	import {
		buildCountOptions,
		countOptionsFrom,
		type CountDisplayMode
	} from '$lib/editor/core/metrics';
	import {
		cycleCountVisibility,
		cycleFont,
		DEFAULT_PREFERENCES,
		getCountVisibilityLabel,
		getFontLabel,
		normalizePreferences,
		shownFont,
		type EditorPreferences,
		type ThemeMode
	} from '$lib/editor/core/preferences';
	import { getAnonymousFruitName } from '$lib/editor/anonymous-name';
	import {
		accountApi,
		auth,
		getPageDocTopic,
		pageLinkApi,
		pageLinkSharingApi,
		pageLiveUrl,
		pageSharingApi,
		photoLibrary,
		setActiveSession,
		setPhotoPages
	} from '$lib/api';
	import { findPhotoRefs, photoMarkdown, PHOTO_SCHEME, removedPhotoIds } from '@ez/media';
	import { PUBLIC_SUPABASE_PUBLISHABLE_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public';
	import ShareModal from '$lib/ShareModal.svelte';
	import SyncStatus, { type SyncIndicator } from '$lib/SyncStatus.svelte';
	import { ANONYMOUS_SCOPE, BlankDevice } from '$lib/blank/device';
	import {
		ROOT_FOLDER,
		SHARED_FOLDER,
		createFolder,
		deleteFolder,
		emptyFolders,
		folderContents,
		folderList,
		folderOfPage,
		isLiveFolder,
		pagesInFolder,
		placePage,
		renameFolder,
		type FolderState
	} from '$lib/blank/folders';
	import { readLinkKey, UNLISTED_LINK_PATH } from '$lib/editor/sharing';
	import {
		fromBase64,
		newPageDoc,
		readPageText,
		type CursorPeer,
		type ResolvedCursor
	} from '$lib/blank/doc';
	import { applyUpdate } from 'yjs';
	import { connectSupabaseRealtime, createDoorbell } from '$lib/blank/doorbell';
	import { createLiveRoom, type LiveJoin, type LivePeer } from '$lib/blank/live-room';
	import { deferredStore, openLocalStore } from '$lib/blank/local-store';
	import {
		createBrowserOAuth,
		keepClockClear,
		keepPageSize,
		NATIVE,
		setWindowTheme
	} from '@ez/native';
	import { WEB_ORIGIN } from '$lib/native';
	import { createNativeStore } from '$lib/native/store';
	import { onWindowClose } from '$lib/native/window';
	import { importLegacyOnce } from '$lib/blank/legacy-import';
	import { browserLocks } from '$lib/blank/locks';
	import {
		forgetScope,
		readActivePage,
		readPageAddress,
		readSnapshot,
		writeActivePage,
		writePageAddress,
		writeSnapshot,
		type PageSnapshot
	} from '$lib/blank/snapshot';
	import { createBroadcastBus } from '$lib/blank/tab-bus';
	import {
		createTabCursors,
		type TabChannel,
		type TabCursors,
		type TabCursorSource
	} from '$lib/blank/tab-cursors';
	import type { PageView, Workspace as PageWorkspace } from '$lib/blank/workspace';

	// ---------------------------------------------------------------------------------------
	// The device: pages in IndexedDB, shared by every tab, and a sync per signed-in account.

	const tabId = browser ? crypto.randomUUID() : 'prerender';
	let device: BlankDevice | null = null;
	let workspace: PageWorkspace | null = null;
	let unsubscribeWorkspace: (() => void) | null = null;
	let storeDurable = true;

	/** Pages of the account on screen, most recently changed first. */
	let pages: PageView[] = [];
	let activePageId = '';
	/** A fresh ID for the page shown when there is none yet, so it keeps its editor once stored. */
	let placeholderId = '';
	let hydrated = false;
	let loadFailed = false;
	let localSaveFailed = false;
	let pendingCount = 0;
	/** What the first render shows until IndexedDB answers. */
	let snapshot: PageSnapshot | null = null;
	/** Text typed before IndexedDB answered, applied to the page once it has. */
	let preHydration: {
		pageId: string;
		base: string;
		text: string;
		start: number;
		end: number;
	} | null = null;

	let drawerOpen = false;
	/** The sidebar's open folder (issue #52): null for the top, SHARED_FOLDER, or a folder id. */
	let openFolder: string | null = null;
	let folders: FolderState = emptyFolders();
	let folderMenuId: string | null = null;
	/** A folder whose name is being typed: 'new' for one being created. */
	let editingFolderId: string | null = null;
	let folderDraft = '';
	let folderInput: HTMLInputElement | null = null;
	let deleteFolderId: string | null = null;
	let movePageId: string | null = null;
	let draggingPageId: string | null = null;
	/** Where a dragged page would land: a folder id, or ROOT_FOLDER for no folder. */
	let dropTarget: string | null = null;
	let searchOpen = false;
	let searchQuery = '';
	let searchInput: HTMLInputElement | null = null;
	let menuPageId: string | null = null;
	let editingPageId: string | null = null;
	let deletePageId: string | null = null;
	let titleDraft = '';
	let countDisplayMode: CountDisplayMode = 'words';
	let chromeVisible = true;
	let topChrome: HTMLElement | undefined;
	let isMobileViewport = false;
	let previousActiveText = '';

	let importPromptOpen = false;
	let importPageIds: string[] = [];
	let authUser: AuthSessionSummary | null = null;
	let authBusy = false;
	let authMessage = '';
	let invitedPageId: string | null = null;
	let inviteStatus: 'waiting' | 'unavailable' | 'error' = 'waiting';
	let appSyncStatus: AppSyncStatus = 'synced';
	let syncBusy = false;
	let networkOnline = true;

	let titleInput: HTMLInputElement | null = null;
	let countButton: HTMLButtonElement | null = null;
	let settingsButton: HTMLButtonElement | null = null;
	let exportButton: HTMLButtonElement | null = null;
	let shareButton: HTMLButtonElement | null = null;
	let drawerToggleButton: HTMLButtonElement | null = null;
	let workspaceSection: HTMLElement | null = null;

	let countMenuOpen = false;
	let settingsMenuOpen = false;
	/** Where the open settings menu sits, so notices move clear of it. */
	let settingsMenuBounds: { left: number; bottom: number } | null = null;
	let settingsControl: HTMLDivElement | null = null;
	type ShareContext = {
		pageId: string;
		accountKey: string;
		mode: 'owner' | 'signed-out' | 'recipient';
	};
	/** A public URL names the account and page; an unlisted link names neither and carries a key. */
	type PublicLinkRoute = { usernameSlug?: string; pageSlug?: string; key?: string };
	let pendingPublicLink: PublicLinkRoute | null = null;
	let linkState: 'idle' | 'loading' | 'offline' | 'error' | 'ready' = 'idle';
	/** The page the open link led to. */
	let linkPageId: string | null = null;
	let linkLoadError = '';
	let linkAuthorName = '';
	let shareContext: ShareContext | null = null;
	let exportOpen = false;
	const exportFormats = ['Formatted', 'Markdown'] as const;
	let exportFormat: (typeof exportFormats)[number] = 'Formatted';
	let exportBusy = false;
	let exportError = '';
	let exportDialog: HTMLDivElement | null = null;
	let editorDocument: LiveDocument | null = null;
	/** The editor's counts for the page on screen, kept as it edits; none before it opens. */
	let editorStats: DocumentStats | null = null;
	let editorDocumentPageId = '';
	let hideChromeTimeout: ReturnType<typeof setTimeout> | null = null;
	let preferences: EditorPreferences = DEFAULT_PREFERENCES;
	let suppressEditorFocus = false;
	let sidebarSwipeStart: { x: number; y: number } | null = null;
	let sidebarSwipeTracking = false;

	let toastNotices: Array<{ id: number; message: string }> = [];
	const toastController = createToastController((notices) => (toastNotices = notices));

	const TOP_REVEAL_HEIGHT = 112;
	const CHROME_HIDE_DELAY = 1400;
	const MOBILE_VIEWPORT_QUERY = '(max-width: 720px)';
	/** A phone or tablet has no pointer to bring a hidden top bar back, so there it always shows. */
	const TOUCH_SCREEN = browser && matchMedia('(hover: none) and (pointer: coarse)').matches;
	const SIDEBAR_SWIPE_EDGE_PX = 28;
	const SIDEBAR_SWIPE_MIN_X = 72;
	const SIDEBAR_SWIPE_MAX_Y = 42;
	const PREFERENCES_KEY = 'preferences';
	const PROMPTED_IMPORT_KEY = 'promptedAnonymousImport';
	const OVERSIZED_PAGE_MESSAGE =
		'This page is too long to sync, so it is kept on this device. Other pages still sync.';

	// ---------------------------------------------------------------------------------------
	// Collaborators: other tabs of this browser, and people in the page's live room.

	let tabCursors: TabCursors | null = null;
	let tabPeerVersion = 0;
	let liveJoin: (LiveJoin & { pageId: string }) | null = null;
	let livePeers: LivePeer[] = [];
	const liveRoom = createLiveRoom({
		url: (target) => pageLiveUrl(target, visitorName),
		onJoined(pageId, join) {
			liveJoin = { ...join, pageId };
			const page = workspace?.page(pageId);
			// The room checked access just now; refresh permissions if they moved.
			if (page && page.access !== join.role) device?.requestSync(currentScope(), 0);
			device?.sync(currentScope())?.requestPull(pageId);
			publishCursor();
		},
		onPeers(pageId, peers) {
			livePeers = liveJoin?.pageId === pageId || peers.length === 0 ? peers : livePeers;
		},
		onDraft(pageId, update) {
			workspace?.applyRemote(pageId, update);
		},
		onUpdate(pageId, seq, update) {
			workspace?.applyRemote(pageId, update);
			void device?.sync(currentScope())?.storeLiveUpdate(pageId, seq, update);
		},
		onNotice(pageId) {
			device?.sync(currentScope())?.requestPull(pageId);
		},
		onAccessChanged() {
			device?.requestSync(currentScope(), 0);
		},
		onLeft(pageId) {
			if (liveJoin?.pageId === pageId) liveJoin = null;
			livePeers = [];
			publishCursor();
		}
	});
	// Change notices for the open page while its live room is not connected.
	const doorbell = createDoorbell({
		getTopic: (pageId, signal) => getPageDocTopic(pageId, signal),
		connect: () => connectSupabaseRealtime(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY),
		onRing(pageId) {
			device?.sync(currentScope())?.requestPull(pageId);
		}
	});

	// ---------------------------------------------------------------------------------------
	// Accounts

	const account = createAccountDataController<LoadedScope>({
		authClient: auth,
		appName: 'blank',
		webAppUrl: NATIVE ? WEB_ORIGIN : undefined,
		browserOAuth: NATIVE ? createBrowserOAuth(auth) : undefined,
		offlineStore: browser ? createOfflineAuthStore(window.localStorage) : undefined,
		adapter: {
			beforeSignOut: confirmSignOut,
			loadAnonymous: () => loadScope(null),
			loadAccount: (user) => loadScope(user),
			async restoreLocalContext(user) {
				applyLoadedScope(await loadScope(user));
			},
			deleteAccountData: (userId) => deleteLocalUserData(userId),
			onLoaded({ data }) {
				applyLoadedScope(data);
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

	interface LoadedScope {
		user: AuthSessionSummary | null;
		scope: string;
		preferences: EditorPreferences;
		importIds: string[];
	}

	async function loadScope(user: AuthSessionSummary | null): Promise<LoadedScope> {
		const scope = user?.userId ?? ANONYMOUS_SCOPE;
		const store = requireDevice().store;
		const [stored, prompted]: [unknown, boolean | undefined] = await Promise.all([
			store.getSetting(scope, PREFERENCES_KEY).catch(() => undefined),
			user ? store.getSetting<boolean>(scope, PROMPTED_IMPORT_KEY).catch(() => true) : true
		]);
		const importIds = prompted
			? []
			: await requireDevice()
					.anonymousPagesToImport()
					.catch(() => []);
		return { user, scope, preferences: normalizePreferences(stored), importIds };
	}

	function applyLoadedScope(data: LoadedScope) {
		showScope(data.scope);
		// A failed first read gets another try once the account is known.
		if (workspace?.loadFailed) void workspace.refresh();
		preferences = data.preferences;
		applyTheme(preferences.themeMode);
		applyFont(shownFont(preferences));
		importPageIds = data.importIds;
		importPromptOpen = data.importIds.length > 0;
	}

	$: accountState = $account;
	$: authUser = accountState.user;
	$: authBusy = accountState.authBusy;
	$: authMessage = accountState.authMessage;
	$: device?.setAccounts(
		(accountState.sessions ?? []).map((entry) => ({
			userId: entry.userId,
			sessionId: entry.sessionId
		}))
	);
	$: if (shareContext && !matchesShareContext(shareContext, activePageId, accountState)) {
		closeShare();
	}

	function currentScope() {
		return device?.scope ?? ANONYMOUS_SCOPE;
	}

	function requireDevice() {
		if (!device) throw new Error('Blank is still starting.');
		return device;
	}

	/** Shows an account's pages, or the signed-out ones, from this device. */
	function showScope(scope: string) {
		if (!device) return;
		if (workspace && device.scope === scope) return;
		unsubscribeWorkspace?.();
		const next = device.show(scope);
		workspace = next;
		hydrated = next.hydrated;
		snapshot = next.hydrated ? null : readSnapshot(scope);
		placeholderId = crypto.randomUUID();
		activePageId = readActivePage(scope) ?? snapshot?.pageId ?? placeholderId;
		preHydration = null;
		liveJoin = null;
		livePeers = [];
		unsubscribeWorkspace = next.subscribe(() => readWorkspace(next));
		readWorkspace(next);
	}

	/** Takes the workspace's current state into the view. */
	function readWorkspace(source: PageWorkspace) {
		if (source !== workspace) return;
		const firstHydration = !hydrated && source.hydrated;
		hydrated = source.hydrated;
		loadFailed = source.loadFailed;
		localSaveFailed = source.saveFailed;
		pendingCount = source.pendingCount();
		if (firstHydration) {
			performance.mark('blank:device-read');
			applyPreHydration(source);
		}
		pages = source.pages();
		folders = source.folders;
		if (hydrated) ensureActivePage(source);
		tabPeerVersion += 1;
		updateSyncStatus();
		rememberSnapshot();
		checkInvite();
		settleOwnPageLink();
		openPendingLink();
	}

	function applyPreHydration(source: PageWorkspace) {
		const typed = preHydration;
		preHydration = null;
		snapshot = null;
		if (!typed) return;
		let pageId = typed.pageId;
		if (!source.has(pageId)) {
			// The pictured page is gone; what was typed becomes a new page.
			pageId = source.createDraft(pageId === placeholderId ? pageId : undefined);
			typed.base = '';
		}
		activePageId = pageId;
		const stored = source.page(pageId)!;
		// The stored page may have changed since the picture was taken; keep both.
		const rebased =
			stored.content === typed.base
				? { text: typed.text, mapOffset: (offset: number) => offset }
				: rebaseText(typed.base, typed.text, stored.content);
		source.edit(pageId, {
			text: rebased.text,
			selectionStart: rebased.mapOffset(typed.start),
			selectionEnd: rebased.mapOffset(typed.end)
		});
	}

	/** Keeps a page on screen: the chosen one, else the latest, else a new empty one. */
	function ensureActivePage(source: PageWorkspace) {
		const shown = activePageId ? source.page(activePageId) : null;
		// The empty page a start-up made gives way to pages that arrive from sync.
		if (
			shown?.draft &&
			activePageId === placeholderId &&
			shown.content === '' &&
			source.pages().some((page) => !page.draft)
		) {
			selectPage(source.pages().find((page) => !page.draft)!.id, { quiet: true });
			return;
		}
		if (shown) return;
		const next =
			source.pages()[0]?.id ??
			source.createDraft(activePageId === placeholderId ? placeholderId : undefined);
		selectPage(next, { quiet: true });
	}

	$: activePage =
		workspace && hydrated ? (pages.find((page) => page.id === activePageId) ?? null) : null;
	/** What the editor shows: the page, or before IndexedDB answers, its picture. */
	// activePageId is passed in, not read inside, so the reactive statement reruns when it changes:
	// otherwise the pre-hydration editor is keyed '' and remounts, dropping typing, once the id is set.
	$: shownPage = activePage ?? placeholderPage(snapshot, preHydration, activePageId);
	// Whether the page on screen is one the server refused depends on which page that is.
	$: if (shownPage) updateSyncStatus();
	$: visiblePages = pages;
	$: if (openFolder && openFolder !== SHARED_FOLDER && !isLiveFolder(folders, openFolder)) {
		openFolder = null;
	}
	/**
	 * The pages the sidebar lists. Typing changes `pages` with every key; a closed sidebar follows
	 * once typing pauses, so its rows are not redrawn behind the page.
	 */
	let sidebarPages: PageView[] = [];
	let sidebarTimer: ReturnType<typeof setTimeout> | null = null;
	$: listSidebarPages(pages, drawerOpen);
	function listSidebarPages(next: PageView[], open: boolean) {
		if (sidebarTimer) clearTimeout(sidebarTimer);
		sidebarTimer = null;
		if (open || sidebarPages.length === 0) sidebarPages = next;
		else sidebarTimer = setTimeout(() => (sidebarPages = pages), 300);
	}
	$: folderRows = folderList(folders).map((folder) => ({
		folder,
		count: pagesInFolder(folders, sidebarPages, folder.id).length
	}));
	$: sharedPages = pagesInFolder(folders, sidebarPages, SHARED_FOLDER, editedAt);
	$: if (openFolder === SHARED_FOLDER && sharedPages.length === 0) openFolder = null;
	$: listedPages = pagesInFolder(folders, sidebarPages, openFolder ?? ROOT_FOLDER, editedAt);
	$: drawerHeading =
		openFolder === null
			? 'Pages'
			: openFolder === SHARED_FOLDER
				? 'Shared with me'
				: (folders.folders[openFolder]?.name ?? 'Pages');
	$: deletingFolder = deleteFolderId ? (folders.folders[deleteFolderId] ?? null) : null;
	$: deletingContents = deleteFolderId
		? folderContents(folders, pages, deleteFolderId)
		: { deleted: [], unfiled: [] };
	$: showFolderList =
		openFolder === null &&
		(folderRows.length > 0 || sharedPages.length > 0 || editingFolderId === 'new');
	$: unfiledNote = sharedNote(deletingContents.unfiled.map((page) => page.title));
	$: deleteFolderMessage =
		deletingContents.deleted.length === 1
			? 'This deletes the folder and this page for good:'
			: `This deletes the folder and these ${deletingContents.deleted.length} pages for good:`;
	$: deleteFolderLabel =
		deletingContents.deleted.length === 0
			? 'Delete folder'
			: `Delete folder and ${deletingContents.deleted.length} ${
					deletingContents.deleted.length === 1 ? 'page' : 'pages'
				}`;
	$: movingPage = movePageId ? (pages.find((page) => page.id === movePageId) ?? null) : null;
	$: activeText = shownPage.content;
	$: hasDocumentContent = activeText.length > 0;
	// The editor keeps the counts as it edits, so a long page is not split up on every key.
	$: countOptions =
		editorStats && editorDocumentPageId === shownPage.id
			? countOptionsFrom(editorStats)
			: buildCountOptions(activeText);
	$: currentCountLabel =
		countOptions.find((option) => option.id === countDisplayMode)?.label ?? countOptions[0]!.label;
	$: countVisibleInChrome = preferences.countVisibility !== 'hidden';
	$: countPinnedVisible = preferences.countVisibility === 'pinned';
	// The count belongs to the top bar, so it leaves with the bar when the pages sidebar opens.
	$: countVisible =
		countVisibleInChrome && !drawerOpen && (countPinnedVisible || chromeVisible || countMenuOpen);
	$: countDockedRight = countPinnedVisible && !chromeVisible && !settingsMenuOpen;
	// Notices take the top right corner while nothing else is there: the top bar is hidden, no
	// pinned count is docked in it, and the sidebar's close button isn't either, as it is on a
	// narrow screen, where the open sidebar covers the page.
	$: toastsRaised =
		(!chromeVisible || (drawerOpen && !isMobileViewport)) && !(countDockedRight && countVisible);
	$: pageTheme = preferences.themeMode;
	$: deletePage = deletePageId ? (pages.find((page) => page.id === deletePageId) ?? null) : null;
	// The corner indicator. Background passes and unsent typing are normal and brief, so they
	// show only once they have lasted a moment; anything else shows at once.
	$: syncIndicatorTarget = ((): SyncIndicator => {
		if (!authUser && !shownPage.link) return 'local';
		const live = liveJoin?.pageId === shownPage.id;
		const healthy = ['synced', 'syncing', 'saved_locally'].includes(appSyncStatus);
		return live && healthy ? 'live' : appSyncStatus;
	})();
	let syncIndicator: SyncIndicator = 'local';
	let syncIndicatorTimer: ReturnType<typeof setTimeout> | null = null;
	$: showSyncIndicator(syncIndicatorTarget);
	function showSyncIndicator(next: SyncIndicator) {
		if (syncIndicatorTimer) clearTimeout(syncIndicatorTimer);
		syncIndicatorTimer = null;
		if (next === syncIndicator) return;
		const brief = next === 'syncing' || next === 'saved_locally';
		if (!brief || syncIndicator === 'local') {
			syncIndicator = next;
			return;
		}
		syncIndicatorTimer = setTimeout(() => {
			syncIndicatorTimer = null;
			syncIndicator = next;
		}, 1000);
	}
	$: savingBlocked = !hydrated && preHydration !== null;
	$: editingBlocked = loadFailed && !hydrated;
	$: readOnly = editingBlocked || shownPage.access === 'view' || shownPage.loading;
	// Sync fetches the page on screen before every other page it is catching up on.
	$: device?.sync(currentScope())?.setOpenPage(activePage?.id ?? null);

	function placeholderPage(
		picture: PageSnapshot | null,
		typed: typeof preHydration,
		activeId: string
	): PageView {
		const content = typed?.text ?? picture?.content ?? '';
		const pageId = typed?.pageId ?? picture?.pageId ?? activeId;
		return {
			id: pageId,
			title: picture?.title ?? 'Untitled',
			content,
			access: picture?.readOnly ? 'view' : 'owner',
			createdAt: '',
			updatedAt: '',
			remote: false,
			pending: false,
			draft: !picture,
			loading: false,
			selectionStart: typed?.start ?? content.length,
			selectionEnd: typed?.end ?? content.length
		};
	}

	let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
	function rememberSnapshot() {
		if (!hydrated || snapshotTimer) return;
		snapshotTimer = setTimeout(
			() => {
				snapshotTimer = null;
				writeShownSnapshot();
				// Copying a long page takes a moment, so it is copied less often while it changes.
			},
			(activePage?.content.length ?? 0) > 100_000 ? 5000 : 400
		);
	}

	/** Keeps a picture of the page on screen for the next start-up to show at once. */
	function writeShownSnapshot() {
		const page = activePage;
		if (!hydrated || !page || page.draft) return;
		writeSnapshot(currentScope(), {
			pageId: page.id,
			title: page.title,
			content: page.content,
			readOnly: page.access === 'view'
		});
	}

	// ---------------------------------------------------------------------------------------
	// Chrome

	$: if (!hasDocumentContent || drawerOpen || countMenuOpen || settingsMenuOpen || shareContext) {
		chromeVisible = true;
		clearHideChromeTimeout();
	}

	$: if (activeText !== previousActiveText) {
		const textIsEmpty = activeText.length === 0;
		previousActiveText = activeText;

		if (textIsEmpty) {
			chromeVisible = true;
			clearHideChromeTimeout();
		} else if (!TOUCH_SCREEN && !drawerOpen && !countMenuOpen && !shareContext) {
			chromeVisible = false;
			clearHideChromeTimeout();
		}
	}

	$: if (hydrated) applyTheme(pageTheme);

	// The live room for the open page while online, for an account or an edit link; nothing ever
	// waits on it.
	// The API lets only its web apps into the room, so the installed app has the doorbell alone.
	$: liveRoom.watch(
		!NATIVE &&
			hydrated &&
			networkOnline &&
			!accountState.contextTransition &&
			activePage &&
			activePage.remote &&
			!activePage.draft &&
			(activePage.link ? activePage.link.role === 'edit' : authUser)
			? {
					key: JSON.stringify([
						authUser?.sessionId,
						activePage.id,
						activePage.link?.path,
						activePage.link?.key
					]),
					pageId: activePage.id,
					link: activePage.link
				}
			: null
	);
	// The live room already delivers each change; the doorbell covers the page without it.
	$: doorbell.watch(
		hydrated &&
			authUser &&
			networkOnline &&
			activePage &&
			activePage.remote &&
			!activePage.link &&
			liveJoin?.pageId !== activePage.id
			? activePage.id
			: null
	);
	$: liveOnActivePage =
		liveJoin !== null && activePage !== null && liveJoin.pageId === activePage.id;
	$: tabPeers = readTabPeers(tabPeerVersion, activePage);
	$: cursorSources = mergeCursorSources(tabPeers, liveOnActivePage ? livePeers : []);
	$: remoteCursors = resolveRemoteCursors(activePage, cursorSources);

	function resolveRemoteCursors(page: PageView | null, peers: CursorPeer[]): ResolvedCursor[] {
		if (!page || !workspace || !peers.some((peer) => peer.cursor)) return [];
		return workspace.resolveCursors(page.id, peers);
	}

	function mergeCursorSources(tabs: TabCursorSource[], room: LivePeer[]): CursorPeer[] {
		// A tab that is in the live room shows once, under its tab name.
		const fromTabs = new Set(tabs.map((peer) => peer.roomPeerId).filter(Boolean));
		return [...tabs, ...room.filter((peer) => !fromTabs.has(peer.id))];
	}

	function readTabPeers(_version: number, page: PageView | null): TabCursorSource[] {
		if (!tabCursors || !page) return [];
		return tabCursors.peers(currentScope(), page.id);
	}

	function setupTabCursors() {
		let channel: TabChannel | null = null;
		try {
			channel =
				typeof BroadcastChannel === 'function'
					? (new BroadcastChannel('blank-cursors') as unknown as TabChannel)
					: null;
		} catch {
			channel = null;
		}
		tabCursors = createTabCursors({
			tabId,
			channel,
			onChange() {
				tabPeerVersion += 1;
			}
		});
	}

	let cursorTimer: ReturnType<typeof setTimeout> | null = null;
	/** Tells other tabs and the live room where this tab's caret is. */
	function publishCursor() {
		if (cursorTimer) return;
		cursorTimer = setTimeout(() => {
			cursorTimer = null;
			const page = activePage;
			const cursor = page && workspace ? workspace.cursorFor(page.id) : null;
			tabCursors?.setCursor(
				currentScope(),
				page?.id ?? '',
				document.hasFocus() || document.visibilityState === 'visible' ? cursor : null,
				liveJoin?.pageId === page?.id ? (liveJoin?.self ?? null) : null
			);
			liveRoom.sendCursor(page && liveJoin?.pageId === page.id ? cursor : null);
		}, 60);
	}

	// ---------------------------------------------------------------------------------------
	// Sync status

	function updateSyncStatus() {
		if (!device) return;
		const state = device.syncState(currentScope());
		syncBusy = !!state?.running;
		if (!authUser) {
			appSyncStatus = networkOnline ? 'saved_locally' : 'offline';
			return;
		}
		const oversized = !!state?.oversized.includes(shownPage.id);
		if (!networkOnline) appSyncStatus = 'offline';
		else if (state?.updateRequired) appSyncStatus = 'update_required';
		else if (state?.running) appSyncStatus = 'syncing';
		else if (state?.error || oversized) appSyncStatus = 'error';
		else appSyncStatus = pendingCount > 0 ? 'saved_locally' : 'synced';
		authMessage = !networkOnline
			? ''
			: state?.error
				? getErrorMessage(state.error, 'Unable to sync pages.')
				: oversized
					? OVERSIZED_PAGE_MESSAGE
					: '';
		void refreshInactiveUnsynced();
	}

	function requestImmediateSync(options: { showSuccessNotice?: boolean } = {}) {
		const notify = !!options.showSuccessNotice;
		if (!device) return;
		// Signed out, only pages opened through a public link ever reach a server.
		const syncable = !!authUser || !!shownPage.link;
		if (!isBrowserOnline()) {
			if (authUser) appSyncStatus = 'offline';
			if (notify) {
				showStatusNotice(
					syncable
						? 'Offline. Changes will sync when you reconnect.'
						: 'Offline. Sign in to sync pages across devices.'
				);
			}
			return;
		}
		if (!authUser && !notify) return;
		const scope = currentScope();
		const target = device;
		// A stalled request or lock must not leave the shortcut silent.
		if (notify) showStatusNotice('Syncing…');
		void (async () => {
			// Sync reads what is on the device, so edits still being written go first.
			await workspace?.flush().catch(() => {});
			const state = await target.syncNow(scope);
			if (!notify || scope !== currentScope()) return;
			if (state?.error) {
				showStatusNotice(getErrorMessage(state.error, 'Unable to sync pages.'));
			} else if (localSaveFailed || savingBlocked) {
				showStatusNotice('Some edits are not saved on this device yet, so sync is incomplete.');
			} else if ((await target.unsyncedPages(scope, { sharedOnly: !authUser })) > 0) {
				showStatusNotice('Sync finished, but some changes are still pending.');
			} else if (!authUser) {
				showStatusNotice(
					visiblePages.some((page) => page.link)
						? 'Shared pages synced. Sign in to sync your other pages across devices.'
						: 'Sign in to sync pages across devices.'
				);
			} else {
				showStatusNotice('Sync complete');
			}
		})();
	}

	// Accounts that are signed in but not shown keep syncing, and say so when they cannot.
	let inactiveUnsynced: Array<{ userId: string; label: string; pages: number }> = [];
	let inactiveCheck: Promise<void> | null = null;
	function refreshInactiveUnsynced() {
		if (!device || inactiveCheck) return inactiveCheck;
		const target = device;
		inactiveCheck = (async () => {
			const remaining: typeof inactiveUnsynced = [];
			for (const other of (accountState.sessions ?? []).filter(
				(entry) => entry.userId !== authUser?.userId
			)) {
				const state = target.syncState(other.userId);
				if (!state?.error && networkOnline) continue;
				const unsent = await target.unsyncedPages(other.userId).catch(() => 0);
				if (unsent > 0) {
					remaining.push({
						userId: other.userId,
						label: other.displayName || other.email || 'Another account',
						pages: unsent
					});
				}
			}
			inactiveUnsynced = remaining;
		})().finally(() => {
			inactiveCheck = null;
		});
		return inactiveCheck;
	}

	function retryInactiveSync() {
		for (const other of accountState.sessions ?? []) {
			if (other.userId !== authUser?.userId) device?.requestSync(other.userId, 0);
		}
	}

	// ---------------------------------------------------------------------------------------
	// Pages

	$: searchResults = (() => {
		const query = searchQuery.trim().toLocaleLowerCase();
		if (!query) return visiblePages;
		return visiblePages
			.filter(
				(page) =>
					page.title.toLocaleLowerCase().includes(query) ||
					page.content.toLocaleLowerCase().includes(query)
			)
			.sort((a, b) => {
				const aTitle = a.title.toLocaleLowerCase().includes(query);
				const bTitle = b.title.toLocaleLowerCase().includes(query);
				return Number(bTitle) - Number(aTitle);
			});
	})();

	/** The text the editor was last given, which its next change is made on. */
	$: editorBase = { pageId: shownPage.id, content: shownPage.content };

	function handleEditorChange(
		pageId: string,
		state: { text: string; selectionStart: number; selectionEnd: number },
		edit: TextEdit | null = null
	) {
		// A departing editor reports its selection as it goes; only the shown page is edited.
		if (pageId !== shownPage.id) return;
		if (!hydrated || !workspace) {
			// Typed before IndexedDB answered: kept here and applied to the page once it does.
			preHydration = {
				pageId,
				base: preHydration?.base ?? snapshot?.content ?? '',
				text: state.text,
				start: state.selectionStart,
				end: state.selectionEnd
			};
			return;
		}
		const page = workspace.page(pageId);
		if (!page) return;
		const base = editorBase.pageId === pageId ? editorBase.content : page.content;
		if (page.access === 'view' || state.text === base) {
			// Only the caret moved. Text that arrived meanwhile reaches the editor next.
			workspace.select(pageId, state);
		} else if (page.content === base) {
			notePhotoRemovals(base, state.text, edit);
			// The editor says which span changed, so only that span goes into the page document.
			workspace.edit(pageId, state, edit);
		} else {
			// Text from another tab or person arrived after the editor's last update: keep both.
			const rebased = rebaseText(base, state.text, page.content);
			notePhotoRemovals(page.content, rebased.text);
			workspace.edit(pageId, {
				text: rebased.text,
				selectionStart: rebased.mapOffset(state.selectionStart),
				selectionEnd: rebased.mapOffset(state.selectionEnd)
			});
		}
		publishCursor();
	}

	async function openSearch() {
		searchOpen = true;
		drawerOpen = false;
		await tick();
		searchInput?.focus();
	}

	// ---------------------------------------------------------------------------------------
	// Links between pages: `[[username/page-id|Title]]` (issue #51)

	/** This account's username as it appears in page addresses, if known on this device. */
	function ownUsernameSlug() {
		const slug = accountState.usernameSlug ?? authUser?.username?.toLowerCase() ?? '';
		return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ? slug : null;
	}

	function pageLinkSuggestions(currentPageId: string, query: string): LinkSuggestion[] {
		const candidates = visiblePages.filter((page) => page.id !== currentPageId && !page.draft);
		const pageIds = visiblePages.map((page) => page.id);
		return matchPages(candidates, query).map((page) => {
			// A page shared with this account has its owner's name on the server, not here, so
			// its link names the page by id alone.
			const owned = page.access === 'owner' && !page.link;
			return {
				target: pageLinkTarget(owned ? ownUsernameSlug() : null, page.id, pageIds),
				title: page.title,
				...(owned ? {} : { hint: 'Shared with you' })
			};
		});
	}

	function openPageLinkTarget(target: string) {
		const linkedId = pageIdFromLinkTarget(target);
		const pageId =
			linkedId &&
			findLinkedPage(
				linkedId,
				visiblePages.map((page) => page.id)
			);
		if (pageId && workspace?.has(pageId)) {
			if (editingPageId) cancelTitleEdit();
			openPage(pageId);
			return;
		}
		showStatusNotice(
			linkedId
				? "That page isn't on this device. It may not be shared with this account."
				: "That link doesn't point to a page."
		);
	}

	function selectSearchResult(pageId: string) {
		if (editingPageId) cancelTitleEdit();
		openPage(pageId);
		searchOpen = false;
		searchQuery = '';
	}

	let pageAddressRequest: AbortController | null = null;
	/** The address this app put in the tab for a public page of the account, while it is shown. */
	let managedPageAddress: { path: string; pageId: string; scope: string } | null = null;
	let addressContext = '';
	$: {
		const nextAddressContext = JSON.stringify([
			authUser?.userId,
			authUser?.sessionId,
			workspace?.scope,
			activePageId,
			hydrated,
			pendingPublicLink ? linkState : null
		]);
		if (nextAddressContext !== addressContext) {
			addressContext = nextAddressContext;
			if (!pendingPublicLink || linkState === 'ready') void updatePageAddress(activePageId);
		}
	}

	async function updatePageAddress(pageId: string) {
		pageAddressRequest?.abort();
		// The address leaves with its page. While the page stays, so does its address, until the
		// server says it changed.
		if (managedPageAddress?.pageId !== pageId || managedPageAddress.scope !== currentScope()) {
			clearPageAddress();
		}
		// The installed app has no address bar to show it in.
		if (NATIVE) return;
		if (!browser || !workspace || !authUser || !hydrated || !isBrowserOnline()) return;
		if (device?.scope !== authUser.userId || window.location.search || window.location.hash) return;
		const page = workspace.page(pageId);
		if (!page || page.access !== 'owner' || page.draft || page.link) return;
		const accountId = authUser.userId;
		const controller = new AbortController();
		pageAddressRequest = controller;
		const [settings, address] = await Promise.allSettled([
			pageLinkSharingApi.listLinks(pageId, controller.signal),
			pageLinkSharingApi.getPageSlug(pageId, controller.signal)
		]);
		if (
			controller.signal.aborted ||
			activePageId !== pageId ||
			authUser?.userId !== accountId ||
			device?.scope !== accountId ||
			window.location.search ||
			window.location.hash
		)
			return;
		if (settings.status !== 'fulfilled' || address.status !== 'fulfilled') return;
		if (
			settings.value.public === 'private' ||
			!address.value.username_slug ||
			!address.value.slug
		) {
			writePageAddress(accountId, pageId, null);
			clearPageAddress();
			return;
		}
		const path: `/${string}` = `/${address.value.username_slug}/${address.value.slug}`;
		writePageAddress(accountId, pageId, path);
		managedPageAddress = { path, pageId, scope: accountId };
		if (window.location.pathname !== path) replaceState(resolve(path), appPage.state);
	}

	/** Takes the shown page's own address out of the tab. */
	function clearPageAddress() {
		const address = managedPageAddress;
		managedPageAddress = null;
		if (!browser || !address || window.location.pathname !== address.path) return;
		replaceState(resolve(plainAddress()), appPage.state);
	}

	/** The address of a page that has none of its own, which is most of them. */
	function plainAddress(): `/${string}` {
		return `/${window.location.search}`;
	}

	function selectPage(pageId: string, options: { quiet?: boolean; keepDrafts?: boolean } = {}) {
		if (editingPageId && !options.quiet) return;
		if (!workspace?.has(pageId)) return;
		suppressEditorFocus = options.quiet === true;
		activePageId = pageId;
		writeActivePage(currentScope(), pageId);
		if (!options.keepDrafts) workspace.discardEmptyDrafts(pageId);
		menuPageId = null;
		if (!options.quiet) drawerOpen = false;
		publishCursor();
	}

	// Back and forward: each page someone opens is an entry in the tab's history, and the entry
	// names the page. Pages the app picks by itself only change the name on the entry it is at.
	const entryPageId = toStore(() => appPage.state.pageId);
	let followedPageId: string | undefined;
	/** How far down each page was when it was left. */
	const leftAt: Record<string, number> = {};

	$: if (hydrated) void followHistory($entryPageId);
	$: if (hydrated) nameHistoryEntry(activePageId);

	/** Opens a page someone chose, so that back returns to the page on screen now. */
	function openPage(pageId: string) {
		const left = workspace?.page(activePageId);
		if (left?.id !== pageId) noteScroll();
		selectPage(pageId);
		if (left?.id === pageId || activePageId !== pageId) return;
		// A new page left with nothing on it is not kept, so there is nothing to go back to.
		if (left?.draft && left.content === '') replaceState(resolve(plainAddress()), { pageId });
		else pushState(resolve(plainAddress()), { pageId });
	}

	function noteScroll() {
		leftAt[activePageId] = window.scrollY;
	}

	/** Shows the page of the entry that back or forward went to. */
	async function followHistory(pageId: string | undefined) {
		if (pageId === followedPageId) return;
		followedPageId = pageId;
		if (!pageId || pageId === activePageId || !workspace) return;
		// Windows and menus are about the page that is leaving.
		if (shareContext) closeShare(false);
		if (exportOpen) closeExport();
		if (editingPageId) cancelTitleEdit();
		searchOpen = false;
		searchQuery = '';
		countMenuOpen = false;
		settingsMenuOpen = false;
		deletePageId = null;
		deleteFolderId = null;
		movePageId = null;
		if (!workspace.has(pageId)) {
			// Deleted, or no longer shared: the page on screen stays and takes the entry over.
			showStatusNotice("That page isn't on this device anymore.");
			replaceState(resolve(plainAddress()), { pageId: activePageId });
			void updatePageAddress(activePageId);
			return;
		}
		const path = window.location.pathname;
		if (readPageAddress(currentScope(), path) === pageId) {
			managedPageAddress = { path, pageId, scope: currentScope() };
		}
		// An empty new page stays until another is opened, as forward can still lead to it.
		selectPage(pageId, { keepDrafts: true });
		const top = leftAt[pageId];
		await tick();
		if (top !== undefined) window.scrollTo(0, top);
	}

	function nameHistoryEntry(pageId: string) {
		if (!pageId || appPage.state.pageId === pageId) return;
		const { pathname, search, hash } = window.location;
		const address = `${pathname}${search}${hash}` as `/${string}`;
		replaceState(resolve(address), { pageId });
	}

	function addPage() {
		if (editingBlocked || !workspace || !hydrated) return;
		const id = workspace.createDraft();
		// A page made inside a folder is filed there.
		if (openFolder && openFolder !== SHARED_FOLDER) fileOpenPage(id, openFolder);
		openPage(id);
		menuPageId = null;
		drawerOpen = false;
	}

	async function closePage(pageId: string) {
		menuPageId = null;
		deletePageId = null;
		if (!workspace) return;
		const page = workspace.page(pageId);
		if (!page || (page.access !== 'owner' && !page.link)) return;
		await workspace.delete(pageId);
		if (activePageId === pageId) ensureActivePage(workspace);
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
		const page = workspace?.page(pageId);
		if (!page || page.access === 'view') return;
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
		workspace?.setTitle(pageId, titleDraft);
	}

	function cancelTitleEdit() {
		editingPageId = null;
		titleDraft = '';
	}

	// ---------------------------------------------------------------------------------------
	// Folders (issue #52)

	function editedAt(page: { updatedAt: string }) {
		return page.updatedAt;
	}

	function sharedNote(titles: string[]) {
		if (titles.length === 0) return '';
		const one = titles.length === 1;
		return `${titles.join(', ')} ${one ? 'is' : 'are'} shared with you, so ${
			one ? 'it only leaves' : 'they only leave'
		} this folder and ${one ? 'stays' : 'stay'} in Shared with me.`;
	}

	function fileOpenPage(pageId: string, folderId: string | null) {
		void workspace?.changeFolders((state, now) => placePage(state, pageId, folderId, now));
	}

	async function startNewFolder() {
		if (editingBlocked) return;
		folderMenuId = null;
		editingFolderId = 'new';
		folderDraft = '';
		await tick();
		folderInput?.focus();
	}

	async function startRenamingFolder(folderId: string) {
		folderMenuId = null;
		editingFolderId = folderId;
		folderDraft = folders.folders[folderId]?.name ?? '';
		await tick();
		folderInput?.focus();
		folderInput?.select();
	}

	function confirmFolderName() {
		const target = editingFolderId;
		const name = folderDraft;
		editingFolderId = null;
		folderDraft = '';
		if (!target || !name.trim() || !workspace) return;
		if (target === 'new') {
			const id = crypto.randomUUID();
			void workspace.changeFolders((state, now) => createFolder(state, { id, name }, now));
		} else {
			void workspace.changeFolders((state, now) => renameFolder(state, target, name, now));
		}
	}

	function cancelFolderName() {
		editingFolderId = null;
		folderDraft = '';
	}

	async function toggleFolderMenu(folderId: string, button: HTMLButtonElement) {
		folderMenuId = folderMenuId === folderId ? null : folderId;
		menuPageId = null;
		if (folderMenuId) {
			await tick();
			button.parentElement?.querySelector('[role="menu"]')?.scrollIntoView({ block: 'nearest' });
		}
	}

	function askDeleteFolder(folderId: string) {
		folderMenuId = null;
		deleteFolderId = folderId;
	}

	/** Deletes the folder and your own pages in it; pages shared with you only leave it. */
	async function confirmDeleteFolder() {
		const folderId = deleteFolderId;
		const source = workspace;
		deleteFolderId = null;
		if (!folderId || !source) return;
		const { deleted } = folderContents(source.folders, source.pages(), folderId);
		if (openFolder === folderId) openFolder = null;
		await source.changeFolders((state, now) => deleteFolder(state, folderId, now));
		for (const page of deleted) await source.delete(page.id);
		if (deleted.some((page) => page.id === activePageId)) ensureActivePage(source);
	}

	function openMoveModal(pageId: string) {
		menuPageId = null;
		movePageId = pageId;
	}

	function movePage(folderId: string | null) {
		const pageId = movePageId;
		movePageId = null;
		if (pageId) fileOpenPage(pageId, folderId);
	}

	function startDrag(event: DragEvent, pageId: string) {
		if (editingBlocked || !event.dataTransfer) return;
		draggingPageId = pageId;
		menuPageId = null;
		event.dataTransfer.effectAllowed = 'move';
		event.dataTransfer.setData('text/plain', pageId);
	}

	function endDrag() {
		draggingPageId = null;
		dropTarget = null;
	}

	function dragOver(event: DragEvent, target: string) {
		if (!draggingPageId) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
		dropTarget = target;
	}

	function dragLeave(target: string) {
		if (dropTarget === target) dropTarget = null;
	}

	function dropOn(event: DragEvent, target: string) {
		if (!draggingPageId) return;
		event.preventDefault();
		const pageId = draggingPageId;
		endDrag();
		fileOpenPage(pageId, target === ROOT_FOLDER ? null : target);
	}

	function openDeleteModal(pageId: string) {
		menuPageId = null;
		deletePageId = pageId;
	}

	function closeDeleteModal() {
		deletePageId = null;
	}

	// ---------------------------------------------------------------------------------------
	// Signing in and out

	async function openLoginOrAccountList() {
		await account.openLoginOrAccountList();
	}

	async function switchAccount() {
		await account.openLoginOrAccountList();
	}

	async function logoutCurrentAccount() {
		if (!authUser || authBusy) return;
		await account.logoutCurrentAccount();
		settingsMenuOpen = false;
	}

	async function logoutAccountSession(sessionId: string, userId: string) {
		clearAllToasts();
		await account.logoutAccountSession(sessionId, userId);
	}

	// Signing out removes the account's pages from this device, so changes not sent yet are sent
	// first. Only when that cannot be done is the person asked.
	let signOutPrompt: {
		offline: boolean;
		pages: number;
		resolve: (proceed: boolean) => void;
	} | null = null;

	async function confirmSignOut(request: SignOutRequest): Promise<boolean> {
		if (!device) return true;
		let unsynced = await device.unsyncedPages(request.userId);
		if (unsynced === 0) return true;
		if (request.online) {
			await device.syncNow(request.userId);
			unsynced = await device.unsyncedPages(request.userId);
			if (unsynced === 0) return true;
		}
		return new Promise<boolean>((resolvePrompt) => {
			signOutPrompt = { offline: !request.online, pages: unsynced, resolve: resolvePrompt };
		});
	}

	function answerSignOutPrompt(proceed: boolean) {
		const prompt = signOutPrompt;
		signOutPrompt = null;
		prompt?.resolve(proceed);
	}

	function describeUnsynced(count: number) {
		return `${count} ${count === 1 ? 'page' : 'pages'}`;
	}

	async function deleteLocalUserData(userId: string) {
		await device?.removeScope(userId);
		forgetScope(userId);
		clearCachedAuthSessionForUser(userId);
	}

	async function resolveAnonymousImport(addToAccount: boolean) {
		const scope = currentScope();
		const ids = importPageIds;
		importPromptOpen = false;
		importPageIds = [];
		if (!device || scope === ANONYMOUS_SCOPE) return;
		await device.store.putSetting(scope, PROMPTED_IMPORT_KEY, true).catch(() => {});
		if (addToAccount && ids.length > 0) await device.importAnonymous(scope, ids);
	}

	function retryLocalSave() {
		void workspace?.retrySaves();
	}

	let cachedAuthSession: AuthSessionSummary | null = null;

	// ---------------------------------------------------------------------------------------
	// Chrome visibility, menus and preferences

	function clearHideChromeTimeout() {
		if (hideChromeTimeout) {
			clearTimeout(hideChromeTimeout);
			hideChromeTimeout = null;
		}
	}

	function scheduleChromeHide() {
		clearHideChromeTimeout();
		if (
			TOUCH_SCREEN ||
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
		if (persist) {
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
		if (!authUser || !hydrated || !device || accountState.contextTransition) return;
		const scope = currentScope();
		const offline = !isBrowserOnline();
		try {
			// Everything the account has reaches this device by syncing; export what it holds.
			if (!offline) await device.syncNow(scope);
			if (scope !== currentScope() || !workspace) {
				showStatusNotice('Account changed. Please retry the export.');
				return;
			}
			const data = exportPages(workspace.pages());
			const url = URL.createObjectURL(
				new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
			);
			const link = document.createElement('a');
			link.href = url;
			link.download = 'ez-blank-pages.json';
			link.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
			if (offline)
				showStatusNotice('Exported the pages on this device. Reconnect to include remote changes.');
		} catch (error) {
			showStatusNotice(getErrorMessage(error, 'Unable to export pages. Please retry.'));
		}
	}

	// ---------------------------------------------------------------------------------------
	// Public URLs

	function publicLinkPath(route: PublicLinkRoute): `/${string}` {
		return route.usernameSlug && route.pageSlug
			? `/${route.usernameSlug}/${route.pageSlug}`
			: UNLISTED_LINK_PATH;
	}

	/** The fruit others see for this browser on a page it opened by link. */
	function visitorName() {
		return linkAuthorName || getAnonymousFruitName(window.localStorage);
	}

	function linkAuthorLabel() {
		return authUser ? 'Account user' : visitorName();
	}

	async function openPageLink(route: PublicLinkRoute) {
		if (!browser || !device || !workspace || linkState === 'loading') return;
		if (!isBrowserOnline()) {
			linkState = 'offline';
			linkLoadError = 'You are offline. Reconnect and retry to open this shared page.';
			return;
		}
		linkState = 'loading';
		linkLoadError = '';
		try {
			const resolved = await pageLinkApi.resolve(route.usernameSlug, route.pageSlug, route.key);
			const link = { path: publicLinkPath(route), role: resolved.role, key: route.key };
			if (!hydrated) {
				// This device's pages cannot be read: show the shared page read-only, keeping nothing.
				const remote = await pageLinkApi.docs(link, linkAuthorLabel).getDoc(resolved.page_id, '0');
				const doc = newPageDoc();
				for (const update of [
					...(remote.snapshot ? [remote.snapshot] : []),
					...remote.updates.map((entry) => entry.update)
				]) {
					applyUpdate(doc, fromBase64(update));
				}
				const text = readPageText(doc);
				doc.destroy();
				snapshot = { pageId: resolved.page_id, ...text, readOnly: true };
				activePageId = resolved.page_id;
				linkState = 'ready';
				return;
			}
			const now = new Date().toISOString();
			while (true) {
				const meta = await device.addLinkPage({
					id: resolved.page_id,
					access: resolved.role,
					link,
					createdAt: now,
					updatedAt: resolved.updated_at || now
				});
				if (!meta) throw new Error('This page is unavailable. Ask the owner to try again.');
				const current: PageWorkspace | null = workspace;
				if (!current || current.scope !== meta.scope) continue;
				await current.refresh();
				if (workspace !== current) continue;
				selectPage(resolved.page_id);
				linkPageId = resolved.page_id;
				linkState = 'ready';
				settleOwnPageLink();
				break;
			}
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

	/** Opens the public URL this tab was loaded with, once the device has been read. */
	function openPendingLink() {
		if (!(hydrated || loadFailed) || !pendingPublicLink || linkState !== 'idle') return;
		// Reloading a public page of one's own lands here, because the tab shows its address. The
		// device has that page, so it opens from there without asking the server, also offline.
		const ownPageId = hydrated
			? readPageAddress(currentScope(), publicLinkPath(pendingPublicLink))
			: null;
		const own = ownPageId ? workspace?.page(ownPageId) : null;
		if (own && own.access === 'owner' && !own.link) {
			if (activePageId !== own.id) selectPage(own.id, { quiet: true });
			linkPageId = own.id;
			linkState = 'ready';
			settleOwnPageLink();
			return;
		}
		void openPageLink(pendingPublicLink);
	}

	/**
	 * A link that led to a page the account has already, its own or shared with it, is done: the
	 * page is an ordinary page here. The tab stops following the link, and from now on its
	 * address follows the page shown. The account's first sync on a device can be what tells.
	 */
	function settleOwnPageLink() {
		if (!pendingPublicLink || linkState !== 'ready' || !linkPageId) return;
		const page = workspace?.page(linkPageId);
		if (!page || page.link) return;
		const { key } = pendingPublicLink;
		managedPageAddress = {
			path: publicLinkPath(pendingPublicLink),
			pageId: linkPageId,
			scope: currentScope()
		};
		pendingPublicLink = null;
		linkPageId = null;
		linkState = 'idle';
		if (key) {
			// An unlisted link's key has no place in the address of an ordinary page.
			managedPageAddress = null;
			replaceState(resolve(plainAddress()), appPage.state);
		} else if (activePageId !== page.id) clearPageAddress();
	}

	// ---------------------------------------------------------------------------------------
	// Sharing. Changing who has access needs a connection and goes straight to the API.

	function sharingAccountKey(user: AuthSessionSummary | null) {
		return user ? JSON.stringify([user.userId, user.sessionId, user.email]) : '';
	}

	function matchesShareContext(context: ShareContext, pageId: string, state: typeof accountState) {
		return (
			!state.contextTransition &&
			(context.mode === 'signed-out' || context.pageId === pageId) &&
			context.accountKey === sharingAccountKey(state.user)
		);
	}

	function isShareCurrent(context: ShareContext) {
		return (
			shareContext === context && matchesShareContext(context, activePageId, account.getState())
		);
	}

	function openShare() {
		settingsMenuOpen = false;
		countMenuOpen = false;
		revealChrome(true);
		shareContext = {
			pageId: shownPage.id,
			accountKey: sharingAccountKey(authUser),
			mode: shownPage.link
				? 'recipient'
				: !authUser
					? 'signed-out'
					: shownPage.access !== 'owner'
						? 'recipient'
						: 'owner'
		};
	}

	function closeShare(restoreFocus = true) {
		if (shareContext?.mode === 'owner') void updatePageAddress(shareContext.pageId);
		shareContext = null;
		if (restoreFocus) shareButton?.focus();
		scheduleChromeHide();
	}

	function goToShareLogin() {
		closeShare(false);
		account.openLoginFlow();
	}

	function isSharePagePublished(pageId: string) {
		const page = workspace?.page(pageId);
		return !!page && page.access === 'owner' && !page.link && page.remote;
	}

	/** Puts the page on the server, so it can be shared. */
	async function publishSharePage(context: ShareContext, signal: AbortSignal) {
		const current = () => {
			const page = workspace?.page(context.pageId);
			if (!page || !isShareCurrent(context) || page.access !== 'owner' || page.link) {
				throw new Error('This page is no longer available to share.');
			}
			signal.throwIfAborted();
			if (!isBrowserOnline()) throw new Error("You're offline. Sharing needs a connection.");
			return page;
		};
		const page = current();
		if (page.remote && !page.pending) return;
		await workspace!.materialize(page.id);
		current();
		await device!.sync(currentScope())?.pushPage(page.id);
		const stored = await device!.store.getMeta(currentScope(), page.id);
		if (!stored?.remote) throw new Error('Could not save this page for sharing. Try again.');
		// The dialog asks right after this whether the page is published; answer from storage.
		await workspace!.refresh();
	}

	// ---------------------------------------------------------------------------------------
	// Export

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
			editorDocumentPageId !== shownPage.id ||
			editorDocument.text !== activeText
		) {
			exportError = 'The page is still updating. Please try again.';
			return;
		}
		exportBusy = true;
		exportError = '';
		try {
			// Its table of which font has which character is large, and only an export needs it.
			const { downloadPdf } = await import('$lib/editor/pdf-download');
			await downloadPdf(editorDocument.document(), shownPage.title, exportFormat === 'Formatted');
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
		applyFont(shownFont(nextPreferences));
		void device?.store.putSetting(currentScope(), PREFERENCES_KEY, nextPreferences).catch(() => {});
	}

	/** Vim's mode while it is on, shown beside the sync status. */
	let vimStatus: string | null = null;

	$: void measureSettingsMenu(settingsMenuOpen);

	async function measureSettingsMenu(open: boolean) {
		if (!open) {
			settingsMenuBounds = null;
			return;
		}
		await tick();
		const menu = settingsControl?.querySelector('.floating-menu');
		if (!settingsMenuOpen || !menu) return;
		const { left, bottom } = menu.getBoundingClientRect();
		settingsMenuBounds = { left, bottom };
	}

	function setVimMode(on: boolean) {
		updatePreferences({ ...preferences, vimMode: on });
		showStatusNotice(on ? 'vim mode on' : 'vim mode off');
	}

	let view: EditorView = 'source';
	let viewPageId: string | null = null;
	// A page opens in the view last switched to; one with nothing to read yet opens for writing.
	$: if (shownPage.id !== viewPageId && !shownPage.loading) {
		viewPageId = shownPage.id;
		view = shownPage.content.trim() ? rememberedView('ez-blank') : 'source';
	}

	function switchView() {
		view = view === 'rendered' ? 'source' : 'rendered';
		rememberView('ez-blank', view);
	}

	/** Vim's :w syncs like Ctrl+S; :q leaves the editor. */
	function handleVimCommand(command: 'write' | 'quit') {
		if (command === 'write') requestImmediateSync({ showSuccessNotice: true });
		else focusAwayFromEditor();
	}

	function toggleThemeMode() {
		updatePreferences({
			...preferences,
			themeMode: preferences.themeMode === 'dark' ? 'light' : 'dark'
		});
	}

	let pageEditor: { insertLines(lines: string[]): void } | undefined;
	let photoInput: HTMLInputElement | undefined;

	/**
	 * A photo someone else just added can reach this page before it reaches the server, so one
	 * that isn't there is asked for again, in the end once a minute, while the page shows it.
	 */
	async function resolvePageImage(src: string) {
		if (!src.startsWith(PHOTO_SCHEME)) return null;
		const pageId = activePageId;
		for (let wait = 1000; ; wait = Math.min(wait * 2, 60_000)) {
			const url = await photoLibrary.url(src.slice(PHOTO_SCHEME.length));
			if (url) return url;
			await new Promise((resume) => setTimeout(resume, wait));
			if (activePageId !== pageId || !shownPage.content.includes(src)) return null;
		}
	}

	/** The page a photo is on, the one on screen first. */
	function pageShowing(photoId: string) {
		const shows = (page: PageView | null | undefined) =>
			!!page?.content.includes(`${PHOTO_SCHEME}${photoId}`);
		const shown = workspace?.page(activePageId);
		return (shows(shown) ? shown : workspace?.pages().find(shows)) ?? null;
	}

	let photoUploadTimer: ReturnType<typeof setTimeout> | undefined;
	/** Uploads the photos only this device has, and tries again later when one fails. */
	function uploadPhotos(wait = 0, retry = 5000) {
		clearTimeout(photoUploadTimer);
		photoUploadTimer = setTimeout(() => {
			void photoLibrary.uploadPending().catch(() => uploadPhotos(retry, retry * 2));
		}, wait);
	}
	// A photo waits for its page and for a way to send it, so each new one of either is a reason
	// to look. Not at once: opening the page comes first.
	$: photoRoute = `${activePageId} ${authUser?.sessionId ?? ''}`;
	$: if (hydrated && networkOnline && photoRoute) uploadPhotos(2000);

	async function addPagePhotos(files: File[]) {
		if (readOnly || files.length === 0) return;
		try {
			const lines: string[] = [];
			for (const file of files) {
				lines.push(photoMarkdown((await photoLibrary.add(file, { upload: false })).id));
			}
			pageEditor?.insertLines(lines);
			// Where a photo goes depends on the page it is on.
			await tick();
			uploadPhotos();
		} catch (error) {
			showStatusNotice(getErrorMessage(error, 'Could not add that photo.'));
		}
	}

	let removalTimer: ReturnType<typeof setTimeout> | undefined;

	/**
	 * A photo line deleted from a page is binned on the server (erased after 30 days) once the
	 * edit has had time to settle and sync, unless any page on this device still shows it, such
	 * as after undo or a paste into another page.
	 */
	/**
	 * Photos whose lines an edit removed. With the edit's span, only the lines it touched are
	 * compared; a photo still used elsewhere is kept when removals are flushed.
	 */
	function notePhotoRemovals(before: string, after: string, edit: TextEdit | null = null) {
		const removed = edit ? removedPhotoIdsIn(before, after, edit) : removedPhotoIds(before, after);
		if (removed.length === 0) return;
		void photoLibrary.remove(removed).catch(() => {});
		scheduleRemovalFlush();
	}

	/** Photos on the lines an edit touched before it that are gone from those lines after it. */
	function removedPhotoIdsIn(before: string, after: string, edit: TextEdit) {
		const start = before.lastIndexOf('\n', edit.from - 1) + 1;
		const beforeEnd = before.indexOf('\n', edit.to);
		const end = beforeEnd === -1 ? before.length : beforeEnd;
		const shift = edit.insert.length - (edit.to - edit.from);
		return removedPhotoIds(before.slice(start, end), after.slice(start, end + shift));
	}

	function scheduleRemovalFlush(delayMs = 15_000) {
		clearTimeout(removalTimer);
		removalTimer = setTimeout(() => {
			if (!navigator.onLine) return;
			void photoLibrary
				.flushRemovals((id) => {
					const used = new Set(
						(workspace?.pages() ?? pages).flatMap((page) =>
							findPhotoRefs(page.content).map((ref) => ref.id)
						)
					);
					return used.has(id);
				})
				.catch(() => {});
		}, delayMs);
	}

	function toggleSpellcheck() {
		updatePreferences({
			...preferences,
			spellcheckEnabled: !preferences.spellcheckEnabled
		});
	}

	function cycleWordCountVisibility() {
		updatePreferences({
			...preferences,
			countVisibility: cycleCountVisibility(preferences.countVisibility)
		});
	}

	/** A pointer on a notice in the corner is there for the notice, so the top bar stays away. */
	function isOverToast(event: Event) {
		return event.target instanceof Element && event.target.closest('.toast') !== null;
	}

	/**
	 * Where the part of the page that shows begins. A phone's keyboard covers the page, and the
	 * browser then slides the page up to show the caret, which takes anything fixed to the top out
	 * of sight. It never slides further than the keyboard is high: past that, the page is only being
	 * pulled beyond its end, and the top bar stays put by itself. Zooming in slides the page too, but
	 * then the top bar stays with it.
	 */
	function visibleTop() {
		const viewport = window.visualViewport;
		if (!viewport || Math.abs(viewport.scale - 1) > 0.01) return 0;
		const covered = document.documentElement.clientHeight - viewport.height;
		return Math.max(0, Math.min(viewport.offsetTop, covered));
	}

	function keepTopBarInSight() {
		if (topChrome) topChrome.style.top = `${visibleTop()}px`;
	}

	function handleMouseMove(event: MouseEvent) {
		if (event.clientY - visibleTop() <= TOP_REVEAL_HEIGHT && !isOverToast(event)) {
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
		// Sync and PDF export work under every dialog and always replace the browser's own save
		// and print. The others wait until no dialog is open.
		const shortcut = appShortcutFor(event);
		if (shortcut && !GLOBAL_SHORTCUTS.has(shortcut) && shareContext) return;
		if (shortcut === 'sync') {
			event.preventDefault();
			requestImmediateSync({ showSuccessNotice: true });
			return;
		}
		if (shortcut === 'export-pdf') {
			event.preventDefault();
			if (shareContext || exportOpen) return;
			searchOpen = false;
			searchQuery = '';
			void openExport();
			return;
		}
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
		if (shortcut === 'search') {
			event.preventDefault();
			void openSearch();
			return;
		}
		if (shortcut === 'toggle-pages') {
			event.preventDefault();
			drawerOpen = !drawerOpen;
			if (!drawerOpen) menuPageId = null;
			return;
		}
		if (shortcut === 'new-page') {
			event.preventDefault();
			addPage();
			return;
		}
		if (shortcut === 'switch-view') {
			event.preventDefault();
			if (!searchOpen) switchView();
			return;
		}
		if (event.key === 'Escape' && searchOpen) {
			searchOpen = false;
			searchQuery = '';
			event.preventDefault();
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

	// ---------------------------------------------------------------------------------------
	// Invitations

	function dismissInvite() {
		invitedPageId = null;
		const url = new URL(window.location.href);
		url.searchParams.delete('invite');
		replaceState(resolve(appRouteFor(url)), appPage.state);
	}

	function appRouteFor(url: URL): `/${string}` {
		const path: `/${string}` = pendingPublicLink ? publicLinkPath(pendingPublicLink) : '/';
		return `${path}${url.search}${url.hash}`;
	}

	/** Opens the invited page once a sync of this account has brought it. */
	function checkInvite() {
		if (!invitedPageId || !hydrated || !authUser || !workspace) return;
		const page = workspace.page(invitedPageId);
		if (page && page.access !== 'owner') {
			selectPage(page.id);
			dismissInvite();
			return;
		}
		const state = device?.syncState(currentScope());
		if (state?.error) inviteStatus = 'error';
		else if (state?.lastSyncedAt && !state.running) inviteStatus = 'unavailable';
		else inviteStatus = 'waiting';
	}

	// ---------------------------------------------------------------------------------------
	// Window events and lifecycle

	function handleDocumentVisibilityChange() {
		if (!browser) return;
		if (document.visibilityState === 'visible') {
			void workspace?.refresh();
			device?.requestSync(currentScope(), 300);
		} else {
			void workspace?.flush();
			writeShownSnapshot();
		}
		publishCursor();
	}

	/** Saves everything this tab holds, then says whether reloading now would lose any of it. */
	async function readyToReload() {
		await workspace?.flush();
		return hydrated && !localSaveFailed && !savingBlocked;
	}

	function handleWindowOffline() {
		networkOnline = false;
		updateSyncStatus();
	}

	function handleWindowOnline() {
		networkOnline = true;
		void account.connectionReturned();
		void workspace?.refresh();
		device?.requestSync(undefined, 0);
		liveRoom.retry();
		if (linkState === 'offline') retryPageLink();
		scheduleRemovalFlush(2_000);
		updateSyncStatus();
	}

	function handleWindowFocus() {
		void workspace?.refresh();
		device?.requestSync(currentScope(), 300);
		publishCursor();
	}

	function handleWindowPageHide() {
		writeShownSnapshot();
	}

	function handleWindowPageShow() {
		void workspace?.refresh();
	}

	function handleWindowBlur() {
		void workspace?.flush();
		publishCursor();
	}

	onMount(() => {
		const mobileViewportMedia = window.matchMedia(MOBILE_VIEWPORT_QUERY);
		const syncMobileViewport = () => {
			isMobileViewport = mobileViewportMedia.matches;
		};
		syncMobileViewport();
		mobileViewportMedia.addEventListener('change', syncMobileViewport);
		window.visualViewport?.addEventListener('resize', keepTopBarInSight);
		window.visualViewport?.addEventListener('scroll', keepTopBarInSight);
		document.addEventListener('visibilitychange', handleDocumentVisibilityChange);
		networkOnline = isBrowserOnline();

		// Synchronous, in the same task as the first render: the editor shows at once, from the
		// last picture of the page, while IndexedDB opens and the account is checked.
		const store = deferredStore(async () => {
			if (NATIVE) return createNativeStore();
			const opened = await openLocalStore();
			// Pages saved by Blank before version 4 come across before any page list is read.
			await importLegacyOnce(opened, browserLocks()).catch((error) =>
				console.error('Importing pages from the earlier Blank database failed', error)
			);
			return opened;
		});
		void store.ready().then(
			(opened) => (storeDurable = opened.durable),
			() => {}
		);
		cachedAuthSession = readCachedAuthSession();
		device = new BlankDevice(
			{
				tabId,
				store,
				bus: createBroadcastBus(),
				locks: browserLocks(),
				accountApi,
				linkApi: (link) => pageLinkApi.docs(link, linkAuthorLabel),
				isOnline: isBrowserOnline,
				lastPass: (scope) => ({
					read() {
						try {
							const value = Number(localStorage.getItem(`blank:last-sync:${scope}`));
							return Number.isFinite(value) && value > 0 ? value : null;
						} catch {
							return null;
						}
					},
					write(at) {
						try {
							localStorage.setItem(`blank:last-sync:${scope}`, String(at));
						} catch {
							// Another tab may sync again a little sooner.
						}
					}
				}),
				onUnauthorized(scope, error) {
					if (scope === authUser?.userId) void account.handleAuthFailure(error);
				},
				onGone(scope, pageId) {
					if (scope === currentScope() && pageId === activePageId && workspace) {
						activePageId = '';
						ensureActivePage(workspace);
					}
				},
				onSyncChange() {
					updateSyncStatus();
					checkInvite();
				},
				onLocalUpdate(scope, pageId, update) {
					// Others in the page's room see the edit as it is typed; it is stored as usual.
					if (scope === currentScope() && liveJoin?.pageId === pageId) {
						liveRoom.sendDraft(update);
					}
				}
			},
			cachedAuthSession?.userId ?? ANONYMOUS_SCOPE
		);
		setActiveSession(cachedAuthSession?.sessionId ?? null);
		setPhotoPages(pageShowing);
		workspace = null;
		showScope(cachedAuthSession?.userId ?? ANONYMOUS_SCOPE);

		const currentUrl = new URL(window.location.href);
		const pathSegments = currentUrl.pathname.split('/').filter(Boolean);
		if (
			pathSegments.length === 2 &&
			pathSegments.every((part) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(part))
		) {
			// A public URL carries no key; its fragment is an ordinary anchor.
			pendingPublicLink = { usernameSlug: pathSegments[0]!, pageSlug: pathSegments[1]! };
			linkAuthorName = getAnonymousFruitName(window.localStorage);
		} else if (currentUrl.pathname === UNLISTED_LINK_PATH && readLinkKey(currentUrl.hash)) {
			// The key is only in the fragment, which the browser never sends.
			pendingPublicLink = { key: readLinkKey(currentUrl.hash)! };
			linkAuthorName = getAnonymousFruitName(window.localStorage);
		}
		const invite = currentUrl.searchParams.get('invite');
		if (invite && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(invite)) {
			invitedPageId = invite.toLowerCase();
		}
		setupTabCursors();
		setTimeout(() => void account.initialize({ initialUser: cachedAuthSession }), 0);
		if (NATIVE) {
			keepPageSize();
			keepClockClear();
		}
		const stopListeningForClose = NATIVE
			? onWindowClose(async () => {
					writeShownSnapshot();
					await workspace?.flush();
				})
			: () => {};

		return () => {
			stopListeningForClose();
			mobileViewportMedia.removeEventListener('change', syncMobileViewport);
			window.visualViewport?.removeEventListener('resize', keepTopBarInSight);
			window.visualViewport?.removeEventListener('scroll', keepTopBarInSight);
		};
	});

	onDestroy(() => {
		clearHideChromeTimeout();
		if (syncIndicatorTimer) clearTimeout(syncIndicatorTimer);
		clearAllToasts();
		if (snapshotTimer) clearTimeout(snapshotTimer);
		if (sidebarTimer) clearTimeout(sidebarTimer);
		if (cursorTimer) clearTimeout(cursorTimer);
		clearTimeout(photoUploadTimer);
		if (browser) {
			document.removeEventListener('visibilitychange', handleDocumentVisibilityChange);
		}
		tabCursors?.close();
		tabCursors = null;
		doorbell.close();
		liveRoom.close();
		unsubscribeWorkspace?.();
		device?.destroy();
		account.destroy();
	});

	function applyTheme(themeMode: ThemeMode) {
		if (!browser) return;
		if (NATIVE && document.body.dataset.theme !== themeMode) setWindowTheme(themeMode);
		document.body.dataset.theme = themeMode;
		try {
			// app.html reads this at the next start, before IndexedDB can answer.
			localStorage.setItem('blank:theme', themeMode);
		} catch {
			// The next start opens in the light theme until the setting is read.
		}
	}

	function applyFont(font: TextFont) {
		if (!browser) return;
		document.body.dataset.font = font;
		try {
			// app.html reads this at the next start, before IndexedDB can answer.
			localStorage.setItem('blank:font', font);
		} catch {
			// The next start opens in the sans font until the setting is read.
		}
	}

	function isBrowserOnline() {
		return !browser || navigator.onLine;
	}

	function readCachedAuthSession(): AuthSessionSummary | null {
		return browser ? readCachedAuthSessionFromStorage(window.localStorage) : null;
	}

	function writeCachedAuthSession(nextUser: AuthSessionSummary | null) {
		if (browser) writeCachedAuthSessionToStorage(window.localStorage, nextUser);
	}

	function clearCachedAuthSessionForUser(userId: string) {
		if (browser) clearCachedAuthSessionForUserInStorage(window.localStorage, userId);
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
		if (error instanceof Error && error.message) return error.message;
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
</script>

<svelte:window
	on:resize={() => void measureSettingsMenu(settingsMenuOpen)}
	on:pageshow={handleWindowPageShow}
	on:popstate={noteScroll}
	on:pagehide={handleWindowPageHide}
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
	<div bind:this={topChrome} class="top-chrome" class:bar-shown={chromeVisible && !drawerOpen}>
		<!-- A press between the buttons leaves the caret, and a phone's keyboard, where they are. -->
		<div class="bar-background" role="presentation" on:mousedown|preventDefault></div>
		{#if chromeVisible || drawerOpen}
			<button
				bind:this={drawerToggleButton}
				class="drawer-toggle"
				class:drawer-open={drawerOpen}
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
			<div class="settings-control" bind:this={settingsControl}>
				<!-- Pressing it leaves the caret where it is, for the way back. -->
				<button
					class="action-toggle"
					type="button"
					aria-label={view === 'rendered' ? 'Source view' : 'Rendered view'}
					title={`${view === 'rendered' ? 'Source view' : 'Rendered view'} (Ctrl+E)`}
					on:mousedown|preventDefault
					on:click={switchView}
				>
					<Icon name={view === 'rendered' ? 'edit' : 'book-open'} />
				</button>
				<!-- Pressing it leaves the caret, and a phone's keyboard, where they are. -->
				<button
					class="action-toggle"
					type="button"
					aria-label="Add a photo"
					disabled={!hydrated || readOnly || view === 'rendered'}
					on:mousedown|preventDefault
					on:click={() => photoInput?.click()}
				>
					<Icon name="photo-plus" />
				</button>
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
						<button type="button" disabled={!hydrated} on:click={toggleThemeMode}>
							{preferences.themeMode === 'dark' ? 'Light mode' : 'Dark mode'}
						</button>
						<button
							type="button"
							disabled={!hydrated}
							on:click={() => setVimMode(!preferences.vimMode)}
						>
							{preferences.vimMode ? 'Vim mode on' : 'Vim mode off'}
						</button>
						<button
							type="button"
							disabled={!hydrated || preferences.vimMode}
							on:click={() =>
								updatePreferences({ ...preferences, font: cycleFont(preferences.font) })}
						>
							{getFontLabel(preferences.font)}
						</button>
						<button type="button" disabled={!hydrated} on:click={toggleSpellcheck}>
							{preferences.spellcheckEnabled ? 'Spellcheck on' : 'Spellcheck off'}
						</button>
						<button
							type="button"
							disabled={!hydrated}
							aria-label={`Cycle word count visibility, currently ${getCountVisibilityLabel(preferences.countVisibility).toLowerCase()}`}
							on:click={cycleWordCountVisibility}
						>
							{getCountVisibilityLabel(preferences.countVisibility)}
						</button>
						{#if authUser}
							<button type="button" disabled={authBusy} on:click={switchAccount}>
								Switch Account
							</button>
							<button
								type="button"
								disabled={authBusy}
								on:click={() => void account.openConnectedAccounts()}
							>
								Profile
							</button>
							<button type="button" disabled={authBusy} on:click={logoutCurrentAccount}>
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

	<div class="save-warnings">
		{#if localSaveFailed}
			<div class="save-warning" role="alert">
				<span
					>This device could not save your latest changes, so they exist only in this tab. Keep it
					open and copy anything important.</span
				>
				<Button size="sm" onclick={retryLocalSave}>Retry saving</Button>
			</div>
		{:else if savingBlocked}
			<div class="save-warning" role="alert">
				Your saved pages are still loading. What you type now is not saved yet.
			</div>
		{/if}
		{#if !storeDurable}
			<div class="save-warning" role="alert">
				This browser is not letting Blank keep pages on this device, so what you write is lost when
				this tab closes.
			</div>
		{/if}
		{#if !NATIVE}
			<AppUpdate app="blank" {readyToReload} required={appSyncStatus === 'update_required'} />
		{/if}
		{#if inactiveUnsynced.length > 0}
			<div class="save-warning" role="alert">
				<span>
					{inactiveUnsynced
						.map((entry) => `${entry.label} (${describeUnsynced(entry.pages)})`)
						.join(', ')}
					{inactiveUnsynced.length === 1 ? 'has' : 'have'} changes that are not saved to
					{inactiveUnsynced.length === 1 ? 'that account' : 'those accounts'} yet. They are kept on this
					device and nothing is being sent while
					{networkOnline ? 'the server cannot be reached' : "you're offline"}; they sync as soon as
					that changes.
				</span>
				{#if networkOnline}
					<Button size="sm" onclick={retryInactiveSync}>Try now</Button>
				{/if}
			</div>
		{/if}
	</div>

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

	{#if pendingPublicLink && (linkState === 'loading' || linkState === 'offline' || linkState === 'error' || (linkState === 'ready' && shownPage.link))}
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
			{:else}
				{shownPage.access === 'edit' ? `Editing as ${linkAuthorLabel()}` : 'Viewing shared page'}
				{#if authMessage && networkOnline}<span role="alert">{authMessage}</span><Button
						size="sm"
						onclick={() => device?.requestSync(currentScope(), 0)}>Retry sync</Button
					>{/if}
			{/if}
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
			pageTitle={workspace?.page(context.pageId)?.title ?? shownPage.title}
			linkAccess={workspace?.page(context.pageId)?.link ?? null}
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
		{@const target = deletePage}
		<ConfirmModal
			title={target.link ? 'Remove shared page?' : 'Delete page?'}
			message={target.link && target.pending
				? `${target.title}: edits not yet synced to the shared page will be removed from this device.`
				: target.title}
			actionLabel={target.link ? 'Remove' : 'Delete'}
			danger
			onCancel={closeDeleteModal}
			onConfirm={() => void closePage(target.id)}
		/>
	{/if}

	{#if deletingFolder}
		<Modal title={`Delete "${deletingFolder.name}"?`} onClose={() => (deleteFolderId = null)}>
			<div class="folder-delete">
				{#if deletingContents.deleted.length > 0}
					<p>{deleteFolderMessage}</p>
					<ul>
						{#each deletingContents.deleted as page (page.id)}
							<li>{page.title}</li>
						{/each}
					</ul>
				{:else}
					<p>This deletes the folder. It has no pages of yours.</p>
				{/if}
				{#if deletingContents.unfiled.length > 0}
					<p class="folder-delete-note">{unfiledNote}</p>
				{/if}
			</div>
			<svelte:fragment slot="actions">
				<Button onclick={() => (deleteFolderId = null)}>Cancel</Button>
				<Button variant="danger" onclick={() => void confirmDeleteFolder()}
					>{deleteFolderLabel}</Button
				>
			</svelte:fragment>
		</Modal>
	{/if}

	{#if movingPage}
		{@const current = folderOfPage(folders, movingPage.id)}
		<Modal title={`Move "${movingPage.title}" to`} onClose={() => (movePageId = null)}>
			<div class="move-list" role="list">
				<button type="button" class:current={current === null} on:click={() => movePage(null)}
					>No folder{current === null ? ' ✓' : ''}</button
				>
				{#each folderRows as { folder } (folder.id)}
					<button
						type="button"
						class:current={current === folder.id}
						on:click={() => movePage(folder.id)}
						><Icon name="folder" />{folder.name}{current === folder.id ? ' ✓' : ''}</button
					>
				{/each}
				{#if folderRows.length === 0}
					<p class="move-empty">No folders yet. Make one with New folder in the sidebar.</p>
				{/if}
			</div>
			<svelte:fragment slot="actions">
				<Button onclick={() => (movePageId = null)}>Cancel</Button>
			</svelte:fragment>
		</Modal>
	{/if}

	<AccountDialogs
		controller={account}
		onExportData={downloadAccountPages}
		exportDataDisabled={!hydrated || !authUser || Boolean(accountState.contextTransition)}
		syncBusy={false}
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

	{#if importPromptOpen}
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
				{#if openFolder !== null}
					<button
						type="button"
						class="add-page back-to-pages"
						class:drop-target={dropTarget === ROOT_FOLDER}
						aria-label="Back to all pages"
						on:click={() => (openFolder = null)}
						on:dragover={(event) => dragOver(event, ROOT_FOLDER)}
						on:dragleave={() => dragLeave(ROOT_FOLDER)}
						on:drop={(event) => dropOn(event, ROOT_FOLDER)}><Icon name="arrow-left" /></button
					>
				{/if}
				<h1>{drawerHeading}</h1>
				<div class="drawer-actions">
					<button
						type="button"
						class="add-page"
						aria-label="Search pages"
						on:click={() => void openSearch()}><Icon name="magnifying-glass" /></button
					>
					{#if openFolder === null}
						<button
							type="button"
							class="add-page"
							aria-label="New folder"
							disabled={editingBlocked}
							on:click={() => void startNewFolder()}><Icon name="folder-plus" /></button
						>
					{/if}
					<button
						type="button"
						class="add-page"
						aria-label="New page"
						disabled={editingBlocked}
						on:click={addPage}>+</button
					>
				</div>
			</div>

			{#if showFolderList}
				<nav class="folder-list" aria-label="Folders">
					{#each folderRows as { folder, count } (folder.id)}
						<div
							class="page-row folder-row"
							class:drop-target={dropTarget === folder.id}
							role="group"
							aria-label={folder.name}
							on:dragover={(event) => dragOver(event, folder.id)}
							on:dragleave={() => dragLeave(folder.id)}
							on:drop={(event) => dropOn(event, folder.id)}
						>
							{#if editingFolderId === folder.id}
								<div class="page-tab page-tab-editing">
									<input
										bind:this={folderInput}
										bind:value={folderDraft}
										class="title-input"
										type="text"
										maxlength="80"
										aria-label="Folder name"
										on:blur={confirmFolderName}
										on:keydown={(event) => {
											if (event.key === 'Enter') {
												event.preventDefault();
												confirmFolderName();
											}
											if (event.key === 'Escape') {
												event.preventDefault();
												cancelFolderName();
											}
										}}
									/>
								</div>
							{:else}
								<button type="button" class="folder-tab" on:click={() => (openFolder = folder.id)}>
									<Icon name="folder" />
									<span class="page-title">{folder.name}</span>
									<span class="folder-count">{count}</span>
								</button>
								{#if !editingBlocked}
									<div class="page-actions">
										<button
											type="button"
											class="menu-toggle"
											aria-label={`Folder menu for ${folder.name}`}
											aria-expanded={folderMenuId === folder.id}
											on:click={(event) => void toggleFolderMenu(folder.id, event.currentTarget)}
										>
											<Icon name="ellipsis-horizontal" />
										</button>
										{#if folderMenuId === folder.id}
											<FloatingMenu label={`Folder menu for ${folder.name}`}>
												<button type="button" on:click={() => void startRenamingFolder(folder.id)}
													>Rename</button
												>
												<button type="button" on:click={() => askDeleteFolder(folder.id)}
													>Delete</button
												>
											</FloatingMenu>
										{/if}
									</div>
								{/if}
							{/if}
						</div>
					{/each}
					{#if editingFolderId === 'new'}
						<div class="page-row folder-row">
							<div class="page-tab page-tab-editing">
								<input
									bind:this={folderInput}
									bind:value={folderDraft}
									class="title-input"
									type="text"
									maxlength="80"
									placeholder="Folder name"
									aria-label="New folder name"
									on:blur={confirmFolderName}
									on:keydown={(event) => {
										if (event.key === 'Enter') {
											event.preventDefault();
											confirmFolderName();
										}
										if (event.key === 'Escape') {
											event.preventDefault();
											cancelFolderName();
										}
									}}
								/>
							</div>
						</div>
					{/if}
					{#if sharedPages.length > 0}
						<div class="page-row folder-row">
							<button
								type="button"
								class="folder-tab"
								on:click={() => (openFolder = SHARED_FOLDER)}
							>
								<Icon name="users" />
								<span class="page-title">Shared with me</span>
								<span class="folder-count">{sharedPages.length}</span>
							</button>
						</div>
					{/if}
				</nav>
			{/if}

			<nav
				class="page-list"
				class:drop-target={openFolder === null && dropTarget === ROOT_FOLDER}
				aria-label="Page tabs"
				on:dragover={(event) => {
					if (openFolder === null) dragOver(event, ROOT_FOLDER);
				}}
				on:dragleave={() => dragLeave(ROOT_FOLDER)}
				on:drop={(event) => {
					if (openFolder === null) dropOn(event, ROOT_FOLDER);
				}}
			>
				{#each listedPages as page (page.id)}
					<div
						class:active={page.id === activePageId}
						class:dragging={draggingPageId === page.id}
						class="page-row"
						role="group"
						aria-label={page.title}
						draggable={!editingBlocked && editingPageId !== page.id}
						on:dragstart={(event) => startDrag(event, page.id)}
						on:dragend={endDrag}
					>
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
							<button type="button" class="page-tab" on:click={() => openPage(page.id)}>
								<span class="page-title">{page.title}</span>
								{#if page.access !== 'owner'}<span class="shared-label"
										>{page.access === 'view' ? 'View only' : 'Shared'}</span
									>{/if}
							</button>
						{/if}
						{#if !editingBlocked}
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
										{#if page.access !== 'view'}<button
												type="button"
												on:click={() => startEditingTitle(page.id)}>Edit title</button
											>{/if}
										<button type="button" on:click={() => openMoveModal(page.id)}>Move to…</button>
										{#if page.access === 'owner' || page.link}<button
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
		<!-- No `capture`, so a phone offers its own menu: photo library, camera or files. -->
		<input
			bind:this={photoInput}
			class="photo-input"
			type="file"
			accept="image/*"
			multiple
			hidden
			on:change={(event) => {
				const input = event.currentTarget;
				void addPagePhotos(Array.from(input.files ?? []));
				input.value = '';
			}}
		/>
		<Workspace maxWidth="calc(680px + var(--space-5) + var(--space-5))" topPadding="none">
			{#if editingBlocked}
				<p class="local-read-status" role="alert">
					Couldn't read your saved pages. They haven't been changed, and editing is off. Reload to
					try again.
				</p>
			{/if}
			{#if !workspace}
				<!-- app.html fills this with the last page's text for the first paint. -->
				<div id="last-page" class="last-page" aria-hidden="true"></div>
			{/if}
			<!-- Keep a departing editor's blur/selection events tied to its own page ID. -->
			{#each workspace ? [shownPage] : [] as page (page.id)}
				{#if page.loading}
					<p class="view-only" role="status">Loading this page…</p>
				{:else if page.access === 'view'}
					<p class="view-only" role="status">View only</p>
				{/if}
				<EditorViews
					{view}
					text={page.content}
					resolveImage={resolvePageImage}
					onOpenLink={openPageLinkTarget}
				>
					<Editor
						bind:this={pageEditor}
						resolveImage={resolvePageImage}
						onImageFiles={(files) => void addPagePhotos(files)}
						autofocus={!suppressEditorFocus}
						{readOnly}
						resetHistoryOnExternalText
						remoteCursors={page.id === activePage?.id ? remoteCursors : []}
						initialState={{
							text: page.content,
							selectionStart: page.selectionStart,
							selectionEnd: page.selectionEnd
						}}
						spellcheckEnabled={preferences.spellcheckEnabled}
						onFocusChange={() => publishCursor()}
						linkSuggestions={(query) => pageLinkSuggestions(page.id, query)}
						onOpenLink={openPageLinkTarget}
						vimMode={preferences.vimMode}
						onVimCommand={handleVimCommand}
						onVimStatus={(label) => (vimStatus = label)}
						onChange={(state, edit) => handleEditorChange(page.id, state, edit)}
						onDocumentChange={(document) => {
							editorDocument = document;
							editorDocumentPageId = page.id;
							editorStats = document.stats();
						}}
					/>
				</EditorViews>
			{/each}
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
	<div class="sync-corner">
		{#if vimStatus && view === 'source'}
			<span class="vim-mode" aria-live="polite">{vimStatus}</span>
		{/if}
		<SyncStatus
			status={syncIndicator}
			detail={appSyncStatus === 'error' || appSyncStatus === 'update_required' ? authMessage : ''}
			compact={TOUCH_SCREEN || !chromeVisible}
			onclick={() => requestImmediateSync({ showSuccessNotice: true })}
		/>
	</div>
	<ToastStack
		notices={toastNotices}
		onDismiss={dismissToast}
		avoid={settingsMenuBounds}
		raised={toastsRaised}
	/>
</AppShell>

<style>
	/* Set like the editor's text, which replaces it where it stands. */
	.last-page {
		padding: var(--space-8) var(--space-5);
		font-family: var(--font-family-text, var(--font-family-mono));
		font-variant-numeric: normal;
		font-size: 18px;
		line-height: 1.7;
		white-space: pre-wrap;
		word-break: break-word;
	}

	.last-page > :global(div) {
		min-height: 1.7em;
	}

	.sync-corner {
		position: fixed;
		z-index: 28;
		right: max(var(--space-3), env(safe-area-inset-right));
		bottom: max(var(--space-3), env(safe-area-inset-bottom));
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	/* Vim's mode sits beside the sync status, in the same corner. */
	.vim-mode {
		padding: var(--space-1) var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		background: var(--color-bg);
		color: var(--color-fg);
		font-family: var(--font-family-mono);
		font-size: var(--font-size-sm);
		line-height: var(--line-height-tight);
		white-space: pre;
		pointer-events: none;
	}

	.save-warnings {
		position: fixed;
		z-index: 29;
		inset-inline: var(--space-3);
		bottom: max(var(--space-3), env(safe-area-inset-bottom));
		max-width: 36rem;
		margin-inline: auto;
		display: grid;
		gap: var(--space-2);
	}

	/* On narrow screens the warnings span the width, so they sit above the sync indicator. */
	@media (max-width: 40rem) {
		.save-warnings {
			bottom: calc(var(--space-3) + 2.75rem);
		}
	}

	/* The message fills the row, so its button sits at the right edge at every width. */
	.save-warning {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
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
		bottom: max(var(--space-3), env(safe-area-inset-bottom));
		max-width: 36rem;
		margin-inline: auto;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
		box-shadow: var(--shadow-2);
		font-size: var(--font-size-sm);
	}
	.save-warning :global(button) {
		flex: none;
	}
	.page-link-status :global(button) {
		margin-inline-start: var(--space-2);
	}
	.invite-notice {
		position: fixed;
		z-index: 29;
		inset-inline: var(--space-3);
		bottom: max(var(--space-3), env(safe-area-inset-bottom));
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
		--chrome-actions-width: calc(5 * var(--chrome-action-size) + 4 * var(--space-1));
		top: 0;
		right: 0;
		left: 0;
		z-index: 30;
		pointer-events: none;
	}

	.top-chrome .drawer-toggle {
		pointer-events: auto;
	}

	/* On a narrow screen, and on a touch screen, where the bar always shows, the page's text reaches
	   the controls. So the bar, while it shows, gets a solid background and a line under it; the
	   text scrolls under it, not through it. It reaches up past the screen, because the bar can lag
	   a moment behind a page that slides under an open keyboard, and text would show above it. */
	.bar-background {
		position: absolute;
		inset: -100vh 0 auto;
		z-index: -1;
		display: none;
		height: calc(100vh + var(--chrome-height));
		border-bottom: 1px solid var(--color-border);
		background-color: var(--color-bg);
		opacity: 0;
		transition:
			opacity var(--duration-normal) var(--ease-standard),
			var(--theme-transition);
	}

	.bar-shown .bar-background {
		opacity: 1;
		pointer-events: auto;
	}

	@media (max-width: 720px), (hover: none) and (pointer: coarse) {
		.bar-background {
			display: block;
		}
	}

	.top-chrome :global(.navbar-shell),
	.top-chrome :global(.navbar) {
		pointer-events: none;
	}

	/* The caret stays clear of the top bar and has a row to spare below, or, on a phone, room for
	   the bar iOS floats over the page above its keyboard. */
	:global(html) {
		--chrome-height: calc(max(var(--space-3), env(safe-area-inset-top)) + 2rem + var(--space-3));
		scroll-padding-top: var(--chrome-height);
		scroll-padding-bottom: var(--space-6);
	}

	@media (hover: none) and (pointer: coarse) {
		:global(html) {
			scroll-padding-bottom: var(--space-8);
		}
	}

	:global(body) {
		margin: 0;
		background-color: var(--color-bg);
		color: var(--color-fg);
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
		--toggle-left: max(var(--space-3), env(safe-area-inset-left));
		--open-left: calc(min(18rem, 82vw) - 2rem - var(--space-3));
		top: max(var(--space-3), env(safe-area-inset-top));
		left: var(--toggle-left);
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
		transition: transform var(--duration-normal) var(--ease-standard);
	}

	.drawer-toggle :global(svg) {
		width: 1.1rem;
		height: 1.1rem;
		color: var(--color-fg);
	}

	/* While the pages sidebar is open, its close button sits at the sidebar's top right. It
	   moves there with the sidebar's own slide, so it travels on the sidebar's edge. */
	.drawer-toggle.drawer-open {
		transform: translateX(calc(var(--open-left) - var(--toggle-left)));
	}

	/* The sidebar fills a narrow screen. */
	@media (max-width: 720px) {
		.drawer-toggle {
			--open-left: calc(100vw - 2rem - max(var(--space-3), env(safe-area-inset-right)));
		}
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

	.folder-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		margin-bottom: var(--space-2);
		padding-bottom: var(--space-2);
		border-bottom: 1px solid var(--color-border);
	}

	.folder-tab {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		padding: var(--space-2) var(--space-3);
		border: 0;
		background: transparent;
		font: inherit;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}

	.folder-tab :global(svg) {
		flex: none;
		color: var(--color-muted);
	}

	.folder-count {
		margin-left: auto;
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}

	.drawer-header h1 {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.back-to-pages {
		margin-right: var(--space-1);
	}

	.drop-target {
		outline: 2px solid var(--color-fg);
		outline-offset: -2px;
		background-color: var(--color-hover);
	}

	.page-list.drop-target {
		border-radius: var(--radius-1);
	}

	.page-row.dragging {
		opacity: 0.5;
	}

	.folder-delete ul {
		margin: 0 0 var(--space-3);
		padding-left: var(--space-5);
		max-height: 12rem;
		overflow-y: auto;
	}

	.folder-delete-note {
		color: var(--color-muted);
		font-size: var(--font-size-md);
	}

	.move-list {
		display: grid;
		gap: var(--space-1);
		max-height: 18rem;
		overflow-y: auto;
	}

	.move-list button {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border: 1px solid transparent;
		border-radius: var(--radius-1);
		background: transparent;
		font: inherit;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}

	.move-list button:hover,
	.move-list button:focus-visible {
		background-color: var(--color-hover);
	}

	.move-list button.current {
		border-color: var(--color-border);
	}

	.move-empty {
		color: var(--color-muted);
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

	/* The bar always shows here, so these lines above the text start below it. */
	@media (hover: none) and (pointer: coarse) {
		.local-read-status,
		.view-only {
			padding-top: calc(var(--chrome-height) - env(safe-area-inset-top));
		}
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
