import {
	isUnauthorizedError,
	type AuthClient,
	type AuthSessionResponse,
	type AuthSessionSummary,
	type AuthIdentity,
	type OAuthProvider
} from '@ez/auth';

export type LoginStep = 'email' | 'otp';
export type LoginLookupState = 'idle' | 'loading' | 'failed';
export type AccountPhase = 'idle' | 'loading-session' | 'loading-data' | 'ready' | 'error';

export interface AccountContextTransition {
	targetUser: AuthSessionSummary | null;
	canceling: boolean;
	errorMessage: string;
	cancelable: boolean;
}

/** What a sign-out is about to remove from this device. */
export interface SignOutRequest {
	userId: string;
	sessionId: string;
	/** The account the tab is showing, as opposed to another signed-in account. */
	active: boolean;
	online: boolean;
}

export interface PendingAuthActions {
	/** A session to make the server's active one, `'anonymous'` for none, or null for no change. */
	switchTo: string | null;
	/** When `switchTo` was chosen, by this device's clock. Absent in queues saved before it was kept. */
	switchQueuedAt?: number;
	/** Sessions to end on the server. Their data is already removed from this device. */
	signOuts: Array<{ sessionId: string; userId: string }>;
}

/**
 * Where the account list and the actions that could not reach the server yet are kept, so a
 * tab that starts or switches accounts offline works from what this device already knows.
 */
export interface OfflineAuthStore {
	readSessions(): AuthSessionSummary[] | null;
	writeSessions(sessions: AuthSessionSummary[]): void;
	readPending(): PendingAuthActions;
	writePending(pending: PendingAuthActions): void;
}

export interface AccountDataAdapter<TData> {
	/**
	 * Called before an account is signed out, which removes its data from this device. Return
	 * false to keep the account, for example after warning that its changes are not synced yet.
	 */
	beforeSignOut?(request: SignOutRequest): Promise<boolean>;
	loadAnonymous(options?: { signal?: AbortSignal }): Promise<TData>;
	loadAccount(user: AuthSessionSummary, options?: { signal?: AbortSignal }): Promise<TData>;
	deleteAccountData?(userId: string): Promise<void>;
	restoreLocalContext?(user: AuthSessionSummary | null): Promise<void>;
	subscribeToDataChanges?(
		scope: { userId: string | null },
		refresh: () => void
	): (() => void) | void;
	onLoaded?(state: {
		user: AuthSessionSummary | null;
		data: TData;
		pulledRemoteChanges: boolean;
	}): void;
}

export interface AccountControllerState<TData> {
	user: AuthSessionSummary | null;
	sessions: AuthSessionSummary[];
	data: TData | null;
	phase: AccountPhase;
	contextTransition: AccountContextTransition | null;
	authBusy: boolean;
	accountBusySessionId: string | null;
	authMessage: string;
	loginModalOpen: boolean;
	accountModalOpen: boolean;
	loginLookup: LoginLookupState;
	loginStep: LoginStep;
	emailDraft: string;
	otpDraft: string;
	loginSubmitting: boolean;
	otpVerifying: boolean;
	otpShake: boolean;
	resendCooldownRemaining: number;
	oauthBusyProvider: OAuthProvider | null;
	connectedAccountsOpen: boolean;
	connectedAccountsError: string;
	identities: AuthIdentity[];
	identitiesLoading: boolean;
	identityBusyId: string | null;
	displayName: string;
	displayNameDraft: string;
	displayNameSaving: boolean;
	usernameEnabled: boolean;
	username: string | null;
	usernameSlug: string | null;
	usernameDraft: string;
	usernameSaving: boolean;
	usernameError: string;
	usernameLoadFailed: boolean;
}

export interface AccountControllerOptions<TData> {
	authClient: AuthClient | null;
	adapter: AccountDataAdapter<TData>;
	isOnline?: () => boolean;
	/** Lets the account list, switching and signing out keep working while offline. */
	offlineStore?: OfflineAuthStore;
	/**
	 * Names this app in its account broadcasts, so an app sharing the sign-in can tell another
	 * app's sign-in or switch from its own tabs' messages.
	 */
	appName?: string;
	channelName?: string;
	tabId?: string;
	resendCooldownSeconds?: number;
	getErrorMessage?: (error: unknown, fallback: string) => string;
	replaceOAuthUrl?: (url: string) => void;
	/**
	 * The app's address on the web, for an installed app, whose own address no link can return to.
	 * It also has no other web apps beside it to hear about a sign-in, so it opens no relay.
	 */
	webAppUrl?: string;
	/** Shows a provider in the person's own browser, for an installed app: this page stays open. */
	browserOAuth?: BrowserOAuth;
	onAuthChanged?: (user: AuthSessionSummary | null) => void;
	onNotice?: (message: string) => void;
}

/**
 * Runs one provider sign-in or link outside this page and gives back the address the API answers
 * with, `oauth` and `oauth_reason` included. The browser can be closed without a word, so it may
 * wait until `signal` aborts.
 */
export type BrowserOAuth = (
	provider: OAuthProvider,
	intent: 'sign-in' | 'link',
	options: { signal: AbortSignal; onOpened: () => void }
) => Promise<URL>;

export interface AccountController<TData> {
	subscribe(run: (state: AccountControllerState<TData>) => void): () => void;
	getState(): AccountControllerState<TData>;
	initialize(options?: { initialUser?: AuthSessionSummary | null }): Promise<void>;
	openLoginFlow(): void;
	openLoginOrAccountList(): Promise<void>;
	closeLoginModal(): void;
	closeAccountModal(): void;
	submitLogin(email?: string): Promise<void>;
	verifyOtpCode(code: string): Promise<void>;
	resendOtpCode(): Promise<void>;
	backToEmail(): void;
	startOAuthSignIn(provider: OAuthProvider): void;
	openConnectedAccounts(): Promise<void>;
	closeConnectedAccounts(): void;
	connectOAuthProvider(provider: OAuthProvider): void;
	changeEmail(email: string): Promise<void>;
	unlinkOAuthIdentity(identityId: string): Promise<void>;
	saveDisplayName(): Promise<void>;
	setDisplayNameDraft(value: string): void;
	saveUsername(): Promise<void>;
	setUsernameDraft(value: string): void;
	cancelDisplayNameEdit(): void;
	selectAccountSession(sessionId: string): Promise<void>;
	useAnonymousAccount(): Promise<void>;
	cancelContextTransition(): Promise<void>;
	logoutAccountSession(sessionId: string, userId: string): Promise<void>;
	logoutCurrentAccount(): Promise<void>;
	refresh(): Promise<void>;
	/** Sends what was switched or signed out while offline, then reads who the server says is active. */
	connectionReturned(): Promise<void>;
	handleAuthFailure(error: unknown): Promise<boolean>;
	destroy(): void;
}

const DEFAULT_CHANNEL_NAME = 'auth';
const DEFAULT_RESEND_COOLDOWN_SECONDS = 30;
const AUTH_RELAY_SOURCE = 'ez-auth-relay';
const SESSION_EXPIRED_NOTICE = 'Session expired';
const OFFLINE_AUTH_MESSAGE = "You're offline. Connect to the internet to continue.";

type AccountBroadcastMessage =
	| {
			type: 'auth-session-updated';
			sourceTabId: string;
			userId: string | null;
			sessionId: string | null;
			/** The app that sent it. Older apps send none. */
			app?: string;
			/** When the person's own sign-in or switch behind it succeeded, by the device clock. */
			chosenAt?: number;
	  }
	| {
			type: 'auth-session-removed';
			sourceTabId: string;
			userId: string;
			sessionId: string;
	  };

interface OAuthCallbackResult {
	message: string;
	broadcast: boolean;
	alreadySignedIn: boolean;
	successfulSignIn: boolean;
	linked: boolean;
	showLogin: boolean;
	linkAttempt: boolean;
}

