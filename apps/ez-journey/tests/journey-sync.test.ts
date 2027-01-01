import test from 'node:test';
import assert from 'node:assert/strict';
import { deletedEntry } from '../src/lib/journey/delete-entry';
import { JourneyStorage } from '../src/lib/journey/storage';
import {
	syncJourneyEntries,
	type JourneyApi,
	type RemoteJourneyEntry
} from '../src/lib/journey/sync';
import type { StoredJourneyEntry } from '../src/lib/journey';
import {
	calendarKeyDay,
	calendarYears,
	journeyDateKey,
	journeyEntryDateKey,
	journeyEntryForDate,
	loadEntriesThroughDate,
	moveCalendarDate,
	nextLocalDayStart,
	searchJourneyEntries
} from '../src/lib/journey/navigation';

const timestamp = (day: number) => `2026-01-${String(day).padStart(2, '0')}T00:00:00.000Z`;

class FakeApi implements JourneyApi {
	remote: RemoteJourneyEntry[];
	lastSince: string | null | undefined;
	serverSyncUpdatedAt = timestamp(30);
	beforeListEntries?: () => Promise<void>;
	constructor(entries: RemoteJourneyEntry[] = []) {
		this.remote = entries;
	}
	async listEntries(options?: { since?: string | null }) {
		await this.beforeListEntries?.();
		const since = options?.since;
		this.lastSince = since;
		return this.remote.filter(
			(entry) => !since || Date.parse(entry.sync_updated_at) >= Date.parse(since)
		);
	}
	async upsertEntry(entry: RemoteJourneyEntry) {
		const storedEntry = { ...entry, sync_updated_at: this.serverSyncUpdatedAt };
		const index = this.remote.findIndex((candidate) => candidate.id === entry.id);
		if (index < 0) this.remote.push(storedEntry);
		else this.remote[index] = storedEntry;
		return storedEntry;
	}
}

function entry(
	id: string,
	text: string,
	day: number,
	lastSyncedAt: string | null = null,
	lastRemoteChangeAt: string | null = lastSyncedAt
): StoredJourneyEntry {
	return {
		id,
		userId: 'user-a',
		text,
		createdAt: timestamp(day),
		updatedAt: timestamp(day),
		deletedAt: null,
		lastSyncedAt,
		lastRemoteChangeAt
	};
}

test.beforeEach(() => JourneyStorage.resetForTests());

test('sync unions independent entries from local and remote devices', async () => {
	const local = entry('local-entry', 'Written offline', 2);
	const remote: RemoteJourneyEntry = {
		id: 'remote-entry',
		user_id: 'user-a',
		text: 'Written elsewhere',
		created_at: timestamp(1),
		updated_at: timestamp(1),
		sync_updated_at: timestamp(1),
		deleted_at: null
	};
	await JourneyStorage.saveEntries([local]);
	const api = new FakeApi([remote]);
	const result = await syncJourneyEntries(api, 'user-a');
	const entries = await JourneyStorage.loadEntries('user-a');
	assert.equal(result.pushed, 1);
	assert.equal(result.pulled, 1);
	assert.deepEqual(entries.map(({ id }) => id).sort(), ['local-entry', 'remote-entry']);
});

test('sync pulls incrementally from the latest successfully synced remote timestamp', async () => {
	const remote: RemoteJourneyEntry = {
		id: 'remote-entry',
		user_id: 'user-a',
		text: 'Remote entry',
		created_at: timestamp(1),
		updated_at: timestamp(3),
		sync_updated_at: timestamp(3),
		deleted_at: null
	};
	const api = new FakeApi([remote]);
	await syncJourneyEntries(api, 'user-a');
	await syncJourneyEntries(api, 'user-a');
	assert.equal(api.lastSince, timestamp(3));
});

