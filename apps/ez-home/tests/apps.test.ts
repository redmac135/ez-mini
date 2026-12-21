import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTACT_EMAIL, MINI_APPS, SOURCE_URL } from '../src/lib/apps.ts';

test('every live app links to its own https address on ethanzhao.ca', () => {
	const live = MINI_APPS.filter((app) => app.url);
	assert.ok(live.length >= 3);
	for (const app of live) {
		const url = new URL(app.url!);
		assert.equal(url.protocol, 'https:', app.name);
		assert.match(url.hostname, /^[a-z]+\.ethanzhao\.ca$/, app.name);
		assert.equal(url.pathname, '/', app.name);
	}
	const hosts = live.map((app) => new URL(app.url!).hostname);
	assert.equal(new Set(hosts).size, hosts.length);
});

test('the app list names Blank, Repeat and Journey once each', () => {
	const names = MINI_APPS.map((app) => app.name);
	assert.equal(new Set(names).size, names.length);
	for (const name of ['Blank', 'Repeat', 'Journey']) assert.ok(names.includes(name), name);
	for (const app of MINI_APPS) assert.ok(app.description.trim().length > 0, app.name);
});

test('the footer and privacy policy point to real contacts', () => {
	assert.equal(new URL(SOURCE_URL).hostname, 'github.com');
	assert.match(CONTACT_EMAIL, /^[^\s@]+@[^\s@]+\.[a-z]+$/);
});
