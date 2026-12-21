import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Thread, TrackedMessage } from '../types.ts';

/**
 * Discord bots can't read a person's DMs, and tools that log in with your own token break
 * Discord's terms. What's left is the data package (Settings > Data & Privacy > Request
 * data), which has `messages/c<channel id>/channel.json` (who is in the DM) and
 * `messages.json` (or `messages.csv` in older packages) with only the messages **you** sent.
 * So a DM day counts when you sent enough messages, and the proposal says it only saw your
 * side.
 */

type ChannelInfo = { id?: string; type?: string | number; recipients?: string[] };
type RawMessage = {
	ID?: string | number;
	Timestamp?: string;
	Contents?: string;
	Attachments?: string;
};

const DM_TYPES = new Set(['DM', '1', 'dm']);

function parseTimestamp(value: string) {
	// "2025-01-15 10:30:00" or "2025-01-15 10:30:00.123+00:00"; no offset means UTC.
	const iso = value.trim().replace(' ', 'T');
	return Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
}

/** Minimal CSV for the old `messages.csv` (quoted fields, doubled quotes). */
function parseCsv(text: string) {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	for (let i = 0; i < text.length; i += 1) {
		const char = text[i]!;
		if (quoted) {
			if (char === '"' && text[i + 1] === '"') {
				field += '"';
				i += 1;
			} else if (char === '"') quoted = false;
			else field += char;
		} else if (char === '"') quoted = true;
		else if (char === ',') {
			row.push(field);
			field = '';
		} else if (char === '\n' || char === '\r') {
			if (char === '\r' && text[i + 1] === '\n') i += 1;
			row.push(field);
			rows.push(row);
			row = [];
			field = '';
		} else field += char;
	}
	if (field || row.length) {
		row.push(field);
		rows.push(row);
	}
	const [header, ...body] = rows;
	return body
		.filter((cells) => cells.some(Boolean))
		.map((cells) => Object.fromEntries((header ?? []).map((name, i) => [name, cells[i] ?? ''])));
}

/** "Direct Message with maya" / "Direct Message with maya#1234" → "maya". */
function usernameFromIndex(label: string | undefined) {
	const match = /^Direct Message with (.+?)(#\d{1,4})?$/i.exec(label?.trim() ?? '');
	return match ? match[1]!.trim() : undefined;
}

export async function readDiscordPackage(root: string): Promise<Thread[]> {
	const messagesDir = join(root, 'messages');
	const index = JSON.parse(
		await readFile(join(messagesDir, 'index.json'), 'utf8').catch(() => '{}')
	) as Record<string, string | null>;
	const user = JSON.parse(
		await readFile(join(root, 'account', 'user.json'), 'utf8').catch(() => '{}')
	) as { id?: string };
	const selfId = user.id ? String(user.id) : null;

	const threads: Thread[] = [];
	for (const entry of await readdir(messagesDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const dir = join(messagesDir, entry.name);
		const channel = JSON.parse(
			await readFile(join(dir, 'channel.json'), 'utf8').catch(() => '{}')
		) as ChannelInfo;
		// Only one-to-one DMs; group DMs and server channels are skipped.
		if (!DM_TYPES.has(String(channel.type ?? ''))) continue;
		const channelId = String(channel.id ?? entry.name.replace(/^c/, ''));
		const others = (channel.recipients ?? []).map(String).filter((id) => id !== selfId);
		let raw: RawMessage[] = [];
		const json = await readFile(join(dir, 'messages.json'), 'utf8').catch(() => null);
		if (json !== null) raw = JSON.parse(json);
		else {
			const csv = await readFile(join(dir, 'messages.csv'), 'utf8').catch(() => null);
			if (csv !== null) raw = parseCsv(csv);
		}
		const messages: TrackedMessage[] = [];
		for (const message of raw) {
			const at = parseTimestamp(String(message.Timestamp ?? ''));
			if (!Number.isFinite(at)) continue;
			messages.push({ at, fromMe: true, kind: 'message' });
		}
		threads.push({
			source: 'discord',
			key: channelId,
			isGroup: false,
			oneSided: true,
			counterpart: {
				...(others.length === 1 ? { discordId: others[0] } : {}),
				...(usernameFromIndex(index[channelId] ?? undefined)
					? { discordUsername: usernameFromIndex(index[channelId] ?? undefined) }
					: {})
			},
			messages
		});
	}
	return threads;
}