test('server change timestamps make backdated offline uploads visible to other devices', async () => {
	const known = entry('known-entry', 'Already synced', 10, timestamp(10));
	await JourneyStorage.saveEntries([known]);
	const api = new FakeApi([
		{
			id: known.id,
			user_id: 'user-a',
			text: known.text,
			created_at: known.createdAt,
			updated_at: known.updatedAt,
			sync_updated_at: timestamp(10),
			deleted_at: null
		}
	]);
	await syncJourneyEntries(api, 'user-a');
	await api.upsertEntry({
		id: 'backdated-offline-entry',
		user_id: 'user-a',
		text: 'Written offline',
		created_at: timestamp(8),
		updated_at: timestamp(8),
		sync_updated_at: timestamp(8),
		deleted_at: null
	});
	assert.equal(api.remote.at(-1)?.updated_at, timestamp(8));
	assert.equal(api.remote.at(-1)?.sync_updated_at, timestamp(30));

	await syncJourneyEntries(api, 'user-a');

	assert.equal(api.lastSince, timestamp(10));
	assert.equal(
		(await JourneyStorage.loadEntries('user-a')).some(
			(candidate) => candidate.id === 'backdated-offline-entry'
		),
		true
	);
});

test('two edits of one entry are both kept: the newer one in place, the older one as a copy', async () => {
	const local = entry('shared-entry', 'new local edit', 3, timestamp(1));
	await JourneyStorage.saveEntries([local]);
	const api = new FakeApi([
		{
			id: 'shared-entry',
			user_id: 'user-a',
			text: 'older remote edit',
			created_at: timestamp(1),
			updated_at: timestamp(2),
			sync_updated_at: timestamp(2),
			deleted_at: null
		}
	]);
	const result = await syncJourneyEntries(api, 'user-a');
	assert.equal(result.conflicts, 1);
	assert.equal(api.remote[0].text, 'new local edit');
	const entries = await JourneyStorage.loadEntries('user-a');
	assert.equal(entries.find(({ id }) => id === 'shared-entry')?.text, 'new local edit');
	const copy = entries.find(({ id }) => id !== 'shared-entry');
	assert.match(copy?.text ?? '', /^\*Copy: .*\*\n\nolder remote edit$/);
	assert.equal(copy?.createdAt, timestamp(1));
	assert.equal(api.remote.length, 2);

	// The other device gets both, and nobody makes another copy.
	const again = await syncJourneyEntries(api, 'user-a');
	assert.equal(again.pushed, 0);
	assert.equal((await JourneyStorage.loadEntries('user-a')).length, 2);
});

test('typing on while a sync sends the entry makes no copy of what was sent', async () => {
	const store = new Map<string, string>();
	globalThis.localStorage = {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => void store.set(key, value)
	} as Storage;
	const api = new FakeApi();
	await JourneyStorage.saveEntries([entry('typing', 'Dear', 1)]);
	const upsert = api.upsertEntry.bind(api);
	api.upsertEntry = async (sent) => {
		const reply = await upsert(sent);
		if (sent.text === 'Dear') {
			await JourneyStorage.saveEntries([
				{ ...entry('typing', 'Dear diary', 1), updatedAt: timestamp(2) }
			]);
		}
		return reply;
	};
	await syncJourneyEntries(api, 'user-a');
	await syncJourneyEntries(api, 'user-a');
	const entries = await JourneyStorage.loadEntries('user-a');
	assert.deepEqual(
		entries.map(({ text }) => text),
		['Dear diary']
	);
	assert.equal(api.remote[0].text, 'Dear diary');
	Reflect.deleteProperty(globalThis, 'localStorage');
});

test('sync preserves an edit made while the remote pull is pending', async () => {
	const local = entry('concurrent-entry', 'Before sync', 1, timestamp(1));
	await JourneyStorage.saveEntries([local]);
	let signalListStarted!: () => void;
	let releaseList!: () => void;
	const listStarted = new Promise<void>((resolve) => (signalListStarted = resolve));
	const listGate = new Promise<void>((resolve) => (releaseList = resolve));
	const api = new FakeApi([
		{
			id: local.id,
			user_id: 'user-a',
			text: 'Remote edit',
			created_at: local.createdAt,
			updated_at: timestamp(2),
			sync_updated_at: timestamp(2),
			deleted_at: null
		}
	]);
	api.beforeListEntries = async () => {
		signalListStarted();
		await listGate;
	};
	const syncing = syncJourneyEntries(api, 'user-a');
	await listStarted;
	await JourneyStorage.saveEntries([
		{ ...local, text: 'Concurrent local edit', updatedAt: timestamp(3) }
	]);
	releaseList();
	const result = await syncing;

	assert.equal((await JourneyStorage.loadEntries('user-a'))[0].text, 'Concurrent local edit');
	assert.equal(result.items[0].text, 'Concurrent local edit');
});

