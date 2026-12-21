/**
 * Phone numbers for the Phone, WhatsApp and iMessage channels. A number is saved the way it is
 * shown, with its country code and spacing, such as "+1 (416) 555-0142" or "+852 5123 4567",
 * so every screen and link can use the saved text as is. Grouping is a close approximation of
 * each country's usual style, not a full numbering plan: digits beyond the pattern stay on the
 * last group instead of being cut off.
 */

export type PhoneCountry = {
	/** ISO 3166 code, such as "CA". */
	iso: string;
	name: string;
	/** Calling code without the +, such as "1" or "852". */
	dial: string;
	/** Digit groups after the code, or "nanp" for (416) 555-0142. */
	groups: number[] | 'nanp';
	/** True where a leading 0 is part of the number after the code (Italy). */
	keepsZero?: boolean;
};

export const PHONE_COUNTRIES: PhoneCountry[] = [
	{ iso: 'AR', name: 'Argentina', dial: '54', groups: [2, 4, 4] },
	{ iso: 'AU', name: 'Australia', dial: '61', groups: [3, 3, 3] },
	{ iso: 'AT', name: 'Austria', dial: '43', groups: [3, 3, 4] },
	{ iso: 'BE', name: 'Belgium', dial: '32', groups: [3, 2, 2, 2] },
	{ iso: 'BR', name: 'Brazil', dial: '55', groups: [2, 5, 4] },
	{ iso: 'CA', name: 'Canada', dial: '1', groups: 'nanp' },
	{ iso: 'CL', name: 'Chile', dial: '56', groups: [1, 4, 4] },
	{ iso: 'CN', name: 'China', dial: '86', groups: [3, 4, 4] },
	{ iso: 'CO', name: 'Colombia', dial: '57', groups: [3, 3, 4] },
	{ iso: 'CZ', name: 'Czechia', dial: '420', groups: [3, 3, 3] },
	{ iso: 'DK', name: 'Denmark', dial: '45', groups: [2, 2, 2, 2] },
	{ iso: 'EG', name: 'Egypt', dial: '20', groups: [3, 3, 4] },
	{ iso: 'FI', name: 'Finland', dial: '358', groups: [2, 3, 4] },
	{ iso: 'FR', name: 'France', dial: '33', groups: [1, 2, 2, 2, 2] },
	{ iso: 'DE', name: 'Germany', dial: '49', groups: [3, 4, 4] },
	{ iso: 'GR', name: 'Greece', dial: '30', groups: [3, 3, 4] },
	{ iso: 'HK', name: 'Hong Kong', dial: '852', groups: [4, 4] },
	{ iso: 'IN', name: 'India', dial: '91', groups: [5, 5] },
	{ iso: 'ID', name: 'Indonesia', dial: '62', groups: [3, 4, 4] },
	{ iso: 'IE', name: 'Ireland', dial: '353', groups: [2, 3, 4] },
	{ iso: 'IL', name: 'Israel', dial: '972', groups: [2, 3, 4] },
	{ iso: 'IT', name: 'Italy', dial: '39', groups: [3, 3, 4], keepsZero: true },
	{ iso: 'JP', name: 'Japan', dial: '81', groups: [2, 4, 4] },
	{ iso: 'KE', name: 'Kenya', dial: '254', groups: [3, 3, 3] },
	{ iso: 'MO', name: 'Macau', dial: '853', groups: [4, 4] },
	{ iso: 'MY', name: 'Malaysia', dial: '60', groups: [2, 4, 4] },
	{ iso: 'MX', name: 'Mexico', dial: '52', groups: [2, 4, 4] },
	{ iso: 'NL', name: 'Netherlands', dial: '31', groups: [1, 4, 4] },
	{ iso: 'NZ', name: 'New Zealand', dial: '64', groups: [2, 3, 4] },
	{ iso: 'NG', name: 'Nigeria', dial: '234', groups: [3, 3, 4] },
	{ iso: 'NO', name: 'Norway', dial: '47', groups: [3, 2, 3] },
	{ iso: 'PK', name: 'Pakistan', dial: '92', groups: [3, 7] },
	{ iso: 'PH', name: 'Philippines', dial: '63', groups: [3, 3, 4] },
	{ iso: 'PL', name: 'Poland', dial: '48', groups: [3, 3, 3] },
	{ iso: 'PT', name: 'Portugal', dial: '351', groups: [3, 3, 3] },
	{ iso: 'SA', name: 'Saudi Arabia', dial: '966', groups: [2, 3, 4] },
	{ iso: 'SG', name: 'Singapore', dial: '65', groups: [4, 4] },
	{ iso: 'ZA', name: 'South Africa', dial: '27', groups: [2, 3, 4] },
	{ iso: 'KR', name: 'South Korea', dial: '82', groups: [2, 4, 4] },
	{ iso: 'ES', name: 'Spain', dial: '34', groups: [3, 3, 3] },
	{ iso: 'SE', name: 'Sweden', dial: '46', groups: [2, 3, 2, 2] },
	{ iso: 'CH', name: 'Switzerland', dial: '41', groups: [2, 3, 2, 2] },
	{ iso: 'TW', name: 'Taiwan', dial: '886', groups: [3, 3, 3] },
	{ iso: 'TH', name: 'Thailand', dial: '66', groups: [2, 3, 4] },
	{ iso: 'TR', name: 'Turkey', dial: '90', groups: [3, 3, 4] },
	{ iso: 'AE', name: 'United Arab Emirates', dial: '971', groups: [2, 3, 4] },
	{ iso: 'GB', name: 'United Kingdom', dial: '44', groups: [4, 6] },
	{ iso: 'US', name: 'United States', dial: '1', groups: 'nanp' },
	{ iso: 'VN', name: 'Vietnam', dial: '84', groups: [2, 4, 4] }
];

