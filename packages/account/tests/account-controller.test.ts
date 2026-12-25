import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthClient, AuthSessionResponse, AuthSessionSummary } from '@ez/auth';
import {
	createAccountDataController,
	type AccountDataAdapter,
	type OfflineAuthStore,
	type PendingAuthActions
} from '../src/index.ts';

const userA = createSession('session-a', 'user-a', true);
const userB = createSession('session-b', 'user-b', false);

test('initializes anonymous data without an auth client', async () => {
	const adapter = createDataAdapter();
	const account = createAccountDataController({ authClient: null, adapter });

	await account.initialize();

	assert.equal(account.getState().user, null);
	assert.equal(account.getState().data, 'anonymous');
	assert.equal(account.getState().phase, 'ready');
	account.destroy();
});

test('initializes authenticated data from the active session', async () => {
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	const adapter = createDataAdapter();
	const account = createAccountDataController({
		authClient: auth,
		adapter,
		isOnline: () => true,
		channelName: 'account-controller-init-active'
	});

	await account.initialize();

	assert.equal(account.getState().user?.userId, 'user-a');
	assert.equal(account.getState().data, 'account:user-a');
	assert.deepEqual(adapter.loads, ['anonymous', 'account:user-a']);
	account.destroy();
});

test('confirms a different existing account discovered during initialization', async () => {
	const activeB = { ...userB, active: true };
	const auth = createAuthClient({ activeSession: activeB, sessions: [userA, activeB] });
	let finishAccountLoad!: (value: string) => void;
	const adapter = createDataAdapter();
	adapter.loadAccount = (user) => {
		if (user.userId === 'user-b') {
			return new Promise((resolve) => {
				finishAccountLoad = resolve;
			});
		}
		return Promise.resolve(`account:${user.userId}`);
	};
	const account = createAccountDataController({
		authClient: auth,
		adapter,
		channelName: 'account-controller-init-transition'
	});
	const initialization = account.initialize({ initialUser: userA });

	await waitFor(() => account.getState().contextTransition !== null);
	assert.equal(account.getState().user?.userId, 'user-a');
	assert.equal(account.getState().contextTransition?.targetUser?.userId, 'user-b');

	finishAccountLoad('account:user-b');
	await initialization;
	assert.equal(account.getState().user?.userId, 'user-b');
	account.destroy();
});

test('shows the account ownership error after a rejected OAuth link', async () => {
	const originalWindow = globalThis.window;
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: {
			location: {
				href: 'https://app.example.test/?oauth=error&oauth_reason=identity_exists&oauth_intent=link'
			},
			history: { state: null, replaceState() {} },
			addEventListener() {},
			removeEventListener() {}
		}
	});
	const notices: string[] = [];
	const account = createAccountDataController({
		authClient: createAuthClient({ activeSession: userA, sessions: [userA] }),
		adapter: createDataAdapter(),
		onNotice: (message) => notices.push(message),
		channelName: 'account-controller-oauth-link-conflict'
	});

	try {
		await account.initialize({ initialUser: userA });
		assert.equal(account.getState().connectedAccountsOpen, true);
		assert.equal(account.getState().authMessage, '');
		assert.deepEqual(notices, ['This account is linked to another account.']);
	} finally {
		account.destroy();
		Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
	}
});

test('opens login flow and surfaces login request failures', async () => {
	const auth = createAuthClient({
		activeSession: null,
		sessions: [],
		loginError: new Error('Failed to fetch.')
	});
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });

	account.openLoginFlow();
	await account.submitLogin('user@example.com');

	assert.equal(account.getState().loginModalOpen, true);
	assert.equal(account.getState().loginStep, 'email');
	assert.equal(account.getState().authMessage, 'Failed to fetch.');
	account.destroy();
});

test('opens login flow after an empty saved-session lookup', async () => {
	const account = createAccountDataController({
		authClient: createAuthClient({ activeSession: null, sessions: [] }),
		adapter: createDataAdapter()
	});

	await account.openLoginOrAccountList();

	assert.equal(account.getState().loginModalOpen, true);
	assert.equal(account.getState().authBusy, false);
	account.destroy();
});

test('opens the login modal immediately while offline without looking up accounts', async () => {
	const auth = createAuthClient({ activeSession: null, sessions: [] });
	let lookupCount = 0;
	const getAccounts = auth.getAccounts;
	if (getAccounts) {
		auth.getAccounts = async (...args) => {
			lookupCount += 1;
			return getAccounts(...args);
		};
	}
	const account = createAccountDataController({
		authClient: auth,
		adapter: createDataAdapter(),
		isOnline: () => false
	});

	await account.openLoginOrAccountList();
	assert.equal(account.getState().loginModalOpen, true);
	assert.equal(
		account.getState().authMessage,
		"You're offline. Connect to the internet to continue."
	);
	assert.equal(lookupCount, 0);
	account.destroy();
});

test('keeps the offline login message when local startup hydration finishes afterward', async () => {
	let finishLocalLoad!: (value: string) => void;
	const adapter = createDataAdapter();
	adapter.loadAnonymous = () =>
		new Promise((resolve) => {
			finishLocalLoad = resolve;
		});
	const account = createAccountDataController({
		authClient: createAuthClient({ activeSession: null, sessions: [] }),
		adapter,
		isOnline: () => false
	});
	const initialization = account.initialize();

	await account.openLoginOrAccountList();
	finishLocalLoad('anonymous');
	await initialization;

	assert.equal(account.getState().loginModalOpen, true);
	assert.equal(
		account.getState().authMessage,
		"You're offline. Connect to the internet to continue."
	);
	account.destroy();
});

test('offline OAuth sign-in leaves the login modal open without starting provider auth', async () => {
	const auth = createAuthClient({ activeSession: null, sessions: [] });
	let startCount = 0;
	auth.getOAuthStartUrl = async () => {
		startCount += 1;
		return 'https://provider.example/oauth';
	};
	const account = createAccountDataController({
		authClient: auth,
		adapter: createDataAdapter(),
		isOnline: () => false
	});

	account.openLoginFlow();
	account.startOAuthSignIn('github');

	assert.equal(account.getState().loginModalOpen, true);
	assert.equal(
		account.getState().authMessage,
		"You're offline. Connect to the internet to continue."
	);
	assert.equal(startCount, 0);
	account.destroy();
});

test('offline startup loads cached account data without requesting a remote session', async () => {
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	let sessionLookupCount = 0;
	auth.getSession = async () => {
		sessionLookupCount += 1;
		throw new Error('Network unavailable.');
	};
	const adapter = createDataAdapter();
	const account = createAccountDataController({
		authClient: auth,
		adapter,
		isOnline: () => false
	});

	await account.initialize({ initialUser: userA });

	assert.equal(sessionLookupCount, 0);
	assert.deepEqual(adapter.loads, ['account:user-a']);
	assert.equal(account.getState().user?.userId, 'user-a');
	assert.equal(account.getState().phase, 'ready');
	assert.equal(account.getState().authBusy, false);
	account.destroy();
});

test('preserves cached identity when an online session refresh fails transiently', async () => {
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	auth.getSession = async () => {
		throw new Error('Session refresh temporarily unavailable.');
	};
	const adapter = createDataAdapter();
	const account = createAccountDataController({
		authClient: auth,
		adapter,
		isOnline: () => true
	});

	await account.initialize({ initialUser: userA });

	assert.equal(account.getState().user?.userId, 'user-a');
	assert.equal(account.getState().data, 'account:user-a');
	assert.equal(account.getState().phase, 'ready');
	assert.equal(account.getState().authMessage, '');
	assert.deepEqual(adapter.loads, ['account:user-a']);
	account.destroy();
});

test('clears cached identity after the server confirms the session is invalid', async () => {
	const activeUser = { ...userA, active: false };
	const auth = createAuthClient({ activeSession: null, sessions: [activeUser] });
	const adapter = createDataAdapter();
	const account = createAccountDataController({ authClient: auth, adapter });

	await account.initialize({ initialUser: userA });

	assert.equal(account.getState().user, null);
	assert.equal(account.getState().data, 'anonymous');
	assert.deepEqual(adapter.loads, ['account:user-a', 'anonymous']);
	account.destroy();
});

test('pending startup session lookup does not block login interactions', async () => {
	let resolveSession!: (response: AuthSessionResponse) => void;
	const auth = createAuthClient({ activeSession: null, sessions: [] });
	auth.getSession = () =>
		new Promise((resolve) => {
			resolveSession = resolve;
		});
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });
	const initialization = account.initialize();
	await waitFor(() => resolveSession !== undefined);

	assert.equal(account.getState().authBusy, false);
	account.openLoginFlow();
	assert.equal(account.getState().loginModalOpen, true);
	assert.equal(account.getState().authBusy, false);

	resolveSession({ activeSession: null, sessions: [] });
	await initialization;
	account.destroy();
});

