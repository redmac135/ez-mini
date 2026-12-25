/** A photo's place in Markdown: `![caption](photo:<id>)`. The id is made on the device. */
export const PHOTO_SCHEME = 'photo:';
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const PHOTO_ID_LENGTH = 20;
const PHOTO_ID = /^[a-z0-9]{20}$/;
const PHOTO_LINE = /^!\[([^\]\n]*)\]\(photo:([a-z0-9]{20})\)[ \t]*$/;

export type PhotoRef = { id: string; caption: string; line: number };

export function createPhotoId(random: (bytes: Uint8Array) => Uint8Array = defaultRandom): string {
	// 36^20 ids: far past anything one account will hold. Bytes above 251 are redrawn so each
	// character is equally likely.
	let id = '';
	while (id.length < PHOTO_ID_LENGTH) {
		for (const byte of random(new Uint8Array(PHOTO_ID_LENGTH))) {
			if (byte < 252 && id.length < PHOTO_ID_LENGTH) id += ID_ALPHABET[byte % 36];
		}
	}
	return id;
}

export function isPhotoId(value: string) {
	return PHOTO_ID.test(value);
}

/** The Markdown line for a photo. Brackets and line breaks in the caption would end it early. */
export function photoMarkdown(id: string, caption = ''): string {
	const clean = caption
		.replace(/[\r\n]+/g, ' ')
		.replace(/[[\]]/g, '')
		.trim();
	return `![${clean}](${PHOTO_SCHEME}${id})`;
}

/** Every photo line in a text, in order. A photo only counts on a line of its own. */
export function findPhotoRefs(text: string): PhotoRef[] {
	const refs: PhotoRef[] = [];
	text.split('\n').forEach((line, index) => {
		const match = PHOTO_LINE.exec(line);
		if (match) refs.push({ caption: match[1], id: match[2], line: index });
	});
	return refs;
}

/**
 * Splits text into runs of plain text and photos, for read-only views such as a timeline card. Text
 * keeps its empty lines beside a photo; empty lines alone between two photos are left out.
 */
export function splitPhotoText(
	text: string
): Array<{ type: 'text'; text: string } | { type: 'photo'; id: string; caption: string }> {
	const parts: Array<
		{ type: 'text'; text: string } | { type: 'photo'; id: string; caption: string }
	> = [];
	let buffer: string[] = [];
	const flush = () => {
		const joined = buffer.join('\n');
		if (joined.trim()) parts.push({ type: 'text', text: joined });
		buffer = [];
	};
	for (const line of text.split('\n')) {
		const match = PHOTO_LINE.exec(line);
		if (match) {
			flush();
			parts.push({ type: 'photo', id: match[2], caption: match[1] });
		} else {
			buffer.push(line);
		}
	}
	flush();
	return parts;
}

function defaultRandom(bytes: Uint8Array) {
	return crypto.getRandomValues(bytes);
}

/** Photos that were in `before` and are not in `after`, for binning once `after` is saved. */
export function removedPhotoIds(before: string, after: string): string[] {
	const kept = new Set(findPhotoRefs(after).map((ref) => ref.id));
	return [...new Set(findPhotoRefs(before).map((ref) => ref.id))].filter((id) => !kept.has(id));
}
