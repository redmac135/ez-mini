import * as Y from 'yjs';
import { ANONYMOUS_FRUITS } from '../../../../packages/editor/src/basic/anonymous-author.ts';
import {
	derivePageTitle,
	MAX_TITLE_LENGTH
} from '../../../../packages/editor/src/basic/page-title.ts';

export {
	derivePageTitle,
	UNTITLED_PAGE
} from '../../../../packages/editor/src/basic/page-title.ts';
import { ApiError } from '../http/errors.ts';
import { readJson } from '../http/json.ts';
import { requireActiveSession } from '../auth/session-store.ts';
import { supabaseRest } from '../supabase/client.ts';
import { getLinkVisitorSession, linkRest, readLinkKeyHash, readVanityRoute } from './links.ts';
import type { Env, RequestContext, StoredSession } from '../types.ts';
import { notifyLiveRoom } from './live.ts';
import { bindClientIds, clientIdAuthor, inspectUpdate } from './client-ids.ts';

// A page document holds two Y.Text values. `content` is the page text. `title` is a
// custom title, or empty while the title follows the first meaningful line of the text.
export const DOC_CONTENT = 'content';
export const DOC_TITLE = 'title';

const PAGE_DOC_PATH = /^\/pages\/([^/]+)\/doc(?:\/(topic))?$/;
// Large enough for a whole page in any script, so a page can be created in one update.
const MAX_UPDATE_BYTES = 4 * 1024 * 1024;
const MAX_UPDATE_BASE64 = Math.ceil(MAX_UPDATE_BYTES / 3) * 4;
const MAX_PAGE_TEXT_LENGTH = 1_000_000;
// A custom title is set by replacing the whole title text, so two people renaming a page at
// once merge into both titles side by side. That is a normal merge, not an oversized page:
// the stored title is clipped to MAX_TITLE_LENGTH when it is projected, and this bound only
// stops a client from filling the title with junk.
const MAX_TITLE_TEXT_LENGTH = 4_096;
const COMPACT_UPDATE_COUNT = 200;
const COMPACT_LOG_BYTES = 256 * 1024;
const PROJECTION_ATTEMPTS = 4;

type PageDocUpdate = { seq: string; update: string };
type PageDocRecord = {
	page_id: string;
	owner_id?: string;
	role: 'owner' | 'edit' | 'view';
	enabled: boolean;
	revision: number;
	title: string;
	content: string;
	head_seq: string;
	compacted_seq: string;
	snapshot: string | null;
	updates: PageDocUpdate[];
};

export function isPageDocPath(path: string) {
	return PAGE_DOC_PATH.test(path) || path === PAGE_DOCS_PATH;
}

const PAGE_DOCS_PATH = '/pages/docs';
/** Pages one `POST /pages/docs` may name. The device sends a long list in several batches. */
export const MAX_BATCH_PAGES = 50;
/**
 * Document bytes the database reads for one batch before it defers the rest. Keeps one answer
 * small enough to arrive quickly and to fit the Worker's memory, whatever the pages hold.
 */
const MAX_BATCH_BYTES = 4 * 1024 * 1024;
/** A Yjs state vector is a few bytes per writer; this bounds a hostile one. */
const MAX_STATE_VECTOR_BASE64 = 64 * 1024;

type BatchRecord =
	| { page_id: string; missing: true }
	| { page_id: string; deferred: true }
	| { page_id: string; role: PageDocRecord['role']; head_seq: string; ahead: true }
	| (Pick<PageDocRecord, 'page_id' | 'role' | 'head_seq' | 'compacted_seq' | 'snapshot'> & {
			updates: PageDocUpdate[];
	  });

/** One page in a batch answer. `update` is one Yjs update holding everything the device lacks. */
export type BatchDoc =
	| { id: string; missing: true }
	| { id: string; deferred: true }
	| { id: string; ahead: true }
	| { id: string; single: true }
	| { id: string; role: PageDocRecord['role']; head_seq: string; update: string | null };

