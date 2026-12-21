<script lang="ts">
	import { pushState, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { createAccountDataController } from '@ez/account';
	import { AUTH_SESSION_CACHE_KEY, readCachedAuthSession, writeCachedAuthSession } from '@ez/auth';
	import {
		createSyncController,
		getFailedSyncStatus,
		getSyncStatusLabel,
		type AppSyncStatus
	} from '@ez/sync';
	import {
		AccountDialogs,
		AccountLoading,
		ConfirmModal,
		FloatingMenu,
		Modal,
		Button,
		ToastStack,
		createToastController
	} from '@ez/ui';
	import { onMount } from 'svelte';
	import { auth, connectApi } from '$lib/api';
	import CatchUp from '$lib/components/CatchUp.svelte';
	import CheckInDialog from '$lib/components/CheckInDialog.svelte';
	import ConnectIcon from '$lib/components/ConnectIcon.svelte';
	import ContactEditor from '$lib/components/ContactEditor.svelte';
	import ContactList from '$lib/components/ContactList.svelte';
	import ContactPage from '$lib/components/ContactPage.svelte';
	import MeetupLogger from '$lib/components/MeetupLogger.svelte';
	import { todayKey } from '$lib/connect/dates';
	import {
		contactStatus,
		countedInteractions,
		displayName,
		interactionsFor,
		liveContacts,
		type ContactSort,
		type ContactStatus
	} from '$lib/connect/model';
	import {
		createContact,
		createInteraction,
		deleteContactWithInteractions,
		deleteRecord,
		snoozeContact,
		updateContact
	} from '$lib/connect/records';
	import { ConnectStorage } from '$lib/connect/storage';
	import { syncConnectRecords } from '$lib/connect/sync';
	import {
		emptyContactData,
		type ContactData,
		type MeetupDraft,
		type StoredConnectRecord,
		type StoredContact,
		type StoredInteraction
	} from '$lib/connect/types';
	import {
		APP_UPDATED_NOTICE,
		APP_UPDATED_NOTICE_EVENT,
		consumeQueuedAppUpdatedNotice
	} from '$lib/pwa-update-notice';

	const THEME_KEY = 'ez-connect-theme';
	const SORT_KEY = 'ez-connect-sort';

	type LoadedRecords = {
		records: StoredConnectRecord[];
		promptAnonymousImport?: boolean;
		initialSyncCompleted?: boolean;
	};

	const syncController = createSyncController({ delayMs: 2000, runSync: executeSync });
	const account = createAccountDataController<LoadedRecords>({
		authClient: auth,
		appName: 'connect',
		adapter: {
			async loadAnonymous() {
				return { records: await ConnectStorage.loadRecords(null) };
			},
			async loadAccount(user, options = {}) {
				const [records, anonymousRecords, alreadyPrompted] = await Promise.all([
					ConnectStorage.loadRecords(user.userId),
					ConnectStorage.loadRecords(null),
					ConnectStorage.hasPromptedForAnonymousImport(user.userId)
				]);
				let accountRecords = records;
				let initialSyncCompleted = false;
				if (options.signal && records.length === 0) {
					if (!connectApi || !navigator.onLine) {
						throw new Error('Account data is not available offline.');
					}
					await syncConnectRecords(connectApi, user.userId, options.signal);
					accountRecords = await ConnectStorage.loadRecords(user.userId);
					initialSyncCompleted = true;
				}
				return {
					records: accountRecords,
					initialSyncCompleted,
					promptAnonymousImport:
						!alreadyPrompted &&
						anonymousRecords.some((record) => !record.deletedAt && !record.lastSyncedAt)
				};
			},
			onLoaded({ user, data }) {
				records = data.records;
				loaded = true;
				anonymousImportOpen = Boolean(user && data.promptAnonymousImport);
				if (user && !data.initialSyncCompleted) queueMicrotask(requestImmediateSync);
			}
		},
		getErrorMessage: (error, fallback) => (error instanceof Error ? error.message : fallback),
		onNotice: (message) => toastController.show(message),
		replaceOAuthUrl: (url) => {
			const nextUrl = new URL(url);
			// This URL comes from the current app page after removing OAuth callback parameters.
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			replaceState(`${resolve('/')}${nextUrl.search}${nextUrl.hash}`, page.state);
		},
		onAuthChanged(user) {
			if (typeof window !== 'undefined') {
				writeCachedAuthSession(window.localStorage, user, AUTH_SESSION_CACHE_KEY);
			}
		}
	});

	let accountState = $state(account.getState());
	let records = $state<StoredConnectRecord[]>([]);
	let loaded = $state(false);
	let now = $state(new Date());
	let today = $derived(todayKey(now));
	let sort = $state<ContactSort>('az');
	let theme = $state<'light' | 'dark'>('light');
	let menuOpen = $state(false);
	let syncBusy = $state(false);
	let syncStatus = $state<AppSyncStatus>('synced');
	let syncStatusLabel = $derived(getSyncStatusLabel(syncStatus));
	let anonymousImportOpen = $state(false);
	let anonymousImportBusy = $state(false);
	let anonymousImportError = $state('');
	let checkInFor = $state<string | null>(null);
	let confirmDeleteContact = $state<StoredContact | null>(null);
	let confirmDeleteInteraction = $state<StoredInteraction | null>(null);
	let catchUpNotice = $state('');
	let catchUpUndo = $state<StoredConnectRecord[] | null>(null);
	let toastNotices = $state<Array<{ id: number; message: string }>>([]);
	const toastController = createToastController((notices) => (toastNotices = notices));

	const userId = $derived(accountState.user?.userId ?? null);
	const contacts = $derived(liveContacts(records));
	const interactions = $derived(countedInteractions(records));
	const statuses = $derived(contacts.map((contact) => contactStatus(contact, interactions, today)));
	const contactsById = $derived(new Map(contacts.map((contact) => [contact.id, contact])));
	const screen = $derived(page.state.screen ?? null);
	const openStatus = $derived(
		screen?.name === 'contact'
			? (statuses.find((status) => status.contact.id === screen.id) ?? null)
			: null
	);
	const editingContact = $derived(
		screen?.name === 'edit' && screen.id ? (contactsById.get(screen.id) ?? null) : null
	);
	const checkInContact = $derived(checkInFor ? (contactsById.get(checkInFor) ?? null) : null);

	onMount(() => {
		const savedTheme = window.localStorage.getItem(THEME_KEY);
		theme =
			savedTheme === 'light' || savedTheme === 'dark'
				? savedTheme
				: window.matchMedia('(prefers-color-scheme: dark)').matches
					? 'dark'
					: 'light';
		document.body.dataset.theme = theme;
		const savedSort = window.localStorage.getItem(SORT_KEY);
		if (savedSort === 'az' || savedSort === 'next') sort = savedSort;

		const unsubscribeAccount = account.subscribe((state) => (accountState = state));
		const initialUser = readCachedAuthSession(window.localStorage, AUTH_SESSION_CACHE_KEY);
		// Local records and the account load in the background; the list renders at once.
		const startTimer = setTimeout(() => void account.initialize({ initialUser }), 0);
		const clock = setInterval(() => (now = new Date()), 60_000);

		window.addEventListener('online', handleOnline);
		window.addEventListener('offline', handleOffline);
		document.addEventListener('visibilitychange', handleVisibility);
		window.addEventListener(APP_UPDATED_NOTICE_EVENT, handleAppUpdatedNotice);
		showQueuedAppUpdatedNotice();

		return () => {
			clearTimeout(startTimer);
			clearInterval(clock);
			window.removeEventListener('online', handleOnline);
			window.removeEventListener('offline', handleOffline);
			document.removeEventListener('visibilitychange', handleVisibility);
			window.removeEventListener(APP_UPDATED_NOTICE_EVENT, handleAppUpdatedNotice);
			unsubscribeAccount();
			account.destroy();
			syncController.cancel();
		};
	});

	$effect(() => {
		window.localStorage.setItem(SORT_KEY, sort);
	});

	function showQueuedAppUpdatedNotice() {
		try {
			const message = consumeQueuedAppUpdatedNotice();
			if (message) toastController.show(message);
		} catch {
			// Storage can be unavailable; the notice is optional.
		}
	}

	function handleAppUpdatedNotice() {
		showQueuedAppUpdatedNotice();
		if (toastNotices.length === 0) toastController.show(APP_UPDATED_NOTICE);
	}

	function handleVisibility() {
		if (document.visibilityState !== 'visible') return;
		now = new Date();
		void reloadRecords();
		requestImmediateSync();
	}

	/** Reads this account's records again, so edits from another tab show up. */
	async function reloadRecords() {
		const forUser = userId;
		try {
			const next = await ConnectStorage.loadRecords(forUser);
			if (userId === forUser) records = next;
		} catch {
			// Keep what is on screen; the next save or sync tries storage again.
		}
	}

	async function persist(next: StoredConnectRecord[]) {
		const forUser = userId;
		// Records built from what is on screen hold reactive proxies, which IndexedDB cannot store.
		const changed = $state.snapshot(next) as StoredConnectRecord[];
		try {
			await ConnectStorage.saveRecords(changed);
		} catch (error) {
			toastController.show(
				error instanceof Error ? `Could not save: ${error.message}` : 'Could not save.'
			);
			return false;
		}
		if (userId !== forUser) return false;
		const byId = new Map(changed.map((record) => [record.id, record]));
		records = [
			...records.map((record) => byId.get(record.id) ?? record),
			...changed.filter((record) => !records.some((existing) => existing.id === record.id))
		];
		scheduleSync();
		return true;
	}

	function scheduleSync() {
		if (!accountState.user || !connectApi) return;
		if (!navigator.onLine) {
			syncStatus = 'offline';
			return;
		}
		syncController.scheduleDebounced();
	}

	function requestImmediateSync() {
		if (!accountState.user || !connectApi) return;
		if (!navigator.onLine) {
			syncStatus = 'offline';
			return;
		}
		syncController.requestImmediate();
	}

	async function executeSync() {
		const forUser = accountState.user?.userId;
		if (!connectApi || !forUser) return;
		if (!navigator.onLine) {
			syncStatus = 'offline';
			return;
		}
		syncBusy = true;
		syncStatus = 'syncing';
		try {
			const result = await syncConnectRecords(connectApi, forUser);
			if (accountState.user?.userId !== forUser) return;
			records = result.items;
			syncStatus = navigator.onLine ? 'synced' : 'offline';
		} catch (error) {
			if (accountState.user?.userId !== forUser) return;
			if (await account.handleAuthFailure(error)) {
				syncStatus = navigator.onLine ? 'synced' : 'offline';
				return;
			}
			syncStatus = getFailedSyncStatus(error, navigator.onLine);
		} finally {
			syncBusy = false;
		}
	}

	function handleOnline() {
		syncStatus = 'saved_locally';
		void account.connectionReturned();
		requestImmediateSync();
	}

	function handleOffline() {
		syncStatus = 'offline';
	}

	function toggleTheme() {
		theme = theme === 'dark' ? 'light' : 'dark';
		document.body.dataset.theme = theme;
		window.localStorage.setItem(THEME_KEY, theme);
	}

	// Screens. Each one is a history entry, so the phone's back gesture closes it.
	function open(next: NonNullable<App.PageState['screen']>) {
		menuOpen = false;
		pushState('', { screen: next });
		window.scrollTo({ top: 0 });
	}

	function back() {
		history.back();
	}

	/** Leaves the current screen without adding a history entry for the next one. */
	function replaceWith(next: App.PageState['screen'] | null) {
		replaceState('', next ? { screen: next } : {});
		window.scrollTo({ top: 0 });
	}

	async function saveContact(data: ContactData) {
		if (screen?.name !== 'edit') return;
		const existing = screen.id ? contactsById.get(screen.id) : null;
		const record = existing ? updateContact(existing, data) : createContact(userId, data);
		if (!(await persist([record]))) return;
		if (existing) back();
		else replaceWith({ name: 'contact', id: record.id });
	}

	async function deleteContact(contact: StoredContact) {
		confirmDeleteContact = null;
		const changed = deleteContactWithInteractions(
			contact,
			records.filter((record): record is StoredInteraction => record.kind === 'interaction')
		);
		if (!(await persist(changed))) return;
		toastController.show(`Deleted ${displayName(contact.data)}`);
		replaceWith(null);
	}

	async function saveMeetup(draft: MeetupDraft) {
		const created = draft.newPeople.map((person) =>
			createContact(userId, { ...emptyContactData(), ...person })
		);
		const meetup = createInteraction(userId, {
			type: 'meetup',
			contactIds: [...draft.contactIds, ...created.map((contact) => contact.id)],
			date: draft.date,
			channel: null,
			place: draft.place,
			note: draft.note
		});
		if (!(await persist([...created, meetup]))) return;
		const count = meetup.data.contactIds.length;
		toastController.show(`Logged a meetup with ${count} ${count === 1 ? 'person' : 'people'}`);
		back();
	}

	async function saveCheckIn(
		contact: StoredContact,
		checkIn: { channel: string | null; date: string; note: string }
	) {
		checkInFor = null;
		const record = createInteraction(userId, {
			type: 'checkin',
			contactIds: [contact.id],
			date: checkIn.date,
			channel: checkIn.channel,
			place: '',
			note: checkIn.note
		});
		if (await persist([record])) {
			toastController.show(
				`Logged a check-in with ${contact.data.firstName || displayName(contact.data)}`
			);
		}
	}

	async function deleteInteraction(interaction: StoredInteraction) {
		confirmDeleteInteraction = null;
		await persist([deleteRecord(interaction)]);
	}

	async function pinChannel(contact: StoredContact, channelId: string) {
		await persist([updateContact(contact, { ...contact.data, pinnedChannelId: channelId })]);
	}

	async function copyText(text: string, label: string) {
		try {
			await navigator.clipboard.writeText(text);
			toastController.show(`Copied ${label}`);
		} catch {
			toastController.show(`${label}: ${text}`);
		}
	}

	async function catchUpDone(status: ContactStatus) {
		const contact = status.contact;
		const record = createInteraction(userId, {
			type: 'checkin',
			contactIds: [contact.id],
			date: today,
			channel: null,
			place: '',
			note: ''
		});
		if (!(await persist([record]))) return;
		catchUpUndo = [deleteRecord(record)];
		catchUpNotice = `Logged a check-in with ${contact.data.firstName || displayName(contact.data)}`;
	}

	async function catchUpSnooze(status: ContactStatus) {
		const contact = status.contact;
		const snoozed = snoozeContact(contact, today);
		if (!(await persist([snoozed]))) return;
		catchUpUndo = [
			updateContact(snoozed, { ...snoozed.data, snoozedUntil: contact.data.snoozedUntil })
		];
		catchUpNotice = `${contact.data.firstName || displayName(contact.data)} snoozed for a week`;
	}

	async function undoCatchUp() {
		const undo = catchUpUndo;
		catchUpUndo = null;
		catchUpNotice = '';
		if (!undo) return;
		// Re-stamp so the undo is newer than the change it reverses.
		const at = new Date().toISOString();
		await persist(
			undo.map((record) => ({
				...record,
				updatedAt: at,
				...(record.deletedAt ? { deletedAt: at } : {})
			}))
		);
	}

	async function resolveAnonymousImport(addToAccount: boolean) {
		const user = accountState.user;
		if (!user || anonymousImportBusy) return;
		anonymousImportBusy = true;
		try {
			if (addToAccount) {
				await ConnectStorage.claimAnonymousRecords(user.userId);
				records = await ConnectStorage.loadRecords(user.userId);
			}
			await ConnectStorage.markPromptedForAnonymousImport(user.userId);
			anonymousImportOpen = false;
			anonymousImportError = '';
			if (addToAccount) requestImmediateSync();
		} catch (error) {
			anonymousImportError = error instanceof Error ? error.message : 'Could not save your choice.';
		} finally {
			anonymousImportBusy = false;
		}
	}
</script>

<svelte:head>
	<title>ez-connect</title>
	<meta name="description" content="Keep in touch with the people you care about." />
</svelte:head>

<div class="app">
	{#if screen?.name === 'contact' && openStatus}
		<ContactPage
			status={openStatus}
			interactions={interactionsFor(openStatus.contact.id, interactions)}
			{contactsById}
			{today}
			{now}
			onBack={back}
			onEdit={() => open({ name: 'edit', id: openStatus.contact.id })}
			onLogCheckIn={() => (checkInFor = openStatus.contact.id)}
			onLogMeetup={() => open({ name: 'meetup', ids: [openStatus.contact.id] })}
			onPin={(channelId) => pinChannel(openStatus.contact, channelId)}
			onCopy={copyText}
			onDeleteInteraction={(interaction) => (confirmDeleteInteraction = interaction)}
		/>
	{:else if screen?.name === 'edit' && (!screen.id || editingContact)}
		{#key screen.id}
			<ContactEditor
				initial={editingContact?.data ?? null}
				onCancel={back}
				onSave={saveContact}
				onDelete={editingContact ? () => (confirmDeleteContact = editingContact) : undefined}
			/>
		{/key}
	{:else if screen?.name === 'meetup'}
		<MeetupLogger
			{contacts}
			{interactions}
			{today}
			preselected={screen.ids}
			onCancel={back}
			onSave={saveMeetup}
		/>
	{:else if screen?.name === 'catchup'}
		<CatchUp
			{statuses}
			{today}
			notice={catchUpNotice}
			onBack={() => {
				catchUpNotice = '';
				catchUpUndo = null;
				back();
			}}
			onOpen={(id) => open({ name: 'contact', id })}
			onDone={catchUpDone}
			onSnooze={catchUpSnooze}
			onUndo={catchUpUndo ? undoCatchUp : undefined}
			onCopy={copyText}
		/>
	{:else}
		<ContactList
			{statuses}
			{loaded}
			bind:sort
			onOpen={(id) => open({ name: 'contact', id })}
			onLogMeetup={() => open({ name: 'meetup', ids: [] })}
			onNewContact={() => open({ name: 'edit', id: null })}
			onCatchUp={() => open({ name: 'catchup' })}
		>
			{#snippet menu()}
				<div class="menu-control">
					<button
						type="button"
						class="ec-icon-button"
						aria-label="Open app menu"
						aria-haspopup="menu"
						aria-expanded={menuOpen}
						onclick={() => (menuOpen = !menuOpen)}
					>
						<ConnectIcon name="menu" />
					</button>
					{#if menuOpen}
						<FloatingMenu label="App menu" onDismiss={() => (menuOpen = false)}>
							<button type="button" role="menuitem" onclick={toggleTheme}>
								{theme === 'dark' ? 'Light mode' : 'Dark mode'}
							</button>
							{#if accountState.user}
								<button
									type="button"
									role="menuitem"
									disabled={syncBusy}
									onclick={requestImmediateSync}>{syncStatusLabel}</button
								>
								<button
									type="button"
									role="menuitem"
									disabled={accountState.authBusy || syncBusy}
									onclick={() => {
										menuOpen = false;
										void account.openLoginOrAccountList();
									}}>Switch account</button
								>
								<button
									type="button"
									role="menuitem"
									disabled={accountState.authBusy || syncBusy}
									onclick={() => {
										menuOpen = false;
										void account.openConnectedAccounts();
									}}>Profile</button
								>
								<button
									type="button"
									role="menuitem"
									disabled={accountState.authBusy || syncBusy}
									onclick={() => {
										menuOpen = false;
										void account.logoutCurrentAccount();
									}}>Log out</button
								>
								<div class="menu-stat">{accountState.displayName}</div>
							{:else}
								<button
									type="button"
									role="menuitem"
									disabled={!auth || accountState.authBusy}
									onclick={() => {
										menuOpen = false;
										void account.openLoginOrAccountList();
									}}>Login</button
								>
							{/if}
						</FloatingMenu>
					{/if}
				</div>
			{/snippet}
		</ContactList>
	{/if}
</div>

{#if checkInContact}
	<CheckInDialog
		contact={checkInContact}
		{today}
		onCancel={() => (checkInFor = null)}
		onSave={(checkIn) => saveCheckIn(checkInContact, checkIn)}
	/>
{/if}

{#if confirmDeleteContact}
	{@const contact = confirmDeleteContact}
	<ConfirmModal
		title="Delete contact?"
		message={`${displayName(contact.data)} and the check-ins and meetups only with them will be deleted on every device.`}
		actionLabel="Delete"
		danger
		onCancel={() => (confirmDeleteContact = null)}
		onConfirm={() => void deleteContact(contact)}
	/>
{/if}

{#if confirmDeleteInteraction}
	{@const interaction = confirmDeleteInteraction}
	<ConfirmModal
		title={interaction.data.type === 'meetup' ? 'Delete meetup?' : 'Delete check-in?'}
		message={interaction.data.type === 'meetup' && interaction.data.contactIds.length > 1
			? 'It will be removed from everyone who was there.'
			: 'It will be removed from the timeline.'}
		actionLabel="Delete"
		danger
		onCancel={() => (confirmDeleteInteraction = null)}
		onConfirm={() => void deleteInteraction(interaction)}
	/>
{/if}

<AccountDialogs controller={account} {syncBusy} />
<ToastStack notices={toastNotices} onDismiss={(id) => toastController.dismiss(id)} />
{#if accountState.contextTransition}
	<AccountLoading
		canceling={accountState.contextTransition.canceling}
		errorMessage={accountState.contextTransition.errorMessage}
		cancelable={accountState.contextTransition.cancelable}
		onCancel={() => void account.cancelContextTransition()}
	/>
{/if}
{#if anonymousImportOpen}
	<Modal title="Add contacts on this device to this account?" dismissible={false}>
		<p>There are contacts saved on this device. Would you like to add them to this account?</p>
		{#if anonymousImportError}<p role="alert">{anonymousImportError}</p>{/if}
		<svelte:fragment slot="actions">
			<Button disabled={anonymousImportBusy} onclick={() => void resolveAnonymousImport(false)}>
				No
			</Button>
			<Button
				variant="primary"
				disabled={anonymousImportBusy}
				onclick={() => void resolveAnonymousImport(true)}
			>
				Yes, add contacts
			</Button>
		</svelte:fragment>
	</Modal>
{/if}

<style>
	:global(body) {
		background: var(--color-bg);
		color: var(--color-fg);
	}

	.app {
		min-height: 100dvh;
	}

	.menu-control {
		position: relative;
	}

	.menu-stat {
		padding: var(--space-2) var(--space-3);
		color: var(--color-muted);
		font-size: var(--font-size-sm);
	}
</style>
