import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConnectApi, pushPending } from '../src/api.ts';
import { DEFAULT_DETECT_OPTIONS, detectConversations } from '../src/detect.ts';
import { normalizePhone, samePhone } from '../src/identity.ts';
import { buildContactIndex, contactsFromRecords, matchIdentity } from '../src/match.ts';
import { readBeeper } from '../src/sources/beeper.ts';
import { readDiscordPackage } from '../src/sources/discord.ts';
import { readInstagramExport } from '../src/sources/instagram.ts';
import { readWhatsAppExports } from '../src/sources/whatsapp.ts';
import { pendingCheckInId, track } from '../src/track.ts';
import type { RemoteRecord, Thread, TrackedMessage } from '../src/types.ts';
import { uuidV5 } from '../src/uuid.ts';
import { contactRecords, contacts, fakeBeeper, fixtures, ids, NOW, TZ } from './helpers.ts';

const at = (iso: string) => Date.parse(iso);
const msg = (iso: string, fromMe: boolean, kind: TrackedMessage['kind'] = 'message') => ({
	at: at(iso),
	fromMe,
	kind
});
const chat = (messages: TrackedMessage[], extra: Partial<Thread> = {}): Thread => ({
	source: 'whatsapp',
	key: 'k',
	isGroup: false,
	counterpart: { name: 'Maya Okafor' },
	messages,
	...extra
});
const options = { timeZone: TZ, now: NOW };

async function allFixtureThreads() {
	return [
		...(await readWhatsAppExports(fixtures('whatsapp'), { timeZone: TZ })),
		...(await readInstagramExport(fixtures('instagram'))),
		...(await readDiscordPackage(fixtures('discord')))
	];
}

test('phones, emails and handles match saved channels', () => {
	assert.equal(normalizePhone('(416) 555-0199'), '14165550199');
	assert.equal(normalizePhone('+351 912 345 678'), '351912345678');
	assert.equal(normalizePhone('00351912345678'), '351912345678');
	assert.ok(samePhone('351912345678', '912345678'));
	assert.ok(!samePhone('14165550199', '14165550198'));
	const index = buildContactIndex(contacts());
	assert.deepEqual(matchIdentity(index, { phone: '+351912345678' }), {
		contactId: ids.maya,
		by: 'phone'
	});
	assert.deepEqual(matchIdentity(index, { email: 'PRIYA.raman@example.org' }), {
		contactId: ids.priya,
		by: 'email'
	});
	assert.deepEqual(matchIdentity(index, { instagram: 'instagram.com/MayaOkafor/' }), {
		contactId: ids.maya,
		by: 'instagram'
	});
	assert.deepEqual(matchIdentity(index, { discordUsername: 'Theo_L' }), {
		contactId: ids.theo,
		by: 'discord'
	});
	assert.deepEqual(matchIdentity(index, { name: 'Priya Ramán' }), {
		contactId: ids.priya,
		by: 'name'
	});
	assert.deepEqual(matchIdentity(index, { name: 'Okafor Maya' }), {
		contactId: ids.maya,
		by: 'name'
	});
	assert.deepEqual(
		matchIdentity(index, { name: 'Maya' }),
		{ contactId: null, reason: 'unknown' },
		'first name alone is too loose'
	);
	assert.deepEqual(matchIdentity(index, { name: 'Alex Kim' }), {
		contactId: null,
		reason: 'ambiguous'
	});
	assert.deepEqual(
		matchIdentity(index, { email: 'old@example.com' }),
		{ contactId: null, reason: 'unknown' },
		'deleted contacts are ignored'
	);
});

test('a back-and-forth counts; a story reply, reactions or one side alone do not', () => {
	const story = chat([
		msg('2026-12-10T21:00:00Z', false, 'story-reply'),
		msg('2026-12-10T21:01:00Z', true, 'reaction'),
		msg('2026-12-10T21:02:00Z', true)
	]);
	assert.deepEqual(detectConversations(story, { ...DEFAULT_DETECT_OPTIONS, timeZone: TZ }), []);
	const turned = chat([
		msg('2026-12-10T21:00:00Z', false, 'story-reply'),
		msg('2026-12-10T21:02:00Z', true),
		msg('2026-12-10T21:05:00Z', false)
	]);
	assert.equal(detectConversations(turned, { ...DEFAULT_DETECT_OPTIONS, timeZone: TZ }).length, 1);
	const oneSide = chat([msg('2026-12-10T21:00:00Z', false), msg('2026-12-10T21:01:00Z', false)]);
	assert.deepEqual(detectConversations(oneSide, { ...DEFAULT_DETECT_OPTIONS, timeZone: TZ }), []);
});