test('a chosen time reaches the server and another device, and clearing it does too', async () => {
	const api = new FakeApi();
	const timed: StoredJourneyEntry = {
		...entry('timed-entry', 'Lunch', 3),
		createdAt: '2026-01-03T17:30:00.000Z',
		writtenAt: timestamp(4),
		timeSet: true
	};
	await JourneyStorage.saveEntries([timed]);
	await syncJourneyEntries(api, 'user-a');
	assert.equal(api.remote[0].time_set, true);
	assert.equal(api.remote[0].created_at, timed.createdAt);

	JourneyStorage.resetForTests();
	await syncJourneyEntries(api, 'user-a');
	const [elsewhere] = await JourneyStorage.loadEntries('user-a');
	assert.equal(elsewhere.timeSet, true);
	assert.equal(elsewhere.createdAt, timed.createdAt);
	assert.equal(elsewhere.writtenAt, timed.writtenAt);

	await JourneyStorage.saveEntries([
		{
			...elsewhere,
			createdAt: timestamp(4),
			writtenAt: null,
			timeSet: false,
			updatedAt: timestamp(5)
		}
	]);
	await syncJourneyEntries(api, 'user-a');
	assert.equal(api.remote[0].time_set, false);
	assert.equal(api.remote[0].written_at, null);
	assert.equal((await JourneyStorage.loadEntries('user-a'))[0].timeSet, false);
});

test('an entry an older version stored learns its chosen time from one full read', async () => {
	// The older version synced the entry but dropped the field it didn't know.
	const stored = entry('timed-entry', 'Lunch', 3, timestamp(3));
	await JourneyStorage.saveEntries([stored]);
	const api = new FakeApi([
		{
			id: stored.id,
			user_id: 'user-a',
			text: stored.text,
			created_at: stored.createdAt,
			updated_at: stored.updatedAt,
			sync_updated_at: timestamp(3),
			deleted_at: null,
			time_set: true
		}
	]);
	await syncJourneyEntries(api, 'user-a');
	assert.equal(api.lastSince, null);
	assert.equal((await JourneyStorage.loadEntries('user-a'))[0].timeSet, true);
	await syncJourneyEntries(api, 'user-a');
	assert.equal(api.lastSince, timestamp(3));
});

test('an edit from before that read leaves the chosen time to the server', async () => {
	const pushed: RemoteJourneyEntry[] = [];
	const api = new FakeApi();
	const upsert = api.upsertEntry.bind(api);
	api.upsertEntry = async (remote) => {
		pushed.push(remote);
		return upsert({ time_set: true, ...remote });
	};
	await JourneyStorage.saveEntries([
		{ ...entry('timed-entry', 'Edited offline', 5), lastSyncedAt: timestamp(3) }
	]);
	await syncJourneyEntries(api, 'user-a');
	assert.equal('time_set' in pushed[0], false);
	assert.equal((await JourneyStorage.loadEntries('user-a'))[0].timeSet, true);
});

test('a deleted entry is deleted on the server and on every other device', async () => {
	const api = new FakeApi();
	await JourneyStorage.saveEntries([entry('kept', 'Kept', 1), entry('gone', 'Gone', 2)]);
	await syncJourneyEntries(api, 'user-a');
	const [, synced] = await JourneyStorage.loadEntries('user-a');
	await JourneyStorage.saveEntries([deletedEntry(synced, new Date(timestamp(5)))]);
	await syncJourneyEntries(api, 'user-a');
	assert.equal(api.remote.find(({ id }) => id === 'gone')?.deleted_at, timestamp(5));
	for (let round = 0; round < 3; round += 1) {
		await syncJourneyEntries(api, 'user-a');
		const shown = (await JourneyStorage.loadEntries('user-a')).filter((item) => !item.deletedAt);
		assert.deepEqual(
			shown.map(({ id }) => id),
			['kept']
		);
	}

	// Another device that still has the entry, unchanged since it synced.
	JourneyStorage.resetForTests();
	await JourneyStorage.saveEntries([
		entry('kept', 'Kept', 1, timestamp(1)),
		entry('gone', 'Gone', 2, timestamp(2))
	]);
	await syncJourneyEntries(api, 'user-a');
	const elsewhere = await JourneyStorage.loadEntries('user-a');
	assert.deepEqual(
		elsewhere.filter((item) => !item.deletedAt).map(({ id }) => id),
		['kept']
	);
});