const BY_ISO = new Map(PHONE_COUNTRIES.map((country) => [country.iso, country]));

export function phoneCountry(iso: string) {
	return BY_ISO.get(iso) ?? BY_ISO.get('US')!;
}

/** The most digits a number can have after its code: 10 for +1, else up to the E.164 limit. */
export function maxNationalDigits(country: PhoneCountry) {
	return country.groups === 'nanp' ? 10 : 15 - country.dial.length;
}

/** "(416) 555-0142", "5123 4567": the digits after the code, spaced as that country does. */
export function formatNational(country: PhoneCountry, digits: string) {
	const d = digits.replace(/\D/g, '').slice(0, maxNationalDigits(country));
	if (country.groups === 'nanp') {
		if (d.length <= 3) return d;
		if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
		return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
	}
	const parts: string[] = [];
	let at = 0;
	country.groups.forEach((size, index) => {
		if (at >= d.length) return;
		const last = index === (country.groups as number[]).length - 1;
		parts.push(last ? d.slice(at) : d.slice(at, at + size));
		at += size;
	});
	return parts.join(' ');
}

/** "+1 (416) 555-0142", or "" when there are no digits. */
export function formatPhone(country: PhoneCountry, digits: string) {
	const national = formatNational(country, digits);
	return national ? `+${country.dial} ${national}` : '';
}

/**
 * Reads typed or pasted text. Text starting with + picks the country by its code; with +1,
 * the current country wins when it also uses +1, so a Canadian number stays Canadian.
 * Without a +, the digits are a number in the current country, and a leading 0 (a trunk
 * prefix, as in a UK 07… mobile) is dropped.
 */
export function readPhone(text: string, currentIso: string) {
	const current = phoneCountry(currentIso);
	const trimmed = text.trim();
	if (trimmed.startsWith('+') || trimmed.startsWith('00')) {
		const all = trimmed.replace(/\D/g, '').replace(/^00/, '');
		const fits = PHONE_COUNTRIES.filter((country) => all.startsWith(country.dial)).sort(
			(a, b) =>
				b.dial.length - a.dial.length ||
				Number(b.iso === current.iso) - Number(a.iso === current.iso) ||
				Number(b.iso === 'US') - Number(a.iso === 'US')
		);
		const country = fits[0];
		if (country) {
			const digits = all.slice(country.dial.length).slice(0, maxNationalDigits(country));
			return { iso: country.iso, digits };
		}
		return { iso: current.iso, digits: all.slice(0, maxNationalDigits(current)) };
	}
	let digits = trimmed.replace(/\D/g, '');
	if (current.groups !== 'nanp' && !current.keepsZero) digits = digits.replace(/^0/, '');
	if (current.groups === 'nanp') digits = digits.replace(/^1(?=\d{10})/, '');
	return { iso: current.iso, digits: digits.slice(0, maxNationalDigits(current)) };
}

