import { PUBLIC_EZ_API_URL } from '$env/static/public';
import { configureAuth, createApiError } from '@ez/auth';
import { createApiPhotoTransport, createPhotoLibrary } from '@ez/media';
import { CLIENT_HEADER, CLIENT_PROTOCOL_HEADER, clientVersionHeaders } from '@ez/version';
import { NATIVE } from '$lib/native';
import { createNativeFetch } from '$lib/native/fetch';
import type { PageLinkSharingApi, PageSharingApi } from '$lib/editor/sharing';
import type { PageLink } from '$lib/blank/local-store';
import type { AccountApi, DocApi } from '$lib/blank/sync';

const apiUrl = PUBLIC_EZ_API_URL.trim();
const API_FETCH_TIMEOUT_MS = 8000;

if (!apiUrl) {
	throw new Error('PUBLIC_EZ_API_URL is required.');
}

const send = NATIVE ? createNativeFetch(apiUrl.replace(/\/+$/, '')) : fetch;

export const auth = configureAuth({
	apiUrl,
	fetch: fetchWithTimeout,
	headers: clientVersionHeaders('blank'),
	publicUsername: true
});

const SESSION_HEADER = 'x-ez-session';

// The account this tab is showing. The API's active-session cookie is shared by every tab and
// can lag behind a switch made while offline, so account requests name their own session.
let activeSessionId: string | null = null;

export function setActiveSession(sessionId: string | null) {
	activeSessionId = sessionId;
}

const sessionHeaders = (sessionId: string | null): Record<string, string> =>
	sessionId ? { [SESSION_HEADER]: sessionId } : {};

const sharesPath = (pageId: string) => `/pages/${encodeURIComponent(pageId)}/shares`;

export const pageSharingApi: PageSharingApi = {
	lookup(email, signal) {
		return sharingRequest('/pages/shares/lookup', 'POST', { email }, signal);
	},
	list(pageId, signal) {
		return sharingRequest(sharesPath(pageId), 'GET', undefined, signal);
	},
	grant(pageId, email, role, signal) {
		return sharingRequest(sharesPath(pageId), 'PUT', { email, role }, signal);
	},
	invite(pageId, email, role, signal) {
		return sharingRequest(
			`/pages/${encodeURIComponent(pageId)}/invitations`,
			'POST',
			{ email, role },
			signal
		);
	},
	remove(pageId, email, signal) {
		return sharingRequest(
			`${sharesPath(pageId)}/${encodeURIComponent(email)}`,
			'DELETE',
			undefined,
			signal
		);
	}
};

const pageDocPath = (pageId: string) => `/pages/${encodeURIComponent(pageId)}/doc`;

const pageLinksPath = (pageId: string) => `/pages/${encodeURIComponent(pageId)}/links`;
const pageSlugPath = (pageId: string) => `/pages/${encodeURIComponent(pageId)}/slug`;

export const pageLinkSharingApi: PageLinkSharingApi = {
	listLinks(pageId, signal) {
		return sharingRequest(pageLinksPath(pageId), 'GET', undefined, signal);
	},
	setPublicLevel(pageId, level, signal) {
		return sharingRequest(`${pageLinksPath(pageId)}/public`, 'PUT', { level }, signal);
	},
	createLink(pageId, role, label, signal) {
		return sharingRequest(pageLinksPath(pageId), 'POST', { role, label }, signal);
	},
	setLinkRole(pageId, keyId, role, signal) {
		return sharingRequest(
			`${pageLinksPath(pageId)}/${encodeURIComponent(keyId)}`,
			'PATCH',
			{ role },
			signal
		);
	},
	revokeLink(pageId, keyId, signal) {
		return sharingRequest(
			`${pageLinksPath(pageId)}/${encodeURIComponent(keyId)}`,
			'DELETE',
			undefined,
			signal
		);
	},
	getPageSlug(pageId, signal) {
		return sharingRequest(pageSlugPath(pageId), 'GET', undefined, signal);
	},
	checkPageSlug(pageId, slug, signal) {
		return sharingRequest(
			`${pageSlugPath(pageId)}?${new URLSearchParams({ slug })}`,
			'GET',
			undefined,
			signal
		);
	},
	setPageSlug(pageId, slug, signal) {
		return sharingRequest(pageSlugPath(pageId), 'PUT', { slug }, signal);
	}
};

export interface ResolvedPageLink {
	page_id: string;
	role: 'view' | 'edit';
	title: string;
	content: string;
	revision: number;
	updated_at: string;
	crdt_enabled: boolean;
	username_slug: string | null;
	page_slug: string | null;
}