test('a deletion is newer than the entry, also when that was saved by a clock running ahead', () => {
	const ahead = entry('ahead', 'From a fast clock', 9);
	const deleted = deletedEntry(ahead, new Date(timestamp(5)));
	assert.ok(Date.parse(deleted.updatedAt) > Date.parse(ahead.updatedAt));
	assert.equal(deleted.deletedAt, deleted.updatedAt);
	assert.equal(deletedEntry(ahead, new Date(timestamp(20))).updatedAt, timestamp(20));
});

test('an entry deleted before signing in is not added to the account', async () => {
	const local = { ...entry('offline-entry', 'Kept', 1), userId: 'anonymous' };
	await JourneyStorage.saveEntries([
		local,
		deletedEntry({ ...local, id: 'deleted-entry', text: 'Gone' }, new Date(timestamp(2)))
	]);
	await JourneyStorage.claimAnonymousEntries('user-a');
	assert.deepEqual(
		(await JourneyStorage.loadEntries('user-a')).map(({ id }) => id),
		['offline-entry']
	);
	assert.equal((await JourneyStorage.loadEntries(null)).length, 0);
});

test('anonymous entries stay local until explicitly claimed for the account', async () => {
	await JourneyStorage.saveEntries([
		{
			...entry('offline-entry', 'Saved before login', 1),
			userId: 'anonymous'
		}
	]);
	assert.equal((await JourneyStorage.loadEntries(null)).length, 1);
	assert.equal((await JourneyStorage.loadEntries('user-a')).length, 0);
	await JourneyStorage.claimAnonymousEntries('user-a');
	assert.equal((await JourneyStorage.loadEntries(null)).length, 0);
	assert.equal((await JourneyStorage.loadEntries('user-a'))[0].text, 'Saved before login');
});

test('anonymous import prompt status is remembered separately for each account', async () => {
	assert.equal(await JourneyStorage.hasPromptedForAnonymousImport('user-a'), false);
	await JourneyStorage.markPromptedForAnonymousImport('user-a');
	assert.equal(await JourneyStorage.hasPromptedForAnonymousImport('user-a'), true);
	assert.equal(await JourneyStorage.hasPromptedForAnonymousImport('user-b'), false);
});

test('local timeline pages use a stable newest-first cursor without duplicates', async () => {
	await JourneyStorage.saveEntries(
		[1, 2, 3, 4, 5].map((day) => entry(`entry-${day}`, `Entry ${day}`, day))
	);
	const first = await JourneyStorage.loadPage('user-a', null, 2);
	assert.deepEqual(
		first.entries.map(({ id }) => id),
		['entry-5', 'entry-4']
	);
	assert.ok(first.nextCursor);
	const second = await JourneyStorage.loadPage('user-a', first.nextCursor, 2);
	assert.deepEqual(
		second.entries.map(({ id }) => id),
		['entry-3', 'entry-2']
	);
	const third = await JourneyStorage.loadPage('user-a', second.nextCursor, 2);
	assert.deepEqual(
		third.entries.map(({ id }) => id),
		['entry-1']
	);
	assert.equal(third.nextCursor, null);
});

test('newer timeline pages advance from an anchor without gaps or duplicates', async () => {
	await JourneyStorage.saveEntries(
		[1, 2, 3, 4, 5].map((day) => entry(`entry-${day}`, `Entry ${day}`, day))
	);
	const first = await JourneyStorage.loadPageAfter(
		'user-a',
		{ createdAt: timestamp(2), id: 'entry-2' },
		2
	);
	assert.deepEqual(
		first.entries.map(({ id }) => id),
		['entry-4', 'entry-3']
	);
	assert.deepEqual(first.nextCursor, { createdAt: timestamp(4), id: 'entry-4' });
	const second = await JourneyStorage.loadPageAfter('user-a', first.nextCursor!, 2);
	assert.deepEqual(
		second.entries.map(({ id }) => id),
		['entry-5']
	);
	assert.equal(second.nextCursor, null);
});

