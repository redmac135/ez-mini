import { identityFromLabel, normalizePhone } from '../identity.ts';
import type { Identity, MessageKind, Source, Thread, TrackedMessage } from '../types.ts';
import { REACTION_TEXT, STORY_REPLY } from './instagram.ts';

/**
 * Beeper puts WhatsApp, Instagram, Discord, iMessage (on a Mac) and other apps in one inbox
 * through its bridges, and Beeper Desktop serves them on a local API
 * (`http://localhost:23373`, token from Settings > Integrations). This reader asks it for
 * one-to-one chats active since a day, then each chat's messages, and keeps only each
 * message's time, side and kind.
 *
 * The API returns message text with every message. The reader looks at it only to spot an
 * Instagram story reply, then drops it; nothing written here holds text.
 */

export const BEEPER_DEFAULT_URL = 'http://localhost:23373';

/** Beeper's network names, mapped to the apps connect tracks. Others are skipped. */
const NETWORKS: Record<string, Source> = {
	whatsapp: 'whatsapp',
	instagram: 'instagram',
	discord: 'discord',
	imessage: 'imessage',
	telegram: 'telegram'
};

export function sourceForNetwork(network: string | undefined): Source | null {
	return NETWORKS[(network ?? '').toLowerCase().replace(/[^a-z]/g, '')] ?? null;
}

export type BeeperUser = {
	id: string;
	fullName?: string;
	username?: string;
	phoneNumber?: string;
	email?: string;
	isSelf?: boolean;
	isNetworkBot?: boolean;
};

export type BeeperChat = {
	id: string;
	accountID?: string;
	network?: string;
	title?: string;
	type: 'single' | 'group';
	lastActivity?: string;
	participants?: { items?: BeeperUser[]; total?: number; hasMore?: boolean };
};

export type BeeperMessage = {
	id: string;
	chatID?: string;
	senderID?: string;
	isSender?: boolean;
	timestamp: string;
	type?: string;
	text?: string;
	isDeleted?: boolean;
	isHidden?: boolean;
	linkedMessageID?: string;
	attachments?: Array<{ srcURL?: string; type?: string }>;
	links?: Array<{ url?: string }>;
};

type Page<T> = {
	items: T[];
	hasMore: boolean;
	oldestCursor?: string | null;
	newestCursor?: string | null;
};

export type BeeperClientOptions = {
	baseUrl?: string;
	accessToken: string;
	fetch?: typeof fetch;
};

export function createBeeperClient(options: BeeperClientOptions) {
	const doFetch = options.fetch ?? fetch;
	const base = (options.baseUrl ?? BEEPER_DEFAULT_URL).replace(/\/+$/, '');
	async function get<T>(path: string, params: Record<string, string>): Promise<T> {
		const query = new URLSearchParams(params);
		const response = await doFetch(`${base}${path}${query.size ? `?${query}` : ''}`, {
			headers: { authorization: `Bearer ${options.accessToken}` }
		});
		if (!response.ok) throw new Error(`Beeper Desktop API ${response.status} on ${path}`);
		return (await response.json()) as T;
	}
	return {
		listChats(cursor?: string) {
			return get<Page<BeeperChat>>('/v1/chats', {
				limit: '200',
				...(cursor ? { cursor, direction: 'before' } : {})
			});
		},
		listMessages(chatID: string, cursor?: string) {
			return get<Page<BeeperMessage>>(`/v1/chats/${encodeURIComponent(chatID)}/messages`, {
				...(cursor ? { cursor, direction: 'before' } : {})
			});
		}
	};
}

const STORY_LINK = /instagram\.com\/stories\//i;

