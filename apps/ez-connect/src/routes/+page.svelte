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
		AppUpdate,
		ConfirmModal,
		FloatingMenu,
		HandSetting,
		Modal,
		Button,
		ToastStack,
		createToastController
	} from '@ez/ui';
	import {
		createBrowserOAuth,
		keepClockClear,
		keepPageSize,
		NATIVE,
		phoneLocation,
		setWindowTheme
	} from '@ez/native';
	import { onMount } from 'svelte';
	import { auth, connectApi } from '$lib/api';
	import AddButton, { type AddChoice } from '$lib/components/AddButton.svelte';
	import CatchUp from '$lib/components/CatchUp.svelte';
	import CheckInScreen from '$lib/components/CheckInScreen.svelte';
	import CityField from '$lib/components/CityField.svelte';
	import ConnectIcon from '$lib/components/ConnectIcon.svelte';
	import ContactEditor from '$lib/components/ContactEditor.svelte';
	import ContactList from '$lib/components/ContactList.svelte';
	import ContactPage from '$lib/components/ContactPage.svelte';
	import ImportDialog, { type ImportResult } from '$lib/components/ImportDialog.svelte';
	import MapView from '$lib/components/MapView.svelte';
	import MeetupLogger from '$lib/components/MeetupLogger.svelte';
	import SearchScreen from '$lib/components/SearchScreen.svelte';
	import TopBar from '$lib/components/TopBar.svelte';
	import ViewsPanel, { type ConnectView } from '$lib/components/ViewsPanel.svelte';
	import { todayKey } from '$lib/connect/dates';
	import {
		contactLocations,
		contactStatus,
		countedInteractions,
		groupByCity,
		displayName,
		interactionsFor,
		liveContacts,
		parseContactSort,
		type ContactSort,
		type ContactStatus
	} from '$lib/connect/model';
	import {
		distanceKm,
		findPlace,
		loadPlaces,
		loadedPlaces,
		locateCities,
		type Place
	} from '$lib/connect/places';
	import { devicePhoneCountry } from '$lib/connect/phone';
	import { hasTag, tagCounts } from '$lib/connect/tags';
	import { newPeople } from '$lib/connect/vcard';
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
		type CheckInDraft,
		type ContactData,
		type LatLon,
		type MeetupDraft,
		type StoredConnectRecord,
		type StoredContact,
		type StoredInteraction
	} from '$lib/connect/types';

	// Storage keys keep their ez-connect prefix so saved settings survive the rename.
	const THEME_KEY = 'ez-connect-theme';
	const SORT_KEY = 'ez-connect-sort';
	const VIEW_KEY = 'ez-connect-view';
	const HERE_KEY = 'ez-connect-here';

	type Here = { label: string; location: LatLon };

	type LoadedRecords = {
		records: StoredConnectRecord[];
		promptAnonymousImport?: boolean;
		initialSyncCompleted?: boolean;
	};

	const syncController = createSyncController({ delayMs: 2000, runSync: executeSync });
	const account = createAccountDataController<LoadedRecords>({
		authClient: auth,
		appName: 'connect',
		webAppUrl: NATIVE ? 'https://connect.ethanzhao.ca' : undefined,
		browserOAuth: NATIVE && auth ? createBrowserOAuth(auth) : undefined,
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
	let view = $state<ConnectView>('contacts');
	let viewsOpen = $state(false);
	/** Shows only people with this tag, on the list and the map. */
	let tagFilter = $state<string | null>(null);
	let places = $state<Place[] | null>(loadedPlaces());
	let here = $state<Here | null>(null);
	let locating = $state(false);
	let herePickerOpen = $state(false);
	let hereQuery = $state('');
	let hereError = $state('');
	let theme = $state<'light' | 'dark'>('light');
	let menuOpen = $state(false);
	let importOpen = $state(false);
	let settingsOpen = $state(false);
	let syncBusy = $state(false);
	let syncStatus = $state<AppSyncStatus>('synced');
	let syncStatusLabel = $derived(getSyncStatusLabel(syncStatus));
	let anonymousImportOpen = $state(false);
	let anonymousImportBusy = $state(false);
	let anonymousImportError = $state('');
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
	const tags = $derived(tagCounts(contacts));
	const shownStatuses = $derived(
		tagFilter ? statuses.filter((status) => hasTag(status.contact.data, tagFilter!)) : statuses
	);
	const screen = $derived(page.state.screen ?? null);
	const openStatus = $derived(
		screen?.name === 'contact'
			? (statuses.find((status) => status.contact.id === screen.id) ?? null)
			: null
	);
	const editingContact = $derived(
		screen?.name === 'edit' && screen.id ? (contactsById.get(screen.id) ?? null) : null
	);
	/** The list or the map: no other screen is open, or the one that was is of someone now gone. */
	const listShown = $derived(
		!screen ||
			(screen.name === 'contact' && !openStatus) ||
			(screen.name === 'edit' && Boolean(screen.id) && !editingContact)
	);
	const locations = $derived(
		contactLocations(contacts, places ? (city) => findPlace(places!, city) : null)
	);
	const cityCount = $derived.by(() => {
		const count = groupByCity(statuses, locate).groups.length;
		return places || count ? count : null;
	});
	const locate = (contact: StoredContact) => locations.get(contact.id) ?? null;

	onMount(() => {
		if (NATIVE) {
			keepPageSize();
			keepClockClear();
		}
		const savedTheme = window.localStorage.getItem(THEME_KEY);
		theme =
			savedTheme === 'light' || savedTheme === 'dark'
				? savedTheme
				: window.matchMedia('(prefers-color-scheme: dark)').matches
					? 'dark'
					: 'light';
		showTheme();
		sort = parseContactSort(window.localStorage.getItem(SORT_KEY));
		if (window.localStorage.getItem(VIEW_KEY) === 'map') view = 'map';
		here = readHere();

		const unsubscribeAccount = account.subscribe((state) => (accountState = state));
		const initialUser = readCachedAuthSession(window.localStorage, AUTH_SESSION_CACHE_KEY);
		// Local records and the account load in the background; the list renders at once.
		const startTimer = setTimeout(() => void account.initialize({ initialUser }), 0);
		const clock = setInterval(() => (now = new Date()), 60_000);

		window.addEventListener('online', handleOnline);
		window.addEventListener('offline', handleOffline);
		document.addEventListener('visibilitychange', handleVisibility);

		return () => {
			clearTimeout(startTimer);
			clearInterval(clock);
			window.removeEventListener('online', handleOnline);
			window.removeEventListener('offline', handleOffline);
			document.removeEventListener('visibilitychange', handleVisibility);
			unsubscribeAccount();
			account.destroy();
			syncController.cancel();
		};
	});

	$effect(() => {
		window.localStorage.setItem(SORT_KEY, sort);
	});

	$effect(() => {
		window.localStorage.setItem(VIEW_KEY, view);
	});

	// The city list loads in the background once the map or distance sort needs it.
	$effect(() => {
		if (places || (view !== 'map' && sort !== 'distance')) return;
		loadPlaces().then(
			(list) => (places = list),
			() => toastController.show('Could not load the city list. Try again when online.')
		);
	});

	function readHere(): Here | null {
		try {
			const saved = JSON.parse(window.localStorage.getItem(HERE_KEY) ?? 'null');
			if (
				saved &&
				typeof saved.label === 'string' &&
				Number.isFinite(saved.location?.lat) &&
				Number.isFinite(saved.location?.lon)
			) {
				return saved as Here;
			}
		} catch {
			// A broken saved value is the same as none.
		}
		return null;
	}

	function setHere(next: Here) {
		here = next;
		herePickerOpen = false;
		hereError = '';
		window.localStorage.setItem(HERE_KEY, JSON.stringify(next));
	}

	function nearestLabel(location: LatLon) {
		if (!places?.length) return 'your location';
		let best = places[0]!;
		let bestKm = Infinity;
		for (const place of places) {
			const km = distanceKm(location, place);
			if (km < bestKm) {
				best = place;
				bestKm = km;
			}
		}
		return bestKm < 60 ? best.label : 'your location';
	}

	/** Asks the browser or the phone where you are; if that's refused or fails, you pick a city. */
	function findHere() {
		hereError = '';
		const geolocation = NATIVE ? phoneLocation : navigator.geolocation;
		if (!geolocation) {
			herePickerOpen = true;
			return;
		}
		locating = true;
		geolocation.getCurrentPosition(
			async (position) => {
				const location = { lat: position.coords.latitude, lon: position.coords.longitude };
				try {
					places ??= await loadPlaces();
				} catch {
					// The label falls back to "your location".
				}
				locating = false;
				setHere({ label: nearestLabel(location), location });
			},
			() => {
				locating = false;
				hereError = "Couldn't get your location. Pick your city instead.";
				herePickerOpen = true;
			},
			{ timeout: 10_000, maximumAge: 30 * 60_000 }
		);
	}

	function pickSort(next: ContactSort) {
		sort = next;
		if (next === 'distance' && !here) findHere();
	}

	function pickView(next: ConnectView) {
		view = next;
		viewsOpen = false;
		window.scrollTo({ top: 0 });
	}

	/** Adds imported people, skipping anyone with the same name as someone already here. */
	async function importContacts(list: ContactData[]): Promise<ImportResult> {
		let cityList = places;
		try {
			cityList ??= places = await loadPlaces();
		} catch {
			// Without the city list, cities come in as typed and the map finds them later.
		}
		const { fresh: people, skipped } = newPeople(
			list,
			contacts.map((contact) => contact.data)
		);
		const located = await locateCities(
			people.map((data) => data.city),
			cityList
		);
		const fresh = people.map((data) => {
			const place = located.get(data.city.trim()) ?? null;
			return createContact(userId, {
				...data,
				city: place?.label ?? data.city,
				location: place ? { lat: place.lat, lon: place.lon } : null,
				timeZone: place?.zone ?? null
			});
		});
		if (fresh.length && !(await persist(fresh))) throw new Error('Could not save the contacts.');
		return { added: fresh.length, skipped };
	}

	function pickTag(next: string | null) {
		tagFilter = next;
		viewsOpen = false;
		window.scrollTo({ top: 0 });
	}

	/** From a tag on a contact page: back to the list, showing everyone with that tag. */
	function showTag(tag: string) {
		tagFilter = tag;
		view = 'contacts';
		back();
	}

	function pickAdd(choice: AddChoice) {
		if (choice === 'checkin') open({ name: 'checkin', ids: [] });
		else if (choice === 'meetup') open({ name: 'meetup', ids: [] });
		else open({ name: 'edit', id: null });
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
		showTheme();
		window.localStorage.setItem(THEME_KEY, theme);
	}

	function showTheme() {
		document.body.dataset.theme = theme;
		if (NATIVE) setWindowTheme(theme);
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

	async function saveCheckIn(draft: CheckInDraft) {
		const record = createInteraction(userId, {
			type: 'checkin',
			contactIds: draft.contactIds,
			date: draft.date,
			channel: draft.channel,
			place: '',
			note: draft.note
		});
		if (!(await persist([record]))) return;
		const first = contactsById.get(draft.contactIds[0] ?? '');
		const name = first ? first.data.firstName || displayName(first.data) : 'them';
		toastController.show(
			draft.contactIds.length > 1
				? `Logged a check-in with ${name} and ${draft.contactIds.length - 1} more`
				: `Logged a check-in with ${name}`
		);
		back();
	}

	async function deleteInteraction(interaction: StoredInteraction) {
		confirmDeleteInteraction = null;
		await persist([deleteRecord(interaction)]);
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
	<title>connect</title>
	<meta name="description" content="Keep in touch with the people you care about." />
</svelte:head>

<div class="app" style:--ec-map-top={tagFilter ? '6.5rem' : undefined}>
	{#if screen?.name === 'contact' && openStatus}
		<ContactPage
			status={openStatus}
			interactions={interactionsFor(openStatus.contact.id, interactions)}
			{contactsById}
			{today}
			{now}
			onBack={back}
			onEdit={() => open({ name: 'edit', id: openStatus.contact.id })}
			onDelete={() => (confirmDeleteContact = openStatus.contact)}
			onLogCheckIn={() => open({ name: 'checkin', ids: [openStatus.contact.id] })}
			onLogMeetup={() => open({ name: 'meetup', ids: [openStatus.contact.id] })}
			onCopy={copyText}
			onTag={showTag}
			onDeleteInteraction={(interaction) => (confirmDeleteInteraction = interaction)}
		/>
	{:else if screen?.name === 'edit' && (!screen.id || editingContact)}
		{#key screen.id}
			<ContactEditor
				initial={editingContact?.data ?? null}
				knownTags={tags}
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
	{:else if screen?.name === 'checkin'}
		<CheckInScreen
			{contacts}
			{interactions}
			{today}
			preselected={screen.ids}
			onCancel={back}
			onSave={saveCheckIn}
		/>
	{:else if screen?.name === 'search'}
		<SearchScreen {statuses} onBack={back} onOpen={(id) => open({ name: 'contact', id })} />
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
		<TopBar
			{viewsOpen}
			sort={view === 'contacts' ? sort : undefined}
			onViews={() => (viewsOpen = true)}
			onSearch={() => open({ name: 'search' })}
			onSort={pickSort}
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
						<ConnectIcon name="more" />
					</button>
					{#if menuOpen}
						<FloatingMenu label="App menu" onDismiss={() => (menuOpen = false)}>
							<button type="button" role="menuitem" onclick={toggleTheme}>
								{theme === 'dark' ? 'Light mode' : 'Dark mode'}
							</button>
							<button
								type="button"
								role="menuitem"
								onclick={() => {
									menuOpen = false;
									importOpen = true;
								}}>Import…</button
							>
							<button
								type="button"
								role="menuitem"
								class="settings-item"
								onclick={() => {
									menuOpen = false;
									settingsOpen = true;
								}}>Settings</button
							>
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
		</TopBar>
		{#if tagFilter}
			<div class="tag-filter">
				<span class="tag-chip">
					{tagFilter}
					<button
						type="button"
						aria-label={`Show everyone, not only ${tagFilter}`}
						onclick={() => (tagFilter = null)}
					>
						<ConnectIcon name="close" size={12} />
					</button>
				</span>
				<span class="ec-muted">
					{shownStatuses.length === 1 ? '1 person' : `${shownStatuses.length} people`}
				</span>
			</div>
		{/if}
		{#if view === 'map'}
			<MapView
				statuses={shownStatuses}
				{locate}
				ready={Boolean(places)}
				{here}
				onOpen={(id) => open({ name: 'contact', id })}
			/>
		{:else}
			<ContactList
				statuses={shownStatuses}
				filtered={Boolean(tagFilter)}
				{loaded}
				{sort}
				{here}
				{locate}
				{locating}
				onChangeHere={() => (herePickerOpen = true)}
				onOpen={(id) => open({ name: 'contact', id })}
				onCatchUp={() => open({ name: 'catchup' })}
			/>
		{/if}
		<ViewsPanel
			open={viewsOpen}
			{view}
			contactCount={contacts.length}
			{cityCount}
			{tags}
			tag={tagFilter}
			onPickTag={pickTag}
			onPick={pickView}
			onClose={() => (viewsOpen = false)}
		/>
	{/if}
	<!-- On its own, so only the button and its menu fade over the screen that opens, not the list. -->
	{#if listShown}<AddButton onPick={pickAdd} />{/if}
</div>

{#if importOpen}
	<ImportDialog
		homeIso={devicePhoneCountry()}
		onImport={importContacts}
		onClose={() => (importOpen = false)}
	/>
{/if}

{#if settingsOpen}
	<Modal title="Settings" onClose={() => (settingsOpen = false)}>
		<HandSetting />
		<svelte:fragment slot="actions">
			<Button variant="primary" onclick={() => (settingsOpen = false)}>Done</Button>
		</svelte:fragment>
	</Modal>
{/if}

{#if herePickerOpen}
	<Modal
		title="Where are you?"
		onClose={() => {
			herePickerOpen = false;
			hereError = '';
		}}
	>
		<p class="ec-muted here-note">Distances are measured from here.</p>
		{#if hereError}<p role="alert" class="here-error">{hereError}</p>{/if}
		<CityField
			value={hereQuery}
			label="Your city"
			placeholder="Toronto, Canada"
			autofocus
			onType={(text) => (hereQuery = text)}
			onPick={(place) => {
				hereQuery = '';
				setHere({ label: place.label, location: { lat: place.lat, lon: place.lon } });
			}}
		/>
		<svelte:fragment slot="actions">
			<Button
				onclick={() => {
					herePickerOpen = false;
					hereError = '';
				}}>Cancel</Button
			>
			<Button
				variant="primary"
				disabled={locating}
				onclick={() => {
					herePickerOpen = false;
					findHere();
				}}>Use my location</Button
			>
		</svelte:fragment>
	</Modal>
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
<ToastStack notices={toastNotices} onDismiss={(id) => toastController.dismiss(id)}>
	{#if !NATIVE}
		<AppUpdate
			app="connect"
			readyToReload={() => !['edit', 'meetup', 'checkin'].includes(screen?.name ?? '')}
			required={syncStatus === 'update_required'}
		/>
	{/if}
</ToastStack>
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
	.tag-filter {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: min(100%, 40rem);
		margin: 0 auto;
		padding: var(--space-1) var(--space-4) var(--space-3);
		font-size: var(--font-size-sm);
	}

	.tag-chip {
		display: inline-flex;
		align-items: center;
		height: 2rem;
		padding: 0 2px 0 var(--space-3);
		border-radius: var(--radius-round);
		background: var(--color-fg);
		color: var(--color-bg);
	}

	.tag-chip button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.75rem;
		height: 1.75rem;
		padding: 0;
		border: 0;
		border-radius: var(--radius-round);
		background: transparent;
		color: inherit;
		cursor: pointer;
	}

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

	/* The hand is the only setting, and it is only for phones; see ActionButton in @ez/ui. */
	.settings-item {
		display: none;
	}

	@media (max-width: 40rem) and (pointer: coarse) {
		.settings-item {
			display: block;
		}
	}

	.here-note,
	.here-error {
		margin: 0 0 var(--space-3);
	}

	.here-error {
		color: var(--color-danger);
	}

	.menu-stat {
		padding: var(--space-2) var(--space-3);
		color: var(--color-muted);
		font-size: var(--font-size-sm);
	}
</style>
