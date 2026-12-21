import { ANONYMOUS_FRUITS } from '../../../../../packages/editor/src/basic/anonymous-author.ts';

const STORAGE_KEY = 'ez.blank.anonymous-fruit-name.v1';

export interface NameStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

/** Stable per-browser anonymous identity; it is a label, never an authentication credential. */
export function getAnonymousFruitName(storage: NameStorage, random = crypto): string {
	const existing = storage.getItem(STORAGE_KEY);
	if (existing && (ANONYMOUS_FRUITS as readonly string[]).includes(existing)) return existing;
	const value = new Uint32Array(1);
	random.getRandomValues(value);
	const name = ANONYMOUS_FRUITS[value[0]! % ANONYMOUS_FRUITS.length]!;
	storage.setItem(STORAGE_KEY, name);
	return name;
}
