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

test('the app list names blank, repeat, journey, connect and distance once each, in lowercase', () => {
	const names = MINI_APPS.map((app) => app.name);
	assert.equal(new Set(names).size, names.length);
	const expected = ['blank', 'repeat', 'journey', 'connect', 'distance'];
	for (const name of expected) assert.ok(names.includes(name), name);
	for (const name of names) assert.equal(name, name.toLowerCase(), name);
	for (const app of MINI_APPS) assert.ok(app.description.trim().length > 0, app.name);
});

test('the footer and privacy policy point to real contacts', () => {
	assert.equal(new URL(SOURCE_URL).hostname, 'github.com');
	assert.match(CONTACT_EMAIL, /^[^\s@]+@[^\s@]+\.[a-z]+$/);
});

test('the privacy policy names the contact, Google scopes and Limited Use', async () => {
	const { PRIVACY_SECTIONS } = await import('../src/lib/privacy.ts');
	const text = PRIVACY_SECTIONS.flatMap((section) => [
		section.heading ?? '',
		...section.blocks.flatMap((block) =>
			('paragraph' in block ? [block.paragraph] : block.list).flat()
		)
	])
		.map((part) =>
			typeof part === 'string'
				? part
				: 'strong' in part
					? part.strong
					: 'code' in part
						? part.code
						: `${part.text} ${part.href}`
		)
		.join(' ');
	assert.ok(text.includes(`mailto:${CONTACT_EMAIL}`));
	for (const scope of ['openid', 'email', 'profile']) assert.ok(text.includes(scope), scope);
	assert.ok(text.includes('Limited Use requirements'));
	for (const service of ['Supabase', 'Cloudflare', 'Google Fonts']) {
		assert.ok(text.includes(service), service);
	}
});