/**
 * `POST /pages/docs`: many pages' documents in one round trip, for a device catching up.
 *
 * The device names each page with its log position and, when it already holds some of the
 * page, its Yjs state vector. Each answer is a single update: the stored snapshot and log merged
 * into one, cut down to what the state vector says the device is missing. So a device that is
 * far behind downloads each page's current state once, not its history one update at a time.
 *
 * The owner's answer is merged without building the document, which keeps a large batch cheap.
 * Anyone else gets the page's current state re-encoded, without text that was typed and then
 * deleted, exactly as `GET /pages/:id/doc` gives them.
 */
async function handlePageDocsBatch(request: Request, env: Env, active: StoredSession) {
	if (request.method !== 'POST') throw new ApiError(405, 'Method not allowed.');
	const body = await readJson<{ pages?: unknown } | null>(request);
	const requested = readBatchRequest(body?.pages);
	if (requested.length === 0) return { pages: [] };
	const answer = await supabaseRest<{ pages: BatchRecord[] }>(env, active, '/rpc/get_page_docs', {
		method: 'POST',
		schema: 'blank',
		body: {
			p_pages: requested.map(({ id, since }) => ({ id, since_seq: since })),
			p_worker_key: env.CRDT_WORKER_KEY ?? null,
			p_max_bytes: MAX_BATCH_BYTES
		}
	});
	const vectors = new Map(requested.map((page) => [page.id, page.stateVector]));
	const pages: BatchDoc[] = [];
	for (const record of answer?.pages ?? []) {
		const id = record.page_id;
		if ('missing' in record) pages.push({ id, missing: true });
		else if ('deferred' in record) pages.push({ id, deferred: true });
		else if ('ahead' in record) pages.push({ id, ahead: true });
		else pages.push(batchDoc(record, vectors.get(id) ?? null));
	}
	return { pages };
}

function readBatchRequest(value: unknown) {
	if (!Array.isArray(value) || value.length > MAX_BATCH_PAGES) {
		throw new ApiError(400, 'Invalid page list.');
	}
	return value.map((entry) => {
		if (!entry || typeof entry !== 'object') throw new ApiError(400, 'Invalid page list.');
		const { id, since_seq: since = '0', state_vector: vector } = entry as Record<string, unknown>;
		if (typeof since !== 'string' || !/^(0|[1-9]\d{0,17})$/.test(since)) {
			throw new ApiError(400, 'Invalid document cursor.');
		}
		let stateVector: Uint8Array | null = null;
		if (vector !== undefined && vector !== null) {
			if (
				typeof vector !== 'string' ||
				vector.length > MAX_STATE_VECTOR_BASE64 ||
				vector.length % 4 !== 0 ||
				!/^[A-Za-z0-9+/]*={0,2}$/.test(vector)
			) {
				throw new ApiError(400, 'Invalid state vector.');
			}
			stateVector = decodeBase64(vector);
		}
		return { id: decodePageId(typeof id === 'string' ? id : ''), since, stateVector };
	});
}

function batchDoc(
	record: Extract<BatchRecord, { updates: PageDocUpdate[] }>,
	stateVector: Uint8Array | null
): BatchDoc {
	const base = { id: record.page_id, role: record.role, head_seq: record.head_seq };
	try {
		if (record.role !== 'owner') {
			// The record was read from the start; send the current state, minus what the device has.
			const doc = decodePageDoc({ ...record, enabled: true } as PageDocRecord);
			const state = stateVector
				? Y.encodeStateAsUpdate(doc, stateVector)
				: Y.encodeStateAsUpdate(doc);
			return { ...base, update: encodeBase64(state) };
		}
		const parts = [
			...(record.snapshot ? [decodeBase64(record.snapshot)] : []),
			...record.updates.map((entry) => decodeBase64(entry.update))
		];
		if (parts.length === 0) return { ...base, update: null };
		let merged = parts.length === 1 ? parts[0]! : Y.mergeUpdates(parts);
		// Only a snapshot can repeat what the device has; the log after its cursor never does.
		if (stateVector && record.snapshot) merged = Y.diffUpdate(merged, stateVector);
		return { ...base, update: encodeBase64(merged) };
	} catch {
		// A stored update Yjs cannot merge. The single-page read sends the entries as stored and
		// the device skips the bad one, as it always has, so the device reads this page alone.
		return { id: record.page_id, single: true };
	}
}

