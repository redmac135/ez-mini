/** Calendar days as `YYYY-MM-DD` in the device's own time zone. */
export type DayKey = string;

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG_MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
];

export function isDayKey(value: unknown): value is DayKey {
	if (typeof value !== 'string') return false;
	const match = DAY_KEY.exec(value);
	if (!match) return false;
	const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
	return date.toISOString().slice(0, 10) === value;
}

export function dayKey(date: Date): DayKey {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The local calendar day of an ISO timestamp. */
export function dayKeyOfTimestamp(timestamp: string): DayKey {
	return dayKey(new Date(timestamp));
}

export function todayKey(now = new Date()): DayKey {
	return dayKey(now);
}

/** Days are counted on UTC dates so daylight saving never adds or loses a day. */
function toUtc(day: DayKey) {
	const match = DAY_KEY.exec(day);
	if (!match) throw new Error(`Invalid day: ${day}`);
	return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

export function addDays(day: DayKey, days: number): DayKey {
	return new Date(toUtc(day) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: DayKey, to: DayKey) {
	return Math.round((toUtc(to) - toUtc(from)) / 86_400_000);
}

/** `Nov 2`, with the year added when it is not `currentYear`. */
export function formatDay(day: DayKey, currentYear?: number) {
	const [year, month, date] = day.split('-').map(Number);
	const base = `${MONTHS[month! - 1]} ${date}`;
	return currentYear === undefined || currentYear === year ? base : `${base}, ${year}`;
}

export function formatMonth(day: DayKey) {
	const [year, month] = day.split('-').map(Number);
	return `${LONG_MONTHS[month! - 1]} ${year}`;
}

/** `18 days`, `2 months`, `1 year`: a rough length for a number of days. */
export function formatSpan(days: number) {
	const value = Math.abs(days);
	if (value < 45) return `${value} ${value === 1 ? 'day' : 'days'}`;
	if (value < 365) {
		const months = Math.round(value / 30);
		return `${months} ${months === 1 ? 'month' : 'months'}`;
	}
	const years = Math.round(value / 365);
	return `${years} ${years === 1 ? 'year' : 'years'}`;
}

/** `every month`, `every 3 months`, `every year`, `every 10 days`. */
export function formatInterval(days: number) {
	if (days === 7) return 'every week';
	if (days === 14) return 'every 2 weeks';
	if (days === 365) return 'every year';
	if (days % 365 === 0) return `every ${days / 365} years`;
	if (days >= 28 && days <= 31) return 'every month';
	if (days >= 28) {
		const months = Math.round(days / 30.4);
		if (Math.abs(months * 30.4 - days) <= 3) return `every ${months} months`;
	}
	return `every ${days} days`;
}

/** Parses `MM-DD` or `YYYY-MM-DD`; returns null for anything else. */
export function parseBirthday(value: string | null | undefined) {
	if (!value) return null;
	const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	const short = /^(\d{2})-(\d{2})$/.exec(value);
	const month = Number(full?.[2] ?? short?.[1]);
	const day = Number(full?.[3] ?? short?.[2]);
	const year = full ? Number(full[1]) : null;
	if (!month || !day || month > 12 || day > 31) return null;
	const probe = new Date(Date.UTC(year ?? 2000, month - 1, day));
	if (probe.getUTCMonth() !== month - 1) return null;
	return { year, month, day };
}

/** The next birthday on or after `today`. A Feb 29 birthday falls on Feb 28 in other years. */
export function nextBirthday(value: string | null | undefined, today: DayKey) {
	const parsed = parseBirthday(value);
	if (!parsed) return null;
	const thisYear = Number(today.slice(0, 4));
	for (const year of [thisYear, thisYear + 1]) {
		const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
		const date = parsed.month === 2 && parsed.day === 29 && !leap ? 28 : parsed.day;
		const key = `${year}-${pad(parsed.month)}-${pad(date)}`;
		if (key >= today) return key;
	}
	return null;
}

export function formatBirthday(value: string | null | undefined) {
	const parsed = parseBirthday(value);
	if (!parsed) return '';
	const base = `${MONTHS[parsed.month - 1]} ${parsed.day}`;
	return parsed.year ? `${base}, ${parsed.year}` : base;
}

function pad(value: number) {
	return String(value).padStart(2, '0');
}
