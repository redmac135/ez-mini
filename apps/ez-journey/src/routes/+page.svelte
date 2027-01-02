<script lang="ts">
	import { pushState, replaceState } from '$app/navigation';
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
	import { asGesture, createBrowserOAuth, keepPageSize, NATIVE, setWindowTheme } from '@ez/native';
	import { onMount, tick } from 'svelte';
	import { innerHeight, scrollY } from 'svelte/reactivity/window';
	import { fade } from 'svelte/transition';
	import { SvelteMap } from 'svelte/reactivity';
	import {
		rememberedView,
		rememberView,
		type EditorState,
		type EditorView,
		type TextFont
	} from '@ez/editor';
	import {
		AccountDialogs,
		AccountLoading,
		AddButton,
		AppShell,
		AppUpdate,
		Button,
		ConfirmModal,
		FloatingMenu,
		Icon,
		Modal,
		Navbar,
		Workspace,
		ToastStack,
		createToastController
	} from '@ez/ui';
	import { auth, fetchLifeLog, journeyApi, photoLibrary, setPhotoUploadsAllowed } from '$lib/api';
	import { findPhotoRefs, photoMarkdown, PHOTO_SCHEME } from '@ez/media';
	import JourneyDrawer from '../lib/JourneyDrawer.svelte';
	import JourneyGallery from '../lib/JourneyGallery.svelte';
	import JourneyMemory from '../lib/JourneyMemory.svelte';
	import JourneyQuickPhoto from '../lib/JourneyQuickPhoto.svelte';
	import JourneyTimelineSettings from '../lib/JourneyTimelineSettings.svelte';
	import JourneyTodayPanel from '../lib/JourneyTodayPanel.svelte';
	import {
		buildLifeLog,
		habitChoices,
		type LifeLogSnapshot,
		type TimelineSources
	} from '../lib/journey/life-log';
	import {
		readLifeLogSnapshot,
		readTimelineSources,
		writeLifeLogSnapshot,
		writeTimelineSources
	} from '../lib/journey/life-log-store';
	import { createLifeLogRefresher } from '../lib/journey/life-log-refresh';
	import { onThisDay } from '../lib/journey/memories';
	import {
		commonPlaces,
		currentCity,
		currentPosition,
		LOCATE_LIMIT_MS,
		readAutoLocation,
		writeAutoLocation,
		type EntryPlace,
		type FindMyCity,
		type Position
	} from '../lib/journey/places';
	import { readFont, writeFont } from '../lib/journey/font';
	import JourneyEntryEditor from '../lib/JourneyEntryEditor.svelte';
	import JourneyTimeline from '../lib/JourneyTimeline.svelte';
	import JourneyCalendar from '../lib/JourneyCalendar.svelte';
	import {
		readBounds,
		type ElementBounds,
		type JourneyEntry,
		type JourneyView,
		type StoredJourneyEntry
	} from '../lib/journey';
	import { JourneyStorage, type EntryCursor, type EntryPage } from '../lib/journey/storage';
	import { chosenTime, entryMoments, startingTime } from '../lib/journey/entry-time';
	import { seedJourneyDemoData } from '../lib/journey/demo-data';
	import { deletedEntry } from '../lib/journey/delete-entry';
	import { syncJourneyEntries } from '../lib/journey/sync';
	import {
		journeyDateKey,
		journeyEntryDateKey,
		loadEntriesThroughDate,
		nextLocalDayStart,
		searchJourneyEntries
	} from '../lib/journey/navigation';

	const EMPTY_STATE: EditorState = { text: '', selectionStart: 0, selectionEnd: 0 };
	const syncController = createSyncController({ delayMs: 2500, runSync: executeSync });
	type LoadedJourneyPage = EntryPage & {
		promptAnonymousImport?: boolean;
		initialSyncCompleted?: boolean;
	};
	const account = createAccountDataController<LoadedJourneyPage>({
		authClient: auth,
		appName: 'journey',
		webAppUrl: NATIVE ? 'https://journey.ethanzhao.ca' : undefined,
		browserOAuth: NATIVE && auth ? createBrowserOAuth(auth) : undefined,
		adapter: {
			loadAnonymous: () => JourneyStorage.loadPage(null, null),
			async loadAccount(user, options = {}) {
				const [page, anonymousEntries, alreadyPrompted] = await Promise.all([
					JourneyStorage.loadPage(user.userId, null),
					JourneyStorage.loadEntries(null),
					JourneyStorage.hasPromptedForAnonymousImport(user.userId)
				]);
				let accountPage = page;
				let initialSyncCompleted = false;
				if (options.signal && page.entries.length === 0) {
					if (!journeyApi || !navigator.onLine) {
						throw new Error('Account data is not available offline.');
					}
					await syncJourneyEntries(journeyApi, user.userId, options.signal);
					accountPage = await JourneyStorage.loadPage(user.userId, null);
					initialSyncCompleted = true;
				}
				return {
					...accountPage,
					initialSyncCompleted,
					promptAnonymousImport:
						!alreadyPrompted &&
						anonymousEntries.some((entry) => !entry.deletedAt && !entry.lastSyncedAt)
				};
			},
			onLoaded({ user, data }) {
				submittedEntries = data.entries.filter((entry) => !entry.deletedAt);
				nextEntryCursor = data.nextCursor;
				newerEntryCursor = null;
				anonymousImportOpen = Boolean(user && data.promptAnonymousImport);
				if (user && !data.initialSyncCompleted) queueMicrotask(requestImmediateSync);
				setPhotoUploadsAllowed(Boolean(user));
				lifeLog = user ? readLifeLogSnapshot(user.userId) : null;
				if (user) queueMicrotask(() => void lifeLogRefresher.refresh());
				queueMicrotask(() => void refreshSavedEntries());
			}
		},
		getErrorMessage: (error, fallback) => (error instanceof Error ? error.message : fallback),
		onNotice(message) {
			showStatusNotice(message);
		},
		replaceOAuthUrl: (url) => {
			const nextUrl = new URL(url);
			// This URL comes from the current app page after removing OAuth callback parameters.
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			replaceState(`${resolve('/')}${nextUrl.search}${nextUrl.hash}`, appPage.state);
		},
		onAuthChanged(user) {
			if (typeof window !== 'undefined') {
				writeCachedAuthSession(window.localStorage, user, AUTH_SESSION_CACHE_KEY);
			}
		}
	});
	let accountState = $state(account.getState());

	/** The entry screen: a new entry (`entryBeingEdited` null) or one opened from the timeline. */
	let screenOpen = $state(false);
	let entryBeingEdited = $state<JourneyEntry | null>(null);
	let entrySourceBounds = $state<ElementBounds | null>(null);
	/** The card that was opened. An entry can have two: its own, and one under "On this day". */
	let entrySource: HTMLElement | null = null;
	let entryEditorState = $state<EditorState>(EMPTY_STATE);
	/** An entry opens in the view last switched to; a new one opens for writing. */
	let entryView = $state<EditorView>('source');
	let entryEditorClosing = $state(false);
	let entryDay = $state(journeyDateKey(new Date()));
	/** When the entry screen opened. */
	let entryStarted = $state(new Date());
	/** Undefined until the time is changed; null once it is taken off. */
	let pickedTime = $state<string | null | undefined>(undefined);
	/** The entry's `HH:MM`, or null when it has none. A new one starts with now. */
	let entryTime = $derived.by(() => {
		if (pickedTime !== undefined) return pickedTime;
		return entryBeingEdited ? chosenTime(entryBeingEdited) : startingTime(entryDay, entryStarted);
	});
	let entryPlace = $state<EntryPlace | null>(null);
	let entryPlaceAuto = $state(false);
	/** Photo ids added on the entry screen, so any left out of the saved text can be binned. */
	let screenPhotos: string[] = [];
	let position = $state<Position | null>(null);
	let city = $state<EntryPlace | null>(null);
	/** Bumps each time a screen opens, so a slow location answer can't fill a later one. */
	let placeRequest = 0;
	/** Looking for where you are, long enough for the place chip to show it. */
	let locating = $state(false);
	let autoLocation = $state(readAutoLocation());
	let font = $state(readFont());
	let discardEntryConfirmationOpen = $state(false);
	let deleteEntryConfirmationOpen = $state(false);
	let menuOpen = $state(false);
	let calendarOpen = $state(false);
	let searchOpen = $state(false);
	let searchQuery = $state('');
	let savedEntries = $state<StoredJourneyEntry[]>([]);
	/** The day the calendar last jumped to; null until it does, and again after going back to today. */
	let jumpedDay = $state<string | null>(null);
	let searchInput = $state<HTMLInputElement>();
	let toastNotices = $state<Array<{ id: number; message: string }>>([]);
	const toastController = createToastController((notices) => (toastNotices = notices));
	let theme = $state<'light' | 'dark'>('light');
	let submittedEntries = $state<StoredJourneyEntry[]>([]);
	let nextEntryCursor = $state<EntryCursor | null>(null);
	let newerEntryCursor = $state<EntryCursor | null>(null);
	let loadingOlderEntries = $state(false);
	let timelinePageLoad: Promise<void> | null = null;
	let dateSelectionToken = 0;
	let loadSentinel: HTMLDivElement;
	let newerLoadSentinel: HTMLDivElement;
	let syncBusy = $state(false);
	let anonymousImportOpen = $state(false);
	let anonymousImportBusy = $state(false);
	let anonymousImportError = $state('');
	let entrySaveError = $state('');
	let entrySaving = $state(false);
	let syncStatus = $state<AppSyncStatus>('synced');
	let now = $state(new Date());
	let todayKey = $derived(journeyDateKey(now));
	let drawerOpen = $state(false);
	let sourcesOpen = $state(false);
	/** The drawer's page. It lives in history, so Back from Photos returns to the timeline. */
	let view = $derived<JourneyView>(appPage.state.view ?? 'timeline');
	let shownView: JourneyView = 'timeline';
	/** How far down each page was, so coming back to one finds it where it was left. */
	const viewScroll: Record<JourneyView, number> = { timeline: 0, photos: 0 };
	let quickPhotoFile = $state<File | null>(null);
	let quickPhotoBusy = $state(false);
	let quickPhotoError = $state('');
	let quickPlace = $state<EntryPlace | null>(null);
	let quickPlaceAuto = $state(false);
	let lifeLog = $state<LifeLogSnapshot | null>(null);
	let timelineSources = $state<TimelineSources>(readTimelineSources());
	let photoPickInput = $state<HTMLInputElement>();
	const lifeLogRefresher = createLifeLogRefresher({
		read: fetchLifeLog,
		getUserId: () => (navigator.onLine ? (accountState.user?.userId ?? null) : null),
		getShown: () => lifeLog,
		show(snapshot, userId) {
			lifeLog = snapshot;
			writeLifeLogSnapshot(userId, snapshot);
		}
	});

	let lifeLogItems = $derived(lifeLog ? buildLifeLog(lifeLog, timelineSources) : []);
	/** Rows from repeat and connect, kept to the stretch of days the loaded entries cover. */
	let timelineLogs = $derived.by(() => {
		const oldest = nextEntryCursor ? submittedEntries.at(-1)?.createdAt : undefined;
		const newest = newerEntryCursor ? submittedEntries[0]?.createdAt : undefined;
		return lifeLogItems.filter(
			(item) => (!oldest || item.at >= oldest) && (!newest || item.at <= newest)
		);
	});
	let memories = $derived(
		onThisDay(
			savedEntries.filter((entry) => !entry.deletedAt),
			now
		)
	);
	let usedPlaces = $derived(commonPlaces(savedEntries.filter((entry) => !entry.deletedAt)));
	let todayHabits = $derived.by(() => {
		if (!lifeLog) return [];
		const counts = new Map(
			lifeLog.completions
				.filter((completion) => completion.completed_on === todayKey)
				.map((completion) => [completion.habit_id, completion.count])
		);
		return habitChoices(lifeLog.habits).map((habit) => ({
			...habit,
			count: counts.get(habit.id) ?? 0,
			target: lifeLog?.habits.find((item) => item.id === habit.id)?.target_count ?? 1
		}));
	});
	let todayPeople = $derived(
		lifeLogItems.filter((item) => item.date === todayKey && item.kind !== 'habit')
	);
	let syncStatusLabel = $derived(getSyncStatusLabel(syncStatus));
	let writtenEntries = $derived(savedEntries.filter((entry) => !entry.deletedAt));
	/** More than half a screen down the timeline, or at its top with newer days still to load. */
	let awayFromToday = $derived(
		view === 'timeline' &&
			(newerEntryCursor !== null || (scrollY.current ?? 0) > (innerHeight.current ?? 0) / 2)
	);

	$effect(() => {
		if (view === shownView) return;
		shownView = view;
		window.scrollTo({ top: viewScroll[view], behavior: 'instant' });
	});

	onMount(() => {
		if (NATIVE) keepPageSize();
		// TEMP: what the finger's events were, for the test to read.
		if (NATIVE) {
			const log = document.createElement('p');
			log.setAttribute('role', 'img');
			log.style.cssText = 'position:fixed;top:0;left:0;width:2px;height:2px;opacity:0.02';
			document.body.append(log);
			const lines: string[] = [];
			for (const type of [
				'pointerdown',
				'pointermove',
				'pointerup',
				'pointercancel',
				'gotpointercapture',
				'lostpointercapture',
				'touchstart',
				'touchend',
				'touchcancel',
				'click',
				'contextmenu',
				'ez:gesture'
			]) {
				window.addEventListener(
					type,
					(event) => {
						if (type === 'pointerdown') lines.length = 0;
						const target = event.target as Element;
						const id = (event as PointerEvent).pointerId ?? '';
						const line = `${type} ${id} ${target?.nodeName ?? 'window'}`;
						if (type === 'pointermove' && lines.at(-1)?.startsWith(line)) return;
						lines.push(`${line} ${Math.round(performance.now()) % 100000}`);
						log.setAttribute('aria-label', `LOG ${lines.join(', ')}`);
					},
					true
				);
			}
		}
		const savedTheme = window.localStorage.getItem('ez-journey-theme');
		theme =
			savedTheme === 'light' || savedTheme === 'dark'
				? savedTheme
				: window.matchMedia('(prefers-color-scheme: dark)').matches
					? 'dark'
					: 'light';
		applyTheme();
		const unsubscribeAccount = account.subscribe((state) => (accountState = state));
		void initializeJourney();
		const pageObserver = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.target === loadSentinel && entry.isIntersecting)) {
					void loadMoreEntries();
				}
				if (entries.some((entry) => entry.target === newerLoadSentinel && entry.isIntersecting)) {
					void loadNewerEntries();
				}
			},
			{ rootMargin: '320px' }
		);
		if (loadSentinel) pageObserver.observe(loadSentinel);
		if (newerLoadSentinel) pageObserver.observe(newerLoadSentinel);
		window.addEventListener('online', handleOnline);
		window.addEventListener('offline', handleOffline);
		// Before SvelteKit's own handler, which scrolls for the page being returned to.
		window.addEventListener('popstate', rememberScroll, true);
		const clock = window.setInterval(() => (now = new Date()), 60_000);
		const stopLifeLog = lifeLogRefresher.watch();

		return () => {
			window.removeEventListener('online', handleOnline);
			window.removeEventListener('offline', handleOffline);
			window.removeEventListener('popstate', rememberScroll, true);
			window.clearInterval(clock);
			stopLifeLog();
			pageObserver.disconnect();
			unsubscribeAccount();
			account.destroy();
			syncController.cancel();
		};
	});

	function initializeJourney() {
		const initialUser = readCachedAuthSession(window.localStorage, AUTH_SESSION_CACHE_KEY);
		const startAccount = () => setTimeout(() => void account.initialize({ initialUser }), 0);
		if (new URLSearchParams(window.location.search).get('demo') === 'journey') {
			void seedJourneyDemoData().then(startAccount);
		} else {
			startAccount();
		}
	}

	function rememberScroll() {
		viewScroll[shownView] = window.scrollY;
	}

	function openView(next: JourneyView) {
		drawerOpen = false;
		if (next === view) return;
		rememberScroll();
		pushState('', { view: next });
		if (next === 'photos') void refreshSavedEntries();
	}

	function applyTheme() {
		document.body.dataset.theme = theme;
		window.localStorage.setItem('ez-journey-theme', theme);
		if (NATIVE) setWindowTheme(theme);
	}

	$effect.pre(() => {
		document.body.dataset.font = font;
	});

	function setFont(next: TextFont) {
		font = next;
		writeFont(next);
	}

	/** The city you're in, or null when it can't be found. */
	async function findCity() {
		const found = await currentPosition();
		const foundCity = await currentCity(found);
		position = found;
		city = foundCity;
		return foundCity;
	}

	/**
	 * Fills in the city you're in, unless a place was picked or removed meanwhile. One failure and
	 * it doesn't try by itself again on this device; only the switch in Settings turns it back on.
	 */
	async function locate(apply: (place: EntryPlace) => void) {
		const request = ++placeRequest;
		locating = false;
		if (!autoLocation) return;
		const show = (looking: boolean) => {
			if (request === placeRequest) locating = looking;
		};
		// Usually there in a moment; only a longer wait is worth showing, and not for ever while
		// the browser's prompt goes unanswered. That is no failure yet.
		const started = setTimeout(() => show(true), 400);
		const stopped = setTimeout(() => show(false), LOCATE_LIMIT_MS);
		const found = await findCity();
		clearTimeout(started);
		clearTimeout(stopped);
		show(false);
		if (!found && autoLocation) {
			setAutoLocation(false);
			showStatusNotice('Automatic location off');
		}
		if (request === placeRequest && found) apply(found);
	}

	function setAutoLocation(on: boolean) {
		autoLocation = on;
		writeAutoLocation(on);
	}

	/** "Use my location" in the place picker: the same look-up, but asked for, so it says when it fails. */
	const useMyLocation: FindMyCity = async (wanted) => {
		const found = await findCity();
		if (!found && wanted()) showStatusNotice('Failed to get location.');
		return found;
	};

	/**
	 * The page stops scrolling behind an open entry. Where scrollbars take up room, that room is
	 * kept, or the timeline would shift sideways as the entry opens and back as it closes.
	 */
	function holdPage(hold: boolean) {
		const root = document.documentElement;
		root.style.scrollbarGutter = hold && window.innerWidth > root.clientWidth ? 'stable' : '';
	}

	/** A new entry for `day`, growing out of the Add button. */
	function openNewEntry(day = todayKey) {
		const width = Math.min(window.innerWidth - 32, 220);
		entryBeingEdited = null;
		entrySource = null;
		entrySourceBounds = {
			top: window.innerHeight - 96,
			left: (window.innerWidth - width) / 2,
			width,
			height: 56
		};
		entryEditorState = EMPTY_STATE;
		entryView = 'source';
		entryEditorClosing = false;
		entrySaveError = '';
		entryDay = day > todayKey ? todayKey : day;
		entryStarted = new Date();
		pickedTime = undefined;
		entryPlace = null;
		entryPlaceAuto = false;
		screenPhotos = [];
		holdPage(true);
		screenOpen = true;
		menuOpen = false;
		drawerOpen = false;
		calendarOpen = false;
		searchOpen = false;
		void locate((place) => {
			if (screenOpen && !entryBeingEdited && entryPlace === null && !entryPlaceTouched) {
				entryPlace = place;
				entryPlaceAuto = true;
			}
		});
	}

	let entryPlaceTouched = $state(false);

	function changeEntryPlace(next: EntryPlace | null) {
		entryPlaceTouched = true;
		entryPlace = next;
		entryPlaceAuto = false;
	}

	/** Photo ids in `text`. */
	function photoIds(text: string) {
		return findPhotoRefs(text).map((ref) => ref.id);
	}

	/** Bins photos that were in the entry or added on the screen but aren't in `kept`. */
	function binDroppedPhotos(before: string, kept: string) {
		const keep = new Set(photoIds(kept));
		const dropped = [...new Set([...photoIds(before), ...screenPhotos])].filter(
			(id) => !keep.has(id)
		);
		if (dropped.length) void photoLibrary.remove(dropped).catch(() => {});
	}

	function openPhotoPicker() {
		const open = () => photoPickInput?.click();
		if (NATIVE) asGesture(open);
		else open();
	}

	function startQuickPhoto(file: File) {
		quickPhotoError = '';
		quickPlace = null;
		quickPlaceAuto = false;
		quickPhotoFile = file;
		void locate((place) => {
			if (quickPhotoFile === file && quickPlace === null && !quickPlaceTouched) {
				quickPlace = place;
				quickPlaceAuto = true;
			}
		});
	}

	let quickPlaceTouched = $state(false);

	async function saveQuickPhoto(details: { caption: string; createdAt: Date; timeSet: boolean }) {
		const file = quickPhotoFile;
		if (!file || quickPhotoBusy) return;
		quickPhotoBusy = true;
		quickPhotoError = '';
		try {
			const photo = await photoLibrary.add(file);
			const current = new Date();
			const place = quickPlace;
			const entry: StoredJourneyEntry = {
				id: crypto.randomUUID(),
				userId: accountState.user?.userId ?? 'anonymous',
				text: photoMarkdown(photo.id, details.caption),
				createdAt: details.createdAt.toISOString(),
				writtenAt: current.toISOString(),
				updatedAt: current.toISOString(),
				deletedAt: null,
				place: place?.name ?? null,
				placeId: place?.placeId ?? null,
				timeSet: details.timeSet,
				lastSyncedAt: null,
				lastRemoteChangeAt: null
			};
			await JourneyStorage.saveEntries([entry]);
			submittedEntries = [entry, ...submittedEntries].sort(
				(a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
			);
			quickPhotoFile = null;
			quickPlaceTouched = false;
			scheduleSync();
			void refreshSavedEntries();
		} catch (error) {
			quickPhotoError = error instanceof Error ? error.message : 'Could not save this photo.';
		} finally {
			quickPhotoBusy = false;
		}
	}

	function updateTimelineSources(next: TimelineSources) {
		timelineSources = next;
		writeTimelineSources(next);
	}

	function openEntry(entry: JourneyEntry, source: HTMLElement) {
		entryBeingEdited = entry;
		entrySourceBounds = readBounds(source);
		entrySource = source;
		entryEditorState = {
			text: entry.text,
			selectionStart: entry.text.length,
			selectionEnd: entry.text.length
		};
		entryView = rememberedView('ez-journey');
		entryEditorClosing = false;
		entrySaveError = '';
		entryDay = journeyEntryDateKey(entry.createdAt);
		pickedTime = undefined;
		entryPlace = entry.place ? { name: entry.place, placeId: entry.placeId ?? null } : null;
		entryPlaceAuto = false;
		entryPlaceTouched = false;
		screenPhotos = [];
		holdPage(true);
		screenOpen = true;
		menuOpen = false;
		drawerOpen = false;
		calendarOpen = false;
		searchOpen = false;
	}

	/** The open entry's card. Moving it to another day draws a new one; search results go away. */
	function findEntryCard() {
		if (!entryBeingEdited) return null;
		if (entrySource?.isConnected) return entrySource;
		return document.querySelector<HTMLElement>(
			`[data-entry-id="${CSS.escape(entryBeingEdited.id)}"]`
		);
	}

	function entryChanged(text = entryEditorState.text) {
		const original = entryBeingEdited;
		if (!original) return text.trim() !== '';
		return (
			text !== original.text ||
			(entryPlace?.name ?? null) !== (original.place ?? null) ||
			(entryPlace?.placeId ?? null) !== (original.placeId ?? null) ||
			entryDay !== journeyEntryDateKey(original.createdAt) ||
			entryTime !== chosenTime(original)
		);
	}

	function requestCloseEntry() {
		if (!screenOpen || entrySaving || entryEditorClosing) return;
		if (entryChanged()) {
			discardEntryConfirmationOpen = true;
			return;
		}
		discardEntry();
	}

	/** Closes without saving; photos added here and never saved are binned. */
	function discardEntry() {
		const original = entryBeingEdited?.text ?? '';
		const keep = new Set(photoIds(original));
		const added = screenPhotos.filter((id) => !keep.has(id));
		if (added.length) void photoLibrary.remove(added).catch(() => {});
		beginCloseEntry();
	}

	function beginCloseEntry() {
		if (!screenOpen || entryEditorClosing) return;
		entryEditorClosing = true;
	}

	async function saveCurrentEntry() {
		const text = entryEditorState.text.trim();
		if (!text || !screenOpen || entrySaving || entryEditorClosing) return;
		// Nothing to save, so it wasn't modified.
		if (!entryChanged(text)) return discardEntry();
		entrySaving = true;
		entrySaveError = '';
		try {
			const userId = accountState.user?.userId ?? 'anonymous';
			const current = new Date();
			const place = entryPlace;
			let saved: StoredJourneyEntry;
			let before = '';
			if (entryBeingEdited) {
				const entries = await JourneyStorage.loadEntries(userId);
				const existing = entries.find((entry) => entry.id === entryBeingEdited?.id);
				if (!existing)
					throw new Error('This entry could not be found. Your changes are still here.');
				before = existing.text;
				saved = {
					...existing,
					text,
					place: place?.name ?? null,
					placeId: place?.placeId ?? null,
					...entryMoments(entryDay, entryTime, current, existing),
					updatedAt: current.toISOString(),
					// Deleted on another device while it was open here: what you just wrote is kept.
					deletedAt: null
				};
			} else {
				saved = {
					id: crypto.randomUUID(),
					userId,
					text,
					...entryMoments(entryDay, entryTime, current, null, entryStarted),
					updatedAt: current.toISOString(),
					deletedAt: null,
					place: place?.name ?? null,
					placeId: place?.placeId ?? null,
					lastSyncedAt: null,
					lastRemoteChangeAt: null
				};
			}
			await JourneyStorage.saveEntries([saved]);
			binDroppedPhotos(before, text);
			submittedEntries = [saved, ...submittedEntries.filter((entry) => entry.id !== saved.id)].sort(
				(a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
			);
			entrySaveError = '';
			scheduleSync();
			void refreshSavedEntries();
			beginCloseEntry();
		} catch (error) {
			entrySaveError = error instanceof Error ? error.message : 'Could not save this entry.';
		} finally {
			entrySaving = false;
		}
	}

	/** Deletes the open entry, here at once and on every other device with the next sync. */
	async function deleteCurrentEntry() {
		const entry = entryBeingEdited;
		if (!entry || entrySaving || entryEditorClosing) return;
		entrySaving = true;
		entrySaveError = '';
		try {
			const entries = await JourneyStorage.loadEntries(accountState.user?.userId ?? null);
			const existing = entries.find(({ id }) => id === entry.id);
			if (existing && !existing.deletedAt) {
				await JourneyStorage.saveEntries([deletedEntry(existing, new Date())]);
			}
			// Its photos go too, except one that another entry also shows.
			const others = entries.filter(({ id, deletedAt }) => id !== entry.id && !deletedAt);
			binDroppedPhotos(existing?.text ?? entry.text, others.map(({ text }) => text).join('\n'));
			submittedEntries = submittedEntries.filter(({ id }) => id !== entry.id);
			savedEntries = savedEntries.filter(({ id }) => id !== entry.id);
			scheduleSync();
			void refreshSavedEntries();
			beginCloseEntry();
		} catch {
			entrySaveError = 'Could not delete this entry.';
		} finally {
			entrySaving = false;
		}
	}

	function finishEditingEntry() {
		screenOpen = false;
		holdPage(false);
		entryBeingEdited = null;
		entrySourceBounds = null;
		entrySource = null;
		entryEditorState = EMPTY_STATE;
		entryEditorClosing = false;
		entrySaveError = '';
		entryPlaceTouched = false;
		screenPhotos = [];
	}

	function toggleTheme() {
		theme = theme === 'dark' ? 'light' : 'dark';
		applyTheme();
		menuOpen = false;
	}

	function scheduleSync() {
		if (!accountState.user || !journeyApi) return;
		if (!navigator.onLine) {
			syncStatus = 'offline';
			return;
		}
		syncController.scheduleDebounced();
	}

	function requestImmediateSync() {
		if (!accountState.user || !journeyApi) return;
		if (!navigator.onLine) {
			syncStatus = 'offline';
			return;
		}
		syncController.requestImmediate();
	}

	async function executeSync() {
		const userId = accountState.user?.userId;
		if (!journeyApi || !userId) return;
		if (!navigator.onLine) {
			syncStatus = 'offline';
			return;
		}
		syncBusy = true;
		syncStatus = navigator.onLine ? 'syncing' : 'offline';
		try {
			const result = await syncJourneyEntries(journeyApi, userId);
			if (accountState.user?.userId !== userId) return;
			const visibleCount = Math.max(30, submittedEntries.length);
			const latest = [...result.items].sort(
				(a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
			);
			const visible = latest.filter((entry) => !entry.deletedAt).slice(0, visibleCount);
			submittedEntries = visible;
			newerEntryCursor = null;
			const last = visible.at(-1);
			nextEntryCursor =
				latest.filter((entry) => !entry.deletedAt).length > visible.length && last
					? { createdAt: last.createdAt, id: last.id }
					: null;
			syncStatus = navigator.onLine ? 'synced' : 'offline';
			savedEntries = result.items;
			void lifeLogRefresher.refresh();
			// Only now does the server hold the texts that dropped these photos.
			void photoLibrary
				.flushRemovals((id) =>
					result.items.some(
						(entry) => !entry.deletedAt && entry.text.includes(`${PHOTO_SCHEME}${id}`)
					)
				)
				.catch(() => {});
		} catch (error) {
			if (accountState.user?.userId !== userId) return;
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
		void photoLibrary.uploadPending().catch(() => {});
	}

	function handleOffline() {
		syncStatus = 'offline';
	}

	async function refreshSavedEntries() {
		const userId = accountState.user?.userId ?? null;
		try {
			const entries = await JourneyStorage.loadEntries(userId);
			if ((accountState.user?.userId ?? null) === userId) savedEntries = entries;
		} catch {
			if ((accountState.user?.userId ?? null) === userId) savedEntries = submittedEntries;
		}
	}

	function loadMoreEntries(): Promise<void> {
		if (timelinePageLoad) return timelinePageLoad;
		const cursor = nextEntryCursor;
		if (!cursor) return Promise.resolve();
		const userId = accountState.user?.userId ?? null;
		loadingOlderEntries = true;
		const load = (async () => {
			try {
				const page = await JourneyStorage.loadPage(userId, cursor);
				if ((accountState.user?.userId ?? null) !== userId || nextEntryCursor !== cursor) return;
				submittedEntries = [
					...submittedEntries,
					...page.entries.filter((entry) => !entry.deletedAt)
				];
				nextEntryCursor = page.nextCursor;
			} finally {
				loadingOlderEntries = false;
				timelinePageLoad = null;
			}
		})();
		timelinePageLoad = load;
		return load;
	}

	function loadNewerEntries(): Promise<void> {
		if (timelinePageLoad) return timelinePageLoad;
		const cursor = newerEntryCursor;
		if (!cursor) return Promise.resolve();
		const userId = accountState.user?.userId ?? null;
		loadingOlderEntries = true;
		const load = (async () => {
			try {
				let page = await JourneyStorage.loadPageAfter(userId, cursor);
				while (page.entries.every((entry) => entry.deletedAt) && page.nextCursor) {
					if ((accountState.user?.userId ?? null) !== userId) return;
					page = await JourneyStorage.loadPageAfter(userId, page.nextCursor);
				}
				if ((accountState.user?.userId ?? null) !== userId || newerEntryCursor !== cursor) return;
				const combined = new SvelteMap(submittedEntries.map((entry) => [entry.id, entry] as const));
				for (const entry of page.entries) if (!entry.deletedAt) combined.set(entry.id, entry);
				const height = document.documentElement.scrollHeight;
				submittedEntries = [...combined.values()].sort(
					(a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
				);
				newerEntryCursor = page.nextCursor;
				// Other browsers keep what is being read in place when days appear above it. In Safari
				// the page would stay at its top, and never load the next ones.
				if (!CSS.supports('overflow-anchor', 'auto')) {
					await tick();
					const added = document.documentElement.scrollHeight - height;
					window.scrollBy({ top: added, behavior: 'instant' });
				}
			} finally {
				loadingOlderEntries = false;
				timelinePageLoad = null;
			}
		})();
		timelinePageLoad = load;
		return load;
	}

	function loadEntriesAtDate(
		date: string,
		userId: string | null,
		isCurrent: () => boolean
	): Promise<void> {
		if (timelinePageLoad) return timelinePageLoad;
		loadingOlderEntries = true;
		const load = (async () => {
			try {
				let page = await JourneyStorage.loadPage(userId, {
					createdAt: nextLocalDayStart(date),
					id: ''
				});
				while (page.entries.every((entry) => entry.deletedAt) && page.nextCursor) {
					if ((accountState.user?.userId ?? null) !== userId || !isCurrent()) return;
					page = await JourneyStorage.loadPage(userId, page.nextCursor);
				}
				if ((accountState.user?.userId ?? null) !== userId || !isCurrent()) return;
				submittedEntries = page.entries.filter((entry) => !entry.deletedAt);
				nextEntryCursor = page.nextCursor;
				const newest = page.entries[0];
				newerEntryCursor = newest ? { createdAt: newest.createdAt, id: newest.id } : null;
				if (newerEntryCursor) {
					const cursor = newerEntryCursor;
					let newerPage = await JourneyStorage.loadPageAfter(userId, cursor);
					while (newerPage.entries.every((entry) => entry.deletedAt) && newerPage.nextCursor) {
						if ((accountState.user?.userId ?? null) !== userId || !isCurrent()) return;
						newerPage = await JourneyStorage.loadPageAfter(userId, newerPage.nextCursor);
					}
					if (
						(accountState.user?.userId ?? null) !== userId ||
						!isCurrent() ||
						newerEntryCursor !== cursor
					)
						return;
					const combined = new SvelteMap(
						submittedEntries.map((entry) => [entry.id, entry] as const)
					);
					for (const entry of newerPage.entries) {
						if (!entry.deletedAt) combined.set(entry.id, entry);
					}
					submittedEntries = [...combined.values()].sort(
						(a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
					);
					newerEntryCursor = newerPage.nextCursor;
				}
			} finally {
				loadingOlderEntries = false;
				timelinePageLoad = null;
			}
		})();
		timelinePageLoad = load;
		return load;
	}

	async function resolveAnonymousImport(addToAccount: boolean) {
		const user = accountState.user;
		if (!user || anonymousImportBusy) return;
		anonymousImportBusy = true;
		try {
			if (addToAccount) {
				await JourneyStorage.claimAnonymousEntries(user.userId);
				const page = await JourneyStorage.loadPage(user.userId, null);
				submittedEntries = page.entries.filter((entry) => !entry.deletedAt);
				nextEntryCursor = page.nextCursor;
				newerEntryCursor = null;
			}
			await JourneyStorage.markPromptedForAnonymousImport(user.userId);
			anonymousImportOpen = false;
			anonymousImportError = '';
			if (addToAccount) requestImmediateSync();
		} catch (error) {
			anonymousImportError = error instanceof Error ? error.message : 'Could not save your choice.';
		} finally {
			anonymousImportBusy = false;
		}
	}

	function showStatusNotice(message: string) {
		toastController.show(message);
	}

	function dismissToast(id: number) {
		toastController.dismiss(id);
	}

	/** Keeps a calendar jump on its day until the photos around it have loaded. */
	let settlingJump: AbortController | null = null;

	/** Scrolls the page showing now to a day, or to the nearest one before it. */
	function scrollToDay(date: string) {
		const page = view === 'photos' ? '.gallery' : '.timeline';
		const days = [...document.querySelectorAll<HTMLElement>(`${page} [data-date]`)];
		const target = days.find((day) => (day.dataset.date ?? '') <= date) ?? days.at(-1);
		if (!target) return;
		settlingJump?.abort();
		const settling = (settlingJump = new AbortController());
		const { signal } = settling;
		const stop = () => settling.abort();
		// Photos above the day load as they come near and push it down, so for a moment after the
		// scroll ends, stay with it. Scrolling elsewhere or tapping meanwhile leaves the page there.
		let place = window.scrollY + target.getBoundingClientRect().top;
		const growth = new ResizeObserver(() => {
			if (Math.abs(window.scrollY - place) > window.innerHeight) return stop();
			target.scrollIntoView({ behavior: 'instant' });
			place = window.scrollY;
		});
		signal.addEventListener('abort', () => growth.disconnect());
		window.addEventListener('scrollend', () => growth.observe(target.parentElement!), { signal });
		for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
			window.addEventListener(type, stop, { signal, passive: true });
		}
		setTimeout(stop, 3000);
		target.scrollIntoView({ behavior: 'smooth' });
	}

	/** The calendar moves whichever page is open to a day. It never starts an entry; the day chip does. */
	function pickDate(date: string) {
		calendarOpen = false;
		if (view === 'photos') scrollToDay(date);
		else void jumpToDate(date);
	}

	async function jumpToDate(date: string) {
		const selectionToken = ++dateSelectionToken;
		const isCurrent = () => selectionToken === dateSelectionToken;
		jumpedDay = date === todayKey ? null : date;
		const userId = accountState.user?.userId ?? null;
		if (timelinePageLoad) await timelinePageLoad;
		if ((accountState.user?.userId ?? null) !== userId || !isCurrent()) return;
		await loadEntriesThroughDate(date, {
			getOldestDate: () => {
				const oldest = submittedEntries.at(-1);
				return oldest ? journeyEntryDateKey(oldest.createdAt) : undefined;
			},
			getNewestDate: () => {
				const newest = submittedEntries[0];
				return newest ? journeyEntryDateKey(newest.createdAt) : undefined;
			},
			hasOlderPage: () => Boolean(nextEntryCursor),
			hasNewerPage: () => Boolean(newerEntryCursor),
			loadOlderPage: loadMoreEntries,
			loadNewerPage: loadNewerEntries,
			loadAnchor: (targetDate) => loadEntriesAtDate(targetDate, userId, isCurrent),
			isCurrent
		});
		if ((accountState.user?.userId ?? null) !== userId || !isCurrent()) return;
		requestAnimationFrame(() => {
			if (isCurrent()) scrollToDay(date);
		});
	}

	/** Back to the top of the timeline, starting at today again. */
	async function backToToday() {
		++dateSelectionToken;
		jumpedDay = null;
		const userId = accountState.user?.userId ?? null;
		try {
			// Only a jump far back leaves the newest days out.
			if (!newerEntryCursor) return;
			const page = await JourneyStorage.loadPage(userId, null);
			if ((accountState.user?.userId ?? null) !== userId) return;
			submittedEntries = page.entries.filter((entry) => !entry.deletedAt);
			nextEntryCursor = page.nextCursor;
			newerEntryCursor = null;
			// Safari drops a smooth scroll when the page changes under it, so the change goes first.
			await tick();
		} finally {
			window.scrollTo({ top: 0, behavior: 'smooth' });
		}
	}
</script>

<svelte:window
	onkeydown={(event) => {
		if (event.key !== 'Escape') return;
		discardEntryConfirmationOpen = false;
		deleteEntryConfirmationOpen = false;
	}}
/>

<svelte:head>
	<title>journey</title>
	<meta name="description" content="A quiet place to collect moments from your day." />
</svelte:head>

<AppShell>
	<div class="journey-background" inert={screenOpen}>
		<Navbar visible pinned>
			<div class="navbar-content">
				<div class="navbar-start">
					<Button
						size="icon"
						ariaLabel="Open pages"
						ariaExpanded={drawerOpen}
						onclick={() => (drawerOpen = true)}><Icon name="bars-3" /></Button
					>
					{#if awayFromToday}
						<div class="today" transition:fade={{ duration: 160 }}>
							<Button size="sm" onclick={() => void backToToday()}>today</Button>
						</div>
					{/if}
				</div>

				<div class="navbar-actions">
					<div class="navbar-tools" in:fade={{ duration: 160 }}>
						<Button
							size="icon"
							ariaLabel="Search Journey entries"
							onclick={() => {
								searchOpen = true;
								void refreshSavedEntries();
								requestAnimationFrame(() => searchInput?.focus());
							}}
						>
							<svg viewBox="0 0 24 24" aria-hidden="true"
								><circle
									cx="10.8"
									cy="10.8"
									r="6.4"
									fill="none"
									stroke="currentColor"
									stroke-width="1.7"
								/><path
									d="m16 16 4.5 4.5"
									fill="none"
									stroke="currentColor"
									stroke-width="1.7"
									stroke-linecap="round"
								/></svg
							>
						</Button>
						<Button
							size="icon"
							ariaLabel="Open calendar"
							ariaExpanded={calendarOpen}
							onclick={() => {
								calendarOpen = !calendarOpen;
								if (calendarOpen) void refreshSavedEntries();
								menuOpen = false;
							}}><Icon name="calendar-days" /></Button
						>
						<div class="menu-control">
							<Button
								size="icon"
								ariaLabel="Open app menu"
								ariaHaspopup="menu"
								ariaExpanded={menuOpen}
								onclick={() => (menuOpen = !menuOpen)}
							>
								<Icon name="ellipsis-horizontal" />
							</Button>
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
											sourcesOpen = true;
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
											onclick={account.openLoginOrAccountList}>Switch account</button
										>
										<button
											type="button"
											role="menuitem"
											disabled={accountState.authBusy || syncBusy}
											onclick={() => void account.openConnectedAccounts()}>Profile</button
										>
										<button
											type="button"
											role="menuitem"
											disabled={accountState.authBusy || syncBusy}
											onclick={() => void account.logoutCurrentAccount()}>Log out</button
										>
										<div class="menu-stat">{accountState.displayName}</div>
									{:else}
										<button
											type="button"
											role="menuitem"
											disabled={!auth || accountState.authBusy}
											onclick={account.openLoginOrAccountList}>Login</button
										>
									{/if}
								</FloatingMenu>
							{/if}
						</div>
					</div>
				</div>
			</div>
		</Navbar>
		{#if calendarOpen}<JourneyCalendar
				selectedDate={(view === 'timeline' && jumpedDay) || todayKey}
				entries={writtenEntries}
				onSelect={pickDate}
				onClose={() => (calendarOpen = false)}
			/>{/if}
		{#if searchOpen}
			<div
				class="search-backdrop"
				role="presentation"
				onclick={(event) => {
					if (event.target === event.currentTarget) searchOpen = false;
				}}
			>
				<section class="search-panel" aria-label="Search Journey entries">
					<input
						bind:this={searchInput}
						bind:value={searchQuery}
						placeholder="Search your entries"
						aria-label="Search Journey entries"
						onkeydown={(event) => {
							if (event.key === 'Escape') searchOpen = false;
						}}
					/>
					{#each searchJourneyEntries(savedEntries, searchQuery).slice(0, 8) as entry (entry.id)}<button
							class="search-result"
							onclick={(event) => {
								searchOpen = false;
								openEntry(entry, event.currentTarget);
							}}>{entry.text}<small>{new Date(entry.createdAt).toLocaleDateString()}</small></button
						>{/each}
				</section>
			</div>
		{/if}

		<Workspace maxWidth="calc(680px + var(--space-5) + var(--space-5))" topPadding="none">
			<!-- Kept in the page behind Photos, so going back finds it as it was. -->
			<div class="view" hidden={view !== 'timeline'}>
				<div class="timeline-sentinel" bind:this={newerLoadSentinel} aria-hidden="true"></div>
				{#if memories.length && !newerEntryCursor}
					<div class="memory-slot narrow-only">
						<JourneyMemory entry={memories[0]} today={now} onOpen={openEntry} />
					</div>
				{/if}
				<JourneyTimeline
					entries={submittedEntries}
					logs={timelineLogs}
					emptyDay={jumpedDay}
					onOpen={openEntry}
					onWriteFor={(day) => openNewEntry(day)}
				/>
				<div class="timeline-sentinel" bind:this={loadSentinel} aria-hidden="true"></div>
				{#if loadingOlderEntries}<p class="timeline-loading" aria-live="polite">
						Loading entries…
					</p>{/if}
			</div>
			{#if view === 'photos'}
				<div class="view">
					<JourneyGallery entries={writtenEntries} onOpen={openEntry} />
				</div>
			{/if}
		</Workspace>

		<!-- Wide windows: one line under the top bar marks off the side panel, in place of a side line. -->
		<div class="top-rule" aria-hidden="true"></div>
		{#if view === 'timeline'}
			<aside class="side-today">
				<JourneyTodayPanel
					habits={todayHabits}
					people={todayPeople}
					{memories}
					signedIn={Boolean(accountState.user)}
					today={now}
					onOpen={openEntry}
				/>
			</aside>
		{/if}
		<JourneyDrawer
			open={drawerOpen}
			{view}
			onPick={openView}
			onClose={() => (drawerOpen = false)}
		/>

		{#if !screenOpen && !quickPhotoFile}
			<!-- The menu opens upwards, so the last choice is nearest the button. -->
			<AddButton
				options={[
					{ id: 'photo', label: 'Photo', opensPicker: !NATIVE },
					{ id: 'entry', label: 'Entry' }
				]}
				onPick={(choice) => (choice === 'entry' ? openNewEntry() : openPhotoPicker())}
			>
				{#snippet icon(id)}<Icon name={id === 'entry' ? 'edit' : 'photo-plus'} />{/snippet}
			</AddButton>
		{/if}
		<!-- No `capture`, so the phone offers its own menu: photo library, camera or files. -->
		<input
			bind:this={photoPickInput}
			type="file"
			accept="image/*"
			hidden
			onchange={(event) => {
				const input = event.currentTarget;
				const file = input.files?.[0] ?? null;
				input.value = '';
				if (file) startQuickPhoto(file);
			}}
		/>
		{#if quickPhotoFile}
			<JourneyQuickPhoto
				file={quickPhotoFile}
				today={todayKey}
				place={quickPlace}
				placeAuto={quickPlaceAuto}
				{position}
				{city}
				common={usedPlaces}
				locating={locating && !quickPlaceTouched}
				onLocate={useMyLocation}
				busy={quickPhotoBusy}
				error={quickPhotoError}
				onPlaceChange={(next) => {
					quickPlaceTouched = true;
					quickPlace = next;
					quickPlaceAuto = false;
				}}
				onSave={(details) => void saveQuickPhoto(details)}
				onCancel={() => {
					quickPhotoFile = null;
					quickPlaceTouched = false;
				}}
			/>
		{/if}
		{#if sourcesOpen}
			<JourneyTimelineSettings
				sources={timelineSources}
				habits={lifeLog ? habitChoices(lifeLog.habits) : []}
				signedIn={Boolean(accountState.user)}
				{autoLocation}
				{font}
				onChange={updateTimelineSources}
				onAutoLocation={setAutoLocation}
				onFont={setFont}
				onClose={() => (sourcesOpen = false)}
			/>
		{/if}
	</div>
	{#if screenOpen && entrySourceBounds}
		<JourneyEntryEditor
			entry={entryBeingEdited}
			sourceBounds={entrySourceBounds}
			findCard={findEntryCard}
			editorState={entryEditorState}
			day={entryDay}
			today={todayKey}
			time={entryTime}
			place={entryPlace}
			placeAuto={entryPlaceAuto}
			{position}
			{city}
			common={usedPlaces}
			locating={locating && !entryBeingEdited && !entryPlaceTouched}
			onLocate={useMyLocation}
			closing={entryEditorClosing}
			saving={entrySaving}
			saveError={entrySaveError}
			view={entryView}
			onView={(next) => {
				entryView = next;
				rememberView('ez-journey', next);
			}}
			onSave={saveCurrentEntry}
			onRequestClose={requestCloseEntry}
			onDiscard={discardEntry}
			onDelete={() => (deleteEntryConfirmationOpen = true)}
			onChange={(state) => (entryEditorState = state)}
			onDayChange={(day) => (entryDay = day)}
			onTimeChange={(time) => (pickedTime = time)}
			onPlaceChange={changeEntryPlace}
			onPhotosAdded={(ids) => (screenPhotos = [...screenPhotos, ...ids])}
			onPhotoError={showStatusNotice}
			onClosed={finishEditingEntry}
		/>
	{/if}

	<AccountDialogs controller={account} {syncBusy} />
	<ToastStack notices={toastNotices} onDismiss={dismissToast}>
		{#if !NATIVE}
			<AppUpdate app="journey" required={syncStatus === 'update_required'} />
		{/if}
	</ToastStack>
	{#if discardEntryConfirmationOpen}
		<ConfirmModal
			title={entryBeingEdited ? 'Discard changes?' : 'Discard this entry?'}
			message={entryBeingEdited
				? 'Your changes haven’t been saved.'
				: 'This entry hasn’t been saved.'}
			actionLabel="Discard"
			danger
			onCancel={() => (discardEntryConfirmationOpen = false)}
			onConfirm={() => {
				discardEntryConfirmationOpen = false;
				discardEntry();
			}}
		/>
	{/if}
	{#if deleteEntryConfirmationOpen}
		<ConfirmModal
			title="Delete this entry?"
			message="It will be deleted on every device."
			actionLabel="Delete"
			danger
			onCancel={() => (deleteEntryConfirmationOpen = false)}
			onConfirm={() => {
				deleteEntryConfirmationOpen = false;
				void deleteCurrentEntry();
			}}
		/>
	{/if}
	{#if accountState.contextTransition}
		<AccountLoading
			canceling={accountState.contextTransition.canceling}
			errorMessage={accountState.contextTransition.errorMessage}
			cancelable={accountState.contextTransition.cancelable}
			onCancel={() => void account.cancelContextTransition()}
		/>
	{/if}
	{#if anonymousImportOpen}
		<Modal title="Add local entries?" dismissible={false}>
			<p>These were written on this device.</p>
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
					Add
				</Button>
			</svelte:fragment>
		</Modal>
	{/if}
</AppShell>

<style>
	/* Keep the timeline mounted at its old scroll position, but never interactive while writing. */
	.journey-background {
		/* The pinned top bar's height: what stays in place under it starts here. */
		--bar-height: calc(max(var(--space-3), env(safe-area-inset-top)) + 2rem + var(--space-3));
		display: contents;
	}
	:global(html:has(.entry-editor)),
	:global(body:has(.entry-editor)) {
		overflow: hidden;
	}
	.navbar-content {
		width: 100%;
		min-height: 2rem;
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	.navbar-start,
	.navbar-actions,
	.menu-control,
	.navbar-tools {
		position: relative;
		display: flex;
		align-items: center;
	}

	.navbar-tools {
		gap: var(--space-1);
	}
	/* The same button as in repeat's top bar. */
	.today :global(button) {
		min-height: 2rem;
		padding: var(--space-2) var(--space-3);
		font-size: var(--font-size-sm);
	}
	.navbar-start :global(svg),
	.navbar-tools :global(svg) {
		width: 1.25rem;
		height: 1.25rem;
	}
	.search-backdrop {
		position: fixed;
		inset: 0;
		z-index: 30;
		background: rgb(0 0 0 / 24%);
		padding: 12vh var(--space-5) 0;
	}
	.search-panel {
		width: min(34rem, 100%);
		margin: 0 auto;
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
		box-shadow: 0 12px 38px #0002;
	}
	.search-panel input {
		width: 100%;
		box-sizing: border-box;
		border: 0;
		border-bottom: 1px solid var(--color-border);
		padding: var(--space-3);
		background: transparent;
		color: inherit;
		font: inherit;
		outline: none;
	}
	.search-result {
		display: block;
		width: 100%;
		padding: var(--space-3);
		border: 0;
		background: transparent;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}
	.search-result:hover {
		background: color-mix(in srgb, var(--color-fg) 7%, transparent);
	}
	.search-result small {
		display: block;
		color: var(--color-muted);
		margin-top: 3px;
	}

	.view {
		/* Workspace already keeps clear of the clock. */
		padding-top: var(--space-8);
		/* Room for the Add button at the bottom. */
		padding-bottom: calc(5.5rem + env(safe-area-inset-bottom));
	}

	/* On a phone the page starts right under the top bar, where its dates stick. */
	@media (max-width: 560px) {
		.view {
			padding-top: calc(var(--bar-height) - env(safe-area-inset-top));
		}
	}

	.timeline-sentinel {
		height: 1px;
	}

	.timeline-loading {
		padding: var(--space-3) 0;
		color: var(--color-muted);
		text-align: center;
	}

	.memory-slot {
		margin: var(--space-3) 0 var(--space-2);
	}

	.side-today {
		position: fixed;
		top: var(--bar-height);
		right: 0;
		bottom: 0;
		z-index: 1;
		display: none;
		box-sizing: border-box;
		width: 17rem;
		overflow-y: auto;
		padding: var(--space-3) var(--space-5) var(--space-6);
	}

	.top-rule {
		position: fixed;
		top: var(--bar-height);
		right: 0;
		left: 0;
		/* Over the dates that stick to the same place. */
		z-index: 2;
		display: none;
		height: 1px;
		background: var(--color-border);
	}

	@media (min-width: 1320px) {
		.side-today,
		.top-rule {
			display: block;
		}

		.narrow-only {
			display: none;
		}
	}
</style>