export const pageLinkApi = {
	/** An unlisted link names neither account nor page; a public URL names both. */
	resolve(
		username: string | undefined,
		page: string | undefined,
		key: string | undefined,
		signal?: AbortSignal
	) {
		const params = new URLSearchParams(username && page ? { username, page } : {});
		return linkRequest<ResolvedPageLink>(
			`/links/resolve?${params}`,
			'GET',
			undefined,
			signal,
			undefined,
			key
		);
	},
	/** A page's document through its public URL, as the visitor named `authorLabel`. */
	docs(link: PageLink, authorLabel: () => string): DocApi {
		const [username, page] = (link.path.split('?')[0] ?? '').split('/').filter(Boolean);
		const target: Record<string, string> = username && page ? { username, page } : {};
		return {
			getDoc(pageId, sinceSeq, signal) {
				const params = new URLSearchParams({ ...target, since_seq: sinceSeq });
				return linkRequest(
					`/links/${encodeURIComponent(pageId)}/doc?${params}`,
					'GET',
					undefined,
					signal,
					undefined,
					link.key
				);
			},
			pushDoc(pageId, body, signal) {
				const { update, client_id } = body;
				return linkRequest(
					`/links/${encodeURIComponent(pageId)}/doc?${new URLSearchParams(target)}`,
					'POST',
					{ update, client_id },
					signal,
					authorLabel(),
					link.key
				);
			}
		};
	}
};

/** The page API acting as one signed-in session of this device. */
export function accountApi(sessionId: string): AccountApi {
	const request = <T>(path: string, method: string, data: unknown, signal?: AbortSignal) =>
		sharingRequest<T>(path, method, data, signal, sessionId);
	return {
		feed: (since, signal) =>
			request(
				`/pages/feed${since === null ? '' : `?${new URLSearchParams({ since })}`}`,
				'GET',
				undefined,
				signal
			),
		shared: (signal) => request('/pages/shared', 'GET', undefined, signal),
		getDoc: (pageId, sinceSeq, signal) =>
			request(
				`${pageDocPath(pageId)}?${new URLSearchParams({ since_seq: sinceSeq })}`,
				'GET',
				undefined,
				signal
			),
		pushDoc: (pageId, body, signal) => request(pageDocPath(pageId), 'POST', body, signal),
		getDocs: (pages, signal) => request('/pages/docs', 'POST', { pages }, signal),
		deletePage: (pageId, signal) =>
			request(`/pages/${encodeURIComponent(pageId)}`, 'DELETE', undefined, signal),
		listFolders: (since, signal) =>
			request(
				`/folders${since === null ? '' : `?${new URLSearchParams({ since })}`}`,
				'GET',
				undefined,
				signal
			),
		putFolder: (body, signal) => request('/folders', 'POST', body, signal)
	};
}

/**
 * The page's live room. A browser cannot set headers on a WebSocket, so the version claims
 * the other requests send as headers travel as query parameters; cookies authenticate it.
 */
export function pageLiveUrl(pageId: string) {
	const url = new URL(`${apiUrl.replace(/\/+$/, '')}/pages/${encodeURIComponent(pageId)}/live`);
	url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
	const version = clientVersionHeaders('blank');
	url.searchParams.set('client', version[CLIENT_HEADER]!);
	url.searchParams.set('protocol', version[CLIENT_PROTOCOL_HEADER]!);
	return url.toString();
}

/** The page's live-update topic, or null when the API has live updates turned off. */
export async function getPageDocTopic(pageId: string, signal?: AbortSignal) {
	const response = await auth.authFetch(`${pageDocPath(pageId)}/topic`, {
		headers: sessionHeaders(activeSessionId),
		signal
	});
	if (response.status === 404) return null;
	const body = await readJson<{ topic?: unknown }>(response);
	return typeof body.topic === 'string' ? body.topic : null;
}

async function linkRequest<T>(
	path: string,
	method: string,
	data: unknown,
	signal?: AbortSignal,
	authorLabel?: string,
	linkKey?: string
): Promise<T> {
	return readJson(
		await auth.authFetch(path, {
			method,
			headers: {
				...(authorLabel ? { 'x-ez-author-label': authorLabel } : {}),
				...(linkKey ? { 'x-ez-link-key': linkKey } : {}),
				...(data ? { 'content-type': 'application/json' } : {})
			},
			body: data ? JSON.stringify(data) : undefined,
			signal
		})
	);
}

async function sharingRequest<T>(
	path: string,
	method: string,
	data: unknown,
	signal?: AbortSignal,
	sessionId: string | null = activeSessionId
): Promise<T> {
	return readJson(
		await auth.authFetch(path, {
			method,
			headers: {
				...(data ? { 'content-type': 'application/json' } : {}),
				...sessionHeaders(sessionId)
			},
			body: data ? JSON.stringify(data) : undefined,
			signal
		})
	);
}

async function readJson<T>(response: Response): Promise<T> {
	const body = (await response.json().catch(() => null)) as unknown;
	if (!response.ok) {
		throw createApiError(response.status, body);
	}

	return body as T;
}

async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit = {}) {
	const timeoutSignal = AbortSignal.timeout(API_FETCH_TIMEOUT_MS);
	const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
	return send(input, { ...init, signal });
}

/** Photos pasted, dropped or added to a page; kept on this device first, then uploaded. */
export const photoLibrary = createPhotoLibrary({
	dbName: 'ez-blank-photos',
	transport: () =>
		typeof navigator !== 'undefined' && navigator.onLine
			? createApiPhotoTransport(auth.authFetch, () => sessionHeaders(activeSessionId))
			: null
});
