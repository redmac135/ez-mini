import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeName } from '../identity.ts';
import type { MessageKind, Thread, TrackedMessage } from '../types.ts';

/**
 * Instagram's API only reads messages for professional (business or creator) accounts, so a
 * personal account goes through Accounts Center > Download your information (JSON). Each
 * chat is a folder `your_instagram_activity/messages/inbox/<name>_<id>/` with
 * `message_1.json`, `message_2.json`, … holding `participants`, `title` and `messages`
 * (`sender_name`, `timestamp_ms`, `content`, `share`, `reactions`, …).
 *
 * Text in those files is UTF-8 read as Latin-1 ("Ã©" for "é"), so it is repaired before any
 * pattern is checked. Only a message's kind survives; its words are dropped.
 */

export type InstagramOptions = {
	/** Your Instagram display name, if it can't be worked out from your chats. */
	selfName?: string;
};

type RawMessage = {
	sender_name?: string;
	timestamp_ms?: number;
	content?: string;
	share?: { link?: string; share_text?: string };
	is_unsent?: boolean;
	call_duration?: number;
};

type RawThread = {
	participants?: Array<{ name?: string }>;
	title?: string;
	thread_path?: string;
	messages?: RawMessage[];
};

/** Undoes Meta's mojibake: each UTF-8 byte was written as its own code point. */
export function fixMetaText(value: string) {
	if (!/[\u0080-\u00ff]/.test(value) || /[^\u0000-\u00ff]/.test(value)) return value;
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'latin1'));
	} catch {
		return value;
	}
}

export const STORY_REPLY =
	/(replied to|reacted .{1,12} to|mentioned (you|them|.+) in) (your|their|his|her|a) story/i;
export const REACTION_TEXT =
	/^(liked a message|.{0,40}reacted .{1,12} to (your|their|a) message)$/i;
const SYSTEM =
	/(started a video chat|started an audio call|video chat ended|audio call ended|missed (a |an )?(video|audio) (call|chat)|named the group|changed the group|added .+ to the group|left the group|unsent a message|set the nickname|changed the theme)/i;

export function classifyInstagramMessage(message: RawMessage): MessageKind {
	if (message.is_unsent) return 'system';
	if (message.call_duration !== undefined) return 'system';
	const content = fixMetaText(message.content ?? '');
	if (message.share?.link && /instagram\.com\/stories\//i.test(message.share.link))
		return 'story-reply';
	if (STORY_REPLY.test(content)) return 'story-reply';
	if (REACTION_TEXT.test(content.trim())) return 'reaction';
	if (SYSTEM.test(content)) return 'system';
	return 'message';
}

/** Folder names look like `mayaokafor_1234567890`; the part before the id is often the handle. */
function handleHint(folder: string) {
	const match = /^([a-z0-9._]+)_\d{6,}$/i.exec(folder);
	return match ? match[1]!.toLowerCase() : undefined;
}

export function parseInstagramThread(
	files: RawThread[],
	options: InstagramOptions & { key: string; selfName: string | null }
): Thread {
	const first = files[0] ?? {};
	const participants = (first.participants ?? [])
		.map((participant) => fixMetaText(participant.name ?? ''))
		.filter(Boolean);
	const self = options.selfName ? normalizeName(options.selfName) : null;
	const others = participants.filter((name) => normalizeName(name) !== self);
	const messages: TrackedMessage[] = [];
	for (const file of files) {
		for (const message of file.messages ?? []) {
			if (typeof message.timestamp_ms !== 'number') continue;
			const sender = normalizeName(fixMetaText(message.sender_name ?? ''));
			messages.push({
				at: message.timestamp_ms,
				fromMe: self !== null && sender === self,
				kind: classifyInstagramMessage(message)
			});
		}
	}
	const name = others[0] ?? fixMetaText(first.title ?? '');
	return {
		source: 'instagram',
		key: options.key,
		isGroup: participants.length > 2,
		counterpart: { name, instagram: handleHint(options.key) },
		messages
	};
}

/** Finds the inbox folder inside an unzipped download, wherever Meta put it this year. */
async function findInbox(root: string): Promise<string | null> {
	const candidates = [
		join(root, 'your_instagram_activity', 'messages', 'inbox'),
		join(root, 'messages', 'inbox'),
		join(root, 'inbox'),
		root
	];
	for (const candidate of candidates) {
		const entries = await readdir(candidate, { withFileTypes: true }).catch(() => null);
		if (!entries) continue;
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			const inner = await readdir(join(candidate, entry.name)).catch(() => []);
			if (inner.some((name) => /^message_\d+\.json$/.test(name))) return candidate;
		}
	}
	return null;
}

/**
 * Your name is the one participant in every chat. With one chat only, pass `selfName`.
 */
function inferSelfName(threads: RawThread[][]) {
	const counts = new Map<string, number>();
	for (const files of threads) {
		const names = new Set(
			(files[0]?.participants ?? []).map((participant) => fixMetaText(participant.name ?? ''))
		);
		for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	const everywhere = [...counts].filter(([, count]) => count === threads.length);
	return threads.length > 1 && everywhere.length === 1 ? everywhere[0]![0] : null;
}

export async function readInstagramExport(root: string, options: InstagramOptions = {}) {
	const inbox = await findInbox(root);
	if (!inbox) return [];
	const folders: Array<{ key: string; files: RawThread[] }> = [];
	for (const entry of await readdir(inbox, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const dir = join(inbox, entry.name);
		const names = (await readdir(dir)).filter((name) => /^message_\d+\.json$/.test(name)).sort();
		const files: RawThread[] = [];
		for (const name of names) files.push(JSON.parse(await readFile(join(dir, name), 'utf8')));
		if (files.length) folders.push({ key: entry.name, files });
	}
	const selfName = options.selfName ?? inferSelfName(folders.map((folder) => folder.files));
	if (!selfName) {
		throw new Error('Could not tell which Instagram name is yours; pass --instagram-self.');
	}
	return folders.map((folder) =>
		parseInstagramThread(folder.files, { ...options, key: folder.key, selfName })
	);
}
