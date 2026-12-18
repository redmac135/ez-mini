import * as Y from 'yjs';
import { ApiError } from '../http/errors.ts';
import { hashLinkKey, linkRest } from './links.ts';
import type { Env, RequestContext, StoredSession } from '../types.ts';

/** Status for a refused update. Not 403: the app reads 403 as "edit access was taken away". */
export const CLIENT_ID_REJECTED_STATUS = 422;

export type UpdateFindings = {
	/** Yjs client ids that gain structs the page document does not hold yet. */
	newClientIds: number[];
	/** Re-sent structs whose text or position differs from the struct the page holds. */
	altered: { client: number; clock: number }[];
};

/**
 * Compares an update with the document it is about to be applied to; call before applying.
 * Yjs ignores structs it already holds, so a re-sent struct with different content would
 * be accepted silently while other peers could end up with the original: that is checked here.
 * A struct the page holds as deleted text or collected garbage matches any re-send of
 * the same length, because an honest peer may re-send text the page has since deleted.
 */
export function inspectUpdate(doc: Y.Doc, update: Uint8Array): UpdateFindings {
	const known = Y.decodeStateVector(Y.encodeStateVector(doc));
	const newClientIds = new Set<number>();
	const altered: UpdateFindings['altered'] = [];
	let structs: ReturnType<typeof Y.decodeUpdate>['structs'];
	try {
		structs = Y.decodeUpdate(update).structs;
	} catch {
		throw new ApiError(400, 'Invalid page document update.');
	}
	for (const struct of structs) {
		if (struct instanceof Y.Skip) continue;
		const { client, clock } = struct.id;
		const held = known.get(client) ?? 0;
		if (clock + struct.length > held) newClientIds.add(client);
		if (clock < held && struct instanceof Y.Item && isAltered(doc, struct, held)) {
			altered.push({ client, clock });
		}
	}
	return { newClientIds: [...newClientIds], altered };
}

function isAltered(doc: Y.Doc, incoming: Y.Item, held: number) {
	const { client, clock: start } = incoming.id;
	if (incoming.content.getRef() !== STRING_CONTENT) return false;
	const text = (incoming.content as Y.ContentString).str;
	const end = Math.min(incoming.id.clock + incoming.length, held);
	let position = start;
	while (position < end) {
		let existing: Y.AbstractStruct;
		try {
			existing = Y.getItem(doc.store, Y.createID(client, position));
		} catch {
			return true;
		}
		const count = Math.min(existing.id.clock + existing.length, end) - position;
		if (existing instanceof Y.Item && existing.content.getRef() === STRING_CONTENT) {
			const offset = position - existing.id.clock;
			const heldText = (existing.content as Y.ContentString).str.slice(offset, offset + count);
			if (heldText !== text.slice(position - start, position - start + count)) return true;
		}
		if (existing instanceof Y.Item && position === start) {
			// A struct the page holds split in two has the earlier half as its implied origin.
			const heldOrigin =
				existing.id.clock === position ? existing.origin : Y.createID(client, position - 1);
			if (!sameId(heldOrigin, incoming.origin)) return true;
			if (existing.id.clock === position && !sameId(existing.rightOrigin, incoming.rightOrigin)) {
				return true;
			}
		}
		position += count;
	}
	return false;
}

// Yjs's content type tag for a string, as written to the wire by ContentString.getRef().
const STRING_CONTENT = 4;

function sameId(a: Y.ID | null, b: Y.ID | null) {
	return a === null || b === null ? a === b : a.client === b.client && a.clock === b.clock;
}

/** The author a page's Yjs client ids are bound to: the account, or an anonymous visitor's device. */
export async function clientIdAuthor(active: StoredSession | null, context: RequestContext) {
	if (active) return `user:${active.userId.toLowerCase()}`;
	return `device:${await hashLinkKey(`blank-client-id-author:${context.deviceId}`)}`;
}

export function clientIdsEnforced(env: Env) {
	return env.CLIENT_ID_BINDING === 'enforce';
}

/**
 * Binds the update's new Yjs client ids to its author and refuses (in enforce mode) or logs
 * (otherwise) an update that reuses another author's ids or alters a struct the page holds.
 * Call after the update has passed every other check and before it is stored.
 * An id's first author is recorded by the database in one atomic insert.
 */
export async function bindClientIds(
	env: Env,
	input: {
		pageId: string;
		author: string;
		findings: UpdateFindings;
		workerKey: string;
		/** The signed-in session, or null for an anonymous link visitor. */
		session: StoredSession | null;
	}
) {
	const enforce = clientIdsEnforced(env);
	const { pageId, author, findings } = input;
	if (findings.altered.length > 0) {
		console.warn(
			JSON.stringify({
				event: 'page-update-altered-structs',
				mode: enforce ? 'enforce' : 'log',
				pageId,
				structs: findings.altered.slice(0, 10)
			})
		);
		if (enforce) throw rejection();
	}
	if (findings.newClientIds.length === 0) return;
	const claim = {
		method: 'POST',
		schema: 'blank',
		body: {
			p_page_id: pageId,
			p_author_key: author,
			p_client_ids: findings.newClientIds,
			p_worker_key: input.workerKey
		}
	};
	let conflicts: number[];
	try {
		const result = await linkRest<{ conflicts: number[] }>(
			env,
			input.session,
			'/rpc/claim_page_doc_client_ids',
			claim
		);
		if (!Array.isArray(result?.conflicts))
			throw new ApiError(502, 'Unexpected client id claim answer.');
		conflicts = result.conflicts;
	} catch (error) {
		// Until the migration is applied, log-only mode must not stop honest edits.
		if (enforce || !(error instanceof ApiError) || error.status === 401) throw error;
		console.warn(
			JSON.stringify({ event: 'page-client-id-claim-failed', pageId, status: error.status })
		);
		return;
	}
	if (conflicts.length === 0) return;
	console.warn(
		JSON.stringify({
			event: 'page-update-foreign-client-ids',
			mode: enforce ? 'enforce' : 'log',
			pageId,
			clientIds: conflicts.slice(0, 10)
		})
	);
	if (enforce) throw rejection();
}

function rejection() {
	return new ApiError(
		CLIENT_ID_REJECTED_STATUS,
		'This update reuses document identifiers that belong to another author.',
		{ code: 'client_id_conflict' }
	);
}
