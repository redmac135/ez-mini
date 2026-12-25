/**
 * What the first render shows before IndexedDB answers: the last page this browser showed for
 * an account, kept in localStorage, which can be read synchronously. It is only a picture;
 * the page itself always comes from IndexedDB, and typing before it arrives is applied on top.
 */

export interface PageSnapshot {
	pageId: string;
	title: string;
	content: string;
	readOnly: boolean;
}

/** Longer pages would not fit in localStorage; they show once IndexedDB has answered. */
const MAX_SNAPSHOT_LENGTH = 1_000_000;
const snapshotKey = (scope: string) => `blank:last-page:${scope}`;
const activeKey = (scope: string) => `blank:active-page:${scope}`;

function storage(kind: 'localStorage' | 'sessionStorage'): Storage | null {
	try {
		return globalThis[kind] ?? null;
	} catch {
		return null;
	}
}

export function readSnapshot(scope: string): PageSnapshot | null {
	try {
		const value = JSON.parse(
			storage('localStorage')?.getItem(snapshotKey(scope)) ?? 'null'
		) as Partial<PageSnapshot> | null;
		if (
			value &&
			typeof value.pageId === 'string' &&
			typeof value.title === 'string' &&
			typeof value.content === 'string'
		) {
			return {
				pageId: value.pageId,
				title: value.title,
				content: value.content,
				readOnly: value.readOnly === true
			};
		}
	} catch {
		// No picture; the page shows once IndexedDB answers.
	}
	return null;
}

export function writeSnapshot(scope: string, snapshot: PageSnapshot | null) {
	try {
		const local = storage('localStorage');
		// Removed first, so a page that does not fit leaves no picture instead of an old one.
		local?.removeItem(snapshotKey(scope));
		if (snapshot && snapshot.content.length <= MAX_SNAPSHOT_LENGTH)
			local?.setItem(snapshotKey(scope), JSON.stringify(snapshot));
	} catch {
		// Full or unavailable storage only costs the picture.
	}
}

/** The page this tab shows, else the one this browser showed last, for an account. */
export function readActivePage(scope: string): string | null {
	try {
		return (
			storage('sessionStorage')?.getItem(activeKey(scope)) ??
			storage('localStorage')?.getItem(activeKey(scope)) ??
			null
		);
	} catch {
		return null;
	}
}

export function writeActivePage(scope: string, pageId: string) {
	for (const kind of ['sessionStorage', 'localStorage'] as const) {
		try {
			storage(kind)?.setItem(activeKey(scope), pageId);
		} catch {
			// The page is still shown; only the memory of it is lost.
		}
	}
}

/**
 * The addresses of an account's own public pages that this browser has shown, so a reload at
 * one opens the page straight from the device, also offline, as any other page of the account.
 */
const MAX_PAGE_ADDRESSES = 50;
const addressesKey = (scope: string) => `blank:page-addresses:${scope}`;

function readPageAddresses(scope: string): Array<[path: string, pageId: string]> {
	try {
		const value: unknown = JSON.parse(
			storage('localStorage')?.getItem(addressesKey(scope)) ?? 'null'
		);
		if (!Array.isArray(value)) return [];
		return value.filter(
			(entry): entry is [string, string] =>
				Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string'
		);
	} catch {
		return [];
	}
}

function writePageAddresses(scope: string, addresses: Array<[path: string, pageId: string]>) {
	try {
		storage('localStorage')?.setItem(
			addressesKey(scope),
			JSON.stringify(addresses.slice(0, MAX_PAGE_ADDRESSES))
		);
	} catch {
		// Without the memory the address is looked up on the server, as any public address is.
	}
}

/** The account's own page last known at a public address, or null. */
export function readPageAddress(scope: string, path: string): string | null {
	return readPageAddresses(scope).find(([known]) => known === path)?.[1] ?? null;
}

/** Notes the one address of a page, or with null that it has none. */
export function writePageAddress(scope: string, pageId: string, path: string | null) {
	const others = readPageAddresses(scope).filter(([known, id]) => known !== path && id !== pageId);
	writePageAddresses(scope, path ? [[path, pageId], ...others] : others);
}

export function forgetScope(scope: string) {
	for (const kind of ['sessionStorage', 'localStorage'] as const) {
		try {
			storage(kind)?.removeItem(activeKey(scope));
			storage(kind)?.removeItem(snapshotKey(scope));
			storage(kind)?.removeItem(addressesKey(scope));
		} catch {
			// Nothing to forget.
		}
	}
}
