/**
 * When a JPEG says it was taken, from its EXIF DateTimeOriginal (or DateTime), as a local
 * date-time `YYYY-MM-DDTHH:MM:SS` with no zone: cameras store wall-clock time. Null when the
 * file is not a JPEG or carries no date.
 */
export function readExifTakenAt(bytes: Uint8Array): string | null {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 2;
	while (offset + 4 <= bytes.length) {
		if (bytes[offset] !== 0xff) return null;
		const marker = bytes[offset + 1];
		const size = view.getUint16(offset + 2);
		if (marker === 0xe1 && isExifHeader(bytes, offset + 4)) {
			return readTiffDate(view, offset + 10, Math.min(bytes.length, offset + 2 + size));
		}
		if (marker === 0xda || marker === 0xd9) return null;
		offset += 2 + size;
	}
	return null;
}

function isExifHeader(bytes: Uint8Array, at: number) {
	return (
		String.fromCharCode(...bytes.slice(at, at + 4)) === 'Exif' &&
		bytes[at + 4] === 0 &&
		bytes[at + 5] === 0
	);
}

function readTiffDate(view: DataView, tiff: number, end: number): string | null {
	if (tiff + 8 > end) return null;
	const little = view.getUint16(tiff) === 0x4949;
	const u16 = (at: number) => view.getUint16(at, little);
	const u32 = (at: number) => view.getUint32(at, little);
	const readIfd = (ifd: number) => {
		const tags = new Map<number, number>();
		if (ifd + 2 > end) return tags;
		const count = u16(ifd);
		for (let index = 0; index < count; index++) {
			const entry = ifd + 2 + index * 12;
			if (entry + 12 > end) break;
			tags.set(u16(entry), entry);
		}
		return tags;
	};
	const readAscii = (entry: number) => {
		const length = u32(entry + 4);
		const at = length > 4 ? tiff + u32(entry + 8) : entry + 8;
		if (at + length > end) return null;
		let text = '';
		for (let index = 0; index < length; index++) {
			const code = view.getUint8(at + index);
			if (code === 0) break;
			text += String.fromCharCode(code);
		}
		return text;
	};
	const ifd0 = readIfd(tiff + u32(tiff + 4));
	let found: string | null = null;
	const exifPointer = ifd0.get(0x8769);
	if (exifPointer !== undefined) {
		const exif = readIfd(tiff + u32(exifPointer + 8));
		const original = exif.get(0x9003);
		if (original !== undefined) found = readAscii(original);
	}
	if (!found) {
		const plain = ifd0.get(0x0132);
		if (plain !== undefined) found = readAscii(plain);
	}
	const match = found && /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(found);
	if (!match || match[1] === '0000') return null;
	return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`;
}
