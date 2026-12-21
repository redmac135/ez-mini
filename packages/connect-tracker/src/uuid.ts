import { createHash } from 'node:crypto';

/** Fixed namespace for connect-tracker ids, so the same chat always gets the same record id. */
export const TRACKER_NAMESPACE = '6f2b7c1e-4d0a-5b8e-9c3f-1a2b3c4d5e6f';

/** RFC 9562 version 5 UUID (SHA-1, name-based). */
export function uuidV5(name: string, namespace = TRACKER_NAMESPACE) {
	const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
	const hash = createHash('sha1').update(ns).update(name, 'utf8').digest();
	const bytes = hash.subarray(0, 16);
	bytes[6] = (bytes[6]! & 0x0f) | 0x50;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	const hex = bytes.toString('hex');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
