const STORAGE_KEY = 'ez.blank.anonymous-fruit-name.v1';
const FRUITS = [
	'Apple',
	'Apricot',
	'Banana',
	'Blueberry',
	'Cherry',
	'Clementine',
	'Coconut',
	'Date',
	'Fig',
	'Grape',
	'Guava',
	'Kiwi',
	'Lemon',
	'Lime',
	'Mango',
	'Melon',
	'Olive',
	'Orange',
	'Papaya',
	'Peach',
	'Pear',
	'Pineapple',
	'Plum',
	'Pomegranate',
	'Raspberry',
	'Strawberry',
	'Tangerine',
	'Watermelon'
] as const;

export interface NameStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

/** Stable per-browser anonymous identity; it is a label, never an authentication credential. */
export function getAnonymousFruitName(storage: NameStorage, random = crypto): string {
	const existing = storage.getItem(STORAGE_KEY);
	if (existing && (FRUITS as readonly string[]).includes(existing)) return existing;
	const value = new Uint32Array(1);
	random.getRandomValues(value);
	const name = FRUITS[value[0]! % FRUITS.length]!;
	storage.setItem(STORAGE_KEY, name);
	return name;
}
