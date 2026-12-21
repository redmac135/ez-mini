import { createReadStream } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { normalizeEmail } from '../identity.ts';
import type { Thread } from '../types.ts';

/**
 * Email is read from an mbox file (Google Takeout's Mail export, Thunderbird, `mbsync`) or a
 * folder of `.eml` files. Only headers are read: From, To, Cc, Date and, if asked, Subject.
 * Bodies are skipped. Newsletters, notifications and mail to several people are ignored,
 * since they say nothing about one friendship. A live mailbox (Gmail API, IMAP, Microsoft
 * Graph) can feed the same parser later with the same headers.
 */

export type EmailOptions = {
	/** Your own addresses; mail between two of them is ignored. */
	selfAddresses: string[];
	/** Keep subject lines (used as the proposal's note). */
	subjects?: boolean;
};

type Headers = Map<string, string>;

function parseHeaders(raw: string): Headers {
	const headers: Headers = new Map();
	const unfolded = raw.replace(/\r?\n[ \t]+/g, ' ');
	for (const line of unfolded.split(/\r?\n/)) {
		const colon = line.indexOf(':');
		if (colon <= 0) continue;
		const name = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();
		headers.set(name, headers.has(name) ? `${headers.get(name)}, ${value}` : value);
	}
	return headers;
}

/** RFC 2047 words like `=?UTF-8?B?...?=` or `=?utf-8?Q?...?=`. */
export function decodeHeader(value: string) {
	return value
		.replace(/\?=\s+=\?/g, '?==?')
		.replace(
			/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi,
			(_, charset: string, encoding: string, text: string) => {
				try {
					const bytes =
						encoding.toLowerCase() === 'b'
							? Buffer.from(text, 'base64')
							: Buffer.from(
									text
										.replace(/_/g, ' ')
										.replace(/=([0-9a-f]{2})/gi, (_m, hex: string) =>
											String.fromCharCode(parseInt(hex, 16))
										),
									'latin1'
								);
					return new TextDecoder(charset.toLowerCase()).decode(bytes);
				} catch {
					return text;
				}
			}
		);
}

/** Every address in a header, with the display name that came before it, if any. */
export function parseAddresses(value: string | undefined) {
	if (!value) return [];
	const parts: string[] = [];
	let current = '';
	let quoted = false;
	let angle = false;
	for (const char of decodeHeader(value)) {
		if (char === '"') quoted = !quoted;
		else if (char === '<' && !quoted) angle = true;
		else if (char === '>' && !quoted) angle = false;
		if ((char === ',' || char === ';') && !quoted && !angle) {
			parts.push(current);
			current = '';
		} else current += char;
	}
	parts.push(current);
	const found: Array<{ email: string; name?: string }> = [];
	for (const part of parts) {
		const bracketed = /^(.*)<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/.exec(part.trim());
		const bare = /([^\s<>"]+@[^\s<>"]+)/.exec(part);
		const email = normalizeEmail(bracketed?.[2] ?? bare?.[1] ?? '');
		if (!email) continue;
		const name = bracketed?.[1]?.trim().replace(/^"|"$/g, '').trim();
		found.push({ email, ...(name ? { name } : {}) });
	}
	return found;
}

const BULK_SENDER = /^(no-?reply|do-?not-?reply|notifications?|mailer-daemon|postmaster|bounce)/i;

function isBulk(headers: Headers, from: string | undefined) {
	if (headers.has('list-id') || headers.has('list-unsubscribe')) return true;
	if (/^(bulk|list|junk)$/i.test(headers.get('precedence') ?? '')) return true;
	const auto = headers.get('auto-submitted');
	if (auto && !/^no$/i.test(auto)) return true;
	return Boolean(from && BULK_SENDER.test(from));
}

/**
 * Keeps each message's header block from mbox lines, streaming so a multi-gigabyte Takeout
 * file never sits in memory. Bodies are skipped line by line (mbox escapes body lines that
 * start with "From ", so a separator is always a real message start).
 */
export async function headerBlocksFromMbox(lines: AsyncIterable<string> | Iterable<string>) {
	const blocks: string[] = [];
	let current: string[] | null = null;
	let inHeaders = false;
	for await (const line of lines) {
		if (line.startsWith('From ')) {
			if (current) blocks.push(current.join('\n'));
			current = [];
			inHeaders = true;
			continue;
		}
		if (!inHeaders || !current) continue;
		if (line.trim() === '') inHeaders = false;
		else current.push(line);
	}
	if (current) blocks.push(current.join('\n'));
	return blocks.filter((block) => block.trim());
}

export function threadsFromHeaderBlocks(blocks: string[], options: EmailOptions): Thread[] {
	const self = new Set(options.selfAddresses.map(normalizeEmail));
	const threads = new Map<string, Thread>();
	for (const block of blocks) {
		const headers = parseHeaders(block);
		const from = parseAddresses(headers.get('from'))[0];
		if (!from) continue;
		const at = Date.parse(headers.get('date') ?? '');
		if (!Number.isFinite(at)) continue;
		if (isBulk(headers, from.email)) continue;
		const recipients = [...parseAddresses(headers.get('to')), ...parseAddresses(headers.get('cc'))];
		const fromMe = self.has(from.email);
		const others = new Map<string, string | undefined>();
		for (const person of [from, ...recipients]) {
			if (self.has(person.email)) continue;
			if (!others.has(person.email) || person.name) others.set(person.email, person.name);
		}
		// One-to-one mail only.
		if (others.size !== 1) continue;
		if (!fromMe && !recipients.some((person) => self.has(person.email))) continue;
		const [email, name] = [...others][0]!;
		let thread = threads.get(email);
		if (!thread) {
			thread = {
				source: 'email',
				key: email,
				isGroup: false,
				counterpart: { email, ...(name ? { name } : {}) },
				messages: []
			};
			threads.set(email, thread);
		} else if (name && !thread.counterpart.name) thread.counterpart.name = name;
		const subject = options.subjects
			? decodeHeader(headers.get('subject') ?? '')
					.replace(/^((re|fwd?|aw|tr)\s*:\s*)+/i, '')
					.trim()
			: '';
		thread.messages.push({ at, fromMe, kind: 'message', ...(subject ? { subject } : {}) });
	}
	return [...threads.values()];
}

async function readFileBlocks(file: string) {
	const handle = await open(file, 'r');
	const start = Buffer.alloc(5);
	await handle.read(start, 0, 5, 0).finally(() => handle.close());
	if (start.toString('latin1') === 'From ') {
		const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
		return headerBlocksFromMbox(lines);
	}
	const text = await readFile(file, 'utf8');
	const end = text.search(/\r?\n\r?\n/);
	return [end < 0 ? text : text.slice(0, end)];
}

/** Reads an mbox file, or every `.eml` / `.mbox` file in a folder. */
export async function readEmail(path: string, options: EmailOptions): Promise<Thread[]> {
	const blocks: string[] = [];
	if ((await stat(path)).isFile()) blocks.push(...(await readFileBlocks(path)));
	else {
		for (const name of (await readdir(path)).sort()) {
			if (/\.(eml|mbox)$/i.test(name)) blocks.push(...(await readFileBlocks(join(path, name))));
		}
	}
	return threadsFromHeaderBlocks(blocks, options);
}
