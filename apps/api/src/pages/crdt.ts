import * as Y from 'yjs';
import { getCorsHeaders } from '../http/cors.ts';
import { ApiError } from '../http/errors.ts';
import { readJson } from '../http/json.ts';
import { requireActiveSession } from '../auth/session-store.ts';
import { supabaseRest } from '../supabase/client.ts';
import { assertLinkJsonRequest, getLinkVisitorSession, isPublicSlug, linkRest } from './links.ts';
import type { Env, RequestContext, StoredSession } from '../types.ts';
import { notifyLiveRoom } from './live.ts';

// A page document holds two Y.Text values. `content` is the page text. `title` is a
// custom title, or empty while the title follows the first line of the text.
export const DOC_CONTENT = 'content';
export const DOC_TITLE = 'title';
export const UNTITLED_PAGE = 'Untitled';

const PAGE_DOC_PATH = /^\/pages\/([^/]+)\/doc(?:\/(topic))?$/;
// Large enough for a whole page in any script, so a page can be created in one update.
const MAX_UPDATE_BYTES = 4 * 1024 * 1024;
const MAX_UPDATE_BASE64 = Math.ceil(MAX_UPDATE_BYTES / 3) * 4;
const MAX_PAGE_TEXT_LENGTH = 1_000_000;
const MAX_TITLE_LENGTH = 48;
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
	return PAGE_DOC_PATH.test(path);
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
	const match = PAGE_DOC_PATH.exec(path)!;
	const pageId = decodePageId(match[1]!);
	const action = match[2];
	const active = await requireActiveSession(env, context);
	if (request.method === 'POST') assertAppJsonRequest(request, env);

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
		const record = await loadSeededPageDoc(env, active, pageId, since);
		if (BigInt(since) > BigInt(record.head_seq)) {
			throw new ApiError(409, 'Document cursor is ahead of the server.');
		}
		if (record.role === 'owner') return toClientDoc(record);
		return toRecipientDoc(
			since === '0' ? record : await loadSeededPageDoc(env, active, pageId, '0')
		);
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
		return appendPageUpdate(env, active, pageId, update, clientId, workerKey);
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
	const role = params.get('role') ?? 'view';
	const usernameSlug = params.get('username') ?? '';
	const pageSlug = params.get('page') ?? '';
	if (
		(role !== 'view' && role !== 'edit') ||
		!isPublicSlug(usernameSlug, 32, 3) ||
		!isPublicSlug(pageSlug, 64)
	) {
		throw new ApiError(404, 'Page link not found.');
	}
	const link: PageLinkTarget = { pageId: decodePageId(match[1]!), role, usernameSlug, pageSlug };
	const active = await getLinkVisitorSession(env, context);
	if (request.method === 'POST') assertLinkJsonRequest(request, env);
	if (request.method === 'GET') {
		const since = params.get('since_seq') ?? '0';
		if (!/^(0|[1-9]\d{0,17})$/.test(since)) throw new ApiError(400, 'Invalid document cursor.');
		const record = await loadLinkPageDoc(env, active, link, since);
		if (BigInt(since) > BigInt(record.head_seq))
			throw new ApiError(409, 'Document cursor is ahead of the server.');
		return toRecipientDoc(since === '0' ? record : await loadLinkPageDoc(env, active, link, '0'));
	}
	if (request.method !== 'POST') throw new ApiError(405, 'Method not allowed.');
	if (role !== 'edit') throw new ApiError(403, 'This page link is view only.');
	const workerKey = requireWorkerKey(env);
	const body = await readJson<Record<string, unknown> | null>(request);
	const update = normalizeUpdate(body?.update);
	const clientId = body?.client_id;
	if (typeof clientId !== 'number' || !Number.isSafeInteger(clientId) || clientId < 0) {
		throw new ApiError(400, 'Invalid document client id.');
	}
	const current = await loadLinkPageDoc(env, active, link, '0');
	if (!current.enabled) throw new ApiError(409, 'Page document is not seeded yet.');
	const label = request.headers.get('x-ez-author-label') ?? 'Anonymous';
	if (label.length > 48 || !/^[A-Za-z][A-Za-z -]*$/.test(label))
		throw new ApiError(400, 'Invalid anonymous author name.');
	const doc = decodePageDoc(current);
	applyUpdate(doc, update);
	assertPageShape(doc);
	assertPageSize(doc);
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
				p_author_label: label,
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
	role: 'view' | 'edit';
	usernameSlug: string;
	pageSlug: string;
};

function linkTargetParams(link: PageLinkTarget) {
	return {
		p_page_id: link.pageId,
		p_role: link.role,
		p_username_slug: link.usernameSlug,
		p_page_slug: link.pageSlug
	};
}