test('loads connected identities and refreshes them after disconnecting one', async () => {
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	const remainingIdentity = {
		id: 'email-identity',
		provider: 'email',
		displayName: 'user-a',
		email: 'user-a@example.com',
		createdAt: null
	};
	let unlinkIdentityId = '';
	auth.getIdentities = async () => ({
		identities: [
			remainingIdentity,
			{
				id: 'github-identity',
				provider: 'github',
				displayName: 'user-a',
				email: 'user-a@example.com',
				createdAt: null
			}
		]
	});
	auth.unlinkIdentity = async (identityId) => {
		unlinkIdentityId = identityId;
		return { identities: [remainingIdentity] };
	};
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });

	await account.initialize();
	assert.equal(account.getState().displayName, userA.displayName);
	await account.openConnectedAccounts();
	assert.equal(account.getState().connectedAccountsOpen, true);
	assert.equal(account.getState().identitiesLoading, false);
	assert.deepEqual(
		account.getState().identities.map(({ provider }) => provider),
		['email', 'github']
	);

	await account.unlinkOAuthIdentity('github-identity');
	assert.equal(unlinkIdentityId, 'github-identity');
	assert.deepEqual(account.getState().identities, [remainingIdentity]);
	assert.equal(account.getState().displayName, userA.displayName);
	assert.equal(account.getState().identityBusyId, null);
	account.destroy();
});

test('connected identity request failures leave the modal open and show a notice', async () => {
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	auth.getIdentities = async () => {
		throw new Error('Identity service unavailable.');
	};
	const notices: string[] = [];
	const account = createAccountDataController({
		authClient: auth,
		adapter: createDataAdapter(),
		onNotice: (message) => notices.push(message)
	});

	await account.initialize();
	await account.openConnectedAccounts();

	assert.equal(account.getState().connectedAccountsOpen, true);
	assert.equal(account.getState().identitiesLoading, false);
	assert.equal(account.getState().connectedAccountsError, 'Identity service unavailable.');
	assert.equal(account.getState().authMessage, '');
	assert.deepEqual(notices, ['Identity service unavailable.']);
	account.destroy();
});

test('opening profile offline keeps a retryable in-dialog error', async () => {
	let online = false;
	let identityRequests = 0;
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	auth.getIdentities = async () => {
		identityRequests += 1;
		return { identities: [] };
	};
	const account = createAccountDataController({
		authClient: auth,
		adapter: createDataAdapter(),
		isOnline: () => online
	});

	await account.initialize({ initialUser: userA });
	await account.openConnectedAccounts();
	assert.equal(account.getState().connectedAccountsOpen, true);
	assert.equal(
		account.getState().connectedAccountsError,
		"You're offline. Connect to the internet to continue."
	);
	assert.equal(identityRequests, 0);

	online = true;
	await account.openConnectedAccounts();
	assert.equal(identityRequests, 1);
	assert.equal(account.getState().connectedAccountsError, '');
	account.destroy();
});

test('display name loads from cached session and saves without changing auth username', async () => {
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	auth.getIdentities = async () => ({
		identities: [
			{
				id: 'github-identity',
				provider: 'github',
				displayName: 'taylor-dev',
				email: 'user-a@example.com',
				createdAt: null
			}
		]
	});
	auth.getProfile = async () => ({ displayName: 'taylor-dev', customDisplayName: null });
	let savedName = '';
	auth.updateProfile = async (displayName) => {
		savedName = displayName;
		return { displayName, customDisplayName: displayName };
	};
	const notices: string[] = [];
	const account = createAccountDataController({
		authClient: auth,
		adapter: createDataAdapter(),
		onNotice: (message) => notices.push(message)
	});

	await account.initialize();
	assert.equal(account.getState().displayName, userA.displayName);
	await account.openConnectedAccounts();
	assert.equal(account.getState().displayName, 'taylor-dev');
	assert.equal(account.getState().displayNameDraft, 'taylor-dev');

	account.setDisplayNameDraft('Discard this');
	account.cancelDisplayNameEdit();
	assert.equal(account.getState().displayNameDraft, 'taylor-dev');

	account.setDisplayNameDraft('Taylor');
	await account.saveDisplayName();
	assert.equal(savedName, 'Taylor');
	assert.equal(account.getState().displayName, 'Taylor');
	assert.equal(account.getState().user?.username, userA.username);
	assert.equal(account.getState().user?.displayName, 'Taylor');
	assert.equal(account.getState().sessions[0]?.username, userA.username);
	assert.equal(account.getState().sessions[0]?.displayName, 'Taylor');
	assert.equal(account.getState().connectedAccountsOpen, false);
	assert.deepEqual(notices, ['Profile saved']);
	account.destroy();
});

test('profiles without the public username opt-in never show or load a username', async () => {
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	auth.getIdentities = async () => ({ identities: [] });
	delete auth.getUsername;
	delete auth.updateUsername;
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });
	try {
		await account.initialize();
		await account.openConnectedAccounts();
		assert.equal(account.getState().usernameEnabled, false);
		assert.equal(account.getState().username, null);
		await account.saveUsername();
		assert.equal(account.getState().usernameSaving, false);
	} finally {
		account.destroy();
	}
});

test('public username claims remain separate from display names and surface global conflicts', async () => {
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	auth.getIdentities = async () => ({ identities: [] });
	auth.getUsername = async () => ({ username: null, usernameSlug: null });
	let submitted = '';
	auth.updateUsername = async (username) => {
		submitted = username;
		return { username, usernameSlug: 'bob-marley' };
	};
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });
	assert.equal(account.getState().usernameEnabled, true);
	await account.initialize();
	await account.openConnectedAccounts();
	assert.equal(account.getState().username, null);
	account.setUsernameDraft('Bob Marley');
	await account.saveUsername();
	assert.equal(submitted, 'Bob Marley');
	assert.equal(account.getState().username, 'Bob Marley');
	assert.equal(account.getState().usernameSlug, 'bob-marley');
	assert.equal(account.getState().displayName, userA.displayName);
	assert.equal(account.getState().connectedAccountsOpen, true);

	auth.updateUsername = async () => {
		throw new Error('That username is already taken. Choose another.');
	};
	account.setUsernameDraft('Bob Marley');
	await account.saveUsername();
	assert.equal(account.getState().usernameError, 'That username is already taken. Choose another.');
	assert.equal(account.getState().username, 'Bob Marley');
	account.destroy();
});

test('a failed username read keeps the claimed username and blocks new claims until retried', async () => {
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	auth.getIdentities = async () => ({ identities: [] });
	let failRead = false;
	auth.getUsername = async () => {
		if (failRead) throw new Error('Service unavailable');
		return { username: 'Bob Marley', usernameSlug: 'bob-marley' };
	};
	let claims = 0;
	auth.updateUsername = async (username) => {
		claims += 1;
		return { username, usernameSlug: 'other' };
	};
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });
	try {
		await account.initialize();
		await account.openConnectedAccounts();
		assert.equal(account.getState().usernameSlug, 'bob-marley');

		failRead = true;
		await account.openConnectedAccounts();
		assert.equal(account.getState().username, 'Bob Marley');
		assert.equal(account.getState().usernameSlug, 'bob-marley');
		assert.equal(account.getState().usernameLoadFailed, true);
		assert.notEqual(account.getState().usernameError, '');
		account.setUsernameDraft('Someone Else');
		await account.saveUsername();
		assert.equal(claims, 0);
		assert.equal(account.getState().usernameDraft, 'Bob Marley');

		failRead = false;
		await account.openConnectedAccounts();
		assert.equal(account.getState().usernameLoadFailed, false);
		assert.equal(account.getState().usernameError, '');
	} finally {
		account.destroy();
	}
});

test('a username read that fails on first open does not invite a claim', async () => {
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	auth.getIdentities = async () => ({ identities: [] });
	auth.getUsername = async () => {
		throw new Error('Service unavailable');
	};
	let claims = 0;
	auth.updateUsername = async (username) => {
		claims += 1;
		return { username, usernameSlug: 'claimed' };
	};
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });
	try {
		await account.initialize();
		await account.openConnectedAccounts();
		assert.equal(account.getState().usernameLoadFailed, true);
		account.setUsernameDraft('New Name');
		await account.saveUsername();
		assert.equal(claims, 0);
	} finally {
		account.destroy();
	}
});