export function createAccountDataController<TData>(
	options: AccountControllerOptions<TData>
): AccountController<TData> {
	const getErrorMessage = options.getErrorMessage ?? defaultGetErrorMessage;
	const resendCooldownSeconds = options.resendCooldownSeconds ?? DEFAULT_RESEND_COOLDOWN_SECONDS;
	const tabId = options.tabId ?? createTabId();
	let state: AccountControllerState<TData> = {
		user: null,
		sessions: [],
		data: null,
		phase: 'idle',
		contextTransition: null,
		authBusy: false,
		accountBusySessionId: null,
		authMessage: '',
		loginModalOpen: false,
		accountModalOpen: false,
		loginLookup: 'idle',
		loginStep: 'email',
		emailDraft: '',
		otpDraft: '',
		loginSubmitting: false,
		otpVerifying: false,
		otpShake: false,
		resendCooldownRemaining: 0,
		oauthBusyProvider: null,
		connectedAccountsOpen: false,
		connectedAccountsError: '',
		identities: [],
		identitiesLoading: false,
		identityBusyId: null,
		displayName: '',
		displayNameDraft: '',
		displayNameSaving: false,
		usernameEnabled: Boolean(options.authClient?.getUsername && options.authClient.updateUsername),
		username: null,
		usernameSlug: null,
		usernameDraft: '',
		usernameSaving: false,
		usernameError: '',
		usernameLoadFailed: false
	};
	const subscribers = new Set<(state: AccountControllerState<TData>) => void>();
	let requestId = 0;
	/** When this tab's latest sign-in or switch succeeded online, for its broadcast. */
	let chosenAt: number | null = null;
	/** Another app's choice replaced a switch queued here while offline; follow the server back online. */
	let followServerOnReturn = false;
	let loginLookupAbortController: AbortController | null = null;
	let unsubscribeDataChanges: (() => void) | null = null;
	let resendCooldownInterval: ReturnType<typeof setInterval> | null = null;
	let authChannel: BroadcastChannel | null = null;
	let relayFrame: HTMLIFrameElement | null = null;
	let relayOrigin: string | null = null;
	let relayReady = false;
	const relayQueue: AccountBroadcastMessage[] = [];
	let destroyed = false;
	/** The provider sign-in waiting in the person's browser. */
	let waitingOAuth: AbortController | null = null;
	let pendingContextTransition: {
		previousUser: AuthSessionSummary | null;
		targetUser: AuthSessionSummary | null;
		abortController: AbortController;
		loadPromise: Promise<TData> | null;
		cancelable: boolean;
		canceling: boolean;
	} | null = null;

	function subscribe(run: (state: AccountControllerState<TData>) => void) {
		subscribers.add(run);
		run(state);
		return () => {
			subscribers.delete(run);
		};
	}

	function setState(next: Partial<AccountControllerState<TData>>) {
		state = { ...state, ...next };
		if (next.sessions && options.offlineStore) options.offlineStore.writeSessions(state.sessions);
		for (const subscriber of subscribers) {
			subscriber(state);
		}
	}

	function getState() {
		return state;
	}

	function isOnline() {
		return options.isOnline?.() ?? (typeof window === 'undefined' || navigator.onLine !== false);
	}

	function getAuthErrorMessage(error: unknown, fallback: string) {
		return isOnline() ? getErrorMessage(error, fallback) : OFFLINE_AUTH_MESSAGE;
	}

	async function initialize(initOptions: { initialUser?: AuthSessionSummary | null } = {}) {
		openAuthChannel();
		const oauthResult = consumeOAuthResult();
		consumeEmailChangeResult();
		if (initOptions.initialUser !== undefined) {
			setState({
				user: initOptions.initialUser,
				displayName: initOptions.initialUser?.displayName ?? '',
				displayNameDraft: initOptions.initialUser?.displayName ?? ''
			});
			options.onAuthChanged?.(initOptions.initialUser);
		}

		const nextRequestId = beginRequest();
		const initialUser = state.user;
		await loadDataForUser(initialUser, {
			requestId: nextRequestId,
			setBusy: false,
			clearMessage: false
		});

		if (!options.authClient || !isOnline()) {
			setState({
				sessions: knownSessions(initialUser),
				authBusy: false,
				phase: 'ready'
			});
			await applyOAuthResult(oauthResult);
			return;
		}

		try {
			// Switches and sign-outs made offline reach the server before it is asked who is active,
			// unless a sign-in that just finished online is newer than them.
			let response: AuthSessionResponse;
			if (oauthResult?.successfulSignIn) {
				response = await options.authClient.getSession();
				choseOnline(response.activeSession?.sessionId ?? null);
				if (await flushPendingAuthActions()) response = await options.authClient.getSession();
			} else {
				response = await sessionAfterPending();
			}
			if (!isLatest(nextRequestId)) return;
			if (initialUser && response.activeSession?.userId === initialUser.userId) {
				setState({
					user: response.activeSession,
					displayName: response.activeSession.displayName ?? '',
					displayNameDraft: response.activeSession.displayName ?? '',
					sessions: response.sessions,
					phase: 'ready',
					authBusy: false,
					authMessage: ''
				});
				options.onAuthChanged?.(response.activeSession);
				if (oauthResult?.broadcast) broadcastAuthSessionChanged(response.activeSession);
			} else {
				const switchingExistingAccount =
					initialUser !== null &&
					response.activeSession !== null &&
					initialUser.userId !== response.activeSession.userId;
				await applyAuthResponse(response, {
					broadcast: oauthResult?.broadcast ?? false,
					requestId: nextRequestId,
					setBusy: false,
					transition: switchingExistingAccount || oauthResult?.successfulSignIn === true
				});
			}
			await applyOAuthResult(oauthResult);
		} catch (error) {
			if (!isLatest(nextRequestId)) return;
			if (initialUser) {
				setState({ authBusy: false, phase: 'ready', authMessage: '' });
			} else {
				setState({
					authBusy: false,
					phase: 'error',
					authMessage: getAuthErrorMessage(error, 'Unable to load session.')
				});
			}
			await applyOAuthResult(oauthResult);
		}
	}

	async function applyOAuthResult(oauthResult: OAuthCallbackResult | null) {
		if (!oauthResult) return;
		if (oauthResult.linkAttempt) {
			setState({
				accountModalOpen: false,
				loginModalOpen: false,
				connectedAccountsOpen: true,
				authMessage: ''
			});
			options.onNotice?.(oauthResult.message);
			await openConnectedAccounts();
			return;
		}
		setState({
			accountModalOpen: oauthResult.alreadySignedIn,
			loginModalOpen: oauthResult.showLogin,
			authMessage: oauthResult.successfulSignIn ? '' : oauthResult.message
		});
	}

	function openLoginFlow() {
		if (state.authBusy || state.accountBusySessionId) return;
		setState({
			accountModalOpen: false,
			loginModalOpen: true,
			loginStep: 'email',
			otpDraft: '',
			authMessage: isOnline() ? '' : OFFLINE_AUTH_MESSAGE
		});
	}

	async function openLoginOrAccountList() {
		if (state.authBusy || state.loginLookup === 'loading') return;
		if (!isOnline()) {
			// The accounts this device already knows can be switched between without the server.
			if (options.offlineStore && state.sessions.length > 0) {
				setState({
					accountModalOpen: true,
					loginModalOpen: false,
					loginLookup: 'idle',
					authBusy: false,
					authMessage: ''
				});
				return;
			}
			setState({
				loginModalOpen: true,
				accountModalOpen: false,
				loginLookup: 'idle',
				authBusy: false,
				authMessage: OFFLINE_AUTH_MESSAGE
			});
			return;
		}
		if (!options.authClient) {
			setState({
				loginModalOpen: true,
				accountModalOpen: false,
				loginLookup: 'failed',
				authMessage: 'Sync is not configured.'
			});
			return;
		}

		const abortController = new AbortController();
		loginLookupAbortController = abortController;
		setState({
			loginModalOpen: true,
			accountModalOpen: false,
			loginLookup: 'loading',
			authBusy: true,
			authMessage: ''
		});
		try {
			const response = await options.authClient.getAccounts({ signal: abortController.signal });
			if (loginLookupAbortController !== abortController || abortController.signal.aborted) return;
			if (response.sessions.length > 0) {
				setState({
					sessions: response.sessions,
					accountModalOpen: true,
					loginModalOpen: false,
					loginLookup: 'idle'
				});
			} else {
				setState({ sessions: response.sessions, loginLookup: 'idle' });
			}
		} catch (error) {
			if (loginLookupAbortController !== abortController || abortController.signal.aborted) return;
			setState({
				loginLookup: 'failed',
				authMessage: getAuthErrorMessage(error, 'Unable to load accounts.')
			});
		} finally {
			if (loginLookupAbortController === abortController) {
				loginLookupAbortController = null;
				setState({ authBusy: false });
			}
		}
	}

	function closeLoginModal() {
		if (state.loginSubmitting || state.otpVerifying) return;
		if (loginLookupAbortController) {
			loginLookupAbortController.abort();
			loginLookupAbortController = null;
		}
		stopWaitingOAuth();
		stopResendCooldown();
		setState({
			loginModalOpen: false,
			loginLookup: 'idle',
			authBusy: false,
			loginStep: 'email',
			otpDraft: '',
			authMessage: ''
		});
	}

	function closeAccountModal() {
		if (state.authBusy || state.accountBusySessionId) return;
		setState({ accountModalOpen: false });
	}

	async function submitLogin(email = state.emailDraft) {
		if (!isOnline()) {
			setState({ loginModalOpen: true, emailDraft: email, authMessage: OFFLINE_AUTH_MESSAGE });
			return;
		}
		if (!options.authClient) {
			setState({ authMessage: 'Sync is not configured.' });
			return;
		}

		const trimmedEmail = email.trim();
		setState({ emailDraft: email });
		if (!trimmedEmail) {
			setState({ authMessage: 'Enter an email address.' });
			return;
		}

		if (state.loginSubmitting) return;
		stopWaitingOAuth();
		setState({ loginSubmitting: true, authMessage: '' });
		try {
			await options.authClient.login(trimmedEmail);
			setState({
				loginSubmitting: false,
				loginStep: 'otp',
				otpDraft: ''
			});
			startResendCooldown();
		} catch (error) {
			setState({
				loginSubmitting: false,
				authMessage: getAuthErrorMessage(error, 'Unable to send login code.')
			});
		}
	}

	async function verifyOtpCode(code: string) {
		if (!isOnline()) {
			setState({ authMessage: OFFLINE_AUTH_MESSAGE });
			return;
		}
		if (!options.authClient || state.otpVerifying || code.length !== 8) return;

		const nextRequestId = beginRequest();
		setState({ otpVerifying: true, authMessage: '' });
		try {
			const response = await options.authClient.verify(state.emailDraft.trim(), code);
			choseOnline(response.activeSession?.sessionId ?? null);
			if (!isLatest(nextRequestId)) return;
			stopResendCooldown();
			setState({
				otpVerifying: false,
				loginModalOpen: false,
				accountModalOpen: false,
				loginStep: 'email',
				otpDraft: ''
			});
			await applyAuthResponse(response, { requestId: nextRequestId, transition: true });
			if (response.alreadySignedIn) {
				setState({ accountModalOpen: true, authMessage: 'Already signed into this account.' });
			}
		} catch (error) {
			if (!isLatest(nextRequestId)) return;
			setState({
				otpVerifying: false,
				otpDraft: '',
				authMessage: getAuthErrorMessage(error, 'Unable to verify code.')
			});
			triggerOtpShake();
		}
	}

	async function resendOtpCode() {
		if (!isOnline()) {
			setState({ authMessage: OFFLINE_AUTH_MESSAGE });
			return;
		}
		if (
			!options.authClient ||
			state.resendCooldownRemaining > 0 ||
			state.loginSubmitting ||
			state.otpVerifying
		) {
			return;
		}

		setState({ loginSubmitting: true, authMessage: '' });
		try {
			await options.authClient.login(state.emailDraft.trim());
			startResendCooldown();
			setState({ loginSubmitting: false, authMessage: 'A new code was sent.' });
		} catch (error) {
			setState({
				loginSubmitting: false,
				authMessage: getAuthErrorMessage(error, 'Unable to resend code.')
			});
		}
	}

	function backToEmail() {
		setState({ loginStep: 'email', otpDraft: '', authMessage: '' });
	}

	function startOAuthSignIn(provider: OAuthProvider) {
		startOAuth(provider);
	}

	async function openConnectedAccounts() {
		if (!state.user || state.authBusy || !options.authClient?.getIdentities) return;
		if (!isOnline()) {
			setState({
				connectedAccountsOpen: true,
				identitiesLoading: false,
				connectedAccountsError: OFFLINE_AUTH_MESSAGE,
				authMessage: ''
			});
			return;
		}
		setState({
			connectedAccountsOpen: true,
			identitiesLoading: true,
			connectedAccountsError: '',
			authMessage: ''
		});
		const requestedSessionId = state.user.sessionId;
		try {
			const [result, profile, accounts, usernameResult] = await Promise.all([
				options.authClient.getIdentities(),
				options.authClient.getProfile?.(),
				options.authClient.getAccounts().catch(() => null),
				options.authClient.getUsername
					? options.authClient.getUsername().then(
							(value) => ({ value }),
							() => null
						)
					: { value: null }
			]);
			if (state.user?.sessionId !== requestedSessionId) return;
			const updated =
				accounts?.activeSession?.sessionId === requestedSessionId ? accounts.activeSession : null;
			const displayName =
				profile?.displayName || state.displayName || state.user?.displayName || '';
			setState({
				identities: result.identities,
				identitiesLoading: false,
				user: updated ?? state.user,
				sessions: updated && accounts ? accounts.sessions : state.sessions,
				displayName,
				displayNameDraft: displayName,
				...(usernameResult
					? {
							username: usernameResult.value?.username ?? null,
							usernameSlug: usernameResult.value?.usernameSlug ?? null,
							usernameDraft: usernameResult.value?.username ?? '',
							usernameError: '',
							usernameLoadFailed: false
						}
					: {
							usernameError: 'Could not load your public username. Retry before changing it.',
							usernameLoadFailed: true
						})
			});
			if (updated) options.onAuthChanged?.(updated);
		} catch (error) {
			if (state.user?.sessionId !== requestedSessionId) return;
			setState({
				identitiesLoading: false,
				connectedAccountsError: getAuthErrorMessage(error, 'Unable to load login methods.'),
				authMessage: ''
			});
			options.onNotice?.(getAuthErrorMessage(error, 'Unable to load login methods.'));
		}
	}

	async function saveDisplayName() {
		if (!options.authClient?.updateProfile || state.displayNameSaving) return;
		if (!isOnline()) {
			options.onNotice?.(OFFLINE_AUTH_MESSAGE);
			return;
		}
		const displayNameDraft = state.displayNameDraft.trim();
		setState({ displayNameSaving: true, authMessage: '' });
		try {
			const profile = await options.authClient.updateProfile(displayNameDraft);
			const displayName = profile.displayName || state.user?.email || state.user?.userId || '';
			const user = state.user ? { ...state.user, displayName } : null;
			setState({
				displayName,
				displayNameDraft: displayName,
				displayNameSaving: false,
				connectedAccountsOpen: false,
				authMessage: '',
				user,
				sessions: state.sessions.map((session) =>
					session.userId === user?.userId ? { ...session, displayName } : session
				)
			});
			options.onAuthChanged?.(user);
			options.onNotice?.('Profile saved');
		} catch (error) {
			setState({ displayNameSaving: false, authMessage: '' });
			options.onNotice?.(getAuthErrorMessage(error, 'Unable to save profile.'));
		}
	}

	function cancelDisplayNameEdit() {
		setState({ displayNameDraft: state.displayName });
	}

	function setDisplayNameDraft(value: string) {
		setState({ displayNameDraft: value });
	}

	async function saveUsername() {
		if (!options.authClient?.updateUsername || state.usernameSaving || state.usernameLoadFailed)
			return;
		if (!isOnline()) {
			setState({ usernameError: OFFLINE_AUTH_MESSAGE });
			return;
		}
		const usernameDraft = state.usernameDraft.trim();
		const requestedSessionId = state.user?.sessionId;
		setState({ usernameSaving: true, usernameError: '' });
		try {
			const result = await options.authClient.updateUsername(usernameDraft);
			if (state.user?.sessionId !== requestedSessionId) return;
			setState({
				username: result.username,
				usernameSlug: result.usernameSlug,
				usernameDraft: result.username,
				usernameSaving: false,
				usernameError: ''
			});
			options.onNotice?.(`Public username saved: ${result.username}`);
		} catch (error) {
			if (state.user?.sessionId !== requestedSessionId) return;
			setState({
				usernameSaving: false,
				usernameError: getAuthErrorMessage(error, 'Unable to save username.')
			});
		}
	}

	function setUsernameDraft(value: string) {
		if (state.usernameLoadFailed) return;
		setState({ usernameDraft: value, usernameError: '' });
	}

	function closeConnectedAccounts() {
		stopWaitingOAuth();
		setState({ connectedAccountsOpen: false, connectedAccountsError: '', authMessage: '' });
	}

	function connectOAuthProvider(provider: OAuthProvider) {
		if (!state.user) return;
		if (!isOnline()) {
			setState({ oauthBusyProvider: null, authMessage: '' });
			options.onNotice?.(OFFLINE_AUTH_MESSAGE);
			return;
		}
		if (!options.authClient?.beginOAuthLink || typeof window === 'undefined') {
			options.onNotice?.('Provider connection is unavailable.');
			return;
		}
		if (options.browserOAuth) {
			void runBrowserOAuth(options.browserOAuth, provider, 'link');
			return;
		}
		const returnUrl = getOAuthReturnUrl();
		setState({ oauthBusyProvider: provider, authMessage: '' });
		void options.authClient.beginOAuthLink(provider, returnUrl).then(
			({ authorizationUrl }) => window.location.assign(authorizationUrl),
			(error) => {
				setState({ oauthBusyProvider: null, authMessage: '' });
				options.onNotice?.(getAuthErrorMessage(error, 'Unable to connect this provider.'));
			}
		);
	}

	async function changeEmail(email: string) {
		if (!state.user) throw new Error('Sign in to change your email.');
		if (!isOnline()) throw new Error(OFFLINE_AUTH_MESSAGE);
		if (!options.authClient?.beginEmailChange || typeof window === 'undefined') {
			throw new Error('Email changes are unavailable.');
		}
		await options.authClient.beginEmailChange(email, getOAuthReturnUrl());
	}

	async function unlinkOAuthIdentity(identityId: string) {
		if (!options.authClient?.unlinkIdentity || state.identityBusyId) return;
		if (!isOnline()) {
			options.onNotice?.(OFFLINE_AUTH_MESSAGE);
			return;
		}
		setState({ identityBusyId: identityId, authMessage: '' });
		try {
			const result = await options.authClient.unlinkIdentity(identityId);
			setState({ identities: result.identities, identityBusyId: null, authMessage: '' });
			options.onNotice?.('Login method removed');
		} catch (error) {
			setState({ identityBusyId: null, authMessage: '' });
			options.onNotice?.(getAuthErrorMessage(error, 'Unable to remove login method.'));
		}
	}

	function startOAuth(provider: OAuthProvider) {
		if (!isOnline()) {
			setState({ oauthBusyProvider: null, authMessage: OFFLINE_AUTH_MESSAGE });
			return;
		}
		if (!options.authClient?.getOAuthStartUrl || typeof window === 'undefined') {
			setState({ authMessage: 'Provider sign-in is unavailable.' });
			return;
		}
		if (options.browserOAuth) {
			void runBrowserOAuth(options.browserOAuth, provider, 'sign-in');
			return;
		}
		setState({ oauthBusyProvider: provider, authMessage: '' });
		window.location.assign(options.authClient.getOAuthStartUrl(provider, getOAuthReturnUrl()));
	}

	async function runBrowserOAuth(
		run: BrowserOAuth,
		provider: OAuthProvider,
		intent: 'sign-in' | 'link'
	) {
		stopWaitingOAuth();
		const waiting = new AbortController();
		const { signal } = waiting;
		waitingOAuth = waiting;
		const tell = (message: string) => {
			setState({ oauthBusyProvider: null, authMessage: intent === 'sign-in' ? message : '' });
			if (intent === 'link') options.onNotice?.(message);
		};
		setState({ oauthBusyProvider: provider, authMessage: '' });
		try {
			const answer = await run(provider, intent, {
				signal,
				// Nothing here stays busy meanwhile: another try, or the email code, has to work.
				onOpened: () => signal.aborted || tell('Continue in your browser.')
			});
			if (signal.aborted) return;
			waitingOAuth = null;
			setState({ oauthBusyProvider: null, authMessage: '' });
			const result = readOAuthResult(answer);
			if (result?.broadcast) {
				const nextRequestId = beginRequest();
				const response = await options.authClient!.getSession();
				choseOnline(response.activeSession?.sessionId ?? null);
				if (!isLatest(nextRequestId)) return;
				setState({ loginModalOpen: false, accountModalOpen: false });
				await applyAuthResponse(response, { requestId: nextRequestId, transition: true });
			}
			await applyOAuthResult(result);
		} catch (error) {
			if (signal.aborted) return;
			waitingOAuth = null;
			tell(getAuthErrorMessage(error, 'Unable to complete provider sign-in.'));
		}
	}

	function stopWaitingOAuth() {
		if (!waitingOAuth) return;
		waitingOAuth.abort();
		waitingOAuth = null;
		setState({ oauthBusyProvider: null });
	}

	function getOAuthReturnUrl() {
		if (options.webAppUrl) return options.webAppUrl;
		const returnUrl = new URL(window.location.href);
		returnUrl.searchParams.delete('oauth');
		returnUrl.searchParams.delete('oauth_reason');
		returnUrl.searchParams.delete('oauth_intent');
		return returnUrl.toString();
	}

	function consumeEmailChangeResult() {
		if (typeof window === 'undefined') return;
		const url = new URL(window.location.href);
		const result = url.searchParams.get('email_change');
		if (!result) return;
		url.searchParams.delete('email_change');
		if (options.replaceOAuthUrl) options.replaceOAuthUrl(url.toString());
		else window.history.replaceState(window.history.state, '', url.toString());
		options.onNotice?.(
			result === 'success'
				? 'Email changed.'
				: result === 'pending'
					? 'Confirmation accepted. Confirm the link sent to the other email address.'
					: 'Unable to complete email change. Please retry.'
		);
	}

	function consumeOAuthResult() {
		if (typeof window === 'undefined') return null;
		const url = new URL(window.location.href);
		const result = readOAuthResult(url);
		if (!result) return null;
		url.searchParams.delete('oauth');
		url.searchParams.delete('oauth_reason');
		url.searchParams.delete('oauth_intent');
		if (options.replaceOAuthUrl) {
			options.replaceOAuthUrl(url.toString());
		} else {
			window.history.replaceState(window.history.state, '', url.toString());
		}
		return result;
	}

	/** What the API says about a provider sign-in in the address it goes back to. */
	function readOAuthResult(url: URL) {
		const result = url.searchParams.get('oauth');
		if (!result) return null;
		const reason = url.searchParams.get('oauth_reason');
		const linkAttempt = url.searchParams.get('oauth_intent') === 'link';
		const messages: Record<string, string> = {
			already_signed_in: 'Already signed into this account.',
			cancelled: 'Sign-in was cancelled.',
			expired: 'That sign-in link expired. Please try again.',
			session_mismatch: 'Sign-in was started in a different browser session.',
			session_changed: 'Your active account changed. Please try connecting again.',
			account_changed: 'The connected identity did not return the active account.',
			identity_exists: 'This account is linked to another account.',
			provider_start_failed: 'Unable to start provider sign-in. Please try again.',
			provider: 'The provider could not complete sign-in.',
			exchange_failed: 'Unable to complete provider sign-in.'
		};
		const alreadySignedIn = result === 'success' && reason === 'already_signed_in';
		const linked = result === 'success' && reason === 'link';
		const successfulSignIn =
			result === 'success' && (reason === 'sign-in' || reason === 'already_signed_in');
		return {
			message:
				result === 'success'
					? alreadySignedIn
						? 'Already signed into this account.'
						: linked
							? 'Account connected.'
							: ''
					: linkAttempt
						? reason === 'identity_exists'
							? messages.identity_exists
							: 'Failed to connect.'
						: (messages[reason ?? ''] ?? 'Unable to complete provider sign-in.'),
			broadcast: successfulSignIn,
			alreadySignedIn,
			successfulSignIn: result === 'success' && reason === 'sign-in',
			linked,
			showLogin: result !== 'success' && !linkAttempt,
			linkAttempt
		} satisfies OAuthCallbackResult;
	}

	async function selectAccountSession(sessionId: string) {
		if (!options.authClient || state.authBusy || state.accountBusySessionId) return;
		const target = state.sessions.find((entry) => entry.sessionId === sessionId);
		if (!isOnline()) {
			if (!options.offlineStore || !target) {
				setState({ authMessage: OFFLINE_AUTH_MESSAGE });
				return;
			}
			await switchWithoutServer(target);
			return;
		}
		if (target?.active) {
			setState({ accountModalOpen: false });
			return;
		}

		const nextRequestId = beginRequest();
		setState({ authBusy: true, accountBusySessionId: sessionId, authMessage: '' });
		try {
			const response = await options.authClient.switchSession(sessionId);
			choseOnline(sessionId);
			if (!isLatest(nextRequestId)) return;
			await applyAuthResponse(response, { requestId: nextRequestId, transition: true });
			if (isLatest(nextRequestId)) {
				setState({ accountModalOpen: false });
			}
		} catch (error) {
			if (!isLatest(nextRequestId)) return;
			setState({ authMessage: getAuthErrorMessage(error, 'Unable to switch accounts.') });
		} finally {
			if (isLatest(nextRequestId)) {
				setState({ authBusy: false, accountBusySessionId: null });
			}
		}
	}

	async function useAnonymousAccount() {
		if (!options.authClient || state.authBusy || state.accountBusySessionId) return;
		if (!state.user) {
			setState({ accountModalOpen: false, authMessage: '' });
			return;
		}
		if (!isOnline() && options.offlineStore) {
			await switchWithoutServer(null);
			return;
		}

		const nextRequestId = beginRequest();
		setState({ authBusy: true, authMessage: '' });
		try {
			const response = await options.authClient.useAnonymous();
			choseOnline(null);
			if (!isLatest(nextRequestId)) return;
			await applyAuthResponse(response, { requestId: nextRequestId, transition: true });
			if (isLatest(nextRequestId)) {
				setState({ accountModalOpen: false });
			}
		} catch (error) {
			if (!isLatest(nextRequestId)) return;
			setState({ authMessage: getErrorMessage(error, 'Unable to switch to local data.') });
		} finally {
			if (isLatest(nextRequestId) && !pendingContextTransition) {
				setState({ authBusy: false });
			}
		}
	}

	async function cancelContextTransition() {
		const pending = pendingContextTransition;
		if (!pending || !pending.cancelable || pending.canceling || !options.authClient) return;

		pending.canceling = true;
		pending.abortController.abort();
		const cancelRequestId = beginRequest();
		setState({
			authBusy: true,
			contextTransition: {
				targetUser: pending.targetUser,
				canceling: true,
				errorMessage: '',
				cancelable: true
			}
		});
		await pending.loadPromise?.catch(() => undefined);
		if (!isLatest(cancelRequestId) || pendingContextTransition !== pending) return;
		try {
			const response = await restoreAuthContext(pending.previousUser);
			if (!isLatest(cancelRequestId) || pendingContextTransition !== pending) return;
			const restoredUser = response.activeSession ?? pending.previousUser;
			await options.adapter.restoreLocalContext?.(restoredUser);
			if (!isLatest(cancelRequestId) || pendingContextTransition !== pending) return;
			pendingContextTransition = null;
			setState({
				user: restoredUser,
				sessions: response.sessions,
				phase: 'ready',
				authBusy: false,
				accountBusySessionId: null,
				contextTransition: null,
				authMessage: ''
			});
			options.onAuthChanged?.(restoredUser);
			broadcastAuthSessionChanged(restoredUser);
			resubscribeToDataChanges(restoredUser);
		} catch (error) {
			if (!isLatest(cancelRequestId) || pendingContextTransition !== pending) return;
			pending.canceling = false;
			setState({
				authBusy: true,
				contextTransition: {
					targetUser: pending.targetUser,
					canceling: false,
					errorMessage: getErrorMessage(error, 'Unable to return to the previous account.'),
					cancelable: true
				}
			});
		}
	}

	async function logoutCurrentAccount() {
		if (!state.user) return;
		await logoutAccountSession(state.user.sessionId, state.user.userId);
	}

	let signOutPending = false;

	async function logoutAccountSession(sessionId: string, userId: string) {
		if (!options.authClient || state.authBusy || state.accountBusySessionId || signOutPending) {
			return;
		}
		if (options.adapter.beforeSignOut) {
			signOutPending = true;
			try {
				const proceed = await options.adapter.beforeSignOut({
					userId,
					sessionId,
					active: state.user?.userId === userId,
					online: isOnline()
				});
				if (!proceed) return;
			} finally {
				signOutPending = false;
			}
			if (!options.authClient || state.authBusy || state.accountBusySessionId) return;
		}
		if (!isOnline()) {
			if (!options.offlineStore) {
				setState({ authMessage: OFFLINE_AUTH_MESSAGE });
				return;
			}
			await signOutWithoutServer(sessionId, userId);
			return;
		}

		const nextRequestId = beginRequest();
		const previousActiveUserId = state.user?.userId ?? null;
		const wasActiveAccount = previousActiveUserId === userId;
		setState({
			authBusy: wasActiveAccount,
			accountBusySessionId: sessionId,
			authMessage: ''
		});
		try {
			const response = await options.authClient.logout({ sessionId });
			supersedePending(sessionId, wasActiveAccount);
			if (!isLatest(nextRequestId)) return;
			await options.adapter.deleteAccountData?.(userId);
			let settled = response;
			if (!wasActiveAccount && hasPendingAuthActions()) {
				setState({ sessions: state.sessions.filter((entry) => entry.sessionId !== sessionId) });
				settled = await sessionAfterPending();
				if (!isLatest(nextRequestId)) return;
			}
			broadcastAuthSessionRemoved(userId, sessionId);
			if (wasActiveAccount || settled.activeSession?.userId !== previousActiveUserId) {
				await applyAuthResponse(settled, { requestId: nextRequestId });
			} else {
				setState({ sessions: settled.sessions });
			}
		} catch (error) {
			if (!isLatest(nextRequestId)) return;
			setState({ authMessage: getAuthErrorMessage(error, 'Unable to logout.') });
		} finally {
			if (isLatest(nextRequestId)) {
				setState({
					authBusy: false,
					accountBusySessionId: null,
					accountModalOpen: state.sessions.length > 0 ? state.accountModalOpen : false
				});
			}
		}
	}

	async function refresh() {
		if (pendingContextTransition) return;
		await loadDataForUser(state.user, { setBusy: false });
	}

	async function handleAuthFailure(error: unknown) {
		if (pendingContextTransition) return true;
		if (!isUnauthorizedError(error) || !options.authClient) {
			return false;
		}

		options.onNotice?.(SESSION_EXPIRED_NOTICE);
		await refreshAuthFromBroadcast({ broadcast: true });
		return true;
	}

	async function applyAuthResponse(
		response: AuthSessionResponse,
		applyOptions: {
			broadcast?: boolean;
			requestId?: number;
			transition?: boolean;
			setBusy?: boolean;
		} = {}
	) {
		if (applyOptions.transition) {
			await transitionAuthContext(response, applyOptions);
			return;
		}

		const nextUser = response.activeSession ?? null;
		const usernameContextChanged = (state.user?.userId ?? null) !== (nextUser?.userId ?? null);
		setState({
			sessions: response.sessions,
			user: nextUser,
			displayName: nextUser?.displayName ?? '',
			displayNameDraft: nextUser?.displayName ?? '',
			...(usernameContextChanged && {
				username: null,
				usernameSlug: null,
				usernameDraft: '',
				usernameError: '',
				usernameLoadFailed: false
			}),
			authMessage: ''
		});
		options.onAuthChanged?.(nextUser);
		if (applyOptions.broadcast !== false) {
			broadcastAuthSessionChanged(nextUser);
		}
		await loadDataForUser(nextUser, {
			requestId: applyOptions.requestId,
			setBusy: applyOptions.setBusy ?? !!nextUser
		});
	}

	async function transitionAuthContext(
		response: AuthSessionResponse,
		applyOptions: { broadcast?: boolean; requestId?: number }
	) {
		const nextUser = response.activeSession ?? null;
		const previousUser = state.user;
		const previousSessions = state.sessions;
		const nextRequestId = applyOptions.requestId ?? beginRequest();
		if ((previousUser?.userId ?? null) === (nextUser?.userId ?? null)) {
			setState({
				user: nextUser,
				displayName: nextUser?.displayName ?? '',
				displayNameDraft: nextUser?.displayName ?? '',
				sessions: response.sessions,
				phase: 'ready',
				authBusy: false,
				contextTransition: null,
				authMessage: ''
			});
			options.onAuthChanged?.(nextUser);
			if (applyOptions.broadcast !== false) broadcastAuthSessionChanged(nextUser);
			return;
		}

		const pending: NonNullable<typeof pendingContextTransition> = {
			previousUser,
			targetUser: nextUser,
			abortController: new AbortController(),
			loadPromise: null,
			cancelable: true,
			canceling: false
		};
		pendingContextTransition = pending;
		unsubscribeDataChanges?.();
		unsubscribeDataChanges = null;
		setState({
			sessions: response.sessions,
			phase: 'loading-data',
			authBusy: true,
			authMessage: '',
			contextTransition: {
				targetUser: nextUser,
				canceling: false,
				errorMessage: '',
				cancelable: true
			}
		});

		try {
			const loadPromise = nextUser
				? options.adapter.loadAccount(nextUser, { signal: pending.abortController.signal })
				: options.adapter.loadAnonymous({ signal: pending.abortController.signal });
			pending.loadPromise = loadPromise;
			const data = await loadPromise;
			if (!isLatest(nextRequestId) || pendingContextTransition !== pending) return;
			pendingContextTransition = null;
			setState({
				user: nextUser,
				displayName: nextUser?.displayName ?? '',
				displayNameDraft: nextUser?.displayName ?? '',
				username: null,
				usernameSlug: null,
				usernameDraft: '',
				usernameError: '',
				usernameLoadFailed: false,
				data,
				phase: 'ready',
				authBusy: false,
				authMessage: '',
				contextTransition: null
			});
			options.onAuthChanged?.(nextUser);
			if (applyOptions.broadcast !== false) broadcastAuthSessionChanged(nextUser);
			resubscribeToDataChanges(nextUser);
			options.adapter.onLoaded?.({
				user: nextUser,
				data,
				pulledRemoteChanges: hasPulledRemoteChanges(data)
			});
		} catch {
			if (!isLatest(nextRequestId) || pendingContextTransition !== pending) return;
			try {
				const restored = await restoreAuthContext(previousUser);
				if (!isLatest(nextRequestId) || pendingContextTransition !== pending) return;
				const restoredUser = restored.activeSession ?? previousUser;
				await options.adapter.restoreLocalContext?.(restoredUser);
				if (!isLatest(nextRequestId) || pendingContextTransition !== pending) return;
				pendingContextTransition = null;
				setState({
					user: restoredUser,
					sessions: restored.sessions,
					phase: 'ready',
					authBusy: false,
					accountBusySessionId: null,
					contextTransition: null,
					authMessage: ''
				});
				options.onAuthChanged?.(restoredUser);
				broadcastAuthSessionChanged(restoredUser);
				resubscribeToDataChanges(restoredUser);
				options.onNotice?.('error loading context');
			} catch {
				if (!isLatest(nextRequestId) || pendingContextTransition !== pending) return;
				try {
					await options.adapter.restoreLocalContext?.(previousUser);
				} catch {
					// Keep the prior in-memory data visible if local restoration also fails.
				}
				if (!isLatest(nextRequestId) || pendingContextTransition !== pending) return;
				pendingContextTransition = null;
				setState({
					user: previousUser,
					sessions: previousSessions,
					phase: state.data === null ? 'error' : 'ready',
					authBusy: false,
					contextTransition: null,
					authMessage: ''
				});
				options.onAuthChanged?.(previousUser);
				broadcastAuthSessionChanged(previousUser);
				resubscribeToDataChanges(previousUser);
				options.onNotice?.('error loading context');
			}
		}
	}

	function restoreAuthContext(user: AuthSessionSummary | null) {
		if (!options.authClient) {
			return Promise.reject(new Error('Sync is not configured.'));
		}
		// Offline nothing reached the server, so there is nothing to undo there.
		if (!isOnline() && options.offlineStore) return Promise.resolve(localAuthResponse(user));
		return user
			? options.authClient.switchSession(user.sessionId)
			: options.authClient.useAnonymous();
	}

	async function loadDataForUser(
		user: AuthSessionSummary | null,
		loadOptions: { requestId?: number; setBusy?: boolean; clearMessage?: boolean } = {}
	) {
		const nextRequestId = loadOptions.requestId ?? beginRequest();
		if (loadOptions.setBusy) {
			setState({ authBusy: true });
		}
		setState({
			user,
			displayName: user?.displayName ?? '',
			displayNameDraft: user?.displayName ?? '',
			phase: 'loading-data'
		});
		options.onAuthChanged?.(user);
		resubscribeToDataChanges(user);

		try {
			const data = user
				? await options.adapter.loadAccount(user)
				: await options.adapter.loadAnonymous();
			if (!isLatest(nextRequestId)) return;
			setState({
				user,
				data,
				phase: 'ready',
				authBusy: false,
				...(loadOptions.clearMessage === false ? {} : { authMessage: '' })
			});
			options.adapter.onLoaded?.({ user, data, pulledRemoteChanges: hasPulledRemoteChanges(data) });
		} catch (error) {
			if (!isLatest(nextRequestId)) return;
			setState({
				phase: 'error',
				authBusy: false,
				authMessage: getErrorMessage(
					error,
					user ? 'Unable to load account data.' : 'Unable to load local data.'
				)
			});
		}
	}

	function resubscribeToDataChanges(user: AuthSessionSummary | null) {
		unsubscribeDataChanges?.();
		unsubscribeDataChanges = null;
		const unsubscribe = options.adapter.subscribeToDataChanges?.(
			{ userId: user?.userId ?? null },
			() => {
				void refresh();
			}
		);
		unsubscribeDataChanges = unsubscribe ?? null;
	}

	function openAuthChannel() {
		openSameOriginAuthChannel();
		openRelayAuthChannel();
	}

	function openSameOriginAuthChannel() {
		if (typeof BroadcastChannel === 'undefined') return;
		authChannel?.close();
		authChannel = new BroadcastChannel(options.channelName ?? DEFAULT_CHANNEL_NAME);
		authChannel.onmessage = (event) => {
			handleAuthBroadcastMessage(event.data);
		};
	}

	function openRelayAuthChannel() {
		if (options.webAppUrl) return;
		if (!options.authClient || typeof document === 'undefined' || typeof window === 'undefined') {
			return;
		}

		const relayUrl = options.authClient.getBroadcastRelayUrl();
		relayOrigin = new URL(relayUrl).origin;
		relayReady = false;
		relayQueue.length = 0;
		relayFrame?.remove();
		relayFrame = document.createElement('iframe');
		relayFrame.src = relayUrl;
		relayFrame.title = 'auth relay';
		relayFrame.hidden = true;
		relayFrame.setAttribute('aria-hidden', 'true');
		relayFrame.style.display = 'none';
		relayFrame.addEventListener('load', () => {
			relayReady = true;
			flushRelayQueue();
		});
		window.addEventListener('message', handleRelayWindowMessage);
		document.body.appendChild(relayFrame);
	}

	function broadcastAuthSessionChanged(user: AuthSessionSummary | null) {
		postAuthBroadcast({
			type: 'auth-session-updated',
			sourceTabId: tabId,
			userId: user?.userId ?? null,
			sessionId: user?.sessionId ?? null,
			...(options.appName && { app: options.appName }),
			...(chosenAt !== null && { chosenAt })
		});
	}

	function broadcastAuthSessionRemoved(userId: string, sessionId: string) {
		postAuthBroadcast({
			type: 'auth-session-removed',
			sourceTabId: tabId,
			userId,
			sessionId
		});
	}

	function postAuthBroadcast(message: AccountBroadcastMessage) {
		authChannel?.postMessage(message);
		postRelayMessage(message);
	}

	function postRelayMessage(message: AccountBroadcastMessage) {
		if (!relayFrame?.contentWindow || !relayOrigin || !relayReady) {
			relayQueue.push(message);
			return;
		}

		relayFrame.contentWindow.postMessage({ source: AUTH_RELAY_SOURCE, message }, relayOrigin);
	}

	function flushRelayQueue() {
		const queued = relayQueue.splice(0);
		for (const message of queued) {
			postRelayMessage(message);
		}
	}

	function handleRelayWindowMessage(event: MessageEvent) {
		if (!relayOrigin || event.origin !== relayOrigin) {
			return;
		}

		const data = event.data as { source?: unknown; message?: unknown } | null;
		if (!data || data.source !== AUTH_RELAY_SOURCE) {
			return;
		}

		handleAuthBroadcastMessage(data.message);
	}

	function handleAuthBroadcastMessage(value: unknown) {
		const message = readAccountBroadcastMessage(value);
		if (!message || message.sourceTabId === tabId) {
			return;
		}

		supersedeQueuedSwitch(message);
		const currentUserId = state.user?.userId ?? null;
		const currentSessionId = state.user?.sessionId ?? null;
		if (message.type === 'auth-session-updated') {
			if (message.userId === currentUserId && message.sessionId === currentSessionId) {
				return;
			}
			void refreshAuthFromBroadcast({ broadcast: false });
			return;
		}

		if (message.userId === currentUserId || message.sessionId === currentSessionId) {
			void refreshAuthFromBroadcast({ broadcast: false });
			return;
		}

		setState({
			sessions: state.sessions.filter((session) => session.sessionId !== message.sessionId)
		});
	}

	async function refreshAuthFromBroadcast(
		optionsOverride: { broadcast: boolean } = { broadcast: false }
	) {
		if (!options.authClient) return;
		const supersededTransition = pendingContextTransition;
		if (supersededTransition) {
			supersededTransition.abortController.abort();
			pendingContextTransition = null;
			setState({ contextTransition: null, accountBusySessionId: null });
		}
		const nextRequestId = beginRequest();
		try {
			// Offline, the tab that changed the account left what it knew on this device.
			const response =
				!isOnline() && options.offlineStore ? readLocalAuthResponse() : await sessionAfterPending();
			await applyAuthResponse(response, {
				broadcast: optionsOverride.broadcast,
				requestId: nextRequestId
			});
		} catch (error) {
			if (supersededTransition && isLatest(nextRequestId)) {
				setState({
					phase: state.data === null ? 'error' : 'ready',
					authBusy: false,
					accountBusySessionId: null,
					authMessage: getErrorMessage(error, 'Unable to refresh account session.')
				});
			}
		}
	}

	/** The accounts this device knows, with `user` as the active one. */
	function localAuthResponse(user: AuthSessionSummary | null): AuthSessionResponse {
		const sessions = state.sessions.map((entry) => ({
			...entry,
			active: !!user && entry.sessionId === user.sessionId
		}));
		return {
			activeSession: user ? { ...user, active: true } : null,
			sessions
		};
	}

	function knownSessions(initialUser: AuthSessionSummary | null) {
		const stored = options.offlineStore?.readSessions() ?? null;
		if (!stored) return initialUser ? [initialUser] : [];
		// The tab's own account is always in the list, and is the active one.
		const others = stored.filter((entry) => entry.sessionId !== initialUser?.sessionId);
		return [
			...(initialUser ? [{ ...initialUser, active: true }] : []),
			...others.map((entry) => ({ ...entry, active: false }))
		];
	}

	function readLocalAuthResponse(): AuthSessionResponse {
		const sessions = options.offlineStore?.readSessions() ?? state.sessions;
		return {
			activeSession: sessions.find((entry) => entry.active) ?? null,
			sessions
		};
	}

	/**
	 * Changes the account this device shows without asking the server. The server learns of it
	 * when the connection returns, before it is asked who is active.
	 */
	async function switchWithoutServer(target: AuthSessionSummary | null) {
		const store = options.offlineStore!;
		const nextRequestId = beginRequest();
		store.writePending({
			...store.readPending(),
			switchTo: target?.sessionId ?? 'anonymous',
			switchQueuedAt: Date.now()
		});
		setState({ authBusy: true, accountBusySessionId: target?.sessionId ?? null, authMessage: '' });
		try {
			await applyAuthResponse(localAuthResponse(target), {
				requestId: nextRequestId,
				transition: true
			});
			if (isLatest(nextRequestId)) setState({ accountModalOpen: false });
		} catch (error) {
			if (!isLatest(nextRequestId)) return;
			setState({ authMessage: getAuthErrorMessage(error, 'Unable to switch accounts.') });
		} finally {
			if (isLatest(nextRequestId)) setState({ authBusy: false, accountBusySessionId: null });
		}
	}

	/** Removes an account from this device now and ends its session on the server later. */
	async function signOutWithoutServer(sessionId: string, userId: string) {
		const store = options.offlineStore!;
		const nextRequestId = beginRequest();
		const wasActive = state.user?.userId === userId;
		const pending = store.readPending();
		store.writePending({
			...pending,
			signOuts: [...pending.signOuts, { sessionId, userId }]
		});
		const remaining = state.sessions.filter((entry) => entry.sessionId !== sessionId);
		setState({ authBusy: wasActive, accountBusySessionId: sessionId, authMessage: '' });
		try {
			await options.adapter.deleteAccountData?.(userId);
			broadcastAuthSessionRemoved(userId, sessionId);
			if (wasActive) {
				const next = remaining[0] ?? null;
				store.writePending({
					...store.readPending(),
					switchTo: next?.sessionId ?? 'anonymous',
					switchQueuedAt: Date.now()
				});
				setState({ sessions: remaining });
				await applyAuthResponse(
					{
						activeSession: next ? { ...next, active: true } : null,
						sessions: remaining.map((entry) => ({
							...entry,
							active: entry.sessionId === next?.sessionId
						}))
					},
					{ requestId: nextRequestId }
				);
			} else {
				setState({ sessions: remaining });
			}
		} catch (error) {
			if (!isLatest(nextRequestId)) return;
			setState({ authMessage: getAuthErrorMessage(error, 'Unable to sign out.') });
		} finally {
			if (isLatest(nextRequestId)) {
				setState({
					authBusy: false,
					accountBusySessionId: null,
					accountModalOpen: state.sessions.length > 0 ? state.accountModalOpen : false
				});
			}
		}
	}

	let flushingPending = false;

	/**
	 * Drops what an online action that succeeded made out of date: a queued sign-out of the same
	 * session and, when the action changed the server's active account on purpose or ended the
	 * session a queued switch names, that switch.
	 */
	function supersedePending(sessionId: string | null, switched: boolean) {
		const store = options.offlineStore;
		if (!store) return;
		const pending = store.readPending();
		const signOuts = pending.signOuts.filter((entry) => entry.sessionId !== sessionId);
		const switchTo = switched || pending.switchTo === sessionId ? null : pending.switchTo;
		if (signOuts.length === pending.signOuts.length && switchTo === pending.switchTo) return;
		store.writePending(
			switchTo === null
				? { switchTo, signOuts }
				: { switchTo, switchQueuedAt: pending.switchQueuedAt, signOuts }
		);
	}

	/** A sign-in or switch made here online: newer than what was queued, and told to other apps. */
	function choseOnline(sessionId: string | null) {
		supersedePending(sessionId, true);
		chosenAt = Date.now();
	}

	/**
	 * Another app's sign-in or switch replaces a switch this app queued offline, when it is known
	 * to have come later. Only the queued switch goes; queued sign-outs stay. Offline, every tab
	 * that hears it follows the server once back, whichever tab dropped the shared queued switch.
	 */
	function supersedeQueuedSwitch(message: AccountBroadcastMessage) {
		const store = options.offlineStore;
		if (!store || !options.appName || message.type !== 'auth-session-updated') return;
		if (!message.app || message.app === options.appName || message.chosenAt === undefined) return;
		const pending = store.readPending();
		if (pending.switchTo !== null) {
			if (pending.switchQueuedAt === undefined || message.chosenAt <= pending.switchQueuedAt)
				return;
			store.writePending({ switchTo: null, signOuts: pending.signOuts });
		}
		if (!isOnline()) followServerOnReturn = true;
	}

	/** Sends the switches and sign-outs made offline. Returns whether there was anything to send. */
	async function flushPendingAuthActions() {
		const store = options.offlineStore;
		const client = options.authClient;
		if (!store || !client || !isOnline() || flushingPending) return false;
		const pending = store.readPending();
		if (!pending.switchTo && pending.signOuts.length === 0) return false;
		flushingPending = true;
		try {
			// A session that is already gone on the server needs no further sign-out or switch.
			const settled = (error: unknown) => {
				const status = (error as { status?: unknown } | null)?.status;
				if (status === 401 || status === 403 || status === 404) return;
				throw error;
			};
			for (const entry of pending.signOuts) {
				await client.logout({ sessionId: entry.sessionId }).catch(settled);
			}
			if (pending.switchTo === 'anonymous') await client.useAnonymous().catch(settled);
			else if (pending.switchTo) await client.switchSession(pending.switchTo).catch(settled);
			store.writePending({ switchTo: null, signOuts: [] });
			return true;
		} catch {
			// Still offline or the server is busy: they stay queued for the next attempt.
			return false;
		} finally {
			flushingPending = false;
		}
	}

	function hasPendingAuthActions() {
		const pending = options.offlineStore?.readPending();
		return !!pending && (pending.switchTo !== null || pending.signOuts.length > 0);
	}

	/**
	 * Who is signed in: what the server says once it has every switch and sign-out made offline,
	 * and what this device says while one of them cannot be sent yet.
	 */
	async function sessionAfterPending(): Promise<AuthSessionResponse> {
		await flushPendingAuthActions();
		const pending = options.offlineStore?.readPending();
		if (pending?.switchTo) return readLocalAuthResponse();
		const response = await options.authClient!.getSession();
		if (!pending?.signOuts.length) return response;
		const signedOut = new Set(pending.signOuts.map((entry) => entry.sessionId));
		if (response.activeSession && signedOut.has(response.activeSession.sessionId)) {
			return readLocalAuthResponse();
		}
		return {
			activeSession: response.activeSession,
			sessions: response.sessions.filter((entry) => !signedOut.has(entry.sessionId))
		};
	}

	async function connectionReturned() {
		const follow = followServerOnReturn;
		followServerOnReturn = false;
		if ((await flushPendingAuthActions()) || follow) {
			await refreshAuthFromBroadcast({ broadcast: false });
		}
	}

	function beginRequest() {
		chosenAt = null;
		requestId += 1;
		return requestId;
	}

	function isLatest(nextRequestId: number) {
		return !destroyed && requestId === nextRequestId;
	}

	function startResendCooldown() {
		stopResendCooldown();
		setState({ resendCooldownRemaining: resendCooldownSeconds });
		resendCooldownInterval = setInterval(() => {
			const nextRemaining = Math.max(0, state.resendCooldownRemaining - 1);
			setState({ resendCooldownRemaining: nextRemaining });
			if (nextRemaining === 0) {
				stopResendCooldown();
			}
		}, 1000);
	}

	function stopResendCooldown() {
		if (resendCooldownInterval) {
			clearInterval(resendCooldownInterval);
			resendCooldownInterval = null;
		}
		if (state.resendCooldownRemaining !== 0) {
			setState({ resendCooldownRemaining: 0 });
		}
	}

	function triggerOtpShake() {
		setState({ otpShake: false });
		const frame =
			typeof requestAnimationFrame === 'function'
				? requestAnimationFrame
				: (callback: FrameRequestCallback) => setTimeout(callback, 0);
		frame(() => {
			setState({ otpShake: true });
			setTimeout(() => {
				if (!destroyed) {
					setState({ otpShake: false });
				}
			}, 300);
		});
	}

	function destroy() {
		destroyed = true;
		loginLookupAbortController?.abort();
		loginLookupAbortController = null;
		pendingContextTransition?.abortController.abort();
		pendingContextTransition = null;
		waitingOAuth?.abort();
		stopResendCooldown();
		unsubscribeDataChanges?.();
		unsubscribeDataChanges = null;
		authChannel?.close();
		authChannel = null;
		if (typeof window !== 'undefined') {
			window.removeEventListener('message', handleRelayWindowMessage);
		}
		relayFrame?.remove();
		relayFrame = null;
		relayOrigin = null;
		relayReady = false;
		relayQueue.length = 0;
		subscribers.clear();
	}

	return {
		subscribe,
		getState,
		initialize,
		openLoginFlow,
		openLoginOrAccountList,
		closeLoginModal,
		closeAccountModal,
		submitLogin,
		verifyOtpCode,
		resendOtpCode,
		backToEmail,
		startOAuthSignIn,
		openConnectedAccounts,
		closeConnectedAccounts,
		connectOAuthProvider,
		changeEmail,
		unlinkOAuthIdentity,
		saveDisplayName,
		setDisplayNameDraft,
		saveUsername,
		setUsernameDraft,
		cancelDisplayNameEdit,
		selectAccountSession,
		useAnonymousAccount,
		cancelContextTransition,
		logoutAccountSession,
		logoutCurrentAccount,
		refresh,
		connectionReturned,
		handleAuthFailure,
		destroy
	};
}

