import assert from 'node:assert/strict';
import test from 'node:test';
import {
	coverBounds,
	easeEntry,
	mixBounds,
	photoPath,
	transformOnto
} from '../src/lib/journey/entry-motion.ts';

type Box = { top: number; left: number; width: number; height: number };

/** Applies a `translate() scale()` to a box laid out at `rest`, both from its top left corner. */
function shownAt(rest: Box, transform: string): Box {
	const [x, y, scaleX, scaleY] = transform.match(/-?[\d.]+/g)!.map(Number) as number[];
	return {
		left: rest.left + x!,
		top: rest.top + y!,
		width: rest.width * scaleX!,
		height: rest.height * scaleY!
	};
}

function assertClose(actual: Box, expected: Box, within = 0.05) {
	for (const side of ['top', 'left', 'width', 'height'] as const) {
		assert.ok(
			Math.abs(actual[side] - expected[side]) <= within,
			`${side}: ${actual[side]} is not ${expected[side]}`
		);
	}
}

test('the curve starts and ends exactly, and never goes back', () => {
	assert.equal(easeEntry(0), 0);
	assert.equal(easeEntry(1), 1);
	let last = 0;
	for (let time = 0; time <= 1; time += 0.02) {
		assert.ok(easeEntry(time) >= last);
		last = easeEntry(time);
	}
	// Most of the way there early on, then a long settle.
	assert.ok(easeEntry(0.3) > 0.6);
});

test('a transform shows a box in another place and size', () => {
	const rest = { top: 100, left: 20, width: 600, height: 400 };
	const target = { top: 340.5, left: 64, width: 200, height: 200 };
	assertClose(shownAt(rest, transformOnto(rest, target)), target);
});

test('a portrait photo cropped on its card opens without ever stretching', () => {
	const natural = { width: 1536, height: 2048 };
	const cardFrame = { top: 300, left: 340, width: 600, height: 448 };
	const openFrame = { top: 130, left: 324, width: 420, height: 560 };
	const rest = { frame: openFrame, picture: coverBounds(openFrame, natural) };
	const card = { frame: cardFrame, picture: coverBounds(cardFrame, natural) };
	const path = photoPath(rest, card, rest);

	for (const [step, transform] of path.frame.entries()) {
		const frame = shownAt(rest.frame, transform);
		assertClose(frame, mixBounds(cardFrame, openFrame, easeEntry(step / (path.frame.length - 1))));
		// The picture is laid out inside the frame and shrinks with it, then undoes that.
		const inner = shownAt({ ...rest.picture, top: 0, left: 0 }, path.picture[step]!);
		const scaleX = frame.width / openFrame.width;
		const scaleY = frame.height / openFrame.height;
		const picture = {
			left: frame.left + inner.left * scaleX,
			top: frame.top + inner.top * scaleY,
			width: inner.width * scaleX,
			height: inner.height * scaleY
		};
		assert.ok(
			Math.abs(picture.width / picture.height - natural.width / natural.height) < 0.002,
			`step ${step} stretches the picture`
		);
		// And it always fills its frame, so no edge shows.
		assert.ok(picture.left <= frame.left + 0.1 && picture.top <= frame.top + 0.1);
		assert.ok(picture.left + picture.width >= frame.left + frame.width - 0.1);
		assert.ok(picture.top + picture.height >= frame.top + frame.height - 0.1);
	}
	assertClose(shownAt(rest.frame, path.frame[0]!), cardFrame);
	assertClose(shownAt(rest.frame, path.frame.at(-1)!), openFrame);
});
