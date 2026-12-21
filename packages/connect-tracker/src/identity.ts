import type { Identity } from './types.ts';

/**
 * Digits only, with a country code where one can be inferred: a 10-digit number gets the
 * default country code (1, for Canada and the US), `00` becomes international.
 */
export function normalizePhone(value: string, defaultCountryCode = '1') {
	const trimmed = value.trim();
	let digits = trimmed.replace(/\D/g, '');
	if (!digits) return '';
	if (trimmed.startsWith('+')) return digits;
	if (digits.startsWith('00')) return digits.slice(2);
	if (defaultCountryCode === '1' && digits.length === 10) digits = `1${digits}`;
	return digits;
}

/** Two numbers are the same if they match exactly, or one lacks a country code. */
export function samePhone(a: string, b: string) {
	if (!a || !b) return false;
	if (a === b) return true;
	const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
	return shorter.length >= 9 && longer.endsWith(shorter);
}

export function normalizeEmail(value: string) {
	return value
		.trim()
		.replace(/^mailto:/i, '')
		.toLowerCase();
}

export function looksLikeEmail(value: string) {
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim().replace(/^mailto:/i, ''));
}

/** `@Maya.O`, `instagram.com/maya.o/` and `maya.o` are the same handle. */
export function normalizeHandle(value: string) {
	return value
		.trim()
		.replace(/^(https?:\/\/)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\//i, '')
		.replace(/^@/, '')
		.replace(/[/?#].*$/, '')
		.toLowerCase();
}

/** Lowercase, accents removed, punctuation dropped, single spaces. */
export function normalizeName(value: string) {
	return value
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
}

/** Fills phone or email from a bare name when the name is really a number or address. */
export function identityFromLabel(label: string): Identity {
	const value = label.trim();
	if (looksLikeEmail(value)) return { email: normalizeEmail(value) };
	if (/^\+?[\d\s().-]{7,}$/.test(value)) return { phone: normalizePhone(value) };
	return { name: value };
}
