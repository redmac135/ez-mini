/**
 * Reads a contacts file (vCard, .vcf), as the iPhone, Android, Google and Mac contacts apps
 * export it, into new contacts. Imported people have both keep-in-touch goals off, so a long
 * address book doesn't fill the catch-up list.
 */

import { isLinkedInProfile, linkedInValue } from './channels.ts';
import { formatPhone, phoneCountry, readPhone } from './phone.ts';
import { emptyContactData, type Channel, type ContactData } from './types.ts';

type Line = { name: string; params: Record<string, string[]>; value: string };

/** Joins folded lines (a line that starts with a space or tab continues the one before). */
function unfold(text: string) {
	return text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
}

/** vCard 2.1 files can encode values as quoted-printable, with "=" at the end of a soft break. */
function decodeQuotedPrintable(value: string) {
	const bytes: number[] = [];
	const text = value.replace(/=\n/g, '');
	for (let i = 0; i < text.length; i++) {
		const hex = text.slice(i + 1, i + 3);
		if (text[i] === '=' && /^[0-9A-F]{2}$/i.test(hex)) {
			bytes.push(Number.parseInt(hex, 16));
			i += 2;
		} else {
			bytes.push(...new TextEncoder().encode(text[i]));
		}
	}
	return new TextDecoder().decode(new Uint8Array(bytes));
}

function parseLine(raw: string): Line | null {
	const colon = raw.indexOf(':');
	if (colon < 0) return null;
	const [head = '', ...rawParams] = raw.slice(0, colon).split(';');
	// "item1.TEL" groups lines together; only the property name matters here.
	const name = head.replace(/^[^.]*\./, '').toUpperCase();
	const params: Record<string, string[]> = {};
	for (const param of rawParams) {
		const [key, ...rest] = param.split('=');
		const value = rest.join('=');
		// vCard 2.1 writes bare types, as in TEL;CELL:…
		const paramName = value ? key!.toUpperCase() : 'TYPE';
		const values = (value || key!).split(',').map((item) => item.replace(/^"|"$/g, ''));
		params[paramName] = [...(params[paramName] ?? []), ...values.map((v) => v.toLowerCase())];
	}
	let value = raw.slice(colon + 1);
	if (params.ENCODING?.includes('quoted-printable')) value = decodeQuotedPrintable(value);
	return { name, params, value };
}

/** Splits a structured value on unescaped semicolons and removes vCard escapes. */
function parts(value: string) {
	return value.split(/(?<!\\);/).map(unescape);
}

function unescape(value: string) {
	return value
		.replace(/\\n/gi, '\n')
		.replace(/\\([,;\\])/g, '$1')
		.trim();
}

/** "1990-03-09", "19900309", "--0309", "--03-09" or Apple's no-year "1604-03-09". */
function birthday(value: string, params: Record<string, string[]>) {
	const text = value.trim();
	const omitYear = params['X-APPLE-OMIT-YEAR']?.[0];
	let match = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(text);
	if (match) {
		const [, year, month, day] = match;
		return year === omitYear || year === '1604' ? `${month}-${day}` : `${year}-${month}-${day}`;
	}
	match = /^--(\d{2})-?(\d{2})/.exec(text);
	return match ? `${match[1]}-${match[2]}` : null;
}

function typeOf(line: Line) {
	return line.params.TYPE ?? [];
}

