import assert from 'node:assert/strict';
import test from 'node:test';
import {
	channelActionLabel,
	channelHref,
	channelLabel,
	pinnedChannel
} from '../src/lib/connect/channels.ts';
import { describeOffset, guessTimeZone, zoneOffsetMinutes } from '../src/lib/connect/timezones.ts';

test('each channel opens the app it belongs to', () => {
	assert.equal(
		channelHref({ type: 'whatsapp', value: '+351 912 000 000' }),
		'https://wa.me/351912000000'
	);
	assert.equal(
		channelHref({ type: 'instagram', value: '@maya.okafor' }),
		'https://instagram.com/maya.okafor'
	);
	assert.equal(
		channelHref({ type: 'instagram', value: 'https://instagram.com/maya.okafor/' }),
		'https://instagram.com/maya.okafor'
	);
	assert.equal(channelHref({ type: 'telegram', value: '@maya_ok' }), 'https://t.me/maya_ok');
	assert.equal(channelHref({ type: 'phone', value: '+1 (416) 555-0100' }), 'tel:+14165550100');
	assert.equal(
		channelHref({ type: 'email', value: 'maya@example.com' }),
		'mailto:maya@example.com'
	);
	assert.equal(channelHref({ type: 'imessage', value: '+1 416 555 0100' }), 'sms:+14165550100');
	assert.equal(
		channelHref({ type: 'imessage', value: 'maya@example.com' }),
		'sms:maya@example.com'
	);
	assert.equal(
		channelHref({ type: 'discord', value: '123456789012345678' }),
		'https://discord.com/users/123456789012345678'
	);
});

test('channels without a reliable link are copied instead', () => {
	assert.equal(channelHref({ type: 'discord', value: 'mayaok' }), null);
	assert.equal(channelHref({ type: 'email', value: 'not an address' }), null);
	assert.equal(channelHref({ type: 'other', value: 'javascript:alert(1)' }), null);
	assert.equal(
		channelHref({ type: 'other', value: 'https://linkedin.com/in/maya' }),
		'https://linkedin.com/in/maya'
	);
	assert.equal(channelHref({ type: 'whatsapp', value: '' }), null);
});

test('labels name the channel and the action', () => {
	assert.equal(channelLabel({ type: 'other', label: 'LinkedIn' }), 'LinkedIn');
	assert.equal(channelLabel({ type: 'whatsapp' }), 'WhatsApp');
	assert.equal(channelActionLabel({ type: 'whatsapp' }), 'Message on WhatsApp');
	assert.equal(channelActionLabel({ type: 'phone' }), 'Call');
});

test('the pinned channel is the usual one, or the first with a value', () => {
	const channels = [
		{ id: 'a', type: 'instagram' as const, value: '@maya' },
		{ id: 'b', type: 'whatsapp' as const, value: '+351' }
	];
	assert.equal(pinnedChannel({ channels, pinnedChannelId: 'b' })?.id, 'b');
	assert.equal(pinnedChannel({ channels, pinnedChannelId: 'gone' })?.id, 'a');
	assert.equal(pinnedChannel({ channels: [], pinnedChannelId: null }), null);
});

test('the time zone comes from the city name', () => {
	const zones = [
		'Europe/Lisbon',
		'America/New_York',
		'Asia/Tokyo',
		'America/Sao_Paulo',
		'America/Toronto'
	];
	assert.equal(guessTimeZone('Lisbon, Portugal', zones), 'Europe/Lisbon');
	assert.equal(guessTimeZone('new york', zones), 'America/New_York');
	assert.equal(guessTimeZone('Tokyo', zones), 'Asia/Tokyo');
	assert.equal(guessTimeZone('São Paulo', zones), 'America/Sao_Paulo');
	assert.equal(guessTimeZone('Waterloo, ON', zones), 'America/Toronto');
	assert.equal(guessTimeZone('San Francisco', zones), 'America/Los_Angeles');
	assert.equal(guessTimeZone('Atlantis', zones), null);
	assert.equal(guessTimeZone('', zones), null);
});

test('offsets compare the contact’s zone with yours', () => {
	const winter = new Date('2026-12-21T12:00:00Z');
	assert.equal(zoneOffsetMinutes('Asia/Tokyo', winter), 540);
	assert.equal(zoneOffsetMinutes('America/Toronto', winter), -300);
	assert.equal(describeOffset('Europe/Lisbon', winter, -300), '5 h ahead of you');
	assert.equal(describeOffset('America/Los_Angeles', winter, -300), '3 h behind you');
	assert.equal(describeOffset('Asia/Kolkata', winter, -300), '10.5 h ahead of you');
	assert.equal(describeOffset('America/Toronto', winter, -300), 'same time as you');
});