test('a long gap splits conversations; the day is the local day the chat started', () => {
	const thread = chat([
		msg('2026-12-11T04:30:00Z', true), // 11:30 PM on Dec 10 in Toronto
		msg('2026-12-11T05:10:00Z', false),
		msg('2026-12-12T20:00:00Z', true),
		msg('2026-12-12T20:01:00Z', false)
	]);
	const found = detectConversations(thread, { ...DEFAULT_DETECT_OPTIONS, timeZone: TZ });
	assert.deepEqual(
		found.map((conversation) => [conversation.date, conversation.mine, conversation.theirs]),
		[
			['2026-12-10', 1, 1],
			['2026-12-12', 1, 1]
		]
	);
});

test('fixtures end to end: one pending check-in per person per day', async () => {
	const result = track(await allFixtureThreads(), contacts(), contactRecords, options);
	const summary = result.records.map((record) => [
		Object.keys(ids).find((key) => ids[key as keyof typeof ids] === record.data.contactIds[0]),
		record.data.date,
		record.data.channel,
		record.data.note
	]);
	assert.deepEqual(summary, [
		['priya', '2026-12-02', 'instagram', '2 messages on Instagram'],
		['sam', '2026-12-03', 'whatsapp', '3 messages on WhatsApp'],
		['maya', '2026-12-10', 'instagram', '2 messages on Instagram'],
		['theo', '2026-12-11', 'discord', '3 messages on Discord (only your side seen)'],
		['maya', '2026-12-14', 'whatsapp', '3 messages on WhatsApp'],
		['sam', '2026-12-20', 'whatsapp', '2 messages on WhatsApp']
	]);
	for (const record of result.records) {
		assert.equal(record.kind, 'interaction');
		assert.equal(record.data.source, 'auto');
		assert.equal(record.data.status, 'pending');
		assert.equal(record.data.type, 'checkin');
		assert.equal(record.id, pendingCheckInId(record.data.contactIds[0]!, record.data.date));
	}
	assert.deepEqual(result.unmatched, [
		{
			source: 'discord',
			who: 'unknownperson',
			reason: 'unknown',
			conversations: 1,
			lastDate: '2026-12-17'
		}
	]);
	assert.deepEqual(result.matchedBy[ids.sam], 'phone');
});

test('a day already logged or already proposed gets nothing new', async () => {
	const existing: RemoteRecord[] = [
		...contactRecords,
		{
			id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
			kind: 'interaction',
			created_at: '2026-12-20T20:00:00Z',
			updated_at: '2026-12-20T20:00:00Z',
			deleted_at: null,
			data: {
				type: 'meetup',
				contactIds: [ids.sam, ids.maya],
				date: '2026-12-20',
				source: 'manual',
				status: 'confirmed'
			}
		},
		{
			id: pendingCheckInId(ids.maya, '2026-12-14'),
			kind: 'interaction',
			created_at: '2026-12-15T00:00:00Z',
			updated_at: '2026-12-16T00:00:00Z',
			deleted_at: null,
			data: {
				type: 'checkin',
				contactIds: [ids.maya],
				date: '2026-12-14',
				source: 'auto',
				status: 'dismissed'
			}
		}
	];
	const result = track(await allFixtureThreads(), contacts(), existing, options);
	assert.equal(result.records.length, 4);
	assert.deepEqual(
		result.skipped.map((skip) => [skip.contactId, skip.date, skip.reason]),
		[
			[ids.maya, '2026-12-14', 'already-proposed'],
			[ids.sam, '2026-12-20', 'already-logged']
		]
	);
});

test('chats on several apps the same day become one check-in', () => {
	const result = track(
		[
			chat([msg('2026-12-18T15:00:00Z', true), msg('2026-12-18T15:01:00Z', false)]),
			chat(
				[
					msg('2026-12-18T22:00:00Z', false),
					msg('2026-12-18T22:05:00Z', true),
					msg('2026-12-18T22:06:00Z', false)
				],
				{ source: 'instagram', counterpart: { instagram: 'mayaokafor' } }
			)
		],
		contacts(),
		[],
		options
	);
	assert.equal(result.records.length, 1);
	assert.equal(result.records[0]!.data.channel, 'instagram');
	assert.equal(result.records[0]!.data.note, '2 messages on WhatsApp, 3 messages on Instagram');
});

test("a first import keeps only each person's latest chat before the last 30 days", () => {
	const old = [
		msg('2026-06-01T15:00:00Z', true),
		msg('2026-06-01T15:01:00Z', false),
		msg('2026-09-01T15:00:00Z', true),
		msg('2026-09-01T15:01:00Z', false),
		msg('2026-12-19T15:00:00Z', true),
		msg('2026-12-19T15:01:00Z', false)
	];
	const result = track([chat(old)], contacts(), [], options);
	assert.deepEqual(
		result.records.map((record) => record.data.date),
		['2026-09-01', '2026-12-19']
	);
	assert.deepEqual(result.skipped, [
		{ contactId: ids.maya, date: '2026-06-01', reason: 'older-than-latest' }
	]);
	const all = track([chat(old)], contacts(), [], { ...options, since: '2026-01-01' });
	assert.equal(all.records.length, 3);
});

