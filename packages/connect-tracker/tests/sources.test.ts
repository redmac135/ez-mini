import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readDiscordPackage } from '../src/sources/discord.ts';
import { decodeHeader, parseAddresses, readEmail } from '../src/sources/email.ts';
import { appleDateToMs, readIMessageDatabase } from '../src/sources/imessage.ts';
import {
	classifyInstagramMessage,
	fixMetaText,
	readInstagramExport
} from '../src/sources/instagram.ts';
import {
	chatNameFromFile,
	parseWhatsAppExport,
	readWhatsAppExports
} from '../src/sources/whatsapp.ts';
import { fixtures, TZ } from './helpers.ts';

test('WhatsApp: Android export, day-first dates, system lines and continuation lines', async () => {
	const threads = await readWhatsAppExports(fixtures('whatsapp'), { timeZone: TZ });
	const maya = threads.find((thread) => thread.key.includes('Maya'))!;
	assert.equal(maya.isGroup, false);
	assert.deepEqual(maya.counterpart, { name: 'Maya Okafor' });
	assert.equal(maya.messages.length, 7);
	const first = maya.messages[0]!;
	assert.equal(new Date(first.at).toISOString(), '2026-12-14T23:02:00.000Z');
	assert.equal(first.fromMe, false);
	assert.equal(maya.messages[1]!.fromMe, true, 'the sender who is not the chat is you');
	assert.deepEqual(
		maya.messages.map((message) => message.kind),
		['message', 'message', 'message', 'system', 'message', 'system', 'system']
	);
	assert.ok(
		maya.messages.every((message) => !('text' in message)),
		'no message text is kept'
	);
});

test('WhatsApp: iPhone export, month-first 12-hour times, unsaved number', async () => {
	const threads = await readWhatsAppExports(fixtures('whatsapp'), { timeZone: TZ });
	const sam = threads.find((thread) => thread.key.includes('555-0199'))!;
	assert.deepEqual(sam.counterpart, { phone: '14165550199' });
	assert.equal(sam.messages[0]!.kind, 'system');
	assert.equal(new Date(sam.messages[1]!.at).toISOString(), '2026-12-04T00:58:01.000Z');
	assert.deepEqual(
		sam.messages.map((message) => message.fromMe),
		[false, false, true, false, true, false]
	);
});

test('WhatsApp: group chats and other date styles', async () => {
	const threads = await readWhatsAppExports(fixtures('whatsapp'), { timeZone: TZ });
	assert.equal(threads.find((thread) => thread.key.includes('Lisbon'))!.isGroup, true);
	assert.equal(chatNameFromFile('WhatsApp Chat - Maya Okafor.zip'), 'Maya Okafor');
	const iso = parseWhatsAppExport(
		'2026-12-01, 9:05 p.m. - Maya: hi\n2026-12-01, 9:06 p.m. - Me: hey',
		{ key: 'x', chatName: 'Maya', timeZone: TZ, selfNames: ['Me'] }
	);
	assert.equal(new Date(iso.messages[0]!.at).toISOString(), '2026-12-02T02:05:00.000Z');
	assert.deepEqual(
		iso.messages.map((message) => message.fromMe),
		[false, true]
	);
});

test('Instagram: repairs Meta text, finds your name, tells story replies and reactions apart', async () => {
	assert.equal(fixMetaText('Caf\u00c3\u00a9'), 'Café');
	assert.equal(fixMetaText('Café'), 'Café');
	const threads = await readInstagramExport(fixtures('instagram'));
	assert.equal(threads.length, 3);
	const maya = threads.find((thread) => thread.key.startsWith('mayaokafor'))!;
	assert.deepEqual(maya.counterpart, { name: 'Maya Okafor', instagram: 'mayaokafor' });
	const kinds = [...maya.messages].sort((a, b) => a.at - b.at).map((message) => message.kind);
	assert.deepEqual(kinds, ['story-reply', 'reaction', 'story-reply', 'message', 'message']);
	const priya = threads.find((thread) => thread.key.startsWith('priyar'))!;
	assert.equal(priya.counterpart.name, 'Priya Ramán');
	assert.ok(priya.messages.some((message) => message.fromMe));
	assert.equal(threads.find((thread) => thread.key.startsWith('lisbon'))!.isGroup, true);
	assert.equal(classifyInstagramMessage({ content: 'You replied to their story' }), 'story-reply');
	assert.equal(
		classifyInstagramMessage({ content: 'Maya reacted 😂 to your message' }),
		'reaction'
	);
	assert.equal(classifyInstagramMessage({ content: 'Maya started a video chat' }), 'system');
	assert.equal(classifyInstagramMessage({ content: 'see you there' }), 'message');
});