/** One card's fields as contact data, or null when it has no name at all. */
function cardToContact(lines: Line[], homeIso: string): ContactData | null {
	const data = emptyContactData();
	data.checkInDays = null;
	data.meetupDays = null;
	const channels: Channel[] = [];
	const seen = new Set<string>();
	const add = (type: Channel['type'], value: string) => {
		const clean = value.trim();
		const key = `${type}:${clean.toLowerCase()}`;
		if (!clean || seen.has(key)) return;
		seen.add(key);
		channels.push({ id: crypto.randomUUID(), type, value: clean });
	};
	let fullName = '';
	let city = '';
	const notes: string[] = [];

	for (const line of lines) {
		switch (line.name) {
			case 'N': {
				const [last = '', first = '', middle = ''] = parts(line.value);
				data.lastName = last;
				data.firstName = [first, middle].filter(Boolean).join(' ');
				break;
			}
			case 'FN':
				fullName = unescape(line.value);
				break;
			case 'ORG':
				data.company = parts(line.value)[0] ?? '';
				break;
			case 'TEL': {
				const { iso, digits } = readPhone(unescape(line.value), homeIso);
				add('phone', digits ? formatPhone(phoneCountry(iso), digits) : unescape(line.value));
				break;
			}
			case 'EMAIL':
				add('email', unescape(line.value));
				break;
			case 'BDAY':
				data.birthday = birthday(line.value, line.params) ?? data.birthday;
				break;
			case 'ADR': {
				if (city) break;
				const [, , , locality = '', region = '', , country = ''] = parts(line.value);
				city = [locality, locality ? '' : region, country].filter(Boolean).join(', ');
				break;
			}
			case 'URL': {
				const url = unescape(line.value);
				if (/linkedin\.com\//i.test(url)) add('linkedin', linkedInFrom(url));
				else if (/instagram\.com\//i.test(url)) add('instagram', instagramFrom(url));
				else add('website', url);
				break;
			}
			case 'X-SOCIALPROFILE': {
				const type = typeOf(line);
				const value = unescape(line.value).replace(/^x-apple:/i, '');
				if (type.includes('linkedin')) add('linkedin', linkedInFrom(value));
				else if (type.includes('instagram')) add('instagram', instagramFrom(value));
				else if (type.includes('telegram')) add('telegram', value);
				break;
			}
			case 'NOTE':
				notes.push(unescape(line.value));
				break;
		}
	}

	if (!data.firstName && !data.lastName && fullName) {
		const words = fullName.split(/\s+/);
		data.lastName = words.length > 1 ? words.pop()! : '';
		data.firstName = words.join(' ');
	}
	if (!data.firstName && !data.lastName) {
		// A card with only a company, as some business cards are.
		if (!data.company) return null;
		data.firstName = data.company;
	}
	data.city = city;
	data.notes = notes.filter(Boolean).join('\n');
	data.channels = channels.slice(0, 30);
	data.pinnedChannelId = data.channels[0]?.id ?? null;
	return data;
}

/** A profile link becomes "in/name", as the field saves it; a company link stays whole. */
function linkedInFrom(value: string) {
	return isLinkedInProfile(value) ? linkedInValue(value) : value.trim();
}

function instagramFrom(value: string) {
	const name = value
		.replace(/^https?:\/\/(www\.)?instagram\.com\//i, '')
		.replace(/[/?#].*$/, '')
		.replace(/^@+/, '');
	return name ? `@${name}` : '';
}

/** Every card in the file that has a name, in file order. */
export function parseVCards(text: string, homeIso: string): ContactData[] {
	const contacts: ContactData[] = [];
	let card: Line[] | null = null;
	const lines = unfold(text).split('\n');
	for (let index = 0; index < lines.length; index++) {
		let raw = lines[index]!;
		// A quoted-printable value ends a line with "=" where it carries on in the next one.
		if (/ENCODING=QUOTED-PRINTABLE/i.test(raw)) {
			while (raw.endsWith('=') && index + 1 < lines.length) raw += `\n${lines[++index]}`;
		}
		const upper = raw.trim().toUpperCase();
		if (upper === 'BEGIN:VCARD') {
			card = [];
		} else if (upper === 'END:VCARD') {
			const data = card ? cardToContact(card, homeIso) : null;
			if (data) contacts.push(data);
			card = null;
		} else if (card && raw.trim()) {
			const line = parseLine(raw);
			if (line && line.name !== 'PHOTO') card.push(line);
		}
	}
	return contacts;
}

/** The key two contacts share when they are the same person: their name, ignoring case. */
export function nameKey(data: Pick<ContactData, 'firstName' | 'lastName'>) {
	return `${data.firstName} ${data.lastName}`.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** The people not already here by name (nor twice in the list), and how many were skipped. */
export function newPeople(
	list: ContactData[],
	existing: Array<Pick<ContactData, 'firstName' | 'lastName'>>
) {
	const taken = new Set(existing.map(nameKey));
	const fresh: ContactData[] = [];
	for (const data of list) {
		const key = nameKey(data);
		if (taken.has(key)) continue;
		taken.add(key);
		fresh.push(data);
	}
	return { fresh, skipped: list.length - fresh.length };
}