/**
 * Routes for a page's Yjs document. The browser authenticates with its session cookie;
 * every access check happens in the security-definer RPCs as that account. Writes also
 * carry CRDT_WORKER_KEY in the RPC body, so only bytes this Worker validated are stored.
 */
export async function handlePageDocs(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string
) {
	if (path === PAGE_DOCS_PATH) {
		return handlePageDocsBatch(request, env, await requireActiveSession(env, context));
	}
	const match = PAGE_DOC_PATH.exec(path)!;
	const pageId = decodePageId(match[1]!);
	const action = match[2];
	const active = await requireActiveSession(env, context);
	if (action === 'topic') {
		if (request.method !== 'GET') throw new ApiError(405, 'Method not allowed.');
		if (!env.CRDT_TOPIC_SECRET) throw new ApiError(404, 'Live updates are not configured.');
		// Authorize first. A topic only names a content-free doorbell, but it should still
		// be given only to accounts that can read the page.
		await loadPageDoc(env, active, pageId, '0');
		return { topic: await pageTopic(env.CRDT_TOPIC_SECRET, pageId) };
	}

	if (request.method === 'GET') {
		const since = new URL(request.url).searchParams.get('since_seq') ?? '0';
		if (!/^(0|[1-9]\d{0,17})$/.test(since)) throw new ApiError(400, 'Invalid document cursor.');
		const record = await loadPageDoc(env, active, pageId, since);
		if (BigInt(since) > BigInt(record.head_seq)) {
			throw new ApiError(409, 'Document cursor is ahead of the server.');
		}
		if (record.role === 'owner') return toClientDoc(record);
		return toRecipientDoc(since === '0' ? record : await loadPageDoc(env, active, pageId, '0'));
	}

	if (request.method === 'POST') {
		const body = await readJson<Record<string, unknown> | null>(request);
		const update = normalizeUpdate(body?.update);
		const clientId = body?.client_id;
		if (typeof clientId !== 'number' || !Number.isSafeInteger(clientId) || clientId < 0) {
			throw new ApiError(400, 'Invalid document client id.');
		}
		const workerKey = requireWorkerKey(env);
		// A page this device created is created on the server by its first update.
		if (body?.create === true) {
			const createdAt = body.created_at;
			if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
				throw new ApiError(400, 'Page created_at is required.');
			}
			await supabaseRest(env, active, '/rpc/create_page_doc', {
				method: 'POST',
				schema: 'blank',
				body: { p_page_id: pageId, p_created_at: createdAt, p_worker_key: workerKey }
			});
		}
		return appendPageUpdate(env, active, context, pageId, update, clientId, workerKey);
	}

	throw new ApiError(405, 'Method not allowed.');
}

