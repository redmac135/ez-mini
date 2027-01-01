/** What a stored record needs for `keepBoth`. */
interface ConflictRecord {
	id: string;
	updatedAt: string;
	deletedAt: string | null;
	lastSyncedAt?: string | null;
	lastRemoteChangeAt?: string | null;
}

const MAX_PUSHES = 200;

/**
 * Remembers the last versions this device sent, in localStorage under `key`. When a reply is lost,
 * or someone types on while a sync runs, the server holds a version that the device doesn't know it
 * sent. Without this, that looks like an edit from another device.
 */
export function createPushLog(
	key: string,
	storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage
) {
	const name = (id: string, updatedAt: string) => `${id}@${Date.parse(updatedAt)}`;
	function read(): string[] {
		try {
			const value: unknown = JSON.parse(storage?.getItem(key) ?? '[]');
			return Array.isArray(value) ? value : [];
		} catch {
			return [];
		}
	}
	return {
		add(id: string, updatedAt: string) {
			const pushes = [
				...read().filter((item) => item !== name(id, updatedAt)),
				name(id, updatedAt)
			];
			try {
				storage?.setItem(key, JSON.stringify(pushes.slice(-MAX_PUSHES)));
			} catch {
				// A full or blocked store only costs an unneeded copy, later.
			}
		},
		has: (id: string, updatedAt: string) => read().includes(name(id, updatedAt))
	};
}

/** The same version always gets the same copy, so two devices, or a retry, never make two. */
async function copyId(id: string, updatedAt: string) {
	const input = new TextEncoder().encode(`${id}@${Date.parse(updatedAt)}`);
	const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', input)).slice(0, 16);
	bytes[6] = (bytes[6] & 0x0f) | 0x80;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
	return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/**
 * Settles two edits of one record made on two devices: the newer one keeps the record, and the older
 * one becomes a record of its own, marked by `markCopy`, so nothing written is lost. Nothing is
 * copied when either side deleted the record, when `sameContent` finds nothing to keep, or when the
 * server's version is one that this device sent itself.
 */
export async function keepBoth<Local extends ConflictRecord>(
	local: Local,
	remote: Local,
	options: {
		push(record: Local): Promise<Local>;
		pushes: ReturnType<typeof createPushLog>;
		sameContent(a: Local, b: Local): boolean;
		markCopy(record: Local): Local;
	}
): Promise<Local[]> {
	const localWins = local.updatedAt > remote.updatedAt;
	const older = localWins ? remote : local;
	const copies: Local[] = [];
	if (
		!local.deletedAt &&
		!remote.deletedAt &&
		!options.pushes.has(remote.id, remote.updatedAt) &&
		!options.sameContent(local, remote)
	) {
		// The copy goes first: if the sync stops halfway, the next one meets the same conflict again.
		const id = await copyId(older.id, older.updatedAt);
		const copy = { ...options.markCopy(older), id, lastSyncedAt: null, lastRemoteChangeAt: null };
		copies.push(await options.push(copy));
	}
	return [localWins ? await options.push(local) : remote, ...copies];
}
