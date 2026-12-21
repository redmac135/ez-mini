/**
 * Time zones come from the city: the first part of a typed city ("Lisbon, Portugal") is matched
 * to an IANA zone named after that city, or to a short list of big cities that share another
 * city's zone. Anything else is picked by hand.
 */

const CITY_ALIASES: Record<string, string> = {
	'san francisco': 'America/Los_Angeles',
	'san jose': 'America/Los_Angeles',
	'san diego': 'America/Los_Angeles',
	seattle: 'America/Los_Angeles',
	portland: 'America/Los_Angeles',
	'las vegas': 'America/Los_Angeles',
	'palo alto': 'America/Los_Angeles',
	'mountain view': 'America/Los_Angeles',
	'salt lake city': 'America/Denver',
	austin: 'America/Chicago',
	dallas: 'America/Chicago',
	houston: 'America/Chicago',
	minneapolis: 'America/Chicago',
	boston: 'America/New_York',
	washington: 'America/New_York',
	'washington dc': 'America/New_York',
	philadelphia: 'America/New_York',
	atlanta: 'America/New_York',
	miami: 'America/New_York',
	pittsburgh: 'America/New_York',
	'new haven': 'America/New_York',
	ottawa: 'America/Toronto',
	montreal: 'America/Toronto',
	montréal: 'America/Toronto',
	'quebec city': 'America/Toronto',
	waterloo: 'America/Toronto',
	kitchener: 'America/Toronto',
	london: 'Europe/London',
	hamilton: 'America/Toronto',
	mississauga: 'America/Toronto',
	markham: 'America/Toronto',
	calgary: 'America/Edmonton',
	victoria: 'America/Vancouver',
	munich: 'Europe/Berlin',
	frankfurt: 'Europe/Berlin',
	hamburg: 'Europe/Berlin',
	barcelona: 'Europe/Madrid',
	milan: 'Europe/Rome',
	geneva: 'Europe/Zurich',
	edinburgh: 'Europe/London',
	manchester: 'Europe/London',
	oxford: 'Europe/London',
	cambridge: 'Europe/London',
	porto: 'Europe/Lisbon',
	'the hague': 'Europe/Amsterdam',
	rotterdam: 'Europe/Amsterdam',
	beijing: 'Asia/Shanghai',
	shenzhen: 'Asia/Shanghai',
	guangzhou: 'Asia/Shanghai',
	hangzhou: 'Asia/Shanghai',
	mumbai: 'Asia/Kolkata',
	delhi: 'Asia/Kolkata',
	'new delhi': 'Asia/Kolkata',
	bangalore: 'Asia/Kolkata',
	bengaluru: 'Asia/Kolkata',
	osaka: 'Asia/Tokyo',
	kyoto: 'Asia/Tokyo',
	'ho chi minh city': 'Asia/Ho_Chi_Minh',
	'abu dhabi': 'Asia/Dubai',
	'tel aviv': 'Asia/Jerusalem',
	canberra: 'Australia/Sydney',
	'rio de janeiro': 'America/Sao_Paulo',
	'são paulo': 'America/Sao_Paulo'
};

let cachedZones: string[] | null = null;

export function allTimeZones(): string[] {
	if (cachedZones) return cachedZones;
	try {
		cachedZones = Intl.supportedValuesOf('timeZone');
	} catch {
		cachedZones = [];
	}
	return cachedZones;
}

function fold(value: string) {
	return value
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.trim();
}

export function guessTimeZone(city: string, zones = allTimeZones()): string | null {
	const name = city.split(',')[0]?.trim() ?? '';
	if (!name) return null;
	const alias = CITY_ALIASES[name.toLowerCase()] ?? CITY_ALIASES[fold(name)];
	if (alias) return alias;
	const wanted = fold(name).replace(/\s+/g, '_');
	return zones.find((zone) => fold(zone.split('/').at(-1) ?? '') === wanted) ?? null;
}

export function isTimeZone(zone: string | null | undefined) {
	if (!zone) return false;
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: zone });
		return true;
	} catch {
		return false;
	}
}

/** Minutes the zone is ahead of UTC at `at`. */
export function zoneOffsetMinutes(zone: string, at = new Date()) {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: zone,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit'
	}).formatToParts(at);
	const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
	const asUtc = Date.UTC(
		get('year'),
		get('month') - 1,
		get('day'),
		get('hour'),
		get('minute'),
		get('second')
	);
	return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** "5 h ahead of you", "3 h behind you", "same time as you". */
export function describeOffset(zone: string, at = new Date(), localOffsetMinutes?: number) {
	const local = localOffsetMinutes ?? -at.getTimezoneOffset();
	const difference = zoneOffsetMinutes(zone, at) - local;
	if (difference === 0) return 'same time as you';
	const hours = Math.abs(difference) / 60;
	const amount = Number.isInteger(hours) ? `${hours} h` : `${hours.toFixed(1)} h`;
	return `${amount} ${difference > 0 ? 'ahead of' : 'behind'} you`;
}

/** "1:57 AM", the time now in that zone. */
export function localTimeIn(zone: string, at = new Date()) {
	return new Intl.DateTimeFormat(undefined, { timeZone: zone, timeStyle: 'short' }).format(at);
}
