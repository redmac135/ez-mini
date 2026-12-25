import test from 'node:test';
import assert from 'node:assert/strict';
import { scrollNeeded } from '../src/basic/caret-view.ts';

const view = { top: 100, bottom: 500 };

test('a caret with room around it scrolls nothing', () => {
	assert.equal(scrollNeeded({ top: 200, bottom: 230 }, view), 0);
});

test('a caret past an edge scrolls by what brings it and a row beside it into view', () => {
	assert.equal(scrollNeeded({ top: 490, bottom: 520 }, view), 50);
	assert.equal(scrollNeeded({ top: 90, bottom: 120 }, view), -40);
});

test('a space too low for a spare row still gets the caret whole', () => {
	const low = { top: 0, bottom: 40 };
	const moved = scrollNeeded({ top: 60, bottom: 90 }, low);
	assert.ok(60 - moved >= 0 && 90 - moved <= 40);
});
