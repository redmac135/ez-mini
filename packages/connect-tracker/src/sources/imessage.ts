import { DatabaseSync } from 'node:sqlite';
import { identityFromLabel } from '../identity.ts';
import type { MessageKind, Thread } from '../types.ts';

/**
 * iMessage has no API, but a Mac signed in to Messages keeps every chat in
 * `~/Library/Messages/chat.db` (SQLite; the reading app needs Full Disk Access). An iPhone
 * backup made by Finder holds the same tables as `sms.db`.
 *
 * Only times, sides and kinds are read: the query never selects `text` or `attributedBody`.
 */

export type IMessageOptions = {
	/** Skip messages before this instant (milliseconds), to keep big databases quick. */
	sinceMs?: number;
};

/** Seconds between 1970-01-01 and Apple's epoch, 2001-01-01. */
const APPLE_EPOCH = 978_307_200;

type Row = {
	date: number | bigint;
	is_from_me: number | bigint;
	associated_message_type: number | bigint | null;
	item_type: number | bigint | null;
	chat_identifier: string;
	style: number | bigint | null;
	members: number | bigint;
};

/** `message.date` is nanoseconds since 2001 on recent macOS, seconds on old versions. */
export function appleDateToMs(value: number | bigint) {
	const big = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
	const abs = big < 0n ? -big : big;
	const ms = abs > 100_000_000_000_000n ? Number(big / 1_000_000n) : Number(big) * 1000;
	return ms + APPLE_EPOCH * 1000;
}

function kindOf(row: Row): MessageKind {
	const associated = Number(row.associated_message_type ?? 0);
	if (associated >= 2000 && associated < 4000) return 'reaction';
	if (Number(row.item_type ?? 0) !== 0) return 'system';
	return 'message';
}

export function readIMessageDatabase(path: string, options: IMessageOptions = {}): Thread[] {
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		const since =
			options.sinceMs === undefined
				? null
				: BigInt(Math.floor(options.sinceMs / 1000 - APPLE_EPOCH)) * 1_000_000_000n;
		const statement = db.prepare(
			`SELECT m.date, m.is_from_me, m.associated_message_type, m.item_type,
				        c.chat_identifier, c.style,
				        (SELECT COUNT(*) FROM chat_handle_join j WHERE j.chat_id = c.ROWID) AS members
				   FROM message m
				   JOIN chat_message_join cm ON cm.message_id = m.ROWID
				   JOIN chat c ON c.ROWID = cm.chat_id
				  WHERE (? IS NULL OR m.date >= ?)
				  ORDER BY c.ROWID, m.date`
		);
		// Dates in nanoseconds pass 2^53, so read integers as BigInt.
		statement.setReadBigInts(true);
		const rows = statement.all(since, since) as Row[];
		const threads = new Map<string, Thread>();
		for (const row of rows) {
			let thread = threads.get(row.chat_identifier);
			if (!thread) {
				// style 43 is a group chat, 45 a one-to-one chat.
				const isGroup = Number(row.style ?? 45) === 43 || Number(row.members) > 1;
				thread = {
					source: 'imessage',
					key: row.chat_identifier,
					isGroup,
					counterpart: isGroup ? {} : identityFromLabel(row.chat_identifier),
					messages: []
				};
				threads.set(row.chat_identifier, thread);
			}
			thread.messages.push({
				at: appleDateToMs(row.date),
				fromMe: Number(row.is_from_me) === 1,
				kind: kindOf(row)
			});
		}
		return [...threads.values()];
	} finally {
		db.close();
	}
}