/** CRDT document access for an explicitly published vanity URL, including anonymous visitors. */
export async function handlePageLinkDocs(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string
) {
	const match = /^\/links\/([^/]+)\/doc$/.exec(path);
	if (!match) throw new ApiError(404, 'Not found.');
	const params = new URL(request.url).searchParams;
	const route = readVanityRoute(params);
	const keyHash = await readLinkKeyHash(request);
	if (!route && !keyHash) throw new ApiError(404, 'Page link not found.');
	const link: PageLinkTarget = {
		pageId: decodePageId(match[1]!),
		usernameSlug: route?.username ?? null,
		pageSlug: route?.page ?? null,
		keyHash
	};
	const active = await getLinkVisitorSession(env, context);
	if (request.method === 'GET') {
		const since = params.get('since_seq') ?? '0';
		if (!/^(0|[1-9]\d{0,17})$/.test(since)) throw new ApiError(400, 'Invalid document cursor.');
		const record = await loadLinkPageDoc(env, active, link, since);
		if (BigInt(since) > BigInt(record.head_seq))
			throw new ApiError(409, 'Document cursor is ahead of the server.');
		return toRecipientDoc(since === '0' ? record : await loadLinkPageDoc(env, active, link, '0'));
	}
	if (request.method !== 'POST') throw new ApiError(405, 'Method not allowed.');
	const workerKey = requireWorkerKey(env);
	const body = await readJson<Record<string, unknown> | null>(request);
	const update = normalizeUpdate(body?.update);
	const clientId = body?.client_id;
	if (typeof clientId !== 'number' || !Number.isSafeInteger(clientId) || clientId < 0) {
		throw new ApiError(400, 'Invalid document client id.');
	}
	const current = await loadLinkPageDoc(env, active, link, '0');
	// The role comes from the database's answer for this key, never from the request.
	if (current.role !== 'edit') throw new ApiError(403, 'This page link is view only.');
	const label = request.headers.get('x-ez-author-label') ?? 'Anonymous';
	if (
		label !== 'Anonymous' &&
		label !== 'Account user' &&
		!(ANONYMOUS_FRUITS as readonly string[]).includes(label)
	) {
		throw new ApiError(400, 'Invalid anonymous author name.');
	}
	const anonymousLabel =
		label === 'Anonymous' || label === 'Account user' ? 'Anonymous' : `Anonymous ${label}`;
	const doc = decodePageDoc(current);
	const findings = inspectUpdate(doc, update);
	applyUpdate(doc, update);
	assertPageShape(doc);
	assertPageSize(doc);
	await bindClientIds(env, {
		pageId: link.pageId,
		author: await clientIdAuthor(active, context),
		findings,
		workerKey,
		session: active
	});
	const appended = await linkRest<{ seq: string; revision: number }>(
		env,
		active,
		'/rpc/append_page_link_update',
		{
			method: 'POST',
			schema: 'blank',
			body: {
				...linkTargetParams(link),
				p_update_base64: encodeBase64(update),
				p_client_id: clientId,
				p_author_label: anonymousLabel,
				p_worker_key: workerKey
			}
		}
	);
	await notifyLiveRoom(env, link.pageId, {
		type: 'update',
		seq: appended.seq,
		update: encodeBase64(update)
	});
	let revision = appended.revision;
	try {
		revision = (await projectPageLinkDoc(env, active, link, appended.seq, doc, current, workerKey))
			.revision;
	} catch (error) {
		if (!(error instanceof ApiError) || error.status === 401) throw error;
	}
	return { seq: appended.seq, revision };
}

async function projectPageLinkDoc(
	env: Env,
	active: StoredSession | null,
	link: PageLinkTarget,
	appendedSeq: string,
	appendedDoc: Y.Doc,
	beforeAppend: PageDocRecord,
	workerKey: string
) {
	let head = appendedSeq;
	let doc = BigInt(appendedSeq) === BigInt(beforeAppend.head_seq) + 1n ? appendedDoc : null;
	let record = beforeAppend;
	for (let attempt = 0; attempt < PROJECTION_ATTEMPTS; attempt += 1) {
		if (!doc) {
			record = await loadLinkPageDoc(env, active, link, '0');
			head = record.head_seq;
			doc = decodePageDoc(record);
		}
		const content = doc.getText(DOC_CONTENT).toString();
		const projection = await linkRest<{
			retry: boolean;
			head_seq: string;
			revision: number;
		}>(env, active, '/rpc/project_page_link_doc', {
			method: 'POST',
			schema: 'blank',
			body: {
				...linkTargetParams(link),
				p_expected_head: head,
				p_content: content,
				p_title: projectedTitle(doc.getText(DOC_TITLE).toString(), content),
				p_worker_key: workerKey
			}
		});
		if (!projection.retry) {
			await maybeCompactPageLink(env, active, link, head, doc, record, workerKey);
			return projection;
		}
		doc = null;
	}
	throw new ApiError(503, 'Page is changing too quickly to save. Please retry.');
}

