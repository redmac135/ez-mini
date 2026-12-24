import { createSyncEngine } from '@ez/sync';
import type { StoredJourneyEntry } from '../journey';
import { JourneyStorage } from './storage';

export type RemoteJourneyEntry = {
	id: string;
	user_id: string;
	text: string;
	created_at: string;
	updated_at: string;
	sync_updated_at: string;
	deleted_at: string | null;
	place?: string | null;
	place_id?: string | null;
	written_at?: string | null;
	time_set?: boolean;
};

export interface JourneyApi {
	listEntries(options?: {
		since?: string | null;
		signal?: AbortSignal;
	}): Promise<RemoteJourneyEntry[]>;
	upsertEntry(
		entry: RemoteJourneyEntry,
		options?: { signal?: AbortSignal }
	): Promise<RemoteJourneyEntry>;
}

export async function syncJourneyEntries(api: JourneyApi, userId: string, signal?: AbortSignal) {
	let originalEntries: StoredJourneyEntry[] = [];
	const result = await createSyncEngine<StoredJourneyEntry, RemoteJourneyEntry>({
		pull: (since) => api.listEntries({ since, signal }),
		push: (entry) => api.upsertEntry(entry, { signal }),
		getLocal: async () => {
			originalEntries = await JourneyStorage.loadEntries(userId);
			return originalEntries;
		},
		saveLocal: (entries) => JourneyStorage.saveSyncResults(userId, originalEntries, entries),
		toRemote: (entry) => ({
			id: entry.id,
			user_id: userId,
			text: entry.text,
			created_at: entry.createdAt,
			updated_at: entry.updatedAt,
			sync_updated_at: entry.lastRemoteChangeAt ?? '',
			deleted_at: entry.deletedAt,
			place: entry.place ?? null,
			place_id: entry.place ? (entry.placeId ?? null) : null,
			written_at: entry.writtenAt ?? null,
			// Left out when this device doesn't know, so the server keeps what another device set.
			...(entry.timeSet === undefined ? {} : { time_set: entry.timeSet })
		}),
		toLocal: (remote) => ({
			id: remote.id,
			userId: remote.user_id,
			text: remote.text,
			createdAt: remote.created_at,
			updatedAt: remote.updated_at,
			deletedAt: remote.deleted_at,
			place: remote.place ?? null,
			placeId: remote.place_id ?? null,
			writtenAt: remote.written_at ?? null,
			timeSet: remote.time_set ?? false,
			lastSyncedAt: null,
			lastRemoteChangeAt: remote.sync_updated_at
		}),
		getId: (entry) => entry.id,
		pullIsDelta: true,
		getSince: (entries) => {
			// A version from before chosen times dropped them from what it stored. Read everything
			// once more; after that every synced entry says whether its time was chosen.
			if (entries.some((entry) => entry.lastRemoteChangeAt && entry.timeSet === undefined)) {
				return null;
			}
			const syncedAt = entries
				.map((entry) => entry.lastRemoteChangeAt ?? null)
				.filter((value): value is string => value !== null);
			return syncedAt.length
				? syncedAt.reduce((latest, value) => (value > latest ? value : latest))
				: null;
		},
		getLocalUpdatedAt: (entry) => entry.updatedAt,
		getRemoteUpdatedAt: (entry) => entry.updated_at,
		getLocalDeletedAt: (entry) => entry.deletedAt,
		getRemoteDeletedAt: (entry) => entry.deleted_at,
		getLastSyncedAt: (entry) => entry.lastSyncedAt,
		setLastSyncedAt: (entry, value) => ({ ...entry, lastSyncedAt: value }),
		areStatesEqual: (local, remote) =>
			local.text === remote.text &&
			(local.place ?? null) === (remote.place ?? null) &&
			(local.placeId ?? null) === (remote.place_id ?? null) &&
			local.createdAt === remote.created_at &&
			(local.timeSet ?? false) === (remote.time_set ?? false) &&
			(local.deletedAt ?? null) === (remote.deleted_at ?? null),
		onConflict: async (local, remote, helpers) => {
			if (local.updatedAt > remote.updated_at) return [await helpers.push(local)];
			return [
				{
					id: remote.id,
					userId: remote.user_id,
					text: remote.text,
					createdAt: remote.created_at,
					updatedAt: remote.updated_at,
					deletedAt: remote.deleted_at,
					place: remote.place ?? null,
					placeId: remote.place_id ?? null,
					writtenAt: remote.written_at ?? null,
					timeSet: remote.time_set ?? false,
					lastSyncedAt:
						remote.deleted_at && remote.deleted_at > remote.updated_at
							? remote.deleted_at
							: remote.updated_at,
					lastRemoteChangeAt: remote.sync_updated_at
				}
			];
		}
	}).sync();
	return { ...result, items: await JourneyStorage.loadEntries(userId) };
}
