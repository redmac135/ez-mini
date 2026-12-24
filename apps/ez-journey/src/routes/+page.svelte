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
	import { onMount } from 'svelte';
	import { fade } from 'svelte/transition';
	import { SvelteMap } from 'svelte/reactivity';
	import type { EditorState } from '@ez/editor';
	import {
		AccountDialogs,
		AccountLoading,
		AddButton,
		AppShell,
		Button,
		ConfirmModal,
		FloatingMenu,
		Icon,
		Modal,
		Navbar,
		Sidebar,
		Workspace,
		ToastStack,
		createToastController
	} from '@ez/ui';
	import { auth, fetchLifeLog, journeyApi, photoLibrary, setPhotoUploadsAllowed } from '$lib/api';
	import { findPhotoRefs, photoMarkdown, PHOTO_SCHEME } from '@ez/media';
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
	import { onThisDay } from '../lib/journey/memories';
	import {
		currentCity,
		currentPosition,
		LOCATE_LIMIT_MS,
		rememberPlace,
		type EntryPlace,
		type FindMyCity,
		type PickerBounds,
		type Position,
		type PositionProblem
	} from '../lib/journey/places';
	import JourneyEntryEditor from '../lib/JourneyEntryEditor.svelte';
	import JourneyTimeline from '../lib/JourneyTimeline.svelte';
	import JourneyCalendar from '../lib/JourneyCalendar.svelte';
	import {
		readBounds,
		type ElementBounds,
		type JourneyEntry,
		type StoredJourneyEntry
	} from '../lib/journey';
	import { JourneyStorage, type EntryCursor, type EntryPage } from '../lib/journey/storage';
	import { photoMoments } from '../lib/journey/entry-details';
	import { chosenTime, entryMoments } from '../lib/journey/entry-time';
	import { seedJourneyDemoData } from '../lib/journey/demo-data';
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
				if (user) queueMicrotask(() => void refreshLifeLog());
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
	let entryEditorClosing = $state(false);
	let entryDay = $state(journeyDateKey(new Date()));
	/** `HH:MM` chosen for the entry, or null when it only has the time it is written. */
	let entryTime = $state<string | null>(null);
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
	let discardEntryConfirmationOpen = $state(false);
	let menuOpen = $state(false);
	let calendarOpen = $state(false);
	let searchOpen = $state(false);
	let searchQuery = $state('');
	let savedEntries = $state<StoredJourneyEntry[]>([]);
	/** The day the calendar last jumped to; null while the timeline starts at today. */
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
	let galleryOpen = $state(false);
	let sourcesOpen = $state(false);
	let quickPhotoFile = $state<File | null>(null);
	let quickPhotoBusy = $state(false);
	let quickPhotoError = $state('');
	let quickPlace = $state<EntryPlace | null>(null);
	let quickPlaceAuto = $state(false);
	let lifeLog = $state<LifeLogSnapshot | null>(null);
	let timelineSources = $state<TimelineSources>(readTimelineSources());
	let photoPickInput = $state<HTMLInputElement>();
	let lifeLogRequest = 0;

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

	onMount(() => {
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
		const clock = window.setInterval(() => (now = new Date()), 60_000);

		return () => {
			window.removeEventListener('online', handleOnline);
			window.removeEventListener('offline', handleOffline);
			window.clearInterval(clock);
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

	function applyTheme() {
		document.body.dataset.theme = theme;
		window.localStorage.setItem('ez-journey-theme', theme);
	}

	/** The city you're in, or why there is none. */
	async function findCity() {
		const found = await currentPosition();
		const foundCity = await currentCity(found.position);
		position = found.position;
		city = foundCity;
		return { city: foundCity, problem: found.problem };
	}

	/**
	 * Fills in the city you're in, unless a place was picked or removed meanwhile. Nobody asked for
	 * it, so when it can't, it just stops.
	 */
	async function locate(apply: (place: EntryPlace) => void) {
		const request = ++placeRequest;
		const show = (looking: boolean) => {
			if (request === placeRequest) locating = looking;
		};
		show(false);
		// Usually there in a moment; only a longer wait is worth showing, and not for ever while
		// the browser's prompt goes unanswered.
		const started = setTimeout(() => show(true), 400);
		const stopped = setTimeout(() => show(false), LOCATE_LIMIT_MS);
		const found = await findCity();
		clearTimeout(started);
		clearTimeout(stopped);
		show(false);
		if (request === placeRequest && found.city) apply(found.city);
	}

	const LOCATE_PROBLEMS: Record<PositionProblem, string> = {
		refused: 'Location is off. Allow it in your browser and device settings.',
		unavailable: 'Couldn’t find your location.'
	};

	/** The notice that "Use my location" failed, and the picker it keeps clear of. */
	let locationNotice = $state<{ id: number; avoid: PickerBounds | null } | null>(null);

	let noticesAvoid = $derived(
		toastNotices.some(({ id }) => id === locationNotice?.id) ? locationNotice!.avoid : null
	);

	/** "Use my location" in the place picker: the same look-up, but asked for, so it says when it fails. */
	const useMyLocation: FindMyCity = async ({ wanted, bounds }) => {
		if (locationNotice) toastController.dismiss(locationNotice.id);
		const found = await findCity();
		if (!found.city && wanted()) {
			showStatusNotice(
				found.problem ? LOCATE_PROBLEMS[found.problem] : 'Couldn’t find a city near you.'
			);
			locationNotice = { id: toastNotices[0]!.id, avoid: bounds() };
		}
		return found.city;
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
		entryEditorClosing = false;
		entrySaveError = '';
		entryDay = day > todayKey ? todayKey : day;
		entryTime = null;
		entryPlace = null;
		entryPlaceAuto = false;
		screenPhotos = [];
		holdPage(true);
		screenOpen = true;
		menuOpen = false;
		galleryOpen = false;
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
		photoPickInput?.click();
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
				...photoMoments(details.createdAt, details.timeSet, current),
				deletedAt: null,
				place: place?.name ?? null,
				placeId: place?.placeId ?? null,
				timeSet: details.timeSet,
				lastSyncedAt: null,
				lastRemoteChangeAt: null
			};
			await JourneyStorage.saveEntries([entry]);
			if (place && !quickPlaceAuto) rememberPlace(place);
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

	async function refreshLifeLog() {
		const userId = accountState.user?.userId;
		if (!userId || !navigator.onLine) return;
		const request = ++lifeLogRequest;
		try {
			const snapshot = await fetchLifeLog();
			if (!snapshot || request !== lifeLogRequest || accountState.user?.userId !== userId) return;
			lifeLog = snapshot;
			writeLifeLogSnapshot(userId, snapshot);
		} catch {
			// Keep the last rows; they refresh on the next sync.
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
		entryEditorClosing = false;
		entrySaveError = '';
		entryDay = journeyEntryDateKey(entry.createdAt);
		entryTime = chosenTime(entry);
		entryPlace = entry.place ? { name: entry.place, placeId: entry.placeId ?? null } : null;
		entryPlaceAuto = false;
		entryPlaceTouched = false;
		screenPhotos = [];
		holdPage(true);
		screenOpen = true;
		menuOpen = false;
		galleryOpen = false;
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
					updatedAt: current.toISOString()
				};
			} else {
				saved = {
					id: crypto.randomUUID(),
					userId,
					text,
					...entryMoments(entryDay, entryTime, current),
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
			if (place && !entryPlaceAuto) rememberPlace(place);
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
			void refreshLifeLog();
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
				submittedEntries = [...combined.values()].sort(
					(a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
				);
				newerEntryCursor = page.nextCursor;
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

	/** The calendar: scrolls the timeline to a day. It never starts an entry; the day chip does. */
	async function jumpToDate(date: string) {
		const selectionToken = ++dateSelectionToken;
		const isCurrent = () => selectionToken === dateSelectionToken;
		calendarOpen = false;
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
			if (!isCurrent()) return;
			const groups = [...document.querySelectorAll<HTMLElement>('.timeline .day-group')];
			const target =
				groups.find((group) => group.dataset.date === date) ??
				groups.find((group) => (group.dataset.date ?? '') < date);
			if (target) {
				window.scrollTo({
					top: target.getBoundingClientRect().top + window.scrollY - 72,
					behavior: 'smooth'
				});
			}
		});
	}

	/** Back to the top of the timeline, starting at today again. */
	async function backToToday() {
		++dateSelectionToken;
		jumpedDay = null;
		const userId = accountState.user?.userId ?? null;
		try {
			const page = await JourneyStorage.loadPage(userId, null);
			if ((accountState.user?.userId ?? null) !== userId) return;
			submittedEntries = page.entries.filter((entry) => !entry.deletedAt);
			nextEntryCursor = page.nextCursor;
			newerEntryCursor = null;
		} finally {
			window.scrollTo({ top: 0, behavior: 'smooth' });
		}
	}
</script>

<svelte:head>
	<title>journey</title>
	<meta name="description" content="A quiet place to collect moments from your day." />
</svelte:head>

<AppShell>
	<div class="journey-background" inert={screenOpen}>
		<Navbar visible>
			<div class="navbar-content">
				<div class="navbar-start">
					<span class="narrow-only" in:fade={{ duration: 160 }}>
						<Button
							size="icon"
							ariaLabel="Open photos"
							ariaExpanded={galleryOpen}
							onclick={() => {
								galleryOpen = !galleryOpen;
								if (galleryOpen) void refreshSavedEntries();
							}}
							><svg viewBox="0 0 24 24" aria-hidden="true"
								><path
									d="M4 7h16M4 12h16M4 17h16"
									fill="none"
									stroke="currentColor"
									stroke-width="1.7"
									stroke-linecap="round"
								/></svg
							></Button
						>
					</span>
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
				selectedDate={jumpedDay ?? todayKey}
				entries={savedEntries.filter((entry) => !entry.deletedAt)}
				onSelect={jumpToDate}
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

		<Workspace maxWidth="calc(680px + var(--space-5) + var(--space-5))">
			<div class="timeline-page">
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
		</Workspace>

		<!-- Wide windows: one line across the top marks off the side panels, in place of two side lines. -->
		<div class="top-rule" aria-hidden="true"></div>
		<aside class="side-gallery" aria-label="Photos sidebar">
			<JourneyGallery
				entries={savedEntries.filter((entry) => !entry.deletedAt)}
				onOpen={openEntry}
			/>
		</aside>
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
		<!-- The shared drawer: it stays in the page and slides, so opening and closing animate. -->
		<Sidebar
			open={galleryOpen}
			label="Photos"
			ariaHidden={!galleryOpen}
			inert={!galleryOpen}
			closeLabel="Close photos"
			onClose={() => (galleryOpen = false)}
		>
			<div class="gallery-drawer">
				<JourneyGallery
					entries={savedEntries.filter((entry) => !entry.deletedAt)}
					onOpen={openEntry}
				/>
			</div>
		</Sidebar>

		{#if jumpedDay && !screenOpen}
			<div class="back-today">
				<button type="button" onclick={() => void backToToday()}>Back to today</button>
			</div>
		{/if}
		{#if !screenOpen && !quickPhotoFile}
			<AddButton
				options={[
					{ id: 'entry', label: 'Entry' },
					{ id: 'photo', label: 'Photo' }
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
				onChange={updateTimelineSources}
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
			locating={locating && !entryBeingEdited && !entryPlaceTouched}
			onLocate={useMyLocation}
			closing={entryEditorClosing}
			saving={entrySaving}
			saveError={entrySaveError}
			onSave={saveCurrentEntry}
			onRequestClose={requestCloseEntry}
			onChange={(state) => (entryEditorState = state)}
			onDayChange={(day) => (entryDay = day)}
			onTimeChange={(time) => (entryTime = time)}
			onPlaceChange={changeEntryPlace}
			onPhotosAdded={(ids) => (screenPhotos = [...screenPhotos, ...ids])}
			onPhotoError={showStatusNotice}
			onClosed={finishEditingEntry}
		/>
	{/if}

	<AccountDialogs controller={account} {syncBusy} />
	<ToastStack notices={toastNotices} onDismiss={dismissToast} avoid={noticesAvoid} />
	{#if discardEntryConfirmationOpen}
		<ConfirmModal
			title={entryBeingEdited ? 'Discard changes?' : 'Discard this entry?'}
			message={entryBeingEdited
				? 'Your changes to this journal entry haven’t been saved. Discard them?'
				: 'This entry hasn’t been saved. Discard it?'}
			actionLabel="Discard changes"
			danger
			onCancel={() => (discardEntryConfirmationOpen = false)}
			onConfirm={() => {
				discardEntryConfirmationOpen = false;
				discardEntry();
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
		<Modal title="Add local entries to this account?" dismissible={false}>
			<p>There are entries saved on this device. Would you like to add them to this account?</p>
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
					Yes, add entries
				</Button>
			</svelte:fragment>
		</Modal>
	{/if}
</AppShell>

<style>
	/* Keep the timeline mounted at its old scroll position, but never interactive while writing. */
	.journey-background {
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

	.timeline-page {
		/* Room for the Add button at the bottom. */
		padding-bottom: calc(5.5rem + env(safe-area-inset-bottom));
	}

	.timeline-sentinel {
		height: 1px;
	}

	.timeline-loading {
		padding: var(--space-3) 0;
		color: var(--color-muted);
		text-align: center;
	}

	.back-today {
		position: fixed;
		top: calc(max(var(--space-3), env(safe-area-inset-top)) + var(--space-1));
		right: 0;
		left: 0;
		z-index: 21;
		display: flex;
		justify-content: center;
		pointer-events: none;
	}

	.back-today button {
		height: 2.1rem;
		padding: 0 var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
		font-size: var(--font-size-xs);
		box-shadow: 0 4px 14px var(--color-shadow);
		cursor: pointer;
		pointer-events: auto;
	}

	.memory-slot {
		margin: var(--space-3) 0 var(--space-2);
	}

	.side-gallery,
	.side-today {
		position: fixed;
		top: calc(max(var(--space-3), env(safe-area-inset-top)) + 2rem + var(--space-3));
		bottom: 0;
		z-index: 1;
		display: none;
		box-sizing: border-box;
		overflow-y: auto;
		padding: var(--space-3) var(--space-5) var(--space-6);
	}

	.side-gallery {
		left: 0;
		width: 18rem;
	}

	.side-today {
		right: 0;
		width: 17rem;
	}

	.top-rule {
		position: absolute;
		top: calc(max(var(--space-3), env(safe-area-inset-top)) + 2rem + var(--space-3));
		right: 0;
		left: 0;
		display: none;
		height: 1px;
		background: var(--color-border);
	}

	@media (min-width: 1320px) {
		.side-gallery,
		.side-today,
		.top-rule {
			display: block;
		}

		.narrow-only {
			display: none;
		}
	}

	/* Scrolls inside the shared drawer, which keeps its own padding and slide. */
	.gallery-drawer {
		height: 100%;
		overflow-y: auto;
	}
</style>
