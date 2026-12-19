import assert from 'node:assert/strict';
import test from 'node:test';
import { getAnonymousFruitName } from '../src/lib/editor/anonymous-name';

class MemoryStorage {
	private values = new Map<string, string>();
	getItem(key: string) {
		return this.values.get(key) ?? null;
	}
	setItem(key: string, value: string) {
		this.values.set(key, value);
	}
}

function randomValue(value: number) {
	return {
		getRandomValues(array: Uint32Array) {
			array[0] = value;
			return array;
		}
	} as Crypto;
}

test('anonymous fruit identity is random on first use and stable for the same browser', () => {
	const storage = new MemoryStorage();
	const mango = getAnonymousFruitName(storage, randomValue(14));
	assert.equal(mango, 'Mango');
	assert.equal(getAnonymousFruitName(storage, randomValue(0)), mango);
	const anotherBrowser = getAnonymousFruitName(new MemoryStorage(), randomValue(0));
	assert.equal(anotherBrowser, 'Apple');
	assert.notEqual(anotherBrowser, mango);
});

test('invalid cached labels are replaced with a fruit identity', () => {
	const storage = new MemoryStorage();
	storage.setItem('ez.blank.anonymous-fruit-name.v1', 'not-a-fruit');
	assert.equal(getAnonymousFruitName(storage, randomValue(14)), 'Mango');
});
