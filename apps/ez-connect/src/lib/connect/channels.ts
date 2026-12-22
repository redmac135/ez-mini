import type { Channel, ChannelType, ContactData } from './types.ts';

export const CHANNEL_LABELS: Record<ChannelType, string> = {
	whatsapp: 'WhatsApp',
	instagram: 'Instagram',
	discord: 'Discord',
	phone: 'Phone',
	email: 'Email',
	imessage: 'iMessage',
	telegram: 'Telegram',
	linkedin: 'LinkedIn',
	website: 'Website',
	other: 'Other'
};

export const CHANNEL_PLACEHOLDERS: Record<ChannelType, string> = {
	whatsapp: '+1 416 555 0100',
	instagram: '@handle',
	discord: 'username',
	phone: '+1 416 555 0100',
	email: 'name@example.com',
	imessage: 'Phone or email',
	telegram: '@handle',
	linkedin: 'name',
	website: 'example.com',
	other: 'Link or handle'
};

/** Extra ways to log a check-in that are not saved channels. */
export const EXTRA_CHECK_IN_CHANNELS = ['call', 'video call', 'in person'] as const;

export function channelLabel(channel: Pick<Channel, 'type' | 'label'>) {
	return channel.type === 'other' && channel.label?.trim()
		? channel.label.trim()
		: CHANNEL_LABELS[channel.type];
}

/** The label for an interaction's `channel` value (a channel type or a free word). */
export function interactionChannelLabel(value: string | null) {
	if (!value) return '';
	return value in CHANNEL_LABELS ? CHANNEL_LABELS[value as ChannelType] : value;
}

function digits(value: string) {
	return value.replace(/[^\d+]/g, '');
}

function handle(value: string) {
	return value
		.trim()
		.replace(/^@/, '')
		.replace(/^https?:\/\/[^/]+\//i, '')
		.replace(/\/.*$/, '');
}

function safeWebUrl(value: string) {
	try {
		const url = new URL(value.trim());
		return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
	} catch {
		return null;
	}
}

/** A web address typed with or without https://, such as "mayaokafor.com/work". */
export function webUrl(value: string) {
	const text = value.trim();
	if (!text || /\s/.test(text)) return null;
	if (/^https?:\/\//i.test(text)) return safeWebUrl(text);
	if (/^[a-z][a-z\d+.-]*:/i.test(text) && !/^[^/:]+:\d/.test(text)) return null;
	return /^[^/]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(text) ? safeWebUrl(`https://${text}`) : null;
}

/** The profile name from "in/name", a profile link or just the name. */
export function linkedInName(value: string) {
	const text = value.trim();
	const fromLink = text.match(/linkedin\.com\/in\/([^/?#\s]+)/i);
	const name = fromLink ? fromLink[1]! : text.replace(/^@+/, '').replace(/^in\//i, '');
	return name.replace(/\/+$/, '').replace(/\s+/g, '');
}

/** LinkedIn profiles are saved the way their link ends, such as "in/maya-okafor". */
export function linkedInValue(typed: string) {
	const name = linkedInName(typed);
	return name ? `in/${name}` : '';
}

/**
 * Whether the field can show a value as a profile name after its fixed "in/". A company or
 * school link can't, so the field shows that link whole.
 */
export function isLinkedInProfile(value: string) {
	const text = value.trim();
	return !/linkedin\.com\//i.test(text) || /linkedin\.com\/in\//i.test(text);
}

/** A LinkedIn page from "in/name", a profile link, just the name or another LinkedIn link. */
export function linkedInUrl(value: string) {
	if (!isLinkedInProfile(value)) {
		const url = webUrl(value);
		return url && /^https:\/\/([\w-]+\.)?linkedin\.com\//i.test(url) ? url : null;
	}
	const name = linkedInName(value);
	if (/^[\w%-]{3,100}$/.test(name)) return `https://www.linkedin.com/in/${name}`;
	if (/^[\p{L}\p{N}_-]{3,100}$/u.test(name)) {
		return `https://www.linkedin.com/in/${encodeURIComponent(name)}`;
	}
	return null;
}

/** The handle without its leading @, for fields that show the @ themselves. */
export function bareHandle(value: string) {
	return value.trim().replace(/^@+/, '');
}

/** Instagram handles are saved with their @, such as "@maya.okafor". */
export function instagramValue(typed: string) {
	const name = bareHandle(typed).replace(/\s+/g, '');
	return name ? `@${name}` : '';
}

/**
 * Where tapping a channel goes, or null when there is no reliable link (a Discord username,
 * for instance, has no public link; the app copies it instead).
 */
export function channelHref(channel: Pick<Channel, 'type' | 'value'>): string | null {
	const value = channel.value.trim();
	if (!value) return null;
	switch (channel.type) {
		case 'whatsapp': {
			const number = digits(value).replace(/^\+/, '');
			return number.length >= 6 ? `https://wa.me/${number}` : null;
		}
		case 'instagram': {
			const name = handle(value);
			return /^[\w.]{1,30}$/.test(name) ? `https://instagram.com/${name}` : null;
		}
		case 'telegram': {
			const name = handle(value);
			return /^\w{3,32}$/.test(name) ? `https://t.me/${name}` : null;
		}
		case 'discord':
			return /^\d{15,21}$/.test(value) ? `https://discord.com/users/${value}` : null;
		case 'phone': {
			const number = digits(value);
			return number.replace(/\D/g, '').length >= 3 ? `tel:${number}` : null;
		}
		case 'email':
			return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? `mailto:${value}` : null;
		case 'imessage': {
			if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return `sms:${value}`;
			const number = digits(value);
			return number.replace(/\D/g, '').length >= 3 ? `sms:${number}` : null;
		}
		case 'linkedin':
			return linkedInUrl(value);
		case 'website':
			return webUrl(value);
		case 'other':
			return webUrl(value);
	}
}

export function pinnedChannel(data: Pick<ContactData, 'channels' | 'pinnedChannelId'>) {
	return (
		data.channels.find((channel) => channel.id === data.pinnedChannelId) ??
		data.channels.find((channel) => channel.value.trim()) ??
		null
	);
}

/** "Message on WhatsApp", "Call", "Email". */
export function channelActionLabel(channel: Pick<Channel, 'type' | 'label'>) {
	switch (channel.type) {
		case 'phone':
			return 'Call';
		case 'email':
			return 'Email';
		case 'website':
			return 'Open website';
		case 'linkedin':
			return 'Open LinkedIn';
		default:
			return `Message on ${channelLabel(channel)}`;
	}
}