function createTabId() {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}

	return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function defaultGetErrorMessage(error: unknown, fallback: string) {
	return error instanceof Error && error.message ? error.message : fallback;
}

function readAccountBroadcastMessage(value: unknown): AccountBroadcastMessage | null {
	if (!value || typeof value !== 'object') {
		return null;
	}

	const record = value as Record<string, unknown>;
	if (record.type === 'auth-session-updated') {
		return typeof record.sourceTabId === 'string' &&
			(typeof record.userId === 'string' || record.userId === null) &&
			(typeof record.sessionId === 'string' || record.sessionId === null)
			? {
					type: 'auth-session-updated',
					sourceTabId: record.sourceTabId,
					userId: record.userId,
					sessionId: record.sessionId,
					...(typeof record.app === 'string' && { app: record.app }),
					...(typeof record.chosenAt === 'number' &&
						Number.isFinite(record.chosenAt) && { chosenAt: record.chosenAt })
				}
			: null;
	}

	if (record.type === 'auth-session-removed') {
		return typeof record.sourceTabId === 'string' &&
			typeof record.userId === 'string' &&
			typeof record.sessionId === 'string'
			? {
					type: 'auth-session-removed',
					sourceTabId: record.sourceTabId,
					userId: record.userId,
					sessionId: record.sessionId
				}
			: null;
	}

	return null;
}

function hasPulledRemoteChanges(value: unknown) {
	return (
		typeof value === 'object' &&
		value !== null &&
		'pulledRemoteChanges' in value &&
		(value as { pulledRemoteChanges?: unknown }).pulledRemoteChanges === true
	);
}
