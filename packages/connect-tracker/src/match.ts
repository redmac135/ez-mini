import {
	looksLikeEmail,
	normalizeEmail,
	normalizeHandle,
	normalizeName,
	normalizePhone,
	samePhone
} from './identity.ts';
import type { ContactLike, Identity } from './types.ts';

export type MatchedBy = 'phone' | 'email' | 'instagram' | 'discord' | 'telegram' | 'name';
export type Match = { contactId: string; by: MatchedBy };
export type NoMatch = { contactId: null; reason: 'unknown' | 'ambiguous' };

type IndexedContact = {
	id: string;
	phones: string[];
	emails: string[];
	instagram: string[];
	discord: string[];
	telegram: string[];
	names: string[];
};

export type ContactIndex = { contacts: IndexedContact[] };

/** Channel types whose value may be a phone number. */
const PHONE_CHANNELS = new Set(['whatsapp', 'phone', 'imessage', 'telegram']);

export function buildContactIndex(contacts: ContactLike[], defaultCountryCode = '1'): ContactIndex {
	return {
		contacts: contacts
			.filter((contact) => !contact.deleted)
			.map((contact) => {
				const entry: IndexedContact = {
					id: contact.id,
					phones: [],
					emails: [],
					instagram: [],
					discord: [],
					telegram: [],
					names: []
				};
				for (const channel of contact.channels) {
					const value = channel.value.trim();
					if (!value) continue;
					if (channel.type === 'email' || (channel.type === 'imessage' && looksLikeEmail(value))) {
						entry.emails.push(normalizeEmail(value));
					} else if (PHONE_CHANNELS.has(channel.type) && /\d{6,}/.test(value.replace(/\D/g, ''))) {
						entry.phones.push(normalizePhone(value, defaultCountryCode));
					} else if (channel.type === 'instagram') {
						entry.instagram.push(normalizeHandle(value));
					} else if (channel.type === 'discord') {
						entry.discord.push(normalizeHandle(value));
					} else if (channel.type === 'telegram') {
						entry.telegram.push(normalizeHandle(value));
					}
				}
				const first = normalizeName(contact.firstName);
				const last = normalizeName(contact.lastName);
				if (first && last) entry.names.push(`${first} ${last}`, `${last} ${first}`);
				else if (first || last) entry.names.push(first || last);
				return entry;
			})
	};
}

function only(matches: IndexedContact[], by: MatchedBy): Match | NoMatch | null {
	const ids = [...new Set(matches.map((contact) => contact.id))];
	if (ids.length === 1) return { contactId: ids[0]!, by };
	if (ids.length > 1) return { contactId: null, reason: 'ambiguous' };
	return null;
}

/**
 * Finds the contact a chat is with. A saved channel (number, address, handle, Discord id)
 * wins; a full name is the fallback, and only when exactly one contact has it.
 */
export function matchIdentity(
	index: ContactIndex,
	identity: Identity,
	defaultCountryCode = '1'
): Match | NoMatch {
	const { contacts } = index;
	if (identity.phone) {
		const phone = normalizePhone(identity.phone, defaultCountryCode);
		const found = only(
			contacts.filter((contact) => contact.phones.some((value) => samePhone(value, phone))),
			'phone'
		);
		if (found) return found;
	}
	if (identity.email) {
		const email = normalizeEmail(identity.email);
		const found = only(
			contacts.filter((contact) => contact.emails.includes(email)),
			'email'
		);
		if (found) return found;
	}
	if (identity.instagram) {
		const handle = normalizeHandle(identity.instagram);
		const found = only(
			contacts.filter((contact) => contact.instagram.includes(handle)),
			'instagram'
		);
		if (found) return found;
	}
	if (identity.telegram) {
		const handle = normalizeHandle(identity.telegram);
		const found = only(
			contacts.filter((contact) => contact.telegram.includes(handle)),
			'telegram'
		);
		if (found) return found;
	}
	const discordKeys = [identity.discordId, identity.discordUsername]
		.filter((value): value is string => Boolean(value))
		.map(normalizeHandle);
	if (discordKeys.length) {
		const found = only(
			contacts.filter((contact) => contact.discord.some((value) => discordKeys.includes(value))),
			'discord'
		);
		if (found) return found;
	}
	if (identity.name) {
		const name = normalizeName(identity.name);
		if (name.includes(' ')) {
			const found = only(
				contacts.filter((contact) => contact.names.includes(name)),
				'name'
			);
			if (found) return found;
		}
	}
	return { contactId: null, reason: 'unknown' };
}

/** Reads contacts from `GET /v1/connect/records` rows or from the app's stored records. */
export function contactsFromRecords(records: unknown[]): ContactLike[] {
	const contacts: ContactLike[] = [];
	for (const record of records) {
		if (typeof record !== 'object' || record === null) continue;
		const row = record as Record<string, unknown>;
		if (row.kind !== 'contact' || typeof row.id !== 'string') continue;
		const data = (row.data ?? {}) as Record<string, unknown>;
		const channels = Array.isArray(data.channels) ? data.channels : [];
		contacts.push({
			id: row.id,
			deleted: Boolean(row.deleted_at ?? row.deletedAt),
			firstName: typeof data.firstName === 'string' ? data.firstName : '',
			lastName: typeof data.lastName === 'string' ? data.lastName : '',
			channels: channels
				.filter((channel): channel is Record<string, unknown> => typeof channel === 'object')
				.map((channel) => ({
					type: String(channel.type ?? ''),
					value: String(channel.value ?? '')
				}))
		});
	}
	return contacts;
}
