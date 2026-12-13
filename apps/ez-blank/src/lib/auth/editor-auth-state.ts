import type { AuthSessionSummary } from '@ez/auth';
import type { EditorPreferences } from '$lib/editor/core/preferences';
import {
	createSession,
	ensureValidActivePage,
	hasVisibleEphemeralActivePage,
	type EditorSession
} from '$lib/editor/core/session';
import { ANONYMOUS_USERID } from '$lib/editor/persistence/records';
import { getSettledAppSyncStatus, type AppSyncStatus } from '$lib/editor/app-sync-status';
import { fetchRemoteActivePageId, syncUserPages, type PagesApi } from '$lib/editor/sync';

export interface EditorAuthStateLoader {
	loadUserState(userId: string): Promise<EditorSession | null>;
	loadAnonymousState(): Promise<EditorSession>;
	hasPromptedForAnonymousImport(userId: string): Promise<boolean>;
	loadPreferences(userId: string): Promise<EditorPreferences>;
}

export interface LoadedEditorAuthState {
	user: AuthSessionSummary | null;
	session: EditorSession;
	preferences: EditorPreferences;
	appSyncStatus: AppSyncStatus;
	pendingAnonymousImportSession: EditorSession | null;
	importPromptOpen: boolean;
	pulledRemoteChanges: boolean;
	initialSyncCompleted: boolean;
}

export async function loadEditorAuthState(options: {
	user: AuthSessionSummary | null;
	loader: EditorAuthStateLoader;
	pagesApi: PagesApi;
	/** Runs the account's first sync after any other sync pass this tab has started. */
	queueSync?: <T>(pass: () => Promise<T>) => Promise<T>;
	isOnline: boolean;
	signal?: AbortSignal;
	onLocalStateLoaded?: (state: {
		session: EditorSession;
		preferences: EditorPreferences;
		appSyncStatus: AppSyncStatus;
	}) => void;
}): Promise<LoadedEditorAuthState> {
	if (!options.user) {
		const [anonymousSession, anonymousPreferences] = await Promise.all([
			options.loader.loadAnonymousState(),
			options.loader.loadPreferences(ANONYMOUS_USERID)
		]);
		const appSyncStatus = getSettledAppSyncStatus(anonymousSession, options.isOnline);
		options.onLocalStateLoaded?.({
			session: anonymousSession,
			preferences: anonymousPreferences,
			appSyncStatus
		});

		return {
			user: null,
			session: anonymousSession,
			preferences: anonymousPreferences,
			appSyncStatus,
			pendingAnonymousImportSession: null,
			importPromptOpen: false,
			pulledRemoteChanges: false,
			initialSyncCompleted: false
		};
	}

	const [userLocal, anonymousSession, alreadyPrompted, userPreferences] = await Promise.all([
		options.loader.loadUserState(options.user.userId),
		options.loader.loadAnonymousState(),
		options.loader.hasPromptedForAnonymousImport(options.user.userId),
		options.loader.loadPreferences(options.user.userId)
	]);
	const hasAnonymousData = anonymousSession.pages.some(
		(page) =>
			!page.link &&
			page.deletedAt === null &&
			(page.content.trim().length > 0 || page.title !== 'Untitled')
	);

	const baseSession = userLocal ?? createSession(options.user.userId);
	options.onLocalStateLoaded?.({
		session: baseSession,
		preferences: userPreferences,
		appSyncStatus: getSettledAppSyncStatus(baseSession, options.isOnline)
	});
	if (!options.signal || userLocal !== null) {
		return {
			user: options.user,
			session: baseSession,
			preferences: userPreferences,
			appSyncStatus: getSettledAppSyncStatus(baseSession, options.isOnline),
			pendingAnonymousImportSession: hasAnonymousData && !alreadyPrompted ? anonymousSession : null,
			importPromptOpen: hasAnonymousData && !alreadyPrompted,
			pulledRemoteChanges: false,
			initialSyncCompleted: false
		};
	}
	if (!options.isOnline) {
		throw new Error("You're offline. Connect to the internet to load this account.");
	}

	// The initial switch only needs owned page context. Pull incoming shares in
	// the background once this account is active, rather than gating the switch on them.
	const user = options.user;
	const firstSync = () =>
		syncUserPages(options.pagesApi, user.userId, baseSession, new Date(), options.signal, {
			includeShared: false
		});
	const syncResult = await (options.queueSync ? options.queueSync(firstSync) : firstSync());
	const remoteActivePageId = await fetchRemoteActivePageId(options.pagesApi, options.signal);
	const hasInitialRemoteContext = userLocal === null && syncResult.pulledCount > 0;
	const syncedSession = hasInitialRemoteContext
		? ensureValidActivePage({
				...syncResult.session,
				pages: syncResult.session.pages.filter((page) => !page.isEphemeral)
			})
		: syncResult.session;
	const shouldPreserveLocalEphemeralPage =
		userLocal !== null && hasVisibleEphemeralActivePage(syncedSession);
	const session =
		!shouldPreserveLocalEphemeralPage &&
		remoteActivePageId &&
		syncedSession.pages.some((page) => page.id === remoteActivePageId && page.deletedAt === null)
			? {
					...syncedSession,
					activePageId: remoteActivePageId
				}
			: syncedSession;

	return {
		user: options.user,
		session,
		preferences: userPreferences,
		appSyncStatus: getSettledAppSyncStatus(session, options.isOnline),
		pendingAnonymousImportSession: hasAnonymousData && !alreadyPrompted ? anonymousSession : null,
		importPromptOpen: hasAnonymousData && !alreadyPrompted,
		pulledRemoteChanges: syncResult.pulledCount > 0,
		initialSyncCompleted: true
	};
}
