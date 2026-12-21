import { createPhotoLibrary, PHOTO_SCHEME, photoMarkdown, type PhotoTransport } from '@ez/media';

/**
 * Journey's photos, kept on this device first. Components read them from here; `api.ts`
 * plugs in the API transport, so this module needs no app environment (and Storybook can load it).
 */
let getTransport: () => PhotoTransport | null = () => null;

export function setPhotoTransport(next: () => PhotoTransport | null) {
	getTransport = next;
}

export const photoLibrary = createPhotoLibrary({
	dbName: 'ez-journey-photos',
	transport: () => getTransport()
});

/** Gives the editor a URL for `photo:<id>`; other image sources are not loaded. */
export function resolveJourneyImage(src: string) {
	return src.startsWith(PHOTO_SCHEME) ? photoLibrary.url(src.slice(PHOTO_SCHEME.length)) : null;
}

/** Stores picked photos and returns their Markdown lines, in order. */
export async function addJourneyPhotos(files: File[]) {
	const lines: string[] = [];
	for (const file of files) lines.push(photoMarkdown((await photoLibrary.add(file)).id));
	return lines;
}
