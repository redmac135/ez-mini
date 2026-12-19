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

/** Long pages are not copied; they show once IndexedDB has answered, a moment later. */
const MAX_SNAPSHOT_LENGTH = 100_000;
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
		if (!snapshot || snapshot.content.length > MAX_SNAPSHOT_LENGTH)
			local?.removeItem(snapshotKey(scope));
		else local?.setItem(snapshotKey(scope), JSON.stringify(snapshot));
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

export function forgetScope(scope: string) {
	for (const kind of ['sessionStorage', 'localStorage'] as const) {
		try {
			storage(kind)?.removeItem(activeKey(scope));
			storage(kind)?.removeItem(snapshotKey(scope));
		} catch {
			// Nothing to forget.
		}
	}
}