export function classifyBeeperMessage(message: BeeperMessage, source: Source): MessageKind {
	const type = (message.type ?? 'TEXT').toUpperCase();
	if (type === 'REACTION') return 'reaction';
	if (type === 'NOTICE' || message.isDeleted || message.isHidden) return 'system';
	if (source === 'instagram') {
		const urls = [
			...(message.links ?? []).map((link) => link.url ?? ''),
			...(message.attachments ?? []).map((attachment) => attachment.srcURL ?? '')
		];
		if (urls.some((url) => STORY_LINK.test(url))) return 'story-reply';
		const text = message.text ?? '';
		if (STORY_REPLY.test(text)) return 'story-reply';
		if (REACTION_TEXT.test(text.trim())) return 'reaction';
	}
	return 'message';
}

function identityFor(user: BeeperUser | undefined, source: Source, title?: string): Identity {
	if (!user) return title ? identityFromLabel(title) : {};
	const identity: Identity = {};
	if (user.fullName) identity.name = user.fullName;
	else if (title) Object.assign(identity, identityFromLabel(title));
	if (user.phoneNumber) identity.phone = normalizePhone(user.phoneNumber);
	if (user.email) identity.email = user.email.toLowerCase();
	if (user.username) {
		if (source === 'instagram') identity.instagram = user.username;
		else if (source === 'discord') identity.discordUsername = user.username;
		else if (source === 'telegram') identity.telegram = user.username;
	}
	return identity;
}

export type BeeperReadOptions = BeeperClientOptions & {
	/** Read chats and messages from this instant (milliseconds) on. */
	sinceMs: number;
	includeGroups?: boolean;
};

export type BeeperReadResult = {
	threads: Thread[];
	/** Chats on apps connect doesn't track, by Beeper's network name. */
	skippedNetworks: Record<string, number>;
};

/** Reads every tracked one-to-one chat with activity since `sinceMs`. */
export async function readBeeper(options: BeeperReadOptions): Promise<BeeperReadResult> {
	const client = createBeeperClient(options);
	const chats: BeeperChat[] = [];
	let cursor: string | undefined;
	for (;;) {
		const page = await client.listChats(cursor);
		let reachedOld = false;
		for (const chat of page.items) {
			const last = chat.lastActivity ? Date.parse(chat.lastActivity) : Number.POSITIVE_INFINITY;
			// Chats come most recent first, so the first one older than the window ends the list.
			if (last < options.sinceMs) {
				reachedOld = true;
				break;
			}
			chats.push(chat);
		}
		if (reachedOld || !page.hasMore || !page.oldestCursor) break;
		cursor = page.oldestCursor;
	}

	const threads: Thread[] = [];
	const skippedNetworks: Record<string, number> = {};
	for (const chat of chats) {
		const source = sourceForNetwork(chat.network);
		if (!source) {
			const name = chat.network ?? 'unknown';
			skippedNetworks[name] = (skippedNetworks[name] ?? 0) + 1;
			continue;
		}
		const isGroup = chat.type === 'group';
		if (isGroup && !options.includeGroups) continue;
		const people = (chat.participants?.items ?? []).filter(
			(user) => !user.isSelf && !user.isNetworkBot
		);
		const messages: TrackedMessage[] = [];
		let messageCursor: string | undefined;
		for (;;) {
			const page = await client.listMessages(chat.id, messageCursor);
			let oldest = Number.POSITIVE_INFINITY;
			for (const message of page.items) {
				const at = Date.parse(message.timestamp);
				if (!Number.isFinite(at)) continue;
				oldest = Math.min(oldest, at);
				if (at < options.sinceMs) continue;
				messages.push({
					at,
					fromMe: Boolean(message.isSender),
					kind: classifyBeeperMessage(message, source)
				});
			}
			if (oldest < options.sinceMs || !page.hasMore || !page.oldestCursor) break;
			messageCursor = page.oldestCursor;
		}
		threads.push({
			source,
			key: chat.id,
			isGroup,
			counterpart: isGroup ? {} : identityFor(people[0], source, chat.title),
			messages
		});
	}
	return { threads, skippedNetworks };
}