async function maybeCompactPageLink(
	env: Env,
	active: StoredSession | null,
	link: PageLinkTarget,
	head: string,
	doc: Y.Doc,
	record: PageDocRecord,
	workerKey: string
) {
	const pending = BigInt(head) - BigInt(record.compacted_seq);
	const logBytes = record.updates.reduce((total, item) => total + (item.update.length * 3) / 4, 0);
	if (pending <= BigInt(COMPACT_UPDATE_COUNT) && logBytes < COMPACT_LOG_BYTES) return;
	await linkRest(env, active, '/rpc/compact_page_link_doc', {
		method: 'POST',
		schema: 'blank',
		body: {
			...linkTargetParams(link),
			p_expected_head: head,
			p_state_base64: encodeBase64(Y.encodeStateAsUpdate(doc)),
			p_worker_key: workerKey
		}
	});
}

type PageLinkTarget = {
	pageId: string;
	usernameSlug: string | null;
	pageSlug: string | null;
	keyHash: string | null;
};

function linkTargetParams(link: PageLinkTarget) {
	return {
		p_page_id: link.pageId,
		p_username_slug: link.usernameSlug,
		p_page_slug: link.pageSlug,
		p_key_hash: link.keyHash
	};
}

async function loadLinkPageDoc(
	env: Env,
	active: StoredSession | null,
	link: PageLinkTarget,
	sinceSeq: string
) {
	return withDocument(
		await linkRest<PageDocRecord>(env, active, '/rpc/get_page_link_doc', {
			method: 'POST',
			schema: 'blank',
			body: {
				...linkTargetParams(link),
				p_since_seq: sinceSeq,
				p_worker_key: env.CRDT_WORKER_KEY
			}
		})
	);
}

async function appendPageUpdate(
	env: Env,
	active: StoredSession,
	context: RequestContext,
	pageId: string,
	update: Uint8Array,
	clientId: number,
	workerKey: string
) {
	const current = await loadPageDoc(env, active, pageId, '0');
	if (current.role === 'view') throw new ApiError(403, 'This page is shared view only.');
	const doc = decodePageDoc(current);
	const findings = inspectUpdate(doc, update);
	applyUpdate(doc, update);
	assertPageShape(doc);
	assertPageSize(doc);
	await bindClientIds(env, {
		pageId,
		author: await clientIdAuthor(active, context),
		findings,
		workerKey,
		session: active
	});

	const topic = env.CRDT_TOPIC_SECRET ? await pageTopic(env.CRDT_TOPIC_SECRET, pageId) : null;
	const appended = await supabaseRest<{ seq: string; revision: number }>(
		env,
		active,
		'/rpc/append_page_update',
		{
			method: 'POST',
			schema: 'blank',
			body: {
				p_page_id: pageId,
				p_update_base64: encodeBase64(update),
				p_client_id: clientId,
				p_topic: topic,
				p_worker_key: workerKey
			}
		}
	);

	// Collaborators on the page get the validated update right away. It is already
	// durable; a client that misses this notice pulls it on its next sync.
	await notifyLiveRoom(env, pageId, {
		type: 'update',
		seq: appended.seq,
		update: encodeBase64(update)
	});

	// The projection is best effort: the update is already durable, and the next
	// append or projection repairs the plain-text copy.
	let revision = appended.revision;
	try {
		const projected = await projectPageDoc(
			env,
			active,
			pageId,
			appended.seq,
			doc,
			current,
			workerKey
		);
		revision = projected.revision;
	} catch (error) {
		if (!(error instanceof ApiError) || error.status === 401) throw error;
	}
	return { seq: appended.seq, revision };
}