test('Journey search includes saved entries outside the current timeline page', async () => {
	await JourneyStorage.saveEntries([
		entry('older-entry', 'A moment from months ago', 1),
		entry('newer-entry', 'A recent moment', 30)
	]);
	const timelinePage = await JourneyStorage.loadPage('user-a', null, 1);
	const allSavedEntries = await JourneyStorage.loadEntries('user-a');

	assert.deepEqual(
		searchJourneyEntries(allSavedEntries, 'months ago').map(({ id }) => id),
		['older-entry']
	);
	assert.deepEqual(searchJourneyEntries(timelinePage.entries, 'months ago'), []);
});

test('date navigation waits for an in-flight page before deciding to fetch more', async () => {
	let entries = [entry('newest', 'Newest', 30)];
	const hasMore = true;
	let started!: () => void;
	let release!: () => void;
	const pageStarted = new Promise<void>((resolve) => (started = resolve));
	const pageGate = new Promise<void>((resolve) => (release = resolve));
	const inFlightPage = (async () => {
		started();
		await pageGate;
		entries = [...entries, entry('middle', 'Middle', 20)];
	})();
	let pendingPage: Promise<void> | null = inFlightPage;
	let additionalLoads = 0;
	const loadNextPage = () => {
		if (pendingPage) {
			const page = pendingPage;
			pendingPage = null;
			return page;
		}
		additionalLoads += 1;
		return Promise.resolve();
	};
	await pageStarted;
	const navigation = loadEntriesThroughDate('2026-01-25', {
		getOldestDate: () => entries.at(-1)?.createdAt.slice(0, 10),
		getNewestDate: () => entries[0]?.createdAt.slice(0, 10),
		hasOlderPage: () => hasMore,
		hasNewerPage: () => false,
		loadOlderPage: loadNextPage,
		loadNewerPage: async () => {},
		loadAnchor: async () => {},
		isCurrent: () => true
	});
	let completed = false;
	void navigation.then(() => (completed = true));
	await Promise.resolve();
	assert.equal(completed, false);
	release();
	await navigation;
	assert.equal(entries.at(-1)?.createdAt.slice(0, 10), '2026-01-20');
	assert.equal(additionalLoads, 0);
});

test('distant date navigation loads from a date anchor instead of paging through history', async () => {
	let pageLoads = 0;
	const anchors: string[] = [];
	await loadEntriesThroughDate('2020-01-15', {
		getOldestDate: () => '2026-01-30',
		getNewestDate: () => '2026-01-30',
		hasOlderPage: () => true,
		hasNewerPage: () => false,
		loadOlderPage: async () => {
			pageLoads += 1;
		},
		loadNewerPage: async () => {},
		loadAnchor: async (date) => {
			anchors.push(date);
		},
		isCurrent: () => true
	});

	assert.equal(pageLoads, 0);
	assert.deepEqual(anchors, ['2020-01-15']);
});

test('date navigation loads newer pages until the selected date is in range', async () => {
	let newestDate = '2026-01-10';
	let newerPageLoads = 0;
	await loadEntriesThroughDate('2026-01-15', {
		getOldestDate: () => '2026-01-01',
		getNewestDate: () => newestDate,
		hasOlderPage: () => true,
		hasNewerPage: () => newestDate < '2026-01-15',
		loadOlderPage: async () => {},
		loadNewerPage: async () => {
			newerPageLoads += 1;
			newestDate = '2026-01-20';
		},
		loadAnchor: async () => {},
		isCurrent: () => true
	});

	assert.equal(newerPageLoads, 1);
});

test('calendar arrows keep month view and move year ranges without overlap', () => {
	const monthDate = moveCalendarDate(new Date(2026, 8, 1), 'month', 1);
	assert.equal(monthDate.getFullYear(), 2027);
	assert.equal(monthDate.getMonth(), 8);

	const currentYears = calendarYears(2026);
	const previousRangeDate = moveCalendarDate(new Date(2026, 8, 1), 'year', -1);
	const previousYears = calendarYears(previousRangeDate.getFullYear());
	assert.deepEqual(
		currentYears,
		Array.from({ length: 12 }, (_, index) => 2016 + index)
	);
	assert.deepEqual(
		previousYears,
		Array.from({ length: 12 }, (_, index) => 2004 + index)
	);
	assert.equal(previousYears.at(-1)! + 1, currentYears[0]);
});