test('group chats are skipped unless asked for', () => {
	const group = chat([msg('2026-12-18T15:00:00Z', true), msg('2026-12-18T15:01:00Z', false)], {
		isGroup: true
	});
	assert.equal(track([group], contacts(), [], options).records.length, 0);
	assert.equal(
		track([group], contacts(), [], { ...options, includeGroups: true }).records.length,
		1
	);
});

test("records pass the API's own shape checks", () => {
	const result = track(
		[chat([msg('2026-12-18T15:00:00Z', true), msg('2026-12-18T15:01:00Z', false)])],
		contacts(),
		[],
		options
	);
	const record = result.records[0]!;
	assert.match(record.id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
	assert.ok(record.data.note.length <= 1000 && record.data.channel.length <= 40);
	assert.equal(uuidV5('x'), uuidV5('x'));
	assert.notEqual(uuidV5('x'), uuidV5('y'));
	assert.equal(contactsFromRecords(contactRecords).length, contactRecords.length);
});

test('the API client pages through records and posts with the connect client headers', async () => {
	const calls: Array<{ url: string; init: RequestInit }> = [];
	const fakeFetch = (async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		if (init.method === 'POST') return Response.json(JSON.parse(String(init.body)));
		const page = new URL(url).searchParams.has('before_id') ? 2 : 1;
		return Response.json(
			page === 1
				? {
						records: [contactRecords[0]],
						nextCursor: { created_at: '2026-12-01T00:00:00Z', id: ids.maya }
					}
				: { records: [contactRecords[1]], nextCursor: null }
		);
	}) as typeof fetch;
	const api = createConnectApi({
		baseUrl: 'https://api.example.test/',
		deviceId: 'device-1',
		sessionId: 'session-1',
		fetch: fakeFetch
	});
	const records = await api.listRecords();
	assert.equal(records.length, 2);
	assert.match(calls[1]!.url, /before_created_at=2026-12-01T00%3A00%3A00Z&before_id=/);
	const result = track(
		[chat([msg('2026-12-18T15:00:00Z', true), msg('2026-12-18T15:01:00Z', false)])],
		contactsFromRecords(records),
		records,
		options
	);
	await pushPending(api, result.records);
	const post = calls.at(-1)!;
	assert.equal(post.url, 'https://api.example.test/v1/connect/records');
	const headers = post.init.headers as Record<string, string>;
	assert.equal(headers.cookie, 'ez_mini_device_id=device-1');
	assert.equal(headers['x-ez-session'], 'session-1');
	assert.match(headers['x-ez-client']!, /^connect@/);
	assert.equal(headers['content-type'], 'application/json');
});

test('the sync API accepts the proposals unchanged', async () => {
	const { normalizeConnectRecordPayload } = await import('../../../apps/api/src/connect/routes.ts');
	const result = track(await allFixtureThreads(), contacts(), contactRecords, options);
	for (const record of result.records) {
		const normalized = normalizeConnectRecordPayload(record, 'user');
		assert.deepEqual(normalized.data, record.data);
		assert.equal(normalized.kind, 'interaction');
	}
});

test('Beeper end to end: check-ins from live chats, merged across apps', async () => {
	const { fetch } = await fakeBeeper();
	const { threads } = await readBeeper({
		accessToken: 'test-token',
		sinceMs: Date.parse('2026-11-21T00:00:00Z'),
		fetch
	});
	const result = track(threads, contacts(), contactRecords, options);
	assert.deepEqual(
		result.records.map((record) => [
			Object.keys(ids).find((key) => ids[key as keyof typeof ids] === record.data.contactIds[0]),
			record.data.date,
			record.data.channel,
			record.data.note
		]),
		[
			['theo', '2026-12-11', 'imessage', '3 messages on iMessage, 2 messages on Discord'],
			['priya', '2026-12-16', 'instagram', '2 messages on Instagram'],
			['theo', '2026-12-18', 'imessage', '2 messages on iMessage'],
			['maya', '2026-12-19', 'whatsapp', '2 messages on WhatsApp']
		]
	);
	assert.deepEqual(result.matchedBy, {
		[ids.maya]: 'phone',
		[ids.theo]: 'phone',
		[ids.priya]: 'instagram'
	});
	assert.deepEqual(result.unmatched, []);
});