test('switching accounts clears the cached public username until the new profile is loaded', async () => {
	const inactiveB = { ...userB, active: false };
	const activeB = { ...userB, active: true };
	const auth = createAuthClient({
		activeSession: userA,
		sessions: [userA, inactiveB],
		switchResponse: { activeSession: activeB, sessions: [userA, activeB] }
	});
	auth.getIdentities = async () => ({ identities: [] });
	auth.getUsername = async () => ({ username: 'Alice', usernameSlug: 'alice' });
	let switchCalls = 0;
	auth.switchSession = async () => {
		switchCalls += 1;
		return { activeSession: activeB, sessions: [userA, activeB] };
	};
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });

	try {
		await account.initialize();
		await account.openConnectedAccounts();
		assert.equal(account.getState().username, 'Alice');
		assert.equal(account.getState().authBusy, false);
		assert.equal(
			account.getState().sessions.find((session) => session.sessionId === activeB.sessionId)
				?.active,
			false
		);
		await account.selectAccountSession(activeB.sessionId);

		assert.equal(switchCalls, 1);
		assert.equal(account.getState().user?.userId, activeB.userId);
		assert.equal(account.getState().username, null);
		assert.equal(account.getState().usernameSlug, null);
		assert.equal(account.getState().usernameDraft, '');
	} finally {
		account.destroy();
	}
});

test('signing in with the current account reuses the account list as a confirmation popup', async () => {
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	auth.verify = async () => ({
		activeSession: userA,
		sessions: [userA],
		alreadySignedIn: true
	});
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });

	await account.initialize();
	account.openLoginFlow();
	await account.submitLogin('user-a@example.com');
	await account.verifyOtpCode('12345678');

	assert.equal(account.getState().user?.userId, 'user-a');
	assert.equal(account.getState().accountModalOpen, true);
	assert.equal(account.getState().authMessage, 'Already signed into this account.');
	account.destroy();
});

test('shows lookup errors and retries the same login flow', async () => {
	let calls = 0;
	const auth = createAuthClient({ activeSession: null, sessions: [] });
	const getAccounts = auth.getAccounts;
	auth.getAccounts = async (options) => {
		calls += 1;
		if (calls === 1) throw new Error('Network unavailable');
		return getAccounts(options);
	};
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });

	await account.openLoginOrAccountList();
	assert.equal(account.getState().loginModalOpen, true);
	assert.equal(account.getState().loginLookup, 'failed');
	assert.equal(account.getState().authMessage, 'Network unavailable');

	await account.openLoginOrAccountList();
	assert.equal(account.getState().loginLookup, 'idle');
	assert.equal(account.getState().loginModalOpen, true);
	assert.equal(calls, 2);
	account.destroy();
});

test('closing the login dialog aborts a pending session lookup', async () => {
	let lookupSignal: AbortSignal | undefined;
	const auth = createAuthClient({ activeSession: null, sessions: [] });
	auth.getAccounts = (options) => {
		lookupSignal = options?.signal;
		return new Promise((_resolve, reject) => {
			lookupSignal?.addEventListener('abort', () =>
				reject(new DOMException('Aborted', 'AbortError'))
			);
		});
	};
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });
	const lookup = account.openLoginOrAccountList();

	assert.equal(account.getState().loginModalOpen, true);
	assert.equal(account.getState().loginLookup, 'loading');
	account.closeLoginModal();
	await lookup;

	assert.equal(lookupSignal?.aborted, true);
	assert.equal(account.getState().loginModalOpen, false);
	assert.equal(account.getState().loginLookup, 'idle');
	assert.equal(account.getState().authBusy, false);
	account.destroy();
});

test('verifies otp, closes login modal, and loads account data', async () => {
	const activeUser = { ...userA, active: true };
	const auth = createAuthClient({
		activeSession: null,
		sessions: [],
		verifyResponse: { activeSession: activeUser, sessions: [activeUser] }
	});
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });

	account.openLoginFlow();
	await account.submitLogin('user@example.com');
	await account.verifyOtpCode('12345678');

	assert.equal(account.getState().loginModalOpen, false);
	assert.equal(account.getState().user?.userId, 'user-a');
	assert.equal(account.getState().data, 'account:user-a');
	account.destroy();
});

test('keeps the prior context visible while account data loads and cancels back to local data', async () => {
	const activeUser = { ...userA, active: true };
	const auth = createAuthClient({
		activeSession: null,
		sessions: [],
		verifyResponse: { activeSession: activeUser, sessions: [activeUser] },
		useAnonymousResponse: {
			activeSession: null,
			sessions: [{ ...activeUser, active: false }]
		}
	});
	let loadSignal: AbortSignal | undefined;
	let adapterRestores = 0;
	const adapter: AccountDataAdapter<string> = {
		...createDataAdapter(),
		loadAccount(_user, options) {
			loadSignal = options?.signal;
			return new Promise((_resolve, reject) => {
				loadSignal?.addEventListener('abort', () =>
					reject(new DOMException('Aborted', 'AbortError'))
				);
			});
		},
		async restoreLocalContext(user) {
			assert.equal(user, null);
			adapterRestores += 1;
		}
	};
	const account = createAccountDataController({ authClient: auth, adapter });

	await account.initialize();
	account.openLoginFlow();
	await account.submitLogin('user-a@example.com');
	const verifyPromise = account.verifyOtpCode('12345678');
	await waitFor(() => account.getState().contextTransition !== null);

	assert.equal(account.getState().user, null);
	assert.equal(account.getState().data, 'anonymous');
	assert.equal(account.getState().phase, 'loading-data');
	assert.equal(loadSignal?.aborted, false);

	await account.cancelContextTransition();
	await verifyPromise;

	assert.equal(loadSignal?.aborted, true);
	assert.equal(adapterRestores, 1);
	assert.equal(account.getState().contextTransition, null);
	assert.equal(account.getState().user, null);
	assert.equal(account.getState().data, 'anonymous');
	assert.equal(account.getState().sessions[0]?.active, false);
	account.destroy();
});

test('cancels account switching by restoring the previously active session', async () => {
	const activeB = { ...userB, active: true };
	const auth = createAuthClient({
		activeSession: userA,
		sessions: [userA, userB]
	});
	const switchCalls: string[] = [];
	auth.switchSession = async (sessionId) => {
		switchCalls.push(sessionId);
		return sessionId === activeB.sessionId
			? { activeSession: activeB, sessions: [{ ...userA, active: false }, activeB] }
			: { activeSession: userA, sessions: [userA, { ...userB, active: false }] };
	};
	let targetLoadSignal: AbortSignal | undefined;
	const adapter: AccountDataAdapter<string> = {
		...createDataAdapter(),
		loadAccount(user, options) {
			if (user.userId === 'user-b') {
				targetLoadSignal = options?.signal;
				return new Promise((_resolve, reject) => {
					targetLoadSignal?.addEventListener('abort', () =>
						reject(new DOMException('Aborted', 'AbortError'))
					);
				});
			}
			return Promise.resolve(`account:${user.userId}`);
		}
	};
	const account = createAccountDataController({ authClient: auth, adapter });

	await account.initialize();
	await account.openLoginOrAccountList();
	const switchPromise = account.selectAccountSession(activeB.sessionId);
	await waitFor(() => account.getState().contextTransition !== null);

	assert.equal(account.getState().user?.userId, 'user-a');
	assert.equal(account.getState().data, 'account:user-a');
	await account.cancelContextTransition();
	await switchPromise;

	assert.deepEqual(switchCalls, ['session-b', 'session-a']);
	assert.equal(targetLoadSignal?.aborted, true);
	assert.equal(account.getState().user?.userId, 'user-a');
	assert.equal(account.getState().data, 'account:user-a');
	assert.equal(account.getState().contextTransition, null);
	assert.equal(account.getState().accountBusySessionId, null);
	assert.equal(account.getState().accountModalOpen, true);
	account.destroy();
});

test('cross-tab auth updates supersede and abort a pending account transition', async () => {
	const activeB = { ...userB, active: true };
	const userC = createSession('session-c', 'user-c', true);
	let sessionResponse: AuthSessionResponse = { activeSession: userA, sessions: [userA, userB] };
	const channelName = `account-test-${Math.random()}`;
	const auth = createAuthClient({ activeSession: userA, sessions: [userA, userB] });
	auth.getSession = async () => sessionResponse;
	auth.switchSession = async () => ({
		activeSession: activeB,
		sessions: [{ ...userA, active: false }, activeB]
	});
	let targetLoadSignal: AbortSignal | undefined;
	const adapter: AccountDataAdapter<string> = {
		...createDataAdapter(),
		loadAccount(user, options) {
			if (user.userId === 'user-b') {
				targetLoadSignal = options?.signal;
				return new Promise((_resolve, reject) => {
					targetLoadSignal?.addEventListener('abort', () =>
						reject(new DOMException('Aborted', 'AbortError'))
					);
				});
			}
			return Promise.resolve(`account:${user.userId}`);
		}
	};
	const account = createAccountDataController({ authClient: auth, adapter, channelName });
	const externalChannel = new BroadcastChannel(channelName);

	try {
		await account.initialize();
		const switchPromise = account.selectAccountSession(activeB.sessionId);
		await waitFor(() => account.getState().contextTransition !== null);
		sessionResponse = {
			activeSession: userC,
			sessions: [{ ...userA, active: false }, { ...activeB, active: false }, userC]
		};
		externalChannel.postMessage({
			type: 'auth-session-updated',
			sourceTabId: 'another-tab',
			userId: userC.userId,
			sessionId: userC.sessionId
		});
		await waitFor(() => account.getState().data === 'account:user-c');
		await account.cancelContextTransition();
		await switchPromise;

		assert.equal(targetLoadSignal?.aborted, true);
		assert.equal(account.getState().contextTransition, null);
		assert.equal(account.getState().accountBusySessionId, null);
		assert.equal(account.getState().user?.userId, userC.userId);
		assert.equal(account.getState().data, 'account:user-c');
	} finally {
		externalChannel.close();
		account.destroy();
	}
});