async function projectPageDoc(
	env: Env,
	active: StoredSession,
	pageId: string,
	appendedSeq: string,
	appendedDoc: Y.Doc,
	beforeAppend: PageDocRecord,
	workerKey: string
) {
	// When nothing else was appended meanwhile, the validated document is exactly the
	// new head. Otherwise reload and retry until the head stops moving.
	let head = appendedSeq;
	let doc = BigInt(appendedSeq) === BigInt(beforeAppend.head_seq) + 1n ? appendedDoc : null;
	let record = beforeAppend;
	for (let attempt = 0; attempt < PROJECTION_ATTEMPTS; attempt += 1) {
		if (!doc) {
			record = await loadPageDoc(env, active, pageId, '0');
			head = record.head_seq;
			doc = decodePageDoc(record);
		}
		const content = doc.getText(DOC_CONTENT).toString();
		const projection = await supabaseRest<{ retry: boolean; head_seq: string; revision: number }>(
			env,
			active,
			'/rpc/project_page_doc',
			{
				method: 'POST',
				schema: 'blank',
				body: {
					p_page_id: pageId,
					p_expected_head: head,
					p_content: content,
					p_title: projectedTitle(doc.getText(DOC_TITLE).toString(), content),
					p_worker_key: workerKey
				}
			}
		);
		if (!projection.retry) {
			await maybeCompact(env, active, pageId, head, doc, record, workerKey);
			return projection;
		}
		doc = null;
	}
	throw new ApiError(503, 'Page is changing too quickly to save. Please retry.');
}

async function maybeCompact(
	env: Env,
	active: StoredSession,
	pageId: string,
	head: string,
	doc: Y.Doc,
	record: PageDocRecord,
	workerKey: string
) {
	const pending = BigInt(head) - BigInt(record.compacted_seq);
	const logBytes = record.updates.reduce((total, item) => total + (item.update.length * 3) / 4, 0);
	if (pending <= BigInt(COMPACT_UPDATE_COUNT) && logBytes < COMPACT_LOG_BYTES) return;
	await supabaseRest(env, active, '/rpc/compact_page_doc', {
		method: 'POST',
		schema: 'blank',
		body: {
			p_page_id: pageId,
			p_expected_head: head,
			p_state_base64: encodeBase64(Y.encodeStateAsUpdate(doc)),
			p_worker_key: workerKey
		}
	});
}

function requireWorkerKey(env: Env) {
	if (!env.CRDT_WORKER_KEY) throw new ApiError(503, 'Page documents are not configured.');
	return env.CRDT_WORKER_KEY;
}

async function loadPageDoc(env: Env, active: StoredSession, pageId: string, sinceSeq: string) {
	return withDocument(
		await supabaseRest<PageDocRecord>(env, active, '/rpc/get_page_doc', {
			method: 'POST',
			schema: 'blank',
			// The database gives anyone but the owner a stored document only with the Worker key.
			body: { p_page_id: pageId, p_since_seq: sinceSeq, p_worker_key: env.CRDT_WORKER_KEY }
		})
	);
}

/** A page written before documents existed has no document and is treated as missing. */
function withDocument(record: PageDocRecord) {
	if (!record.enabled) throw new ApiError(404, 'Page not found.');
	return record;
}

/**
 * Share recipients and link visitors get the page's current state only. The stored update
 * log still holds text that was typed and then deleted; re-encoding the decoded document
 * leaves it out. `record` must be read from the start of the log.
 */
function toRecipientDoc(record: PageDocRecord) {
	const state = encodeBase64(Y.encodeStateAsUpdate(decodePageDoc(record)));
	return toClientDoc({ ...record, snapshot: state, updates: [] });
}