/** Looks like a phone number rather than an email or a handle. */
export function isPhoneLike(text: string) {
	const value = text.trim();
	return /^[+(\d][\d\s().-]*$/.test(value) && value.replace(/\D/g, '').length >= 6;
}

/** A saved value, reformatted when it reads as an international number; otherwise as typed. */
export function displayPhone(text: string, fallbackIso = 'US') {
	if (!isPhoneLike(text) || !text.trim().startsWith('+')) return text;
	const { iso, digits } = readPhone(text, fallbackIso);
	return formatPhone(phoneCountry(iso), digits) || text;
}

const ZONE_COUNTRY: Record<string, string> = {
	'America/Toronto': 'CA',
	'America/Montreal': 'CA',
	'America/Vancouver': 'CA',
	'America/Edmonton': 'CA',
	'America/Winnipeg': 'CA',
	'America/Regina': 'CA',
	'America/Halifax': 'CA',
	'America/St_Johns': 'CA',
	'America/Moncton': 'CA',
	'America/Whitehorse': 'CA',
	'America/Yellowknife': 'CA',
	'America/Mexico_City': 'MX',
	'America/Sao_Paulo': 'BR',
	'America/Argentina/Buenos_Aires': 'AR',
	'America/Bogota': 'CO',
	'America/Santiago': 'CL',
	'Europe/London': 'GB',
	'Europe/Dublin': 'IE',
	'Europe/Lisbon': 'PT',
	'Europe/Madrid': 'ES',
	'Europe/Paris': 'FR',
	'Europe/Brussels': 'BE',
	'Europe/Amsterdam': 'NL',
	'Europe/Berlin': 'DE',
	'Europe/Zurich': 'CH',
	'Europe/Vienna': 'AT',
	'Europe/Rome': 'IT',
	'Europe/Prague': 'CZ',
	'Europe/Warsaw': 'PL',
	'Europe/Copenhagen': 'DK',
	'Europe/Stockholm': 'SE',
	'Europe/Oslo': 'NO',
	'Europe/Helsinki': 'FI',
	'Europe/Athens': 'GR',
	'Europe/Istanbul': 'TR',
	'Asia/Hong_Kong': 'HK',
	'Asia/Macau': 'MO',
	'Asia/Shanghai': 'CN',
	'Asia/Taipei': 'TW',
	'Asia/Tokyo': 'JP',
	'Asia/Seoul': 'KR',
	'Asia/Singapore': 'SG',
	'Asia/Kuala_Lumpur': 'MY',
	'Asia/Bangkok': 'TH',
	'Asia/Ho_Chi_Minh': 'VN',
	'Asia/Jakarta': 'ID',
	'Asia/Manila': 'PH',
	'Asia/Kolkata': 'IN',
	'Asia/Calcutta': 'IN',
	'Asia/Karachi': 'PK',
	'Asia/Dubai': 'AE',
	'Asia/Riyadh': 'SA',
	'Asia/Jerusalem': 'IL',
	'Africa/Cairo': 'EG',
	'Africa/Johannesburg': 'ZA',
	'Africa/Lagos': 'NG',
	'Africa/Nairobi': 'KE',
	'Australia/Sydney': 'AU',
	'Australia/Melbourne': 'AU',
	'Australia/Brisbane': 'AU',
	'Australia/Perth': 'AU',
	'Australia/Adelaide': 'AU',
	'Pacific/Auckland': 'NZ'
};

/**
 * The country you are most likely in: from the device's time zone (so Hong Kong gives +852),
 * else the region in the browser's language, else the United States.
 */
export function homePhoneCountry(timeZone?: string | null, language?: string | null) {
	if (timeZone && ZONE_COUNTRY[timeZone]) return ZONE_COUNTRY[timeZone];
	if (timeZone?.startsWith('America/')) return 'US';
	const region = language?.split('-')[1]?.toUpperCase();
	if (region && BY_ISO.has(region)) return region;
	return 'US';
}

/** In the browser: homePhoneCountry for this device. */
export function devicePhoneCountry() {
	try {
		return homePhoneCountry(
			Intl.DateTimeFormat().resolvedOptions().timeZone,
			typeof navigator === 'undefined' ? null : navigator.language
		);
	} catch {
		return 'US';
	}
}

/** Countries whose name, ISO code or calling code matches what was typed. */
export function searchPhoneCountries(query: string) {
	const q = query.trim().toLowerCase().replace(/^\+/, '');
	if (!q) return PHONE_COUNTRIES;
	return PHONE_COUNTRIES.filter(
		(country) =>
			country.name.toLowerCase().includes(q) ||
			country.dial.startsWith(q) ||
			country.iso.toLowerCase() === q
	);
}
