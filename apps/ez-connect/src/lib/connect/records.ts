import { addDays, type DayKey } from './dates.ts';
import {
	ANONYMOUS_USER_ID,
	type ContactData,
	type InteractionData,
	type StoredConnectRecord,
	type StoredContact,
	type StoredInteraction
} from './types.ts';

type Clock = { now?: () => string; newId?: () => string };

const nowIso = () => new Date().toISOString();
const randomId = () => crypto.randomUUID();

/** Trims what was typed and drops channels left empty, keeping the pin valid. */
export function cleanContactData(data: ContactData): ContactData {
	const channels = data.channels
		.map((channel) => ({
			...channel,
			value: channel.value.trim(),
			...(channel.label !== undefined ? { label: channel.label.trim() } : {})
		}))
		.filter((channel) => channel.value);
	const pinnedChannelId = channels.some((channel) => channel.id === data.pinnedChannelId)
		? data.pinnedChannelId
		: (channels[0]?.id ?? null);
	return {
		...data,
		firstName: data.firstName.trim(),
		lastName: data.lastName.trim(),
		company: (data.company ?? '').trim(),
		howWeMet: (data.howWeMet ?? '').trim(),
		city: data.city.trim(),
		location: data.location ?? null,
		notes: data.notes.trim(),
		channels,
		pinnedChannelId
	};
}

export function createContact(
	userId: string | null,
	data: ContactData,
	clock: Clock = {}
): StoredContact {
	const at = (clock.now ?? nowIso)();
	return {
		id: (clock.newId ?? randomId)(),
		userId: userId ?? ANONYMOUS_USER_ID,
		kind: 'contact',
		data: cleanContactData(data),
		createdAt: at,
		updatedAt: at,
		deletedAt: null,
		lastSyncedAt: null,
		lastRemoteChangeAt: null
	};
}

export function updateContact(
	contact: StoredContact,
	data: ContactData,
	clock: Clock = {}
): StoredContact {
	return { ...contact, data: cleanContactData(data), updatedAt: (clock.now ?? nowIso)() };
}

export function createInteraction(
	userId: string | null,
	data: Omit<InteractionData, 'source' | 'status'> &
		Partial<Pick<InteractionData, 'source' | 'status'>>,
	clock: Clock = {}
): StoredInteraction {
	const at = (clock.now ?? nowIso)();
	return {
		id: (clock.newId ?? randomId)(),
		userId: userId ?? ANONYMOUS_USER_ID,
		kind: 'interaction',
		data: {
			...data,
			contactIds: [...new Set(data.contactIds)],
			place: data.place.trim(),
			note: data.note.trim(),
			source: data.source ?? 'manual',
			status: data.status ?? 'confirmed'
		},
		createdAt: at,
		updatedAt: at,
		deletedAt: null,
		lastSyncedAt: null,
		lastRemoteChangeAt: null
	};
}

/** A soft delete: the tombstone syncs so the record goes away on every device. */
export function deleteRecord<T extends StoredConnectRecord>(record: T, clock: Clock = {}): T {
	const at = (clock.now ?? nowIso)();
	return { ...record, deletedAt: at, updatedAt: at };
}

/**
 * Deleting a contact also takes them out of shared meetups, and deletes interactions that were
 * only with them, so the timeline and suggestions never point at someone who is gone.
 */
export function deleteContactWithInteractions(
	contact: StoredContact,
	interactions: StoredInteraction[],
	clock: Clock = {}
): StoredConnectRecord[] {
	const at = (clock.now ?? nowIso)();
	const changed: StoredConnectRecord[] = [deleteRecord(contact, { now: () => at })];
	for (const interaction of interactions) {
		if (interaction.deletedAt || !interaction.data.contactIds.includes(contact.id)) continue;
		const remaining = interaction.data.contactIds.filter((id) => id !== contact.id);
		changed.push(
			remaining.length
				? {
						...interaction,
						data: { ...interaction.data, contactIds: remaining },
						updatedAt: at
					}
				: deleteRecord(interaction, { now: () => at })
		);
	}
	return changed;
}

export function snoozeContact(
	contact: StoredContact,
	today: DayKey,
	days = 7,
	clock: Clock = {}
): StoredContact {
	return {
		...contact,
		data: { ...contact.data, snoozedUntil: addDays(today, days) },
		updatedAt: (clock.now ?? nowIso)()
	};
}