function loadLinkPageDoc(
	env: Env,
	active: StoredSession | null,
	link: PageLinkTarget,
	sinceSeq: string
) {
	return linkRest<PageDocRecord>(env, active, '/rpc/get_page_link_doc', {
		method: 'POST',
		schema: 'blank',
		body: {
			...linkTargetParams(link),
			p_since_seq: sinceSeq,
			p_worker_key: env.CRDT_WORKER_KEY
		}
	});
}

/**
 * The page's document from `sinceSeq`, turning a page written before documents existed into
 * one first. Its document is built here, from the server's own text, with the reserved client
 * ID 0, so every device merges onto the same base. View-only recipients cannot store it, so
 * they get the same base built on the fly; it stays identical to the stored one.
 */
async function loadSeededPageDoc(
	env: Env,
	active: StoredSession,
	pageId: string,
	sinceSeq: string
): Promise<PageDocRecord> {
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const record = await loadPageDoc(env, active, pageId, sinceSeq);
		if (record.enabled) return record;
		const seed = encodeBase64(seedFromText(record.title, record.content));
		if (record.role === 'view') {
			return { ...record, head_seq: '0', compacted_seq: '0', snapshot: seed, updates: [] };
		}
		// The RPC re-checks the revision, so text that changed meanwhile is seeded on the retry.
		await supabaseRest(env, active, '/rpc/seed_page_doc', {
			method: 'POST',
			schema: 'blank',
			body: {
				p_page_id: pageId,
				p_expected_revision: record.revision,
				p_state_base64: seed,
				p_worker_key: requireWorkerKey(env)
			}
		});
	}
	throw new ApiError(503, 'Page is changing too quickly to open. Please retry.');
}

export function seedFromText(title: string, content: string) {
	const seed = new Y.Doc({ gc: true });
	seed.clientID = 0;
	seed.transact(() => {
		if (content) seed.getText(DOC_CONTENT).insert(0, content);
		const customTitle = customTitleFor(title, content);
		if (customTitle) seed.getText(DOC_TITLE).insert(0, customTitle);
	});
	return Y.encodeStateAsUpdate(seed);
}

async function appendPageUpdate(
	env: Env,
	active: StoredSession,
	pageId: string,
	update: Uint8Array,
	clientId: number,
	workerKey: string
) {
	const current = await loadSeededPageDoc(env, active, pageId, '0');
	if (current.role === 'view') throw new ApiError(403, 'This page is shared view only.');
	const doc = decodePageDoc(current);
	applyUpdate(doc, update);
	assertPageShape(doc);
	assertPageSize(doc);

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

/** Document writes come only from an allowed app origin, as JSON (so CORS preflights). */
function assertAppJsonRequest(request: Request, env: Env) {
	if (
		request.headers.has('origin') &&
		!getCorsHeaders(request, env).has('access-control-allow-origin')
	) {
		throw new ApiError(403, 'App origin is not allowed.');
	}
	const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
	if (contentType !== 'application/json') throw new ApiError(415, 'Expected a JSON request.');
}

function loadPageDoc(env: Env, active: StoredSession, pageId: string, sinceSeq: string) {
	return supabaseRest<PageDocRecord>(env, active, '/rpc/get_page_doc', {
		method: 'POST',
		schema: 'blank',
		// The database gives anyone but the owner a stored document only with the Worker key.
		body: { p_page_id: pageId, p_since_seq: sinceSeq, p_worker_key: env.CRDT_WORKER_KEY }
	});
}

/**
 * Share recipients and link visitors get the page's current state only. The stored update
 * log still holds text that was typed and then deleted; re-encoding the decoded document
 * leaves it out. `record` must be read from the start of the log.
 */
function toRecipientDoc(record: PageDocRecord) {
	if (!record.enabled) return toClientDoc(record);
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
		doc.getText(DOC_TITLE).length > MAX_TITLE_LENGTH
	) {
		throw new ApiError(413, 'Page is too large to sync.');
	}
}

/** Mirrors ez-blank's derivePageTitle, so server and client agree on automatic titles. */
export function derivePageTitle(content: string) {
	const firstLine = content
		.split('\n')
		.map((line) => line.trim())
		.find((line) => line.length > 0);
	return firstLine ? firstLine.replace(/\s+/g, ' ').slice(0, MAX_TITLE_LENGTH) : UNTITLED_PAGE;
}

export function customTitleFor(title: string, content: string) {
	return !title || title === derivePageTitle(content) ? '' : title.slice(0, MAX_TITLE_LENGTH);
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