test('calendar keys move by day, week, month and year, and stay in a shorter month', () => {
	const moves: [string, string, boolean, string | null][] = [
		['2026-12-01', 'ArrowLeft', false, '2026-11-30'],
		['2026-12-31', 'ArrowRight', false, '2027-01-01'],
		['2026-12-25', 'ArrowUp', false, '2026-12-18'],
		['2026-12-25', 'ArrowDown', false, '2027-01-01'],
		['2026-12-25', 'Home', false, '2026-12-20'],
		['2026-12-25', 'End', false, '2026-12-26'],
		['2026-03-31', 'PageUp', false, '2026-02-28'],
		['2026-01-31', 'PageDown', false, '2026-02-28'],
		['2026-01-15', 'PageUp', false, '2025-12-15'],
		['2028-02-29', 'PageUp', true, '2027-02-28'],
		['2026-12-25', 'PageDown', true, '2027-12-25'],
		['2026-12-25', 'Enter', false, null]
	];
	for (const [day, key, shift, expected] of moves)
		assert.equal(calendarKeyDay(day, key, shift), expected, `${day} ${key}`);
});

test('date navigation stops obsolete selection work after a pending page finishes', async () => {
	let release!: () => void;
	let started!: () => void;
	const pendingPage = new Promise<void>((resolve) => (release = resolve));
	const pageStarted = new Promise<void>((resolve) => (started = resolve));
	let current = true;
	let pageLoads = 0;
	const navigation = loadEntriesThroughDate('2026-01-01', {
		getOldestDate: () => '2026-01-30',
		getNewestDate: () => '2026-01-30',
		hasOlderPage: () => true,
		hasNewerPage: () => false,
		loadOlderPage: () => {
			pageLoads += 1;
			started();
			return pendingPage;
		},
		loadNewerPage: async () => {},
		loadAnchor: async () => {},
		isCurrent: () => current
	});
	await pageStarted;
	current = false;
	release();
	await navigation;
	assert.equal(pageLoads, 1);
});

test('date anchored storage pages include entries on or before the selected local day', async () => {
	await JourneyStorage.saveEntries([
		entry('before-date', 'Before', 10),
		entry('after-date', 'After', 20)
	]);
	const page = await JourneyStorage.loadPage('user-a', {
		createdAt: nextLocalDayStart('2026-01-15'),
		id: ''
	});

	assert.deepEqual(
		page.entries.map(({ id }) => id),
		['before-date']
	);
});

test('calendar date keys cover saved entries and use local timeline dates', async () => {
	await JourneyStorage.saveEntries([
		entry('older-marker', 'Older saved entry', 1),
		entry('newer-marker', 'Newer saved entry', 30)
	]);
	const savedEntries = await JourneyStorage.loadEntries('user-a');
	assert.equal(
		new Set(savedEntries.map(({ createdAt }) => journeyEntryDateKey(createdAt))).size,
		2
	);

	const previousTimeZone = process.env.TZ;
	process.env.TZ = 'Pacific/Auckland';
	try {
		const timestamp = '2026-01-01T20:30:00.000Z';
		const localDate = new Date(timestamp);
		assert.equal(journeyEntryDateKey(timestamp), journeyDateKey(localDate));
		assert.equal(journeyEntryDateKey(timestamp), '2026-01-02');
	} finally {
		if (previousTimeZone === undefined) delete process.env.TZ;
		else process.env.TZ = previousTimeZone;
	}
});

test('date selection resolves the newest saved entry and leaves empty dates empty', () => {
	const selectedDay = new Date(2026, 0, 12, 12).toISOString();
	const entries = [
		{
			...entry('earlier', 'Earlier entry', 12),
			createdAt: new Date(2026, 0, 12, 10).toISOString()
		},
		{ ...entry('latest', 'Latest entry', 12), createdAt: selectedDay },
		{ ...entry('deleted', 'Deleted entry', 12), createdAt: selectedDay, deletedAt: selectedDay }
	];

	assert.equal(journeyEntryForDate(entries, '2026-01-12')?.id, 'latest');
	assert.equal(journeyEntryForDate(entries, '2026-01-13'), undefined);
});
