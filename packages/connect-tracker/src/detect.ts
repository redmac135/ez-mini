import { localDate } from './dates.ts';
import type { Identity, Source, Thread } from './types.ts';

export type DetectOptions = {
	/** The day a chat is filed under is the day it started in this zone. */
	timeZone: string;
	/** A quiet gap longer than this starts a new conversation. */
	chatGapHours: number;
	/** Email replies are slower, so they get a longer gap. */
	emailGapHours: number;
	/** Messages a conversation needs, counting both sides. */
	minMessages: number;
	/** Where the source only has your side: messages you must have sent. */
	minOwnMessagesOneSided: number;
	/** Group chats are skipped unless this is on (they say little about one person). */
	includeGroups: boolean;
};

export const DEFAULT_DETECT_OPTIONS: DetectOptions = {
	timeZone: 'America/Toronto',
	chatGapHours: 12,
	emailGapHours: 96,
	minMessages: 2,
	minOwnMessagesOneSided: 3,
	includeGroups: false
};

export type Conversation = {
	source: Source;
	threadKey: string;
	counterpart: Identity;
	/** Local day it started, `YYYY-MM-DD`. */
	date: string;
	startAt: number;
	endAt: number;
	mine: number;
	theirs: number;
	oneSided: boolean;
	/** First subject line, for email with subjects kept. */
	subject?: string;
};

/**
 * Splits a chat into conversations and keeps those that were a real exchange:
 *
 * - reactions, story replies and app notices don't count as messages;
 * - a conversation needs at least one message each way and `minMessages` in all, so a story
 *   reply with a "haha" back is not a catch-up, but "hey!" / "hey, how are you" is;
 * - a source with only your side (Discord's data package) needs `minOwnMessagesOneSided`
 *   messages from you instead, and is marked so the confirm screen can say it is a guess.
 */
export function detectConversations(
	thread: Thread,
	options: DetectOptions = DEFAULT_DETECT_OPTIONS
): Conversation[] {
	if (thread.isGroup && !options.includeGroups) return [];
	const gapMs =
		(thread.source === 'email' ? options.emailGapHours : options.chatGapHours) * 3600_000;
	const messages = thread.messages
		.filter((message) => message.kind === 'message')
		.sort((a, b) => a.at - b.at);
	const sessions: Array<typeof messages> = [];
	for (const message of messages) {
		const current = sessions.at(-1);
		const previous = current?.at(-1);
		if (current && previous && message.at - previous.at <= gapMs) current.push(message);
		else sessions.push([message]);
	}
	const oneSided = Boolean(thread.oneSided);
	const conversations: Conversation[] = [];
	for (const session of sessions) {
		const mine = session.filter((message) => message.fromMe).length;
		const theirs = session.length - mine;
		const counts = oneSided
			? mine >= options.minOwnMessagesOneSided
			: mine >= 1 && theirs >= 1 && session.length >= options.minMessages;
		if (!counts) continue;
		const first = session[0]!;
		const subject = session.find((message) => message.subject)?.subject;
		conversations.push({
			source: thread.source,
			threadKey: thread.key,
			counterpart: thread.counterpart,
			date: localDate(first.at, options.timeZone),
			startAt: first.at,
			endAt: session.at(-1)!.at,
			mine,
			theirs,
			oneSided,
			...(subject ? { subject } : {})
		});
	}
	return conversations;
}
