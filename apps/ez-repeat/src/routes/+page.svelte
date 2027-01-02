<script lang="ts">
	import { replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page as appPage } from '$app/state';
	import { createAccountDataController } from '@ez/account';
	import { AUTH_SESSION_CACHE_KEY, readCachedAuthSession, writeCachedAuthSession } from '@ez/auth';
	import {
		createSyncController,
		getFailedSyncStatus,
		getSyncStatusLabel,
		type AppSyncStatus
	} from '@ez/sync';
	import {
		createBrowserOAuth,
		keepClockClear,
		keepPageSize,
		NATIVE,
		setWindowTheme
	} from '@ez/native';
	import { onMount } from 'svelte';
	import {
		AccountLoading,
		AccountDialogs,
		AppShell,
		AppUpdate,
		Button,
		ConfirmModal,
		FloatingMenu,
		Icon,
		Navbar,
		ToastStack,
		Workspace,
		createToastController
	} from '@ez/ui';
	import { auth, repeatApi } from '$lib/api';
	import CalendarDrawer from '$lib/components/CalendarDrawer.svelte';
	import DateNavigator from '$lib/components/DateNavigator.svelte';
	import HabitCreateModal from '$lib/components/HabitCreateModal.svelte';
	import HabitList from '$lib/components/HabitList.svelte';
	import { createRepeatController, type RepeatViewModel, type ThemeMode } from '$lib';
	import { createQuickPush, pushRepeatChange, type RepeatChange } from '$lib/repeat/quick-push';
	import { getRepeatSyncNotice, syncRepeatData } from '$lib/repeat/sync';
	import type { HabitProgress, ParsedHabitInput } from '$lib/repeat/types';

	const repeat = createRepeatController();
	let skipNextLoadedSync = false;
	const account = createAccountDataController<null>({
		authClient: auth,
		appName: 'repeat',
		webAppUrl: NATIVE ? 'https://repeat.ethanzhao.ca' : undefined,
		browserOAuth: NATIVE && auth ? createBrowserOAuth(auth) : undefined,
		adapter: {
			async loadAnonymous() {
				await repeat.setUserId(null);
				appSyncStatus = getSettledAppSyncStatus();
				return null;
			},
			async loadAccount(user, options = {}) {
				await repeat.setUserId(user.userId);
				if (!options.signal || repeat.hasLocalContext()) {
					appSyncStatus = getSettledAppSyncStatus();
					return null;
				}
				if (!repeatApi || !isBrowserOnline()) {
					appSyncStatus = isBrowserOnline() ? 'error' : 'offline';
					throw new Error('Account data is not available offline.');
				}
				appSyncStatus = 'syncing';
				try {
					await syncRepeatData(repeatApi, user.userId, options.signal);
					if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
					await repeat.refresh();
					appSyncStatus = getSettledAppSyncStatus();
				} catch (error) {
					appSyncStatus = getFailedSyncStatus(error, isBrowserOnline());
					throw error;
				}
				skipNextLoadedSync = true;
				return null;
			},
			onLoaded({ user }) {
				if (skipNextLoadedSync) {
					skipNextLoadedSync = false;
					return;
				}
				appSyncStatus = getSettledAppSyncStatus();
				if (user) queueMicrotask(requestImmediateSync);
			},
			async restoreLocalContext(user) {
				await repeat.setUserId(user?.userId ?? null);
				appSyncStatus = getSettledAppSyncStatus();
			}
		},
		getErrorMessage,
		replaceOAuthUrl: (url) => {
			const nextUrl = new URL(url);
			// This URL comes from the current app page after removing OAuth callback parameters.
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			replaceState(`${resolve('/')}${nextUrl.search}${nextUrl.hash}`, appPage.state);
		},
		onNotice(message) {
			showStatusNotice(message);
		},
		onAuthChanged(user) {
			writeCachedAuthSession(window.localStorage, user, AUTH_SESSION_CACHE_KEY);
		}
	});

	let view: RepeatViewModel;
	let accountState = account.getState();
	$: view = $repeat;
	$: accountState = $account;

	let addModalOpen = false;
	let drawerOpen = false;
	let editMode = false;
	let editHabitProgress: HabitProgress | null = null;
	let settingsMenuOpen = false;
	let confirmAction: { type: 'archive' | 'delete'; progress: HabitProgress } | null = null;
	let settingsControl: HTMLDivElement | null = null;
	let syncBusy = false;
	let appSyncStatus: AppSyncStatus = 'synced';
	let toastNotices: Array<{ id: number; message: string }> = [];
	const toastController = createToastController((notices) => (toastNotices = notices));

	const EDIT_SYNC_DEBOUNCE_MS = 3000;
	const syncController = createSyncController({
		delayMs: EDIT_SYNC_DEBOUNCE_MS,
		runSync: executeSync
	});
	const quickPush = createQuickPush(async (change) => {
		const userId = accountState.user?.userId;
		if (repeatApi && userId) await pushRepeatChange(repeatApi, userId, change);
	});

	onMount(() => {
		if (NATIVE) {
			keepPageSize();
			keepClockClear();
		}
		const initialUser = readCachedAuthSession(window.localStorage, AUTH_SESSION_CACHE_KEY);
		setTimeout(() => void account.initialize({ initialUser }), 0);
		const unsubscribeStorage = repeat.subscribeToExternalChanges();

		function handlePointerDown(event: PointerEvent) {
			if (!settingsMenuOpen) {
				return;
			}

			const target = event.target;
			if (
				target instanceof Node &&
				(settingsControl?.contains(target) ||
					(target instanceof Element && target.closest('.settings-control')))
			) {
				return;
			}

			settingsMenuOpen = false;
		}

		window.addEventListener('pointerdown', handlePointerDown);
		return () => {
			window.removeEventListener('pointerdown', handlePointerDown);
			unsubscribeStorage();
			account.destroy();
			syncController.cancel();
			clearAllToasts();
		};
	});

	// The installed app has opened in the saved theme, and keeps it until that is read.
	$: if (!NATIVE || view?.loaded) applyTheme(view?.themeMode ?? 'light');
	$: syncStatusLabel = getSyncStatusLabel(appSyncStatus);

	function applyTheme(themeMode: ThemeMode) {
		if (typeof document === 'undefined') {
			return;
		}

		document.body.dataset.theme = themeMode;
		if (NATIVE) {
			window.localStorage.setItem('ez-repeat-theme', themeMode);
			setWindowTheme(themeMode);
		}
	}

	async function createHabit(parsed: ParsedHabitInput) {
		const change = await repeat.createHabit(parsed);
		addModalOpen = false;
		markSavedLocally();
		sendChange(change);
	}

	async function editHabit(parsed: ParsedHabitInput) {
		if (!editHabitProgress) {
			return;
		}

		const change = await repeat.editHabit(editHabitProgress.habit.id, parsed);
		editHabitProgress = null;
		markSavedLocally();
		sendChange(change);
	}

	async function confirmSelectedAction() {
		if (!confirmAction) {
			return;
		}

		const habitId = confirmAction.progress.habit.id;
		const change =
			confirmAction.type === 'archive'
				? await repeat.archiveHabit(habitId)
				: await repeat.deleteHabit(habitId);

		confirmAction = null;
		markSavedLocally();
		sendChange(change);
	}

	async function toggleTheme() {
		await repeat.setThemeMode(view.themeMode === 'dark' ? 'light' : 'dark');
	}

	async function addCompletion(progress: HabitProgress) {
		const change = await repeat.addCompletion(progress);
		markSavedLocally();
		sendChange(change);
	}

	async function undoCompletion(progress: HabitProgress) {
		const change = await repeat.undoCompletion(progress);
		markSavedLocally();
		sendChange(change);
	}

	async function logoutCurrentAccount() {
		if (!accountState.user || accountState.authBusy || syncBusy) return;
		await account.logoutCurrentAccount();
		settingsMenuOpen = false;
	}

	/** Sends what was just tapped, then lets the debounced sync settle everything else. */
	function sendChange(change: RepeatChange | null) {
		if (change && accountState.user && isBrowserOnline()) quickPush.request(change);
		scheduleSync();
	}

	function scheduleSync() {
		if (!accountState.user) return;
		if (!isBrowserOnline()) {
			appSyncStatus = 'offline';
			return;
		}
		syncController.scheduleDebounced();
	}

	function requestImmediateSync(options: { showSuccessNotice?: boolean } = {}) {
		if (!accountState.user) return;
		if (!isBrowserOnline()) {
			appSyncStatus = 'offline';
			return;
		}
		syncController.requestImmediate({ showSuccessNotice: options.showSuccessNotice ?? false });
	}

	async function executeSync(options: { showSuccessNotice: boolean }) {
		const userId = accountState.user?.userId;
		if (!repeatApi || !userId) {
			return;
		}
		if (!isBrowserOnline()) {
			appSyncStatus = 'offline';
			return;
		}

		syncBusy = true;
		appSyncStatus = isBrowserOnline() ? 'syncing' : 'offline';
		try {
			// A tap still being sent lands first, so this pass reads it back instead of racing it.
			await quickPush.idle();
			if (accountState.user?.userId !== userId) return;
			const result = await syncRepeatData(repeatApi, userId);
			await repeat.refresh();
			const notice = getRepeatSyncNotice(result, options);
			if (notice) {
				showStatusNotice(notice);
			}
			appSyncStatus = getSettledAppSyncStatus();
		} catch (error) {
			if (await account.handleAuthFailure(error)) {
				appSyncStatus = getSettledAppSyncStatus();
				return;
			}
			appSyncStatus = getFailedSyncStatus(error, isBrowserOnline());
		} finally {
			syncBusy = false;
		}
	}

	function markSavedLocally() {
		if (!accountState.user) {
			return;
		}

		appSyncStatus = getSettledAppSyncStatus(true);
	}

	function getSettledAppSyncStatus(hasUnsyncedChanges = hasUnsyncedRepeatData()) {
		if (!isBrowserOnline()) {
			return 'offline';
		}

		return hasUnsyncedChanges ? 'saved_locally' : 'synced';
	}

	function hasUnsyncedRepeatData() {
		if (!view?.loaded) {
			return false;
		}

		return [...view.snapshot.habits, ...view.snapshot.completions].some(
			(item) => item.lastSyncedAt === null || item.updatedAt > item.lastSyncedAt
		);
	}

	function isBrowserOnline() {
		return typeof navigator === 'undefined' ? true : navigator.onLine;
	}

	function handleWindowOnline() {
		appSyncStatus = getSettledAppSyncStatus();
		void account.connectionReturned();
		requestImmediateSync();
	}

	function handleWindowOffline() {
		appSyncStatus = 'offline';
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
		return error instanceof Error && error.message ? error.message : fallback;
	}