test('Discord: data package DMs only, your side only, JSON and old CSV files', async () => {
	const threads = await readDiscordPackage(fixtures('discord'));
	assert.equal(threads.length, 2, 'the server channel is skipped');
	const theo = threads.find((thread) => thread.key === '200000000000000001')!;
	assert.equal(theo.oneSided, true);
	assert.deepEqual(theo.counterpart, {
		discordId: '400000000000000042',
		discordUsername: 'theo_l'
	});
	assert.equal(theo.messages.length, 4);
	assert.equal(new Date(theo.messages[0]!.at).toISOString(), '2026-12-11T19:00:00.000Z');
	const other = threads.find((thread) => thread.key === '200000000000000002')!;
	assert.equal(other.messages.length, 3, 'CSV with quotes and line breaks');
	assert.deepEqual(other.counterpart, {
		discordId: '400000000000000099',
		discordUsername: 'unknownperson'
	});
});

test('Email: headers only, newsletters, no-reply and group mail skipped', async () => {
	assert.equal(decodeHeader('=?UTF-8?Q?Caf=C3=A9_on_Friday=3F?='), 'Café on Friday?');
	assert.equal(decodeHeader('=?utf-8?B?Q2Fmw6k=?='), 'Café');
	assert.deepEqual(parseAddresses('"Raman, Priya" <P@Example.org>, sam@example.com'), [
		{ email: 'p@example.org', name: 'Raman, Priya' },
		{ email: 'sam@example.com' }
	]);
	const threads = await readEmail(fixtures('email/takeout.mbox'), {
		selfAddresses: ['alex.rivera@example.com'],
		subjects: true
	});
	assert.equal(threads.length, 1);
	const priya = threads[0]!;
	assert.deepEqual(priya.counterpart, { email: 'priya.raman@example.org', name: 'Priya Raman' });
	assert.deepEqual(
		priya.messages.map((message) => [message.fromMe, message.subject]),
		[
			[true, 'Café on Friday?'],
			[false, 'Café on Friday?']
		]
	);
	const noSubjects = await readEmail(fixtures('email'), {
		selfAddresses: ['alex.rivera@example.com']
	});
	assert.equal(noSubjects[0]!.messages[0]!.subject, undefined);
});

function appleNs(iso: string) {
	return BigInt(Math.round((Date.parse(iso) / 1000 - 978_307_200) * 1000)) * 1_000_000n;
}

test('iMessage: reads chat.db counts without touching text', () => {
	const dir = mkdtempSync(join(tmpdir(), 'connect-tracker-'));
	try {
		const path = join(dir, 'chat.db');
		const db = new DatabaseSync(path);
		db.exec(`
			CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
			CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, style INTEGER);
			CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
			CREATE TABLE message (ROWID INTEGER PRIMARY KEY, text TEXT, date INTEGER, is_from_me INTEGER,
				handle_id INTEGER, associated_message_type INTEGER DEFAULT 0, item_type INTEGER DEFAULT 0);
			CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
			INSERT INTO handle VALUES (1, '+14165550142'), (2, 'maya@example.com'), (3, '+15550000000');
			INSERT INTO chat VALUES (1, '+14165550142', 45), (2, 'chat123456', 43);
			INSERT INTO chat_handle_join VALUES (1, 1), (2, 2), (2, 3);
		`);
		const insert = db.prepare(
			'INSERT INTO message (ROWID, text, date, is_from_me, handle_id, associated_message_type, item_type) VALUES (?, ?, ?, ?, ?, ?, ?)'
		);
		const join_ = db.prepare('INSERT INTO chat_message_join VALUES (?, ?)');
		const rows: Array<[number, number, string, number, number, number]> = [
			[1, 1, '2026-12-12T22:00:00Z', 0, 0, 0],
			[2, 1, '2026-12-12T22:03:00Z', 1, 0, 0],
			[3, 1, '2026-12-12T22:04:00Z', 0, 2000, 0],
			[4, 2, '2026-12-13T10:00:00Z', 0, 0, 0],
			[5, 2, '2026-12-13T10:01:00Z', 0, 0, 1]
		];
		for (const [id, chat, at, fromMe, associated, itemType] of rows) {
			insert.run(id, 'private words', appleNs(at), fromMe, 1, associated, itemType);
			join_.run(chat, id);
		}
		db.close();

		const threads = readIMessageDatabase(path);
		const theo = threads.find((thread) => thread.key === '+14165550142')!;
		assert.equal(theo.isGroup, false);
		assert.deepEqual(theo.counterpart, { phone: '14165550142' });
		assert.deepEqual(
			theo.messages.map((message) => [
				new Date(message.at).toISOString(),
				message.fromMe,
				message.kind
			]),
			[
				['2026-12-12T22:00:00.000Z', false, 'message'],
				['2026-12-12T22:03:00.000Z', true, 'message'],
				['2026-12-12T22:04:00.000Z', false, 'reaction']
			]
		);
		const group = threads.find((thread) => thread.key === 'chat123456')!;
		assert.equal(group.isGroup, true);
		assert.equal(group.messages[1]!.kind, 'system');
		assert.equal(
			readIMessageDatabase(path, { sinceMs: Date.parse('2026-12-13T00:00:00Z') }).length,
			1
		);
		assert.equal(appleDateToMs(0), Date.parse('2001-01-01T00:00:00Z'));
		assert.equal(appleDateToMs(100), Date.parse('2001-01-01T00:01:40Z'), 'old seconds-based dates');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
