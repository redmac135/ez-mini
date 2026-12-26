import type { StoredJourneyEntry } from '../journey';

export function journeyDateKey(date: Date) {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function journeyEntryDateKey(createdAt: string) {
	return journeyDateKey(new Date(createdAt));
}

const dayLabelFormat = new Intl.DateTimeFormat(undefined, {
	weekday: 'short',
	month: 'long',
	day: 'numeric',
	year: 'numeric'
});

/** The heading of a day (`YYYY-MM-DD`), on the timeline and on the Photos page. */
export function journeyDayLabel(date: string) {
	return dayLabelFormat.format(new Date(`${date}T12:00:00`));
}

export function journeyEntryForDate(entries: StoredJourneyEntry[], date: string) {
	return entries
		.filter((entry) => !entry.deletedAt && journeyEntryDateKey(entry.createdAt) === date)
		.sort(
			(left, right) =>
				right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id)
		)[0];
}

export type JourneyCalendarView = 'day' | 'month' | 'year';

export function calendarYearRangeStart(year: number) {
	return Math.floor(year / 12) * 12;
}

export function calendarYears(year: number) {
	const start = calendarYearRangeStart(year);
	return Array.from({ length: 12 }, (_, index) => start + index);
}

export function moveCalendarDate(date: Date, view: JourneyCalendarView, amount: number) {
	if (view === 'day') return new Date(date.getFullYear(), date.getMonth() + amount, 1);
	if (view === 'month') return new Date(date.getFullYear() + amount, date.getMonth(), 1);
	return new Date(calendarYearRangeStart(date.getFullYear()) + amount * 12, date.getMonth(), 1);
}

/** The day a key moves to in a month of days (`YYYY-MM-DD`), or null for any other key. */
export function calendarKeyDay(day: string, key: string, shift = false) {
	const [year, month, date] = day.split('-').map(Number);
	const weekday = new Date(year, month - 1, date).getDay();
	const byDays = (days: number) => journeyDateKey(new Date(year, month - 1, date + days));
	/** The same date in another month, or that month's last day when it is shorter. */
	const byMonths = (months: number) => {
		const last = new Date(year, month + months, 0);
		return journeyDateKey(
			new Date(last.getFullYear(), last.getMonth(), Math.min(date, last.getDate()))
		);
	};
	switch (key) {
		case 'ArrowLeft':
			return byDays(-1);
		case 'ArrowRight':
			return byDays(1);
		case 'ArrowUp':
			return byDays(-7);
		case 'ArrowDown':
			return byDays(7);
		case 'Home':
			return byDays(-weekday);
		case 'End':
			return byDays(6 - weekday);
		case 'PageUp':
			return byMonths(shift ? -12 : -1);
		case 'PageDown':
			return byMonths(shift ? 12 : 1);
		default:
			return null;
	}
}

export function nextLocalDayStart(date: string) {
	const [year, month, day] = date.split('-').map(Number);
	return new Date(year, month - 1, day + 1).toISOString();
}

export function searchJourneyEntries(entries: StoredJourneyEntry[], query: string) {
	const normalizedQuery = query.trim().toLowerCase();
	if (!normalizedQuery) return [];
	return entries.filter(
		(entry) => !entry.deletedAt && entry.text.toLowerCase().includes(normalizedQuery)
	);
}

export async function loadEntriesThroughDate(
	date: string,
	options: {
		getOldestDate: () => string | undefined;
		getNewestDate: () => string | undefined;
		hasOlderPage: () => boolean;
		hasNewerPage: () => boolean;
		loadOlderPage: () => Promise<void>;
		loadNewerPage: () => Promise<void>;
		loadAnchor: (date: string) => Promise<void>;
		isCurrent: () => boolean;
	}
) {
	while (options.isCurrent()) {
		const oldest = options.getOldestDate();
		const newest = options.getNewestDate();
		if (oldest && date < oldest) {
			if (!options.hasOlderPage()) return;
			if (dateDistance(oldest, date) > 30) {
				await options.loadAnchor(date);
				return;
			}
			await options.loadOlderPage();
			continue;
		}
		if (!oldest && options.hasOlderPage()) {
			await options.loadAnchor(date);
			return;
		}
		if (newest && date > newest && options.hasNewerPage()) {
			await options.loadNewerPage();
			continue;
		}
		return;
	}
}

function dateDistance(left: string, right: string) {
	const [leftYear, leftMonth, leftDay] = left.split('-').map(Number);
	const [rightYear, rightMonth, rightDay] = right.split('-').map(Number);
	return (
		Math.abs(
			Date.UTC(leftYear, leftMonth - 1, leftDay) - Date.UTC(rightYear, rightMonth - 1, rightDay)
		) / 86_400_000
	);
}
