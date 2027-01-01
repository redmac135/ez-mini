import test from 'node:test';
import assert from 'node:assert/strict';
import { staysOpen, swipeIntent, swipeOffset, SWIPE_WIDTH } from '../src/lib/journey/swipe';

test('a finger taps, swipes or scrolls by how far and which way it moves most', () => {
	assert.equal(swipeIntent(4, -5), 'tap');
	assert.equal(swipeIntent(14, 6), 'swipe');
	assert.equal(swipeIntent(-14, 6), 'swipe');
	assert.equal(swipeIntent(9, -12), 'scroll');
});

test('an entry slides right as far as its trash icon, and never left', () => {
	assert.equal(swipeOffset(30, false), 30);
	assert.equal(swipeOffset(-30, false), 0);
	assert.equal(swipeOffset(400, false), SWIPE_WIDTH);
	assert.equal(swipeOffset(-30, true), SWIPE_WIDTH - 30);
	assert.equal(swipeOffset(-400, true), 0);
});

test('a third of the way opens it, and a third of the way back closes it', () => {
	assert.equal(staysOpen(SWIPE_WIDTH / 4, false), false);
	assert.equal(staysOpen(SWIPE_WIDTH / 2, false), true);
	assert.equal(staysOpen(SWIPE_WIDTH * 0.8, true), true);
	assert.equal(staysOpen(SWIPE_WIDTH / 2, true), false);
});
