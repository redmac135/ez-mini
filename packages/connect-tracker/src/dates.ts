const formatters = new Map<string, Intl.DateTimeFormat>();

/** The calendar day (`YYYY-MM-DD`) an instant falls on in a time zone. */
export function localDate(at: number, timeZone: string) {
	let formatter = formatters.get(timeZone);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat('en-CA', {
			timeZone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit'
		});
		formatters.set(timeZone, formatter);
	}
	return formatter.format(new Date(at));
}

/** `YYYY-MM-DD` shifted by a number of days. */
export function addDays(date: string, days: number) {
	const value = new Date(`${date}T12:00:00Z`);
	value.setUTCDate(value.getUTCDate() + days);
	return value.toISOString().slice(0, 10);
}

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

/** Milliseconds a time zone is ahead of UTC at an instant. */
function zoneOffset(at: number, timeZone: string) {
	let formatter = offsetFormatters.get(timeZone);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat('en-US', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric'
		});
		offsetFormatters.set(timeZone, formatter);
	}
	const parts = Object.fromEntries(
		formatter.formatToParts(new Date(at)).map((part) => [part.type, part.value])
	);
	const asUtc = Date.UTC(
		Number(parts.year),
		Number(parts.month) - 1,
		Number(parts.day),
		Number(parts.hour),
		Number(parts.minute),
		Number(parts.second)
	);
	return asUtc - Math.floor(at / 1000) * 1000;
}

/**
 * The instant of a wall-clock time in a time zone. Exports such as WhatsApp's write times
 * in the phone's local time with no offset, so the reader says which zone that was.
 */
export function zonedTime(
	parts: {
		year: number;
		month: number;
		day: number;
		hour: number;
		minute: number;
		second?: number;
	},
	timeZone: string
) {
	const guess = Date.UTC(
		parts.year,
		parts.month - 1,
		parts.day,
		parts.hour,
		parts.minute,
		parts.second ?? 0
	);
	const first = guess - zoneOffset(guess, timeZone);
	return guess - zoneOffset(first, timeZone);
}