</script>

<svelte:head>
	<title>repeat</title>
</svelte:head>

<svelte:window on:online={handleWindowOnline} on:offline={handleWindowOffline} />

<AppShell>
	{#if view?.loaded}
		<button
			class="drawer-toggle"
			class:pinned={NATIVE}
			type="button"
			aria-label={drawerOpen ? 'Close calendar' : 'Open calendar'}
			aria-expanded={drawerOpen}
			on:click={() => (drawerOpen = !drawerOpen)}
		>
			<Icon name={drawerOpen ? 'x-mark' : 'calendar-days'} />
		</button>
	{/if}

	<!-- The app reaches under the clock, where the habits must not pass: the bar stays over them. -->
	<Navbar visible pinned={NATIVE}>
		{#if view?.loaded && !view.isToday && !drawerOpen}
			<div class="nav-left">
				<Button size="sm" onclick={repeat.selectToday}>today</Button>
			</div>
		{/if}
		<div class="nav-actions">
			<Button size="icon" ariaLabel="Edit habits" onclick={() => (editMode = !editMode)}>
				<Icon name="edit" />
			</Button>
			<Button size="icon" ariaLabel="Add habit" onclick={() => (addModalOpen = true)}>
				<Icon name="plus" />
			</Button>
			<div class="settings-control" bind:this={settingsControl}>
				<Button
					size="icon"
					ariaLabel="Open settings"
					onclick={() => (settingsMenuOpen = !settingsMenuOpen)}
				>
					<Icon name="ellipsis-horizontal" />
				</Button>
				{#if settingsMenuOpen}
					<FloatingMenu label="Settings" verticalOffset="var(--space-2)">
						<button type="button" on:click={toggleTheme}>
							{view.themeMode === 'dark' ? 'Light mode' : 'Dark mode'}
						</button>
						{#if accountState.user}
							<button
								type="button"
								disabled={syncBusy || appSyncStatus === 'offline'}
								on:click={() => requestImmediateSync()}
							>
								{syncStatusLabel}
							</button>
							<button
								type="button"
								disabled={accountState.authBusy || syncBusy}
								on:click={account.openLoginOrAccountList}
							>
								Switch Account
							</button>
							<button
								type="button"
								disabled={accountState.authBusy || syncBusy}
								on:click={() => void account.openConnectedAccounts()}
							>
								Profile
							</button>
							<button
								type="button"
								disabled={accountState.authBusy || syncBusy}
								on:click={logoutCurrentAccount}
							>
								Logout
							</button>
							<div class="menu-stat">{accountState.displayName}</div>
						{:else}
							<button
								type="button"
								disabled={!auth || accountState.authBusy}
								on:click={account.openLoginOrAccountList}
							>
								Login
							</button>
						{/if}
						{#if accountState.authMessage && !accountState.loginModalOpen}
							<div class="menu-stat">{accountState.authMessage}</div>
						{/if}
					</FloatingMenu>
				{/if}
			</div>
		</div>
	</Navbar>

	{#if drawerOpen}
		<button
			class="scrim"
			type="button"
			aria-label="Close calendar"
			on:click={() => (drawerOpen = false)}
		></button>
	{/if}

	{#if view?.loaded}
		<CalendarDrawer
			open={drawerOpen}
			habits={view.snapshot.habits}
			completions={view.snapshot.completions}
			todayDate={view.todayDate}
			selectedDate={view.selectedDate}
			onSelectDate={(dateKey) => {
				repeat.selectDate(dateKey);
				drawerOpen = false;
			}}
		/>
	{/if}

	<Workspace>
		{#if view?.loaded}
			<DateNavigator
				selectedDate={view.selectedDate}
				todayDate={view.todayDate}
				onMove={repeat.moveDate}
			/>

			<HabitList
				progress={view.progress}
				{editMode}
				onComplete={addCompletion}
				onUndo={undoCompletion}
				onEdit={(progress) => (editHabitProgress = progress)}
				onArchive={(progress) => (confirmAction = { type: 'archive', progress })}
				onDelete={(progress) => (confirmAction = { type: 'delete', progress })}
			/>
		{/if}
	</Workspace>

	{#if addModalOpen}
		<HabitCreateModal onCancel={() => (addModalOpen = false)} onCreate={createHabit} />
	{/if}

	<AccountDialogs controller={account} {syncBusy} />

	{#if accountState.contextTransition}
		<AccountLoading
			canceling={accountState.contextTransition.canceling}
			errorMessage={accountState.contextTransition.errorMessage}
			cancelable={accountState.contextTransition.cancelable}
			onCancel={() => void account.cancelContextTransition()}
		/>
	{/if}

	{#if editHabitProgress}
		<HabitCreateModal
			title="Edit Habit"
			submitLabel="Save"
			initialValue={editHabitProgress.habit.title}
			initialTargetCount={editHabitProgress.habit.targetCount}
			initialRecurrence={editHabitProgress.habit.recurrence}
			disclaimer="This will archive the old habit and create a new habit in its place."
			onCancel={() => (editHabitProgress = null)}
			onCreate={editHabit}
		/>
	{/if}

	{#if confirmAction}
		{#if confirmAction.type === 'archive'}
			<ConfirmModal
				title="Archive habit"
				message="Archive this habit from this date forward. Earlier dates and completions will stay visible."
				actionLabel="Archive"
				onCancel={() => (confirmAction = null)}
				onConfirm={confirmSelectedAction}
			/>
		{:else}
			<ConfirmModal
				title="Delete habit"
				message="Delete this habit and all of its completions from every date."
				actionLabel="Delete"
				danger
				onCancel={() => (confirmAction = null)}
				onConfirm={confirmSelectedAction}
			/>
		{/if}
	{/if}

	<ToastStack notices={toastNotices} onDismiss={dismissToast}>
		{#if !NATIVE}
			<AppUpdate app="repeat" required={appSyncStatus === 'update_required'} />
		{/if}
	</ToastStack>
</AppShell>

<style>
	.drawer-toggle {
		position: absolute;
		top: max(var(--space-3), env(safe-area-inset-top));
		left: max(var(--space-3), env(safe-area-inset-left));
		z-index: 28;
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
		transition: var(--theme-transition);
	}

	.drawer-toggle.pinned {
		position: fixed;
	}

	.drawer-toggle:hover,
	.drawer-toggle:focus-visible {
		background-color: var(--color-hover);
		outline: none;
	}

	.drawer-toggle :global(svg) {
		width: 1.1rem;
		height: 1.1rem;
		color: var(--color-fg);
		fill: currentColor;
	}

	.scrim {
		position: fixed;
		inset: 0;
		z-index: 10;
		border: 0;
		background-color: var(--color-scrim);
		transition: var(--theme-transition);
	}

	.nav-left,
	.nav-actions {
		position: absolute;
		top: 0;
		display: flex;
		align-items: center;
	}

	.nav-left {
		left: 2.5rem;
	}

	.nav-actions {
		right: 0;
		gap: var(--space-0);
	}

	.settings-control {
		position: relative;
	}

	.nav-left :global(button),
	.nav-actions :global(button) {
		border-radius: var(--radius-1);
		transition: var(--theme-transition);
	}

	.nav-left :global(button) {
		min-height: 2rem;
		padding: var(--space-2) var(--space-3);
		font-size: var(--font-size-sm);
		letter-spacing: var(--letter-spacing-count);
	}

	.nav-actions :global(svg) {
		width: 1.1rem;
		height: 1.1rem;
		color: var(--color-fg);
		fill: currentColor;
	}
</style>
