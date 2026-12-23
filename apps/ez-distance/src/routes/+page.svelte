<script lang="ts">
	import { replaceState } from '$app/navigation';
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
		Button,
		ConfirmModal,
		FloatingMenu,
		Modal,
		TextInput,
		ToastStack,
		createToastController
	} from '@ez/ui';
	import { onMount, tick } from 'svelte';
	import { auth, distanceApi } from '$lib/api';
	import DistanceIcon from '$lib/components/DistanceIcon.svelte';
	import GuideModal from '$lib/components/GuideModal.svelte';
	import MapView from '$lib/components/MapView.svelte';
	import PagesPanel from '$lib/components/PagesPanel.svelte';
	import PersonPanel from '$lib/components/PersonPanel.svelte';
	import TextPane from '$lib/components/TextPane.svelte';
	import {
		personId,
		readText,
		removePerson,
		withoutOldHelpNote,
		renamePerson,
		setTie,
		tidyText
	} from '$lib/distance/document';
	import { layout } from '$lib/distance/layout';
	import {
		createExamplePage,
		createPage,
		deletePage,
		livePages,
		updatePage
	} from '$lib/distance/records';
	import { DistanceStorage } from '$lib/distance/storage';
	import { syncDistancePages } from '$lib/distance/sync';
	import type {
		Closeness,
		GroupStyle,
		Network,
		Point,
		Positions,
		StoredPage
	} from '$lib/distance/types';
	import {
		APP_UPDATED_NOTICE,
		APP_UPDATED_NOTICE_EVENT,
		consumeQueuedAppUpdatedNotice
	} from '$lib/pwa-update-notice';

	const THEME_KEY = 'ez-distance-theme';
	const PAGE_KEY = 'ez-distance-page';
	const GROUP_STYLE_KEY = 'ez-distance-groups';
	const SUGGEST_KEY = 'ez-distance-suggest';
	const SAVE_DELAY_MS = 600;
	const LAYOUT_DELAY_MS = 200;

	type LoadedPages = {
		pages: StoredPage[];
		promptAnonymousImport?: boolean;
		initialSyncCompleted?: boolean;
	};

	const syncController = createSyncController({ delayMs: 2000, runSync: executeSync });
	const account = createAccountDataController<LoadedPages>({
		authClient: auth,
		appName: 'distance',
		adapter: {
			async loadAnonymous() {
				return { pages: await DistanceStorage.loadPages(null) };
			},
			async loadAccount(user, options = {}) {
				const [stored, anonymousPages, alreadyPrompted] = await Promise.all([
					DistanceStorage.loadPages(user.userId),
					DistanceStorage.loadPages(null),
					DistanceStorage.hasPromptedForAnonymousImport(user.userId)
				]);
				let accountPages = stored;
				let initialSyncCompleted = false;
				if (options.signal && stored.length === 0) {
					if (!distanceApi || !navigator.onLine) {
						throw new Error('Account data is not available offline.');
					}
					await syncDistancePages(distanceApi, user.userId, options.signal);
					accountPages = await DistanceStorage.loadPages(user.userId);
					initialSyncCompleted = true;
				}
				return {
					pages: accountPages,
					initialSyncCompleted,
					promptAnonymousImport:
						!alreadyPrompted && anonymousPages.some((p) => !p.deletedAt && !p.lastSyncedAt)
				};
			},
			onLoaded({ user, data }) {
				pages = data.pages;
				loaded = true;
				anonymousImportOpen = Boolean(user && data.promptAnonymousImport);
				openPage(pickStartPage(), { fit: true });
				if (user && !data.initialSyncCompleted) queueMicrotask(requestImmediateSync);
				void ensureAPage();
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
	let pages = $state<StoredPage[]>([]);
	let loaded = $state(false);
	let activeId = $state<string | null>(null);
	/** The open page's text as typed. Saved a moment after typing stops. */
	let text = $state('');
	/** Where everyone is drawn now; eases toward each new layout. */
	let positions = $state<Positions>({});
	let selected = $state<string | null>(null);
	let focusGroup = $state<string | null>(null);
	let groupStyle = $state<GroupStyle>('outline');
	let suggest = $state(false);
	let fitKey = $state('');
	let view = $state<'map' | 'text'>('map');
	let pagesOpen = $state(false);
	let menuOpen = $state(false);
	let renameOpen = $state(false);
	let guideOpen = $state(false);
	let renameValue = $state('');
	let confirmDeletePage = $state(false);
	let confirmRemovePerson = $state<string | null>(null);
	let theme = $state<'light' | 'dark'>('light');
	let syncBusy = $state(false);
	let syncStatus = $state<AppSyncStatus>('synced');
	let syncStatusLabel = $derived(getSyncStatusLabel(syncStatus));
	let anonymousImportOpen = $state(false);
	let anonymousImportBusy = $state(false);
	let anonymousImportError = $state('');
	let toastNotices = $state<Array<{ id: number; message: string }>>([]);
	const toastController = createToastController((notices) => (toastNotices = notices));

	const userId = $derived(accountState.user?.userId ?? null);
	const shown = $derived(livePages(pages));
	const activePage = $derived(shown.find((p) => p.id === activeId) ?? null);
	const parsed = $derived(readText(text));
	const net = $derived(parsed.net);
	const counts = $derived(
		new Map(
			shown.map((p) => [
				p.id,
				p.id === activeId ? net.people.length : readText(p.data.text).net.people.length
			])
		)
	);
	const summary = $derived(
		[
			plural(net.people.length, 'person', 'people'),
			plural(net.ties.length, 'tie', 'ties'),
			plural(net.groups.length, 'group', 'groups')
		].join(' · ')
	);

	function plural(n: number, one: string, many: string) {
		return `${n} ${n === 1 ? one : many}`;
	}

	// ---- layout ------------------------------------------------------------------------

	let layoutTimer: ReturnType<typeof setTimeout> | undefined;
	let frame = 0;
	let laidOut = '';

	function signature(network: Network) {
		return JSON.stringify([network.people, network.ties, network.groups]);
	}

	$effect(() => {
		const next = net;
		const key = `${activeId}\n${signature(next)}`;
		// A layout still waiting is for text or a page that is no longer on screen.
		clearTimeout(layoutTimer);
		if (!loaded || key === laidOut) return;
		layoutTimer = setTimeout(() => {
			laidOut = key;
			relayout(next);
		}, LAYOUT_DELAY_MS);
	});

	/** Lays the network out again from where everyone is now, then eases them there. */
	function relayout(network: Network, fresh = false) {
		const from = $state.snapshot(positions) as Positions;
		const to = layout(network, fresh ? {} : { previous: from }).pos;
		animate(from, to);
	}

	function animate(from: Positions, to: Positions) {
		cancelAnimationFrame(frame);
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			positions = to;
			scheduleSave();
			return;
		}
		const start = performance.now();
		const step = (now: number) => {
			const t = Math.min(1, (now - start) / 450);
			const e = 1 - (1 - t) ** 3;
			const next: Positions = {};
			for (const [id, b] of Object.entries(to)) {
				const a = from[id] ?? b;
				next[id] = { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e };
			}
			positions = next;
			if (t < 1) frame = requestAnimationFrame(step);
			else scheduleSave();
		};
		frame = requestAnimationFrame(step);
	}

	// ---- pages -------------------------------------------------------------------------

	function pickStartPage() {
		const saved = window.localStorage.getItem(PAGE_KEY);
		return (shown.find((p) => p.id === saved) ?? shown[0] ?? null)?.id ?? null;
	}

	function openPage(id: string | null, options: { fit?: boolean } = {}) {
		flushSave();
		const next = shown.find((p) => p.id === id) ?? null;
		activeId = next?.id ?? null;
		text = next?.data.text ?? '';
		positions = { ...(next?.data.positions ?? {}) };
		selected = null;
		focusGroup = null;
		cancelAnimationFrame(frame);
		clearTimeout(layoutTimer);
		if (next) {
			window.localStorage.setItem(PAGE_KEY, next.id);
			// Places anyone without a saved spot before the first paint, keeping the rest.
			const network = readText(next.data.text).net;
			positions = layout(network, { previous: positions }).pos;
			laidOut = `${next.id}\n${signature(network)}`;
		}
		if (next && withoutOldHelpNote(text) !== text) {
			// The Guide in the menu replaced the note older versions put at the top of each page.
			text = withoutOldHelpNote(text);
			scheduleSave();
		}
		if (options.fit) fitKey = `${activeId}:${Date.now()}`;
	}

	async function ensureAPage() {
		if (shown.length) return;
		const first = userId ? createPage(userId, { name: 'Untitled' }) : createExamplePage(null);
		if (await persist([first])) openPage(first.id, { fit: true });
	}

	async function newPage() {
		pagesOpen = false;
		const created = createPage(userId, { name: `Page ${shown.length + 1}` });
		if (!(await persist([created]))) return;
		openPage(created.id, { fit: true });
		view = 'text';
		await tick();
		document.getElementById('page-text')?.focus();
	}

	let saveTimer: ReturnType<typeof setTimeout> | undefined;

	function scheduleSave() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(flushSave, SAVE_DELAY_MS);
	}

	/** Writes the open page's text and picture now, if either changed. */
	function flushSave() {
		clearTimeout(saveTimer);
		saveTimer = undefined;
		const current = activePage;
		if (!current) return;
		const nextPositions = $state.snapshot(positions) as Positions;
		const roundedSame =
			JSON.stringify(roundAll(nextPositions)) === JSON.stringify(current.data.positions);
		if (current.data.text === text && roundedSame) return;
		void persist([updatePage(current, { text, positions: nextPositions })]);
	}

	function roundAll(p: Positions) {
		return Object.fromEntries(
			Object.entries(p).map(([id, q]) => [id, { x: Math.round(q.x), y: Math.round(q.y) }])
		);
	}

	function editText(next: string) {
		text = next;
		scheduleSave();
	}

	async function renamePage() {
		const current = activePage;
		renameOpen = false;
		if (!current || !renameValue.trim()) return;
		flushSave();
		await persist([updatePage(current, { name: renameValue })]);
	}

	async function removePage() {
		const current = activePage;
		confirmDeletePage = false;
		if (!current) return;
		clearTimeout(saveTimer);
		saveTimer = undefined;
		if (!(await persist([deletePage(current)]))) return;
		toastController.show(`Deleted ${current.data.name}`);
		activeId = null;
		openPage(shown[0]?.id ?? null, { fit: true });
		void ensureAPage();
	}

	// ---- edits from the map --------------------------------------------------------------

	function nameOf(id: string) {
		return net.people.find((p) => p.id === id)?.name ?? id;
	}

	function setCloseness(otherId: string, k: Closeness | 0) {
		if (!selected) return;
		editText(setTie(text, nameOf(selected), nameOf(otherId), k));
	}

	function rename(name: string) {
		if (!selected) return;
		const before = selected;
		const next = renamePerson(text, nameOf(before), name);
		if (next === text) return;
		const after = personId(name);
		if (positions[before]) {
			const moved = { ...positions, [after]: positions[before]! };
			delete moved[before];
			positions = moved;
		}
		selected = after;
		laidOut = `${activeId}\n${signature(readText(next).net)}`;
		editText(next);
	}

	function remove(id: string) {
		confirmRemovePerson = null;
		if (selected === id) selected = null;
		editText(removePerson(text, nameOf(id)));
	}

	function drag(id: string, at: Point) {
		cancelAnimationFrame(frame);
		positions = { ...positions, [id]: at };
	}

	function drop(id: string, at: Point) {
		positions = { ...positions, [id]: at };
		relayout(net);
	}

	async function copyText() {
		menuOpen = false;
		try {
			await navigator.clipboard.writeText(text);
			toastController.show('Copied the text');
		} catch {
			toastController.show('Could not copy. Select the text and copy it instead.');
		}
	}

	function tidy() {
		menuOpen = false;
		editText(tidyText(text));
	}

	function tidyLayout() {
		menuOpen = false;
		relayout(net, true);
		fitKey = `${activeId}:tidy:${Date.now()}`;
	}

	// ---- storage and sync --------------------------------------------------------------

	async function persist(next: StoredPage[]) {
		const forUser = userId;
		const changed = $state.snapshot(next) as StoredPage[];
		try {
			await DistanceStorage.savePages(changed);
		} catch (error) {
			toastController.show(
				error instanceof Error ? `Could not save: ${error.message}` : 'Could not save.'
			);
			return false;
		}
		if (userId !== forUser) return false;
		const byId = new Map(changed.map((p) => [p.id, p]));
		pages = [
			...pages.map((p) => byId.get(p.id) ?? p),
			...changed.filter((p) => !pages.some((existing) => existing.id === p.id))
		];
		scheduleSync();
		return true;
	}

	/** After a sync or another tab's save: take the open page's newer text unless typing is pending. */
	function adoptStored(next: StoredPage[]) {
		pages = next;
		const fresh = livePages(next).find((p) => p.id === activeId);
		if (!fresh) {
			openPage(livePages(next)[0]?.id ?? null, { fit: true });
			void ensureAPage();
			return;
		}
		if (saveTimer === undefined && fresh.data.text !== text) {
			text = fresh.data.text;
			positions = { ...positions, ...fresh.data.positions };
		}
	}

	function scheduleSync() {
		if (!accountState.user || !distanceApi) return;
		if (!navigator.onLine) {
			syncStatus = 'offline';
			return;
		}
		syncController.scheduleDebounced();
	}

	function requestImmediateSync() {
		if (!accountState.user || !distanceApi) return;
		if (!navigator.onLine) {
			syncStatus = 'offline';
			return;
		}
		syncController.requestImmediate();
	}

	async function executeSync() {
		const forUser = accountState.user?.userId;
		if (!distanceApi || !forUser) return;
		if (!navigator.onLine) {
			syncStatus = 'offline';
			return;
		}
		syncBusy = true;
		syncStatus = 'syncing';
		try {
			const result = await syncDistancePages(distanceApi, forUser);
			if (accountState.user?.userId !== forUser) return;
			adoptStored(result.items);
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

	async function reloadPages() {
		const forUser = userId;
		try {
			const next = await DistanceStorage.loadPages(forUser);
			if (userId === forUser && loaded) adoptStored(next);
		} catch {
			// Keep what is on screen; the next save or sync tries storage again.
		}
	}

	async function resolveAnonymousImport(addToAccount: boolean) {
		const user = accountState.user;
		if (!user || anonymousImportBusy) return;
		anonymousImportBusy = true;
		try {
			if (addToAccount) {
				await DistanceStorage.claimAnonymousPages(user.userId);
				adoptStored(await DistanceStorage.loadPages(user.userId));
			}
			await DistanceStorage.markPromptedForAnonymousImport(user.userId);
			anonymousImportOpen = false;
			anonymousImportError = '';
			if (addToAccount) requestImmediateSync();
		} catch (error) {
			anonymousImportError = error instanceof Error ? error.message : 'Could not save your choice.';
		} finally {
			anonymousImportBusy = false;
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

	function handleVisibility() {
		if (document.visibilityState === 'hidden') {
			flushSave();
			return;
		}
		void reloadPages();
		requestImmediateSync();
	}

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

	function toggleTheme() {
		theme = theme === 'dark' ? 'light' : 'dark';
		document.body.dataset.theme = theme;
		window.localStorage.setItem(THEME_KEY, theme);
	}

	function pickGroupStyle(next: GroupStyle) {
		groupStyle = next;
		window.localStorage.setItem(GROUP_STYLE_KEY, next);
	}

	function toggleSuggest() {
		suggest = !suggest;
		window.localStorage.setItem(SUGGEST_KEY, suggest ? '1' : '0');
	}

	onMount(() => {
		const savedTheme = window.localStorage.getItem(THEME_KEY);
		theme =
			savedTheme === 'light' || savedTheme === 'dark'
				? savedTheme
				: window.matchMedia('(prefers-color-scheme: dark)').matches
					? 'dark'
					: 'light';
		document.body.dataset.theme = theme;
		const savedStyle = window.localStorage.getItem(GROUP_STYLE_KEY);
		if (savedStyle === 'outline' || savedStyle === 'bubble' || savedStyle === 'off') {
			groupStyle = savedStyle;
		}
		suggest = window.localStorage.getItem(SUGGEST_KEY) === '1';

		const unsubscribeAccount = account.subscribe((state) => (accountState = state));
		const initialUser = readCachedAuthSession(window.localStorage, AUTH_SESSION_CACHE_KEY);
		// Local pages and the account load in the background; the app renders at once.
		const startTimer = setTimeout(() => void account.initialize({ initialUser }), 0);

		window.addEventListener('online', handleOnline);
		window.addEventListener('offline', handleOffline);
		window.addEventListener('pagehide', flushSave);
		document.addEventListener('visibilitychange', handleVisibility);
		window.addEventListener(APP_UPDATED_NOTICE_EVENT, handleAppUpdatedNotice);
		showQueuedAppUpdatedNotice();

		return () => {
			clearTimeout(startTimer);
			flushSave();
			cancelAnimationFrame(frame);
			window.removeEventListener('online', handleOnline);
			window.removeEventListener('offline', handleOffline);
			window.removeEventListener('pagehide', flushSave);
			document.removeEventListener('visibilitychange', handleVisibility);
			window.removeEventListener(APP_UPDATED_NOTICE_EVENT, handleAppUpdatedNotice);
			unsubscribeAccount();
			account.destroy();
			syncController.cancel();
		};
	});
</script>

<svelte:head>
	<title>{activePage ? `${activePage.data.name} · distance` : 'distance'}</title>
</svelte:head>

<div class="app" class:show-text={view === 'text'}>
	<header class="top-bar">
		<div class="left">
			<button
				type="button"
				class="dt-icon-button"
				aria-label="Open pages"
				aria-expanded={pagesOpen}
				onclick={() => (pagesOpen = true)}
			>
				<DistanceIcon name="menu" />
			</button>
			{#if activePage}
				<button
					type="button"
					class="page-name"
					title="Rename page"
					onclick={() => {
						renameValue = activePage?.data.name ?? '';
						renameOpen = true;
					}}>{activePage.data.name}</button
				>
			{/if}
		</div>
		<div class="actions">
			<div class="switch" role="group" aria-label="Show">
				<button
					type="button"
					class="dt-icon-button"
					aria-label="Map"
					aria-pressed={view === 'map'}
					onclick={() => (view = 'map')}
				>
					<DistanceIcon name="map" />
				</button>
				<button
					type="button"
					class="dt-icon-button"
					aria-label="Text"
					aria-pressed={view === 'text'}
					onclick={() => (view = 'text')}
				>
					<DistanceIcon name="text" />
				</button>
			</div>
			<button
				type="button"
				class="dt-icon-button"
				aria-label="Fit everyone in view"
				onclick={() => (fitKey = `${activeId}:fit:${Date.now()}`)}
			>
				<DistanceIcon name="fit" />
			</button>
			<div class="menu-control">
				<button
					type="button"
					class="dt-icon-button"
					aria-label="Open app menu"
					aria-haspopup="menu"
					aria-expanded={menuOpen}
					onclick={() => (menuOpen = !menuOpen)}
				>
					<DistanceIcon name="more" />
				</button>
				{#if menuOpen}
					<FloatingMenu label="App menu" onDismiss={() => (menuOpen = false)}>
						<div class="menu-heading">Groups</div>
						{#each [['outline', 'Outline'], ['bubble', 'Bubble'], ['off', 'Hidden']] as const as [value, label] (value)}
							<button
								type="button"
								role="menuitemradio"
								class="menu-option"
								aria-checked={groupStyle === value}
								onclick={() => pickGroupStyle(value)}
							>
								<span>{label}</span>
								{#if groupStyle === value}<DistanceIcon name="check" size={16} />{/if}
							</button>
						{/each}
						<button
							type="button"
							role="menuitemcheckbox"
							class="menu-option"
							aria-checked={suggest}
							onclick={toggleSuggest}
						>
							<span>Suggest groups</span>
							{#if suggest}<DistanceIcon name="check" size={16} />{/if}
						</button>
						<div class="menu-rule"></div>
						<button type="button" role="menuitem" onclick={tidyLayout}>Tidy the map</button>
						<button type="button" role="menuitem" onclick={tidy}>Tidy the text</button>
						<button type="button" role="menuitem" onclick={copyText}>Copy text</button>
						<button
							type="button"
							role="menuitem"
							disabled={!activePage}
							onclick={() => {
								menuOpen = false;
								confirmDeletePage = true;
							}}>Delete page</button
						>
						<div class="menu-rule"></div>
						<button
							type="button"
							role="menuitem"
							onclick={() => {
								menuOpen = false;
								guideOpen = true;
							}}>Guide</button
						>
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
									flushSave();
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
									flushSave();
									void account.openLoginOrAccountList();
								}}>Login</button
							>
						{/if}
					</FloatingMenu>
				{/if}
			</div>
		</div>
	</header>

	<main class="work">
		<div class="text-side">
			{#if activePage}
				<TextPane
					{text}
					issues={parsed.issues}
					{summary}
					onInput={editText}
					onCopy={copyText}
					onTidy={tidy}
				/>
			{/if}
		</div>
		<div class="map-side" class:with-person={Boolean(selected)}>
			{#if activePage}
				<MapView
					{net}
					{positions}
					{selected}
					{focusGroup}
					{groupStyle}
					{suggest}
					{fitKey}
					onSelect={(id) => {
						selected = id;
						if (id) focusGroup = null;
					}}
					onSelectGroup={(id) => {
						focusGroup = id;
						if (id) selected = null;
					}}
					onDrag={drag}
					onDrop={drop}
				/>
				{#if !net.people.length}
					<p class="empty dt-muted">Type names in the text, like Maya --- Ben.</p>
				{/if}
			{/if}
			{#if selected && net.people.some((p) => p.id === selected)}
				<div class="person">
					<PersonPanel
						{net}
						id={selected}
						onSet={setCloseness}
						onRename={rename}
						onRemove={() => (confirmRemovePerson = selected)}
						onClose={() => (selected = null)}
					/>
				</div>
			{/if}
		</div>
	</main>
</div>

<PagesPanel
	open={pagesOpen}
	pages={shown}
	{activeId}
	{counts}
	onPick={(id) => {
		pagesOpen = false;
		openPage(id, { fit: true });
	}}
	onNew={() => void newPage()}
	onClose={() => (pagesOpen = false)}
/>

{#if renameOpen}
	<Modal title="Rename page" onClose={() => (renameOpen = false)}>
		<form
			id="rename-form"
			onsubmit={(event) => {
				event.preventDefault();
				void renamePage();
			}}
		>
			<TextInput bind:value={renameValue} ariaLabel="Page name" autocomplete="off" />
		</form>
		<svelte:fragment slot="actions">
			<Button onclick={() => (renameOpen = false)}>Cancel</Button>
			<Button variant="primary" onclick={() => void renamePage()}>Save</Button>
		</svelte:fragment>
	</Modal>
{/if}

{#if guideOpen}
	<GuideModal onClose={() => (guideOpen = false)} />
{/if}

{#if confirmDeletePage && activePage}
	<ConfirmModal
		title="Delete page?"
		message={`${activePage.data.name} will be deleted on every device.`}
		actionLabel="Delete"
		danger
		onCancel={() => (confirmDeletePage = false)}
		onConfirm={() => void removePage()}
	/>
{/if}

{#if confirmRemovePerson}
	{@const id = confirmRemovePerson}
	<ConfirmModal
		title={`Remove ${nameOf(id)}?`}
		message="They come out of every line of this page: their ties and their groups."
		actionLabel="Remove"
		danger
		onCancel={() => (confirmRemovePerson = null)}
		onConfirm={() => remove(id)}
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
	<Modal title="Add pages on this device to this account?" dismissible={false}>
		<p>There are pages saved on this device. Would you like to add them to this account?</p>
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
				Yes, add pages
			</Button>
		</svelte:fragment>
	</Modal>
{/if}

<style>
	.app {
		display: flex;
		flex-direction: column;
		height: 100dvh;
		background: var(--color-bg);
		color: var(--color-fg);
		font-size: var(--font-size-md);
	}

	.top-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		min-height: 3.5rem;
		box-sizing: border-box;
		padding: calc(env(safe-area-inset-top) + var(--space-1)) var(--space-2) var(--space-1);
		border-bottom: 1px solid var(--color-border);
	}

	.left,
	.actions {
		display: flex;
		align-items: center;
		gap: 2px;
		min-width: 0;
	}

	.page-name {
		overflow: hidden;
		max-width: 50vw;
		padding: var(--space-2) var(--space-1);
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: var(--font-size-xl);
		white-space: nowrap;
		text-overflow: ellipsis;
		cursor: pointer;
	}

	.page-name:hover {
		color: var(--color-muted);
	}

	.switch {
		display: flex;
		gap: 2px;
		margin-right: var(--space-2);
	}

	.switch [aria-pressed='true'] {
		background: var(--color-hover);
	}

	.menu-control {
		position: relative;
	}

	.menu-heading {
		padding: var(--space-2) var(--space-3) var(--space-1);
		color: var(--color-subtle);
		font-size: var(--font-size-2xs);
		letter-spacing: var(--letter-spacing-count);
		text-transform: uppercase;
	}

	.menu-option {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		min-width: 12rem;
	}

	.menu-rule {
		height: 1px;
		margin: var(--space-1) 0;
		background: var(--color-border);
	}

	.menu-stat {
		padding: var(--space-2) var(--space-3);
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}

	.work {
		position: relative;
		display: flex;
		flex: 1;
		min-height: 0;
	}

	.text-side {
		flex: 0 0 min(26rem, 38vw);
		min-width: 0;
		border-right: 1px solid var(--color-border);
	}

	.map-side {
		position: relative;
		flex: 1;
		min-width: 0;
	}

	/* On a wide screen the map makes room for the person panel instead of hiding under it. */
	@media (min-width: 52rem) {
		.with-person > :global(.map) {
			right: min(20rem, 100%);
		}
	}

	.person {
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
		width: min(20rem, 100%);
		border-left: 1px solid var(--color-border);
	}

	.empty {
		position: absolute;
		top: 40%;
		left: 0;
		right: 0;
		margin: 0;
		text-align: center;
		pointer-events: none;
	}

	/* Wide screens show the text and the map side by side, so the switch is only for phones. */
	@media (min-width: 52rem) {
		.switch {
			display: none;
		}
	}

	@media (max-width: 51.99rem) {
		.text-side {
			display: none;
			flex: 1;
			border-right: 0;
		}

		.show-text .text-side {
			display: block;
		}

		.show-text .map-side {
			display: none;
		}

		.person {
			top: auto;
			width: 100%;
			height: 55%;
			border-top: 1px solid var(--color-border);
			border-left: 0;
		}
	}
</style>