test('commits the target context only after its data finishes loading', async () => {
	const activeB = { ...userB, active: true };
	const auth = createAuthClient({ activeSession: userA, sessions: [userA, userB] });
	auth.switchSession = async () => ({
		activeSession: activeB,
		sessions: [{ ...userA, active: false }, activeB]
	});
	let finishLoad: ((value: string) => void) | null = null;
	const adapter: AccountDataAdapter<string> = {
		...createDataAdapter(),
		loadAccount(user, options) {
			if (user.userId === 'user-b') {
				return new Promise((resolve, reject) => {
					finishLoad = resolve;
					options?.signal?.addEventListener('abort', () =>
						reject(new DOMException('Aborted', 'AbortError'))
					);
				});
			}
			return Promise.resolve(`account:${user.userId}`);
		}
	};
	const account = createAccountDataController({ authClient: auth, adapter });

	await account.initialize();
	const switchPromise = account.selectAccountSession(activeB.sessionId);
	await waitFor(() => account.getState().contextTransition !== null);
	assert.equal(account.getState().user?.userId, 'user-a');
	assert.equal(account.getState().data, 'account:user-a');
	finishLoad?.('account:user-b');
	await switchPromise;

	assert.equal(account.getState().user?.userId, 'user-b');
	assert.equal(account.getState().data, 'account:user-b');
	assert.equal(account.getState().phase, 'ready');
	assert.equal(account.getState().contextTransition, null);
	account.destroy();
});

test('restores the prior auth and data context when target loading fails', async () => {
	const activeB = { ...userB, active: true };
	const auth = createAuthClient({ activeSession: userA, sessions: [userA, userB] });
	const switchCalls: string[] = [];
	auth.switchSession = async (sessionId) => {
		switchCalls.push(sessionId);
		return sessionId === activeB.sessionId
			? { activeSession: activeB, sessions: [{ ...userA, active: false }, activeB] }
			: { activeSession: userA, sessions: [userA, { ...userB, active: false }] };
	};
	const adapter: AccountDataAdapter<string> = {
		...createDataAdapter(),
		async loadAccount(user) {
			if (user.userId === 'user-b') throw new Error('Target data could not be loaded.');
			return `account:${user.userId}`;
		}
	};
	const notices: string[] = [];
	const account = createAccountDataController({
		authClient: auth,
		adapter,
		onNotice: (message) => notices.push(message)
	});

	await account.initialize();
	await account.selectAccountSession(activeB.sessionId);

	assert.deepEqual(switchCalls, ['session-b', 'session-a']);
	assert.equal(account.getState().user?.userId, 'user-a');
	assert.equal(account.getState().data, 'account:user-a');
	assert.equal(account.getState().phase, 'ready');
	assert.equal(account.getState().contextTransition, null);
	assert.equal(account.getState().authMessage, '');
	assert.deepEqual(notices, ['error loading context']);
	account.destroy();
});

test('clears the transition and restores prior local data if auth rollback also fails', async () => {
	const activeB = { ...userB, active: true };
	const auth = createAuthClient({ activeSession: userA, sessions: [userA, userB] });
	auth.switchSession = async (sessionId) => {
		if (sessionId === activeB.sessionId) {
			return { activeSession: activeB, sessions: [{ ...userA, active: false }, activeB] };
		}
		throw new Error('Unable to restore the previous auth session.');
	};
	const restoredUsers: Array<string | null> = [];
	const notices: string[] = [];
	const adapter: AccountDataAdapter<string> = {
		...createDataAdapter(),
		async loadAccount(user) {
			if (user.userId === 'user-b') throw new Error('Target data could not be loaded.');
			return `account:${user.userId}`;
		},
		async restoreLocalContext(user) {
			restoredUsers.push(user?.userId ?? null);
		}
	};
	const account = createAccountDataController({
		authClient: auth,
		adapter,
		onNotice: (message) => notices.push(message)
	});

	await account.initialize();
	await account.selectAccountSession(activeB.sessionId);

	assert.equal(account.getState().user?.userId, 'user-a');
	assert.equal(account.getState().data, 'account:user-a');
	assert.equal(account.getState().contextTransition, null);
	assert.deepEqual(restoredUsers, ['user-a']);
	assert.deepEqual(notices, ['error loading context']);
	account.destroy();
});

test('successful OAuth sign-in loads the new context through the transition path', async () => {
	const originalWindow = globalThis.window;
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: {
			location: {
				href: 'https://app.example.test/?oauth=success&oauth_reason=sign-in'
			},
			history: { state: null, replaceState() {} },
			addEventListener() {},
			removeEventListener() {}
		}
	});
	const activeB = { ...userB, active: true };
	const auth = createAuthClient({ activeSession: activeB, sessions: [activeB] });
	const adapter = createDataAdapter();
	let receivedTransitionSignal = false;
	adapter.loadAccount = async (user, options) => {
		receivedTransitionSignal = Boolean(options?.signal);
		return `account:${user.userId}`;
	};
	const account = createAccountDataController({ authClient: auth, adapter });

	try {
		await account.initialize();
		assert.equal(receivedTransitionSignal, true);
		assert.equal(account.getState().user?.userId, 'user-b');
		assert.equal(account.getState().authMessage, '');
		assert.equal(account.getState().contextTransition, null);
	} finally {
		account.destroy();
		Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
	}
});

/** A controller whose providers open in the browser, each run answered by the test. */
function browserOAuthSetup(initial: AuthSessionSummary | null) {
	const runs: Array<{
		provider: string;
		intent: string;
		signal: AbortSignal;
		answer: (query: string) => void;
		fail: (error: Error) => void;
	}> = [];
	const notices: string[] = [];
	const auth = createAuthClient({
		activeSession: initial,
		sessions: initial ? [initial] : []
	});
	auth.getOAuthStartUrl = () => 'https://api.example.test/start';
	auth.beginOAuthLink = async () => ({ authorizationUrl: 'https://provider.example.test/' });
	const account = createAccountDataController({
		authClient: auth,
		adapter: createDataAdapter(),
		isOnline: () => true,
		onNotice: (message) => notices.push(message),
		browserOAuth: (provider, intent, { signal, onOpened }) =>
			new Promise((resolve, reject) => {
				onOpened();
				runs.push({
					provider,
					intent,
					signal,
					answer: (query) => resolve(new URL(`http://127.0.0.1:1/key?${query}`)),
					fail: reject
				});
			})
	});
	return { account, auth, runs, notices };
}

test('a sign-in in the browser loads the account here, and nothing is busy meanwhile', async () => {
	await withWindow(async () => {
		const { account, auth, runs } = browserOAuthSetup(null);
		await account.initialize();
		account.openLoginFlow();
		account.startOAuthSignIn('google');
		assert.equal(account.getState().oauthBusyProvider, null);
		assert.equal(account.getState().authMessage, 'Continue in your browser.');

		// Closed the tab and picked another provider: only the newest try counts.
		account.startOAuthSignIn('github');
		assert.deepEqual(
			runs.map(({ provider, signal }) => [provider, signal.aborted]),
			[
				['google', true],
				['github', false]
			]
		);
		const activeB = { ...userB, active: true };
		auth.getSession = async () => ({ activeSession: activeB, sessions: [activeB] });
		runs[0]!.answer('oauth=success&oauth_reason=sign-in');
		await new Promise((done) => setTimeout(done, 5));
		assert.equal(account.getState().user, null);
		runs[1]!.answer('oauth=success&oauth_reason=sign-in');
		await waitFor(() => account.getState().user?.userId === 'user-b');
		await waitFor(() => account.getState().contextTransition === null);
		assert.equal(account.getState().loginModalOpen, false);
		assert.equal(account.getState().data, 'account:user-b');
		account.destroy();
	});
});

test('a sign-in cancelled in the browser says so, and closing Login gives up on it', async () => {
	await withWindow(async () => {
		const { account, runs } = browserOAuthSetup(null);
		await account.initialize();
		account.openLoginFlow();
		account.startOAuthSignIn('azure');
		runs[0]!.answer('oauth=error&oauth_reason=cancelled');
		await waitFor(() => account.getState().authMessage === 'Sign-in was cancelled.');
		assert.equal(account.getState().loginModalOpen, true);

		account.startOAuthSignIn('azure');
		runs[1]!.fail(new Error('No browser.'));
		await waitFor(() => account.getState().authMessage === 'No browser.');

		account.startOAuthSignIn('azure');
		account.closeLoginModal();
		assert.equal(runs[2]!.signal.aborted, true);
		assert.equal(account.getState().authMessage, '');
		account.destroy();
	});
});

