export const BLANK_DB_NAME = 'blank';
export const PAGES_STORE_NAME = 'pages';
export const SETTINGS_STORE_NAME = 'settings';
export const USER_ID_INDEX = 'userId';
export const UPDATED_AT_INDEX = 'updatedAt';

export const ANONYMOUS_USERID = 'anonymous';

/**
 * Stamped on every page record this version of the app writes. An older version rebuilds
 * records without it, so a tab that finds its own record without the stamp knows an older tab
 * wrote over it.
 */
export const LOCAL_RECORD_FORMAT = 2;

export type PageShareRole = 'view' | 'edit';

export interface PageLinkAccess {
	/** Public, non-secret vanity route for this intentionally shared page. */
	path: string;
	role: PageShareRole;
}

export type PageSyncStatus = 'synced' | 'dirty' | 'pending_push' | 'conflict';

export interface PageRecord {
	id: string;
	userId: string;
	/** Random per-tab id used only to distinguish a continuing draft from a sibling-tab edit. */
	writerId?: string;
	/** The record format of the version of the app that wrote this record; see LOCAL_RECORD_FORMAT. */
	format?: number;
	sharedRole?: PageShareRole;
	link?: PageLinkAccess;
	title: string;
	content: string;
	selectionStart: number;
	selectionEnd: number;
	createdAt: string;
	updatedAt: string;
	deletedAt: string | null;
	lastSyncedAt: string | null;
	serverRevision?: number | null;
	/** Present once the page's text is a server-seeded CRDT document. */
	crdt?: PageCrdtState;
	editGeneration?: number;
	lastKnownRemoteUpdatedAt: string | null;
	lastKnownRemoteDeletedAt: string | null;
	syncStatus: PageSyncStatus;
	isEphemeral: boolean;
}

/**
 * A page's Yjs document as of the last merge. `content` and `title` are this document
 * plus any local edits made since; the next sync records those edits as CRDT changes.
 */
export interface PageCrdtState {
	/** Yjs update encoding the whole local document. */
	state: Uint8Array;
	/** Yjs state vector of what the server is known to have. */
	serverVector: Uint8Array;
	/** Yjs snapshot holding only the delete set the server is known to have. Records saved
	 * before this field existed omit it, which treats every local delete as unsent. */
	serverDeletes?: Uint8Array;
	/** Server update log position already included in `state`. */
	serverSeq: string;
	/**
	 * Which base the document was built on. Absent for the empty base and for the server's
	 * seed, which every tab can merge. A `base:` token names a document a tab built from the
	 * text of a page that had none; tabs that built it from the same text agree on it, so
	 * their edits merge. Documents on different bases never merge: the later one becomes a
	 * conflict copy instead.
	 */
	lineage?: string;
}

export function isPageCrdtState(value: unknown): value is PageCrdtState {
	return (
		!!value &&
		typeof value === 'object' &&
		(value as PageCrdtState).state instanceof Uint8Array &&
		(value as PageCrdtState).serverVector instanceof Uint8Array &&
		((value as PageCrdtState).serverDeletes === undefined ||
			(value as PageCrdtState).serverDeletes instanceof Uint8Array) &&
		typeof (value as PageCrdtState).serverSeq === 'string' &&
		/^(0|[1-9]\d*)$/.test((value as PageCrdtState).serverSeq) &&
		((value as PageCrdtState).lineage === undefined ||
			typeof (value as PageCrdtState).lineage === 'string')
	);
}

export interface SettingRecord {
	key: string;
	userId: string | null;
	value: unknown;
	updatedAt: string;
}

export const SETTING_ACTIVE_PAGE_ID = 'activePageId';
export const SETTING_THEME = 'theme';
export const SETTING_WORD_COUNT_VISIBILITY = 'wordCountVisibility';
export const SETTING_SPELLCHECK_ENABLED = 'spellcheckEnabled';
export const SETTING_HAS_PROMPTED_FOR_ANONYMOUS_IMPORT = 'hasPromptedForAnonymousImport';
