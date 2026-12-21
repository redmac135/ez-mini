/**
 * Tags are short labels on a contact, such as "hba" or "close friends". Case is ignored when
 * matching, so "HBA" and "hba" are one tag, spelled the way it was first used.
 */

import type { ContactData, StoredContact } from './types.ts';

export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 40;

export type TagCount = { name: string; count: number };

/** Trims, joins runs of spaces and caps the length; "" when nothing is left. */
export function cleanTag(text: string) {
	return text.trim().replace(/\s+/g, ' ').slice(0, MAX_TAG_LENGTH);
}

export function sameTag(a: string, b: string) {
	return a.toLowerCase() === b.toLowerCase();
}

export function contactTags(data: Pick<ContactData, 'tags'>) {
	return Array.isArray(data.tags) ? data.tags : [];
}

export function hasTag(data: Pick<ContactData, 'tags'>, tag: string) {
	return contactTags(data).some((name) => sameTag(name, tag));
}

/** Every tag in use, with how many people have it: most used first, then A to Z. */
export function tagCounts(contacts: StoredContact[]): TagCount[] {
	const counts = new Map<string, TagCount>();
	for (const contact of contacts) {
		const seen = new Set<string>();
		for (const tag of contactTags(contact.data)) {
			const key = tag.toLowerCase();
			if (!key || seen.has(key)) continue;
			seen.add(key);
			const entry = counts.get(key);
			if (entry) entry.count += 1;
			else counts.set(key, { name: tag, count: 1 });
		}
	}
	return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Adds a tag unless the contact already has it, using an existing spelling when there is one. */
export function addTag(tags: string[], text: string, known: TagCount[] = []) {
	const name = cleanTag(text);
	if (!name || tags.length >= MAX_TAGS || tags.some((tag) => sameTag(tag, name))) return tags;
	return [...tags, known.find((tag) => sameTag(tag.name, name))?.name ?? name];
}

/** Suggestions for what was typed: tags that start with it first, then ones that contain it. */
export function suggestTags(known: TagCount[], chosen: string[], query: string, limit = 6) {
	const q = cleanTag(query).toLowerCase();
	return known
		.filter((tag) => !chosen.some((name) => sameTag(name, tag.name)))
		.filter((tag) => !q || tag.name.toLowerCase().includes(q))
		.sort(
			(a, b) =>
				Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q))
		)
		.slice(0, limit);
}
