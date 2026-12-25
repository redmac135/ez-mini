import test from 'node:test';
import assert from 'node:assert/strict';
import { cutHeight } from '../src/lib/journey/entry-cut.ts';

// Intent: a long entry's card stops after a while so the timeline stays short. A cut always hides
// a fair amount, and never goes through a photo.

test('short entries show whole, and so do ones barely over', () => {
	assert.equal(cutHeight(100), null);
	assert.equal(cutHeight(384), null);
	assert.equal(cutHeight(464), null);
	assert.equal(cutHeight(465), 384);
	assert.equal(cutHeight(4000), 384);
});

test('a photo well above the cut changes nothing', () => {
	assert.equal(cutHeight(1000, [{ top: 0, bottom: 280 }]), 384);
	assert.equal(cutHeight(1000, [{ top: 500, bottom: 900 }]), 384);
});

test('the cut moves below a photo it would touch, and below the next one if it touches that', () => {
	assert.equal(cutHeight(1000, [{ top: 100, bottom: 400 }]), 512);
	assert.equal(cutHeight(1000, [{ top: 0, bottom: 300 }]), 412);
	assert.equal(
		cutHeight(2000, [
			{ top: 100, bottom: 400 },
			{ top: 480, bottom: 900 }
		]),
		1012
	);
	// Only the photo is left to hide, so nothing is.
	assert.equal(cutHeight(540, [{ top: 100, bottom: 500 }]), null);
});
