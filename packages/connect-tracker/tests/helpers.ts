import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { ContactLike, RemoteRecord } from '../src/types.ts';

export const fixtures = (path: string) =>
	fileURLToPath(new URL(`./fixtures/${path}`, import.meta.url));

export const NOW = new Date('2026-12-21T15:00:00Z');
export const TZ = 'America/Toronto';

export const ids = {
	maya: '11111111-1111-4111-8111-111111111111',
	theo: '22222222-2222-4222-8222-222222222222',
	priya: '33333333-3333-4333-8333-333333333333',
	sam: '44444444-4444-4444-8444-444444444444',
	kim1: '55555555-5555-4555-8555-555555555555',
	kim2: '66666666-6666-4666-8666-666666666666',
	gone: '77777777-7777-4777-8777-777777777777'
};

function contact(
	id: string,
	firstName: string,
	lastName: string,
	channels: Array<{ type: string; value: string }>,
	deleted_at: string | null = null
): RemoteRecord {
	return {
		id,
		kind: 'contact',
		created_at: '2026-12-01T00:00:00Z',
		updated_at: '2026-12-01T00:00:00Z',
		deleted_at,
		data: { firstName, lastName, channels, pinnedChannelId: null }
	};
}

/** Contact rows as the sync API returns them. All made up. */
export const contactRecords: RemoteRecord[] = [
	contact(ids.maya, 'Maya', 'Okafor', [
		{ type: 'whatsapp', value: '+351 912 345 678' },
		{ type: 'instagram', value: '@mayaokafor' },
		{ type: 'email', value: 'maya@example.com' }
	]),
	contact(ids.theo, 'Theo', 'Lindqvist', [
		{ type: 'discord', value: 'theo_l' },
		{ type: 'imessage', value: '+1 (416) 555-0142' }
	]),
	contact(ids.priya, 'Priya', 'Raman', [
		{ type: 'email', value: 'Priya.Raman@example.org' },
		{ type: 'instagram', value: 'priya.r' }
	]),
	contact(ids.sam, 'Sam', 'Chen', [{ type: 'phone', value: '416-555-0199' }]),
	contact(ids.kim1, 'Alex', 'Kim', []),
	contact(ids.kim2, 'Alex', 'Kim', []),
	contact(
		ids.gone,
		'Old',
		'Friend',
		[{ type: 'email', value: 'old@example.com' }],
		'2026-12-02T00:00:00Z'
	)
];

export function contacts(): ContactLike[] {
	return contactRecords.map((record) => ({
		id: record.id,
		deleted: Boolean(record.deleted_at),
		firstName: String(record.data.firstName),
		lastName: String(record.data.lastName),
		channels: record.data.channels as ContactLike['channels']
	}));
}

type BeeperFixture = {
	chatPages: Record<string, unknown>;
	messagePages: Record<string, Record<string, unknown>>;
};

/** A stand-in for Beeper Desktop's local API, serving made-up chats. */
export async function fakeBeeper() {
	const data = JSON.parse(await readFile(fixtures('beeper/api.json'), 'utf8')) as BeeperFixture;
	const requests: string[] = [];
	const fetch = (async (input: string, init: RequestInit) => {
		const url = new URL(input);
		requests.push(`${url.pathname}${url.search}`);
		const headers = init.headers as Record<string, string>;
		if (headers.authorization !== 'Bearer test-token') {
			return Response.json({ error: 'unauthorized' }, { status: 401 });
		}
		const cursor = url.searchParams.get('cursor') ?? '';
		if (url.pathname === '/v1/chats') return Response.json(data.chatPages[cursor]);
		const match = /^\/v1\/chats\/([^/]+)\/messages$/.exec(url.pathname);
		const pages = match ? data.messagePages[decodeURIComponent(match[1]!)] : undefined;
		const page = pages?.[cursor];
		return page ? Response.json(page) : Response.json({ error: 'not found' }, { status: 404 });
	}) as typeof globalThis.fetch;
	return { fetch, requests };
}