test('a provider connected in the browser shows in Profile', async () => {
	await withWindow(async () => {
		const { account, auth, runs, notices } = browserOAuthSetup(userA);
		await account.initialize({ initialUser: userA });
		account.connectOAuthProvider('github');
		assert.deepEqual(notices, ['Continue in your browser.']);
		let reads = 0;
		auth.getIdentities = async () => {
			reads += 1;
			return { identities: [] };
		};
		runs[0]!.answer('oauth=success&oauth_reason=link&oauth_intent=link');
		await waitFor(() => reads === 1);
		assert.equal(runs[0]!.intent, 'link');
		assert.equal(account.getState().connectedAccountsOpen, true);
		assert.deepEqual(notices, ['Continue in your browser.', 'Account connected.']);
		account.destroy();
	});
});

async function withWindow(run: () => Promise<void>) {
	const originalWindow = globalThis.window;
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: {
			location: { href: 'https://tauri.localhost/' },
			history: { state: null, replaceState() {} },
			addEventListener() {},
			removeEventListener() {}
		}
	});
	try {
		await run();
	} finally {
		Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
	}
}

test('ignores repeated email submissions while the first request is pending', async () => {
	let resolveLogin: (() => void) | null = null;
	let loginCalls = 0;
	const auth = createAuthClient({
		activeSession: null,
		sessions: [],
		loginPromise: new Promise<void>((resolve) => {
			resolveLogin = resolve;
		})
	});
	const originalLogin = auth.login;
	auth.login = async (email) => {
		loginCalls += 1;
		return originalLogin(email);
	};
	const account = createAccountDataController({ authClient: auth, adapter: createDataAdapter() });

	account.openLoginFlow();
	const firstSubmission = account.submitLogin('user@example.com');
	await account.submitLogin('user@example.com');
	assert.equal(loginCalls, 1);
	resolveLogin?.();
	await firstSubmission;
	account.destroy();
});

test('initial cached user data is loaded before applying a different server session', async () => {
	const adapter = createDataAdapter();
	const activeB = { ...userB, active: true };
	const auth = createAuthClient({
		activeSession: activeB,
		sessions: [{ ...userA, active: false }, activeB]
	});
	const account = createAccountDataController({ authClient: auth, adapter });

	await account.initialize({ initialUser: { ...userA, active: true } });

	assert.equal(account.getState().user?.userId, 'user-b');
	assert.equal(account.getState().data, 'account:user-b');
	assert.deepEqual(adapter.loads, ['account:user-a', 'account:user-b']);
	account.destroy();
});

test('logout deletes account data and falls back to anonymous data', async () => {
	const auth = createAuthClient({
		activeSession: userA,
		sessions: [userA],
		logoutResponse: { activeSession: null, sessions: [] }
	});
	const adapter = createDataAdapter();
	const account = createAccountDataController({ authClient: auth, adapter });

	await account.initialize();
	await account.logoutCurrentAccount();

	assert.deepEqual(adapter.deletedUserIds, ['user-a']);
	assert.equal(account.getState().user, null);
	assert.equal(account.getState().data, 'anonymous');
	account.destroy();
});

test('unauthorized failures refresh session, load anonymous data, and emit a notice', async () => {
	const notices: string[] = [];
	const auth = createAuthClient({
		activeSession: null,
		sessions: []
	});
	const adapter = createDataAdapter();
	const account = createAccountDataController({
		authClient: auth,
		adapter,
		onNotice: (message) => notices.push(message)
	});

	await account.initialize({ initialUser: userA });
	const handled = await account.handleAuthFailure(new Error('No active session.'));

	assert.equal(handled, true);
	assert.deepEqual(notices, ['Session expired']);
	assert.equal(account.getState().user, null);
	assert.equal(account.getState().data, 'anonymous');
	account.destroy();
});

test('ignores stale login verify responses after a newer session load starts', async () => {
	let resolveVerify: ((response: AuthSessionResponse) => void) | null = null;
	const auth = createAuthClient({
		activeSession: userB,
		sessions: [userB],
		verifyPromise: new Promise((resolve) => {
			resolveVerify = resolve;
		})
	});
	const adapter = createDataAdapter();
	const account = createAccountDataController({ authClient: auth, adapter });

	account.openLoginFlow();
	const verifyPromise = account.verifyOtpCode('12345678');
	await account.initialize();
	resolveVerify?.({ activeSession: userA, sessions: [userA] });
	await verifyPromise;

	assert.equal(account.getState().user?.userId, 'user-b');
	assert.equal(account.getState().data, 'account:user-b');
	account.destroy();
});

test('refreshes data when the adapter reports storage changes', async () => {
	let refresh: (() => void) | null = null;
	let version = 0;
	const adapter: AccountDataAdapter<string> = {
		loadAnonymous: async () => `anonymous:${++version}`,
		loadAccount: async (user) => `account:${user.userId}:${++version}`,
		subscribeToDataChanges: (_scope, nextRefresh) => {
			refresh = nextRefresh;
			return () => {
				refresh = null;
			};
		}
	};
	const account = createAccountDataController({ authClient: null, adapter });

	await account.initialize();
	refresh?.();
	await waitFor(() => account.getState().data === 'anonymous:2');

	assert.equal(account.getState().data, 'anonymous:2');
	account.destroy();
});

function createDataAdapter() {
	const loads: string[] = [];
	const deletedUserIds: string[] = [];
	const adapter: AccountDataAdapter<string> & { loads: string[]; deletedUserIds: string[] } = {
		loads,
		deletedUserIds,
		async loadAnonymous() {
			loads.push('anonymous');
			return 'anonymous';
		},
		async loadAccount(user) {
			const value = `account:${user.userId}`;
			loads.push(value);
			return value;
		},
		async deleteAccountData(userId) {
			deletedUserIds.push(userId);
		}
	};
	return adapter;
}

function createAuthClient(options: {
	activeSession: AuthSessionSummary | null;
	sessions: AuthSessionSummary[];
	loginError?: Error;
	verifyResponse?: AuthSessionResponse;
	switchResponse?: AuthSessionResponse;
	logoutResponse?: AuthSessionResponse;
	verifyPromise?: Promise<AuthSessionResponse>;
	loginPromise?: Promise<void>;
	useAnonymousResponse?: AuthSessionResponse;
}): AuthClient {
	return {
		async login() {
			if (options.loginPromise) {
				await options.loginPromise;
			}
			if (options.loginError) {
				throw options.loginError;
			}
			return { sent: true };
		},
		async verify() {
			if (options.verifyPromise) {
				return options.verifyPromise;
			}
			return (
				options.verifyResponse ?? {
					activeSession: options.activeSession,
					sessions: options.sessions
				}
			);
		},
		async getSession() {
			return {
				activeSession: options.activeSession,
				sessions: options.sessions
			};
		},
		async getAccounts() {
			return {
				activeSession: options.activeSession,
				sessions: options.sessions
			};
		},
		async switchSession() {
			return (
				options.switchResponse ?? {
					activeSession: options.activeSession,
					sessions: options.sessions
				}
			);
		},
		async useAnonymous() {
			return (
				options.useAnonymousResponse ?? {
					activeSession: null,
					sessions: options.sessions.map((session) => ({ ...session, active: false }))
				}
			);
		},
		async logout() {
			return (
				options.logoutResponse ?? {
					activeSession: null,
					sessions: []
				}
			);
		},
		async authFetch() {
			return new Response(null);
		},
		getBroadcastRelayUrl() {
			return 'https://api.example.test/v1/auth/broadcast-frame';
		}
	};
}