/** The browser gets document bytes, never the projection it could derive itself. */
function toClientDoc(record: PageDocRecord) {
	return {
		page_id: record.page_id,
		...(record.owner_id ? { owner_id: record.owner_id } : {}),
		role: record.role,
		enabled: record.enabled,
		revision: record.revision,
		head_seq: record.head_seq,
		compacted_seq: record.compacted_seq,
		snapshot: record.snapshot,
		updates: record.updates.map(({ seq, update }) => ({ seq, update }))
	};
}

/** Decodes a stored document. A bad snapshot fails; a bad logged update is skipped. */
function decodePageDoc(record: PageDocRecord) {
	const doc = new Y.Doc({ gc: true });
	if (record.snapshot) applyUpdate(doc, decodeBase64(record.snapshot));
	let invalid = 0;
	for (const update of record.updates) {
		try {
			Y.applyUpdate(doc, decodeBase64(update.update));
		} catch {
			invalid += 1;
		}
	}
	if (invalid > 0) {
		console.warn(`Skipped ${invalid} invalid update(s) in page document ${record.page_id}.`);
	}
	return doc;
}

function applyUpdate(doc: Y.Doc, update: Uint8Array) {
	try {
		Y.applyUpdate(doc, update);
	} catch {
		throw new ApiError(400, 'Invalid page document update.');
	}
}

function normalizeUpdate(value: unknown) {
	if (typeof value !== 'string' || value.length === 0) {
		throw new ApiError(400, 'Invalid page document update.');
	}
	if (value.length > MAX_UPDATE_BASE64) throw new ApiError(413, 'Page update is too large.');
	if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
		throw new ApiError(400, 'Invalid page document update.');
	}
	const bytes = decodeBase64(value);
	if (bytes.byteLength > MAX_UPDATE_BYTES) throw new ApiError(413, 'Page update is too large.');
	return bytes;
}

/** A page document holds only the plain `content` and `title` texts. */
function assertPageShape(doc: Y.Doc) {
	for (const name of doc.share.keys()) {
		if (name !== DOC_CONTENT && name !== DOC_TITLE) {
			throw new ApiError(400, 'Invalid page document update.');
		}
	}
	for (const name of [DOC_CONTENT, DOC_TITLE]) {
		const text = doc.getText(name);
		if (
			text._map.size > 0 ||
			text.toDelta().some((op: { insert?: unknown; attributes?: unknown }) => {
				return typeof op.insert !== 'string' || op.attributes !== undefined;
			})
		) {
			throw new ApiError(400, 'Invalid page document update.');
		}
	}
}

function assertPageSize(doc: Y.Doc) {
	if (
		doc.getText(DOC_CONTENT).length > MAX_PAGE_TEXT_LENGTH ||
		doc.getText(DOC_TITLE).length > MAX_TITLE_TEXT_LENGTH
	) {
		throw new ApiError(413, 'Page is too large to sync.');
	}
}

export function projectedTitle(customTitle: string, content: string) {
	return customTitle.trim().slice(0, MAX_TITLE_LENGTH) || derivePageTitle(content);
}

function decodePageId(value: string) {
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
		throw new ApiError(400, 'Invalid page id.');
	}
	return value.toLowerCase();
}

function encodeBase64(value: Uint8Array) {
	let binary = '';
	for (let offset = 0; offset < value.length; offset += 0x8000) {
		binary += String.fromCharCode(...value.subarray(offset, offset + 0x8000));
	}
	return btoa(binary);
}

function decodeBase64(value: string) {
	const binary = atob(value);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** A per-page doorbell topic. It is a capability for timing metadata only. */
export async function pageTopic(secret: string, pageId: string) {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const digest = new Uint8Array(
		await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`blank-page:${pageId}`))
	);
	return `blank:p:${encodeBase64(digest.subarray(0, 24)).replace(/\+/g, '-').replace(/\//g, '_')}`;
}
