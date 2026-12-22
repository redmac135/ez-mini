/** 1 know, 2 friends, 3 close, 4 best friends, -1 tension. */
export type Closeness = -1 | 1 | 2 | 3 | 4;

export const CLOSENESS_LEVELS: readonly Exclude<Closeness, -1>[] = [1, 2, 3, 4];

export const CLOSENESS_LABEL: Record<Closeness, string> = {
	[-1]: 'tension',
	1: 'know',
	2: 'friends',
	3: 'close',
	4: 'best friends'
};

/** How a tie is written in the text: dashes for closeness, x for tension. */
export const CLOSENESS_MARK: Record<Closeness, string> = {
	[-1]: 'x',
	1: '-',
	2: '--',
	3: '---',
	4: '----'
};

export interface Person {
	id: string;
	name: string;
}

/** One per pair; a and b are person ids. */
export interface Tie {
	a: string;
	b: string;
	k: Closeness;
}

export interface Group {
	id: string;
	name: string;
	members: string[];
	leaders: string[];
}

export interface Network {
	people: Person[];
	ties: Tie[];
	groups: Group[];
}

export interface Point {
	x: number;
	y: number;
}

export type Positions = Record<string, Point>;

export type GroupStyle = 'outline' | 'bubble' | 'off';

export const ANONYMOUS_USER_ID = 'anonymous';

/** What syncs for a page: its name, its text and where everyone was last drawn. */
export type PageData = {
	name: string;
	text: string;
	/** Person id -> spot in px, rounded. Keeps the picture the same on every device. */
	positions: Positions;
};

/** A page as this device keeps it, per account (`anonymous` when signed out). */
export type StoredPage = {
	id: string;
	userId: string;
	kind: 'page';
	data: PageData;
	createdAt: string;
	updatedAt: string;
	deletedAt: string | null;
	lastSyncedAt: string | null;
	/** The server's `sync_updated_at` when this was last pulled or pushed. */
	lastRemoteChangeAt: string | null;
};
