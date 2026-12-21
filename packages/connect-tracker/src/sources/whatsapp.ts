import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { zonedTime } from '../dates.ts';
import { identityFromLabel, normalizeName } from '../identity.ts';
import type { MessageKind, Thread, TrackedMessage } from '../types.ts';

/**
 * WhatsApp has no API for personal accounts, but every chat has Export chat (without media),
 * which writes a `.txt` like:
 *
 *     [15/01/2025, 10:30:12] Maya Okafor: text            (iPhone)
 *     15/01/2025, 10:30 - Maya Okafor: text               (Android)
 *     1/15/25, 10:30 AM - Maya Okafor: text               (US order, 12-hour)
 *     2025-01-15, 10:30 a.m. - Maya Okafor: text          (en-CA)
 *
 * Times are the phone's local time, so the reader is told which zone that was.
 */

export type WhatsAppOptions = {
	/** Your name as it appears in exports, if not "You". */
	selfNames?: string[];
	/** Zone the phone was set to when exporting. */
	timeZone: string;
	/** Day order for dates like 03/04/25 when the file itself never settles it. */
	dateOrder?: 'dmy' | 'mdy';
};

const LINE =
	/^\[?(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4}),? (\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([ap])\.? ?m\.?)?\]?(?: -)? (.*)$/i;

const SYSTEM =
	/(end-to-end encrypted|missed (voice|video|group) call|this message was deleted|you deleted this message|created (the )?group|changed (the )?(subject|group|this group)|added you|joined using|left$|security code (changed|with)|disappearing messages|is a contact|blocked this contact|unblocked this contact|pinned a message|null$)/i;

type RawLine = { parts: string[]; rest: string };

function clean(text: string) {
	return text
		.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
		.replace(/[\u202f\u00a0]/g, ' ');
}

function decideOrder(lines: RawLine[], fallback: 'dmy' | 'mdy') {
	for (const { parts } of lines) {
		const [a, b] = [Number(parts[0]), Number(parts[1])];
		if (parts[0]!.length === 4) return 'ymd' as const;
		if (a > 12) return 'dmy' as const;
		if (b > 12) return 'mdy' as const;
	}
	return fallback;
}

/** Names the export file gives the chat: "WhatsApp Chat with Maya Okafor.txt". */
export function chatNameFromFile(path: string) {
	const name = basename(path).replace(/\.(txt|zip)$/i, '');
	const match = /^WhatsApp Chat (?:with|-) (.+)$/i.exec(name);
	return match ? match[1]!.trim() : null;
}

export function parseWhatsAppExport(
	text: string,
	options: WhatsAppOptions & { key: string; chatName?: string | null }
): Thread {
	const raw: RawLine[] = [];
	for (const line of clean(text).split(/\r?\n/)) {
		const match = LINE.exec(line);
		if (!match) continue; // a continuation line of the message above
		raw.push({ parts: match.slice(1, 8).map((part) => part ?? ''), rest: match[8]! });
	}
	const order = decideOrder(raw, options.dateOrder ?? 'mdy');
	const selfNames = new Set(['you', ...(options.selfNames ?? []).map(normalizeName)]);
	const chatName = options.chatName ? normalizeName(options.chatName) : null;

	const lines: Array<{ at: number; sender: string | null; kind: MessageKind }> = [];
	for (const { parts, rest } of raw) {
		const [p1, p2, p3, hourText, minute, second, meridiem] = parts as [
			string,
			string,
			string,
			string,
			string,
			string,
			string
		];
		const [rawYear, month, day] =
			order === 'ymd'
				? [Number(p1), Number(p2), Number(p3)]
				: order === 'dmy'
					? [Number(p3), Number(p2), Number(p1)]
					: [Number(p3), Number(p1), Number(p2)];
		const year = rawYear < 100 ? rawYear + 2000 : rawYear;
		let hour = Number(hourText);
		if (meridiem) hour = (hour % 12) + (meridiem.toLowerCase() === 'p' ? 12 : 0);
		const at = zonedTime(
			{ year, month, day, hour, minute: Number(minute), second: Number(second || 0) },
			options.timeZone
		);
		const colon = rest.indexOf(': ');
		if (colon < 0) {
			lines.push({ at, sender: null, kind: 'system' });
			continue;
		}
		const sender = rest.slice(0, colon).trim();
		const body = rest.slice(colon + 2).trim();
		lines.push({ at, sender, kind: SYSTEM.test(body) ? 'system' : 'message' });
	}

	const senders = [...new Set(lines.map((line) => line.sender).filter((s): s is string => !!s))];
	const isMe = (sender: string) => {
		const name = normalizeName(sender);
		if (selfNames.has(name)) return true;
		// In a one-to-one export with the chat's name known, the other sender is you.
		return Boolean(
			chatName &&
			senders.length === 2 &&
			name !== chatName &&
			senders.some((s) => normalizeName(s) === chatName)
		);
	};
	const others = senders.filter((sender) => !isMe(sender));
	const isGroup = others.length > 1;
	const counterpartLabel = options.chatName ?? others[0] ?? options.key;
	const messages: TrackedMessage[] = lines
		.filter((line) => line.sender !== null)
		.map((line) => ({ at: line.at, fromMe: isMe(line.sender!), kind: line.kind }));

	return {
		source: 'whatsapp',
		key: options.key,
		isGroup,
		counterpart: identityFromLabel(counterpartLabel),
		messages
	};
}

/** Reads every `.txt` export in a folder (and its subfolders, for unzipped iPhone exports). */
export async function readWhatsAppExports(
	path: string,
	options: WhatsAppOptions
): Promise<Thread[]> {
	const info = await stat(path);
	if (info.isFile()) {
		const text = await readFile(path, 'utf8');
		return [
			parseWhatsAppExport(text, {
				...options,
				key: basename(path),
				chatName: chatNameFromFile(path)
			})
		];
	}
	const threads: Thread[] = [];
	for (const entry of await readdir(path, { withFileTypes: true })) {
		const full = join(path, entry.name);
		if (entry.isDirectory()) {
			// An unzipped iPhone export: "WhatsApp Chat - Maya Okafor/_chat.txt".
			const inner = join(full, '_chat.txt');
			const text = await readFile(inner, 'utf8').catch(() => null);
			if (text !== null) {
				threads.push(
					parseWhatsAppExport(text, {
						...options,
						key: entry.name,
						chatName: chatNameFromFile(entry.name)
					})
				);
			}
		} else if (entry.name.toLowerCase().endsWith('.txt')) {
			const text = await readFile(full, 'utf8');
			threads.push(
				parseWhatsAppExport(text, {
					...options,
					key: entry.name,
					chatName: chatNameFromFile(entry.name)
				})
			);
		}
	}
	return threads;
}
