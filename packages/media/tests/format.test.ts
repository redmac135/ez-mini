import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createPhotoId,
	findPhotoRefs,
	isPhotoId,
	photoMarkdown,
	removedPhotoIds,
	splitPhotoText
} from '../src/format.ts';
import { readExifTakenAt } from '../src/exif.ts';

// Intent: a photo is one Markdown line, `![caption](photo:<id>)`, that journey and Blank both
// read; captions can't break the line, and a library photo keeps the day it was taken.

test('photo ids are 20 lowercase letters and digits', () => {
	const id = createPhotoId();
	assert.ok(isPhotoId(id), id);
	assert.notEqual(createPhotoId(), id);
});

test('ids skip biased bytes', () => {
	let calls = 0;
	const id = createPhotoId((bytes) => {
		calls += 1;
		return bytes.fill(calls === 1 ? 255 : 1);
	});
	assert.equal(id, 'b'.repeat(20));
});

test('a caption cannot end the Markdown early', () => {
	assert.equal(
		photoMarkdown('a'.repeat(20), 'Lake [dawn]\nstill'),
		`![Lake dawn still](photo:${'a'.repeat(20)})`
	);
});

test('photo lines are found only when they stand alone', () => {
	const id = 'k3j9x2m1q8w7e5r4t6y0';
	const text = `Walk\n![The lake](photo:${id})\nsee ![x](photo:${id}) inline`;
	assert.deepEqual(findPhotoRefs(text), [{ id, caption: 'The lake', line: 1 }]);
});

test('text splits around photos for read-only views', () => {
	const id = 'k3j9x2m1q8w7e5r4t6y0';
	assert.deepEqual(splitPhotoText(`Before\n\n![Cap](photo:${id})\nAfter`), [
		{ type: 'text', text: 'Before\n' },
		{ type: 'photo', id, caption: 'Cap' },
		{ type: 'text', text: 'After' }
	]);
	const photo = { type: 'photo', id, caption: '' };
	assert.deepEqual(splitPhotoText(`![](photo:${id})`), [photo]);
	assert.deepEqual(splitPhotoText(`![](photo:${id})\n\n![](photo:${id})\n`), [photo, photo]);
});

test('EXIF DateTimeOriginal is read from a JPEG', () => {
	assert.equal(readExifTakenAt(jpegWithDate('2026:12:19 14:05:09')), '2026-12-19T14:05:09');
	assert.equal(readExifTakenAt(new Uint8Array([0x89, 0x50])), null);
	assert.equal(readExifTakenAt(jpegWithDate('0000:00:00 00:00:00')), null);
});

/** A minimal big-endian JPEG: SOI, APP1 Exif with IFD0 -> ExifIFD -> DateTimeOriginal. */
function jpegWithDate(date: string) {
	const ascii = [...date].map((char) => char.charCodeAt(0)).concat(0);
	const tiff: number[] = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8];
	// IFD0 at 8: one entry, ExifIFD pointer -> 26
	tiff.push(0, 1, 0x87, 0x69, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0);
	// Exif IFD at 26: one entry, DateTimeOriginal ASCII count 20 at offset 44
	tiff.push(0, 1, 0x90, 0x03, 0, 2, 0, 0, 0, ascii.length, 0, 0, 0, 44, 0, 0, 0, 0);
	tiff.push(...ascii);
	const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
	const size = payload.length + 2;
	return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, size >> 8, size & 0xff, ...payload, 0xff, 0xd9]);
}

test('removedPhotoIds lists photos dropped from a text, once each', () => {
	const a = 'abcdefghij0123456789';
	const b = 'bbbbbbbbbbbbbbbbbbbb';
	const before = `Hi\n![](photo:${a})\n![x](photo:${b})\n![again](photo:${a})`;
	assert.deepEqual(removedPhotoIds(before, `Hi\n![x](photo:${b})`), [a]);
	assert.deepEqual(removedPhotoIds(before, before), []);
});