function createSession(sessionId: string, userId: string, active: boolean): AuthSessionSummary {
	return {
		sessionId,
		userId,
		email: `${userId}@example.com`,
		username: userId,
		displayName: userId,
		createdAt: 1,
		lastUsedAt: 2,
		active
	};
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000) {
	const start = Date.now();
	while (!predicate()) {
		if (Date.now() - start > timeoutMs) {
			throw new Error('Timed out waiting for condition.');
		}
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
}

function memoryOfflineStore(initial?: AuthSessionSummary[]): OfflineAuthStore & {
	pending: PendingAuthActions;
	sessions: AuthSessionSummary[] | null;
} {
	const store = {
		sessions: initial ?? null,
		pending: { switchTo: null, signOuts: [] } as PendingAuthActions,
		readSessions: () => store.sessions,
		writeSessions: (sessions: AuthSessionSummary[]) => {
			store.sessions = sessions;
		},
		readPending: () => store.pending,
		writePending: (pending: PendingAuthActions) => {
			store.pending = pending;
		}
	};
	return store;
}

function recordingClient(sessions: AuthSessionSummary[]) {
	const calls: string[] = [];
	const base = createAuthClient({
		activeSession: sessions.find((s) => s.active) ?? null,
		sessions
	});
	const client: AuthClient = {
		...base,
		async logout(options) {
			calls.push(`logout:${options?.sessionId}`);
			return base.logout(options);
		},
		async switchSession(sessionId) {
			calls.push(`switch:${sessionId}`);
			return base.switchSession(sessionId);
		},
		async useAnonymous() {
			calls.push('anonymous');
			return base.useAnonymous();
		}
	};
	return { client, calls };
}

test('signing out asks the app first, and keeps the account when it says no', async () => {
	const requests: unknown[] = [];
	const { client, calls } = recordingClient([userA]);
	const adapter = {
		...createDataAdapter(),
		async beforeSignOut(request: unknown) {
			requests.push(request);
			return false;
		}
	};
	const account = createAccountDataController({ authClient: client, adapter });
	await account.initialize();
	await account.logoutCurrentAccount();

	assert.deepEqual(requests, [
		{ userId: 'user-a', sessionId: userA.sessionId, active: true, online: true }
	]);
	assert.deepEqual(calls, [], 'the server was not asked to sign out');
	assert.deepEqual(adapter.deletedUserIds, [], 'nothing was removed from this device');
	assert.equal(account.getState().user?.userId, 'user-a');
	account.destroy();
});

test('switching accounts never asks about signing out, online or offline', async () => {
	let asked = 0;
	const { client } = recordingClient([userA, userB]);
	let online = true;
	const adapter = {
		...createDataAdapter(),
		async beforeSignOut() {
			asked += 1;
			return true;
		}
	};
	const account = createAccountDataController({
		authClient: client,
		adapter,
		isOnline: () => online,
		offlineStore: memoryOfflineStore()
	});
	await account.initialize({ initialUser: userA });
	online = false;
	await account.selectAccountSession('session-b');
	assert.equal(asked, 0);
	assert.equal(account.getState().user?.userId, 'user-b');
	account.destroy();
});

test('an account can be switched to while offline, and the server learns of it on reconnect', async () => {
	const userB = createSession('session-b', 'user-b', false);
	const sessions = [{ ...userA, active: true }, userB];
	const { client, calls } = recordingClient(sessions);
	let online = true;
	const store = memoryOfflineStore();
	const adapter = createDataAdapter();
	const account = createAccountDataController({
		authClient: client,
		adapter,
		isOnline: () => online,
		offlineStore: store
	});
	await account.initialize({ initialUser: sessions[0] });
	calls.length = 0;

	online = false;
	await account.selectAccountSession('session-b');

	assert.equal(account.getState().user?.userId, 'user-b');
	assert.equal(account.getState().data, 'account:user-b', 'its saved pages loaded locally');
	assert.deepEqual(calls, [], 'nothing was sent while offline');
	assert.equal(store.pending.switchTo, 'session-b');
	assert.equal(account.getState().sessions.find((entry) => entry.active)?.userId, 'user-b');

	online = true;
	await account.connectionReturned();
	assert.ok(calls.includes('switch:session-b'));
	assert.equal(store.pending.switchTo, null);
	account.destroy();
});

test('a tab that starts offline lists the accounts this device already knows', async () => {
	const userB = createSession('session-b', 'user-b', false);
	const store = memoryOfflineStore([{ ...userA, active: true }, userB]);
	const { client } = recordingClient([userA, userB]);
	const account = createAccountDataController({
		authClient: client,
		adapter: createDataAdapter(),
		isOnline: () => false,
		offlineStore: store
	});
	await account.initialize({ initialUser: { ...userA, active: true } });
	assert.deepEqual(
		account.getState().sessions.map((entry) => [entry.userId, entry.active]),
		[
			['user-a', true],
			['user-b', false]
		]
	);
	account.destroy();
});

test('signing out offline removes the account here now and ends its session when back online', async () => {
	const userB = createSession('session-b', 'user-b', false);
	const sessions = [{ ...userA, active: true }, userB];
	const { client, calls } = recordingClient(sessions);
	let online = true;
	const store = memoryOfflineStore();
	const adapter = createDataAdapter();
	const account = createAccountDataController({
		authClient: client,
		adapter,
		isOnline: () => online,
		offlineStore: store
	});
	await account.initialize({ initialUser: sessions[0] });
	calls.length = 0;

	online = false;
	await account.logoutCurrentAccount();

	assert.deepEqual(adapter.deletedUserIds, ['user-a']);
	assert.deepEqual(calls, []);
	assert.equal(account.getState().user?.userId, 'user-b', 'the next account is shown');
	assert.deepEqual(store.pending.signOuts, [{ sessionId: userA.sessionId, userId: 'user-a' }]);

	online = true;
	await account.connectionReturned();
	assert.ok(calls.includes(`logout:${userA.sessionId}`));
	assert.equal(store.pending.signOuts.length, 0);
	account.destroy();
});

test('without an offline store, signing out offline is refused as before', async () => {
	const { client, calls } = recordingClient([userA]);
	const adapter = createDataAdapter();
	const account = createAccountDataController({
		authClient: client,
		adapter,
		isOnline: () => false
	});
	await account.initialize({ initialUser: { ...userA, active: true } });
	await account.logoutCurrentAccount();
	assert.deepEqual(calls, []);
	assert.deepEqual(adapter.deletedUserIds, []);
	assert.match(account.getState().authMessage, /offline/i);
	account.destroy();
});

test('offline, the account list opens from the accounts this device already knows', async () => {
	const { client } = recordingClient([userA, userB]);
	const store = memoryOfflineStore([{ ...userA, active: true }, userB]);
	const account = createAccountDataController({
		authClient: client,
		adapter: createDataAdapter(),
		isOnline: () => false,
		offlineStore: store
	});
	await account.initialize({ initialUser: { ...userA, active: true } });
	await account.openLoginOrAccountList();
	assert.equal(account.getState().accountModalOpen, true);
	assert.equal(account.getState().loginModalOpen, false);
	assert.equal(account.getState().sessions.length, 2);
	account.destroy();
});

test('offline with no known accounts, opening the list still shows the offline login message', async () => {
	const { client } = recordingClient([]);
	const account = createAccountDataController({
		authClient: client,
		adapter: createDataAdapter(),
		isOnline: () => false,
		offlineStore: memoryOfflineStore()
	});
	await account.initialize();
	await account.openLoginOrAccountList();
	assert.equal(account.getState().loginModalOpen, true);
	assert.match(account.getState().authMessage, /offline/i);
	account.destroy();
});

/** A server that remembers which session is active and can fail the next call of a kind. */
function statefulClient(initial: AuthSessionSummary[]) {
	let sessions = initial.map((entry) => ({ ...entry }));
	const calls: string[] = [];
	const failNext = new Map<string, Error>();
	const down = new Set<string>();
	const respond = (): AuthSessionResponse => ({
		activeSession: sessions.find((entry) => entry.active) ?? null,
		sessions: sessions.map((entry) => ({ ...entry }))
	});
	const activate = (sessionId: string | null) => {
		sessions = sessions.map((entry) => ({ ...entry, active: entry.sessionId === sessionId }));
	};
	const fail = (kind: string) => {
		if (down.has(kind)) throw new TypeError('Failed to fetch');
		const error = failNext.get(kind);
		if (error) {
			failNext.delete(kind);
			throw error;
		}
	};
	const base = createAuthClient({ activeSession: null, sessions: [] });
	const client: AuthClient = {
		...base,
		async getSession() {
			calls.push('session');
			fail('session');
			return respond();
		},
		async getAccounts() {
			return respond();
		},
		async verify() {
			calls.push('verify');
			fail('verify');
			const signedIn = initial.find((entry) => entry.userId === 'user-a')!;
			if (!sessions.some((entry) => entry.sessionId === signedIn.sessionId))
				sessions.push({ ...signedIn });
			activate(signedIn.sessionId);
			return respond();
		},
		async switchSession(sessionId) {
			calls.push(`switch:${sessionId}`);
			fail('switch');
			activate(sessionId);
			return respond();
		},
		async useAnonymous() {
			calls.push('anonymous');
			fail('anonymous');
			activate(null);
			return respond();
		},
		async logout(options) {
			calls.push(`logout:${options?.sessionId}`);
			fail('logout');
			sessions = sessions.filter((entry) => entry.sessionId !== options?.sessionId);
			return respond();
		}
	};
	return { client, calls, failNext, down, sessions: () => sessions };
}

test('signing an account back in online cancels its sign-out queued offline', async () => {
	const userC = createSession('session-c', 'user-c', false);
	const server = statefulClient([{ ...userA, active: true }, userB, userC]);
	let online = true;
	const store = memoryOfflineStore();
	const account = createAccountDataController({
		authClient: server.client,
		adapter: createDataAdapter(),
		isOnline: () => online,
		offlineStore: store
	});
	await account.initialize({ initialUser: { ...userA, active: true } });

	online = false;
	await account.logoutCurrentAccount();
	assert.equal(account.getState().user?.userId, 'user-b');

	online = true;
	server.failNext.set('logout', new TypeError('Failed to fetch'));
	await account.connectionReturned();
	assert.deepEqual(store.pending.signOuts, [{ sessionId: userA.sessionId, userId: 'user-a' }]);

	account.openLoginFlow();
	await account.submitLogin('user-a@example.com');
	await account.verifyOtpCode('12345678');
	assert.equal(account.getState().user?.userId, 'user-a');
	server.calls.length = 0;

	await account.connectionReturned();
	assert.deepEqual(server.calls, [], 'nothing queued earlier is replayed');
	assert.ok(server.sessions().some((entry) => entry.sessionId === userA.sessionId && entry.active));
	assert.equal(account.getState().user?.userId, 'user-a');
	assert.deepEqual(store.pending, { switchTo: null, signOuts: [] });
	account.destroy();
});

test('switching accounts online cancels a switch queued offline', async () => {
	const userC = createSession('session-c', 'user-c', false);
	const server = statefulClient([{ ...userA, active: true }, userB, userC]);
	let online = true;
	const store = memoryOfflineStore();
	const account = createAccountDataController({
		authClient: server.client,
		adapter: createDataAdapter(),
		isOnline: () => online,
		offlineStore: store
	});
	await account.initialize({ initialUser: { ...userA, active: true } });

	online = false;
	await account.selectAccountSession('session-b');
	online = true;
	server.failNext.set('switch', new TypeError('Failed to fetch'));
	await account.connectionReturned();
	assert.equal(store.pending.switchTo, 'session-b');

	await account.selectAccountSession('session-c');
	assert.equal(account.getState().user?.userId, 'user-c');
	server.calls.length = 0;

	await account.connectionReturned();
	assert.deepEqual(server.calls, []);
	assert.equal(server.sessions().find((entry) => entry.active)?.sessionId, 'session-c');
	assert.equal(account.getState().user?.userId, 'user-c');
	account.destroy();
});

test('an online switch that fails keeps what was queued offline', async () => {
	const userC = createSession('session-c', 'user-c', false);
	const server = statefulClient([{ ...userA, active: true }, userB, userC]);
	let online = true;
	const store = memoryOfflineStore();
	const account = createAccountDataController({
		authClient: server.client,
		adapter: createDataAdapter(),
		isOnline: () => online,
		offlineStore: store
	});
	await account.initialize({ initialUser: { ...userA, active: true } });

	online = false;
	await account.logoutCurrentAccount();
	online = true;
	server.failNext.set('logout', new TypeError('Failed to fetch'));
	await account.connectionReturned();
	const queued = structuredClone(store.pending);

	server.failNext.set('switch', Object.assign(new Error('Server error'), { status: 500 }));
	await account.selectAccountSession('session-c');
	assert.deepEqual(store.pending, queued);

	server.calls.length = 0;
	await account.connectionReturned();
	assert.ok(server.calls.includes(`logout:${userA.sessionId}`));
	assert.ok(!server.sessions().some((entry) => entry.sessionId === userA.sessionId));
	assert.deepEqual(store.pending, { switchTo: null, signOuts: [] });
	account.destroy();
});

test('signing out another account online keeps a switch queued offline', async () => {
	const userC = createSession('session-c', 'user-c', false);
	const server = statefulClient([{ ...userA, active: true }, userB, userC]);
	let online = true;
	const store = memoryOfflineStore();
	const account = createAccountDataController({
		authClient: server.client,
		adapter: createDataAdapter(),
		isOnline: () => online,
		offlineStore: store
	});
	await account.initialize({ initialUser: { ...userA, active: true } });

	online = false;
	await account.selectAccountSession('session-b');
	assert.equal(account.getState().user?.userId, 'user-b');
	online = true;
	server.failNext.set('switch', new TypeError('Failed to fetch'));
	await account.connectionReturned();
	assert.equal(store.pending.switchTo, 'session-b');

	await account.logoutAccountSession('session-c', 'user-c');
	assert.ok(!server.sessions().some((entry) => entry.sessionId === 'session-c'));
	assert.equal(account.getState().user?.userId, 'user-b', 'the tab stays on the chosen account');
	assert.ok(!account.getState().sessions.some((entry) => entry.sessionId === 'session-c'));

	await account.connectionReturned();
	assert.equal(server.sessions().find((entry) => entry.active)?.sessionId, 'session-b');
	await waitFor(() => account.getState().user?.userId === 'user-b');
	assert.deepEqual(store.pending, { switchTo: null, signOuts: [] });
	account.destroy();
});

async function switchedOfflineWhileSwitchesFail() {
	const userC = createSession('session-c', 'user-c', false);
	const server = statefulClient([{ ...userA, active: true }, userB, userC]);
	let online = true;
	const store = memoryOfflineStore();
	const account = createAccountDataController({
		authClient: server.client,
		adapter: createDataAdapter(),
		isOnline: () => online,
		offlineStore: store
	});
	await account.initialize({ initialUser: { ...userA, active: true } });
	online = false;
	await account.selectAccountSession('session-b');
	online = true;
	server.down.add('switch');
	await account.connectionReturned();
	assert.equal(store.pending.switchTo, 'session-b');
	assert.equal(server.sessions().find((entry) => entry.active)?.sessionId, userA.sessionId);
	return { server, store, account };
}

test('signing out the account the server still has active keeps the tab on the account chosen offline', async () => {
	const { server, store, account } = await switchedOfflineWhileSwitchesFail();

	await account.logoutAccountSession(userA.sessionId, 'user-a');
	assert.ok(!server.sessions().some((entry) => entry.sessionId === userA.sessionId));
	assert.equal(account.getState().user?.userId, 'user-b');
	assert.equal(store.pending.switchTo, 'session-b');

	server.down.clear();
	await account.connectionReturned();
	assert.equal(server.sessions().find((entry) => entry.active)?.sessionId, 'session-b');
	assert.equal(account.getState().user?.userId, 'user-b');
	account.destroy();
});

test('a session refresh keeps the account chosen offline while the switch cannot be sent', async () => {
	const { store, account } = await switchedOfflineWhileSwitchesFail();

	await account.handleAuthFailure(new Error('No active session'));
	assert.equal(account.getState().user?.userId, 'user-b');
	assert.equal(store.pending.switchTo, 'session-b');
	account.destroy();
});

test('a tab that starts while an offline switch cannot be sent shows the account chosen offline', async () => {
	const { server, store, account } = await switchedOfflineWhileSwitchesFail();
	account.destroy();

	const restarted = createAccountDataController({
		authClient: server.client,
		adapter: createDataAdapter(),
		isOnline: () => true,
		offlineStore: store
	});
	await restarted.initialize({ initialUser: { ...userB, active: true } });
	assert.equal(restarted.getState().user?.userId, 'user-b');
	assert.equal(restarted.getState().data, 'account:user-b');
	assert.equal(store.pending.switchTo, 'session-b');
	restarted.destroy();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

/** Blank with a switch to B queued offline that cannot reach the server, and its channel. */
async function blankWithQueuedSwitch() {
	const userC = createSession('session-c', 'user-c', false);
	const server = statefulClient([{ ...userA, active: true }, userB, userC]);
	const channelName = `cross-app-${Math.random()}`;
	let online = true;
	const store = memoryOfflineStore();
	const blank = createAccountDataController({
		authClient: server.client,
		adapter: createDataAdapter(),
		isOnline: () => online,
		offlineStore: store,
		appName: 'blank',
		channelName
	});
	await blank.initialize({ initialUser: { ...userA, active: true } });
	online = false;
	await blank.selectAccountSession('session-b');
	online = true;
	server.down.add('switch');
	await blank.connectionReturned();
	assert.equal(store.pending.switchTo, 'session-b');
	assert.equal(typeof store.pending.switchQueuedAt, 'number');
	server.down.clear();
	return {
		server,
		store,
		blank,
		channelName,
		setOnline: (value: boolean) => {
			online = value;
		}
	};
}

test('a sign-in or switch made later in another app replaces a switch queued offline', async () => {
	const { server, store, blank, channelName } = await blankWithQueuedSwitch();
	const journey = createAccountDataController({
		authClient: server.client,
		adapter: createDataAdapter(),
		appName: 'journey',
		channelName
	});
	await journey.initialize({ initialUser: { ...userA, active: true } });
	await settle();
	await journey.selectAccountSession('session-c');
	server.calls.length = 0;

	await waitFor(() => blank.getState().user?.userId === 'user-c');
	assert.equal(store.pending.switchTo, null);
	await blank.connectionReturned();
	assert.ok(!server.calls.includes('switch:session-b'), 'the stale switch is never sent');
	assert.equal(server.sessions().find((entry) => entry.active)?.sessionId, 'session-c');

	// What was dropped stays dropped after a restart.
	blank.destroy();
	const restarted = createAccountDataController({
		authClient: server.client,
		adapter: createDataAdapter(),
		offlineStore: store,
		appName: 'blank',
		channelName
	});
	await restarted.initialize({
		initialUser: { ...createSession('session-c', 'user-c', true) }
	});
	assert.ok(!server.calls.includes('switch:session-b'));
	assert.equal(server.sessions().find((entry) => entry.active)?.sessionId, 'session-c');
	assert.equal(restarted.getState().user?.userId, 'user-c');
	restarted.destroy();
	journey.destroy();
});

test('a broadcast names its app and when the switch behind it succeeded', async () => {
	const server = statefulClient([{ ...userA, active: true }, userB]);
	const channelName = `cross-app-${Math.random()}`;
	const received: unknown[] = [];
	const listener = new BroadcastChannel(channelName);
	listener.onmessage = (event) => received.push(event.data);
	const journey = createAccountDataController({
		authClient: server.client,
		adapter: createDataAdapter(),
		appName: 'journey',
		channelName
	});
	await journey.initialize({ initialUser: { ...userA, active: true } });
	const before = Date.now();
	await journey.selectAccountSession('session-b');
	const after = Date.now();
	await waitFor(() => received.length > 0);
	const message = received.at(-1) as Record<string, unknown>;
	assert.equal(message.type, 'auth-session-updated');
	assert.equal(message.sessionId, 'session-b');
	assert.equal(message.app, 'journey');
	assert.ok(typeof message.chosenAt === 'number');
	assert.ok((message.chosenAt as number) >= before && (message.chosenAt as number) <= after);
	listener.close();
	journey.destroy();
});

for (const [label, extra] of [
	['from the same app', { app: 'blank', chosenAt: Number.MAX_SAFE_INTEGER }],
	['without an app name', { chosenAt: Number.MAX_SAFE_INTEGER }],
	['without a time', { app: 'journey' }],
	['from before the switch was queued', { app: 'journey', chosenAt: 1 }]
] as const) {
	test(`a broadcast ${label} keeps a switch queued offline`, async () => {
		const { server, store, blank, channelName } = await blankWithQueuedSwitch();
		await server.client.switchSession('session-c');
		server.down.add('switch');
		const channel = new BroadcastChannel(channelName);
		channel.postMessage({
			type: 'auth-session-updated',
			sourceTabId: 'other-tab',
			userId: 'user-c',
			sessionId: 'session-c',
			...extra
		});
		await settle();
		await waitFor(() => !blank.getState().authBusy);
		assert.equal(store.pending.switchTo, 'session-b');
		assert.equal(blank.getState().user?.userId, 'user-b');
		channel.close();
		blank.destroy();
	});
}

test("another app's switch leaves a sign-out of a different session queued", async () => {
	const { server, store, blank, channelName, setOnline } = await blankWithQueuedSwitch();
	setOnline(false);
	await blank.logoutAccountSession('session-c', 'user-c');
	assert.deepEqual(store.pending.signOuts, [{ sessionId: 'session-c', userId: 'user-c' }]);
	setOnline(true);
	server.down.add('logout');
	server.down.add('switch');

	const channel = new BroadcastChannel(channelName);
	channel.postMessage({
		type: 'auth-session-updated',
		sourceTabId: 'other-tab',
		userId: 'user-a',
		sessionId: userA.sessionId,
		app: 'journey',
		chosenAt: store.pending.switchQueuedAt! + 1
	});
	await waitFor(() => store.pending.switchTo === null);
	assert.deepEqual(store.pending.signOuts, [{ sessionId: 'session-c', userId: 'user-c' }]);
	await waitFor(() => blank.getState().user?.userId === 'user-a');
	assert.ok(!blank.getState().sessions.some((entry) => entry.sessionId === 'session-c'));
	assert.ok(server.sessions().some((entry) => entry.sessionId === 'session-c'));
	channel.close();
	blank.destroy();
});

test("offline, another app's later switch drops the queued one without a request", async () => {
	const { server, store, blank, channelName, setOnline } = await blankWithQueuedSwitch();
	setOnline(false);
	await server.client.switchSession('session-c');
	server.calls.length = 0;

	const channel = new BroadcastChannel(channelName);
	channel.postMessage({
		type: 'auth-session-updated',
		sourceTabId: 'other-tab',
		userId: 'user-c',
		sessionId: 'session-c',
		app: 'journey',
		chosenAt: store.pending.switchQueuedAt! + 1
	});
	await waitFor(() => store.pending.switchTo === null);
	await settle();
	assert.deepEqual(server.calls, [], 'nothing was sent while offline');

	setOnline(true);
	await blank.connectionReturned();
	assert.equal(blank.getState().user?.userId, 'user-c', 'back online it follows the server');
	assert.ok(!server.calls.includes('switch:session-b'));

	setOnline(false);
	await blank.selectAccountSession('session-b');
	assert.equal(store.pending.switchTo, 'session-b', 'switching offline still queues');
	setOnline(true);
	await blank.connectionReturned();
	assert.equal(server.sessions().find((entry) => entry.active)?.sessionId, 'session-b');
	channel.close();
	blank.destroy();
});

test("two offline Blank tabs both follow another app's later switch once back online", async () => {
	const userC = createSession('session-c', 'user-c', false);
	const server = statefulClient([{ ...userA, active: true }, userB, userC]);
	const channelName = `cross-app-${Math.random()}`;
	let online = true;
	const store = memoryOfflineStore();
	const blankTab = () =>
		createAccountDataController({
			authClient: server.client,
			adapter: createDataAdapter(),
			isOnline: () => online,
			offlineStore: store,
			appName: 'blank',
			channelName
		});
	const first = blankTab();
	const second = blankTab();
	await first.initialize({ initialUser: { ...userA, active: true } });
	await second.initialize({ initialUser: { ...userA, active: true } });

	online = false;
	await first.selectAccountSession('session-b');
	await waitFor(() => second.getState().user?.userId === 'user-b');
	assert.equal(store.pending.switchTo, 'session-b');

	await settle();
	await server.client.switchSession('session-c');
	server.calls.length = 0;
	const journey = new BroadcastChannel(channelName);
	journey.postMessage({
		type: 'auth-session-updated',
		sourceTabId: 'journey-tab',
		userId: 'user-c',
		sessionId: 'session-c',
		app: 'journey',
		chosenAt: Date.now()
	});
	await waitFor(() => store.pending.switchTo === null);
	await settle();
	assert.deepEqual(server.calls, [], 'nothing was sent while offline');

	online = true;
	await first.connectionReturned();
	await second.connectionReturned();
	await waitFor(
		() => first.getState().user?.userId === 'user-c' && second.getState().user?.userId === 'user-c'
	);
	assert.ok(!server.calls.includes('switch:session-b'));
	assert.equal(server.sessions().find((entry) => entry.active)?.sessionId, 'session-c');
	journey.close();
	first.destroy();
	second.destroy();
});

test('Google sign-in and connection go to the provider only while online', async () => {
	const originalWindow = globalThis.window;
	const assigned: string[] = [];
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: {
			location: {
				href: 'https://app.example.test/',
				assign: (url: string) => assigned.push(url)
			},
			history: { state: null, replaceState() {} },
			addEventListener() {},
			removeEventListener() {}
		}
	});
	let online = false;
	const started: string[] = [];
	const linked: string[] = [];
	const notices: string[] = [];
	const auth = createAuthClient({ activeSession: userA, sessions: [userA] });
	auth.getOAuthStartUrl = (provider) => {
		started.push(provider);
		return `https://api.example.test/oauth/${provider}`;
	};
	auth.beginOAuthLink = async (provider) => {
		linked.push(provider);
		return { authorizationUrl: `https://accounts.google.test/${provider}` };
	};
	const account = createAccountDataController({
		authClient: auth,
		adapter: createDataAdapter(),
		isOnline: () => online,
		onNotice: (message) => notices.push(message),
		channelName: 'account-controller-google'
	});

	try {
		await account.initialize({ initialUser: userA });
		account.startOAuthSignIn('google');
		assert.equal(
			account.getState().authMessage,
			"You're offline. Connect to the internet to continue."
		);
		account.connectOAuthProvider('google');
		assert.deepEqual(notices, ["You're offline. Connect to the internet to continue."]);
		assert.deepEqual([started, linked, assigned], [[], [], []]);

		online = true;
		account.startOAuthSignIn('google');
		assert.equal(account.getState().oauthBusyProvider, 'google');
		account.connectOAuthProvider('google');
		await waitFor(() => assigned.length === 2);
		assert.deepEqual(started, ['google']);
		assert.deepEqual(linked, ['google']);
		assert.deepEqual(assigned, [
			'https://api.example.test/oauth/google',
			'https://accounts.google.test/google'
		]);
	} finally {
		account.destroy();
		Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
	}
});
