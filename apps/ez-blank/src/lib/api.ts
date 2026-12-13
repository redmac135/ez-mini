import { PUBLIC_EZ_API_URL } from '$env/static/public';
import { configureAuth, createApiError } from '@ez/auth';
import { CLIENT_HEADER, CLIENT_PROTOCOL_HEADER, clientVersionHeaders } from '@ez/version';
import type { PagesApi } from '$lib/editor/sync';
import type { PageLinkSharingApi, PageSharingApi } from '$lib/editor/sharing';
import type { PageDocsApi } from '$lib/editor/collab/crdt-sync';
import type { PageLinkAccess } from '$lib/editor/persistence/records';

const apiUrl = PUBLIC_EZ_API_URL.trim();
const API_FETCH_TIMEOUT_MS = 8000;

if (!apiUrl) {
	throw new Error('PUBLIC_EZ_API_URL is required.');
}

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
	createLink(pageId, role, signal) {
		return sharingRequest(pageLinksPath(pageId), 'POST', { role }, signal);
	},
	revokeLink(pageId, role, signal) {
		return sharingRequest(`${pageLinksPath(pageId)}/${role}`, 'DELETE', undefined, signal);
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
	resolve(username: string, page: string, role: 'view' | 'edit', signal?: AbortSignal) {
		const params = new URLSearchParams({ username, page, role });
		return linkRequest<ResolvedPageLink>(`/links/resolve?${params}`, 'GET', undefined, signal);
	},
	docs(link: PageLinkAccess, authorLabel: string): PageDocsApi {
		const [username = '', page = ''] = (link.path.split('?')[0] ?? '').split('/').filter(Boolean);
		const target = { username, page, role: link.role };
		return {
			getPageDoc(pageId, sinceSeq, signal) {
				const params = new URLSearchParams({ ...target, since_seq: sinceSeq });
				return linkRequest(
					`/links/${encodeURIComponent(pageId)}/doc?${params}`,
					'GET',
					undefined,
					signal
				);
			},
			seedPageDoc() {
				return Promise.reject(new Error('A public link cannot seed a page document.'));
			},
			pushPageDocUpdate(pageId, body, signal) {
				return linkRequest(
					`/links/${encodeURIComponent(pageId)}/doc?${new URLSearchParams({ ...target, role: 'edit' })}`,
					'POST',
					body,
					signal,
					authorLabel
				);
			},
			writePageMetadata() {
				return Promise.reject(new Error('A public link cannot change page metadata.'));
			}
		};
	}
};

/** The page API acting as one signed-in session of this device, or as the one the tab shows. */
export function createPagesApi(sessionId: () => string | null = () => activeSessionId): PagesApi {
	const request = <T>(path: string, method: string, data: unknown, signal?: AbortSignal) =>
		sharingRequest<T>(path, method, data, signal, sessionId());
	return {
		shared: {
			listSharedPages: (signal) => request('/pages/shared', 'GET', undefined, signal),
			writeSharedPage: (page, signal) => request('/pages/shared', 'POST', page, signal)
		},
		docs: {
			getPageDoc: (pageId, sinceSeq, signal) =>
				request(
					`${pageDocPath(pageId)}?${new URLSearchParams({ since_seq: sinceSeq })}`,
					'GET',
					undefined,
					signal
				),
			seedPageDoc: (pageId, expectedRevision, signal) =>
				request(
					`${pageDocPath(pageId)}/seed`,
					'POST',
					{ expected_revision: expectedRevision },
					signal
				),
			pushPageDocUpdate: (pageId, body, signal) =>
				request(pageDocPath(pageId), 'POST', body, signal),
			writePageMetadata: (page, signal) =>
				request('/pages/sync', 'POST', { ...page, metadata_only: true }, signal)
		},
		async listPages(options = {}) {
			const params = new URLSearchParams();
			if (options.since) {
				params.set('since', options.since);
			}
			return readJson(
				await auth.authFetch(`/pages/sync${params.size > 0 ? `?${params}` : ''}`, {
					headers: sessionHeaders(sessionId()),
					signal: options.signal
				})
			);
		},
		async upsertPage(page, options = {}) {
			return readJson(
				await auth.authFetch('/pages/sync', {
					method: 'POST',
					headers: { 'content-type': 'application/json', ...sessionHeaders(sessionId()) },
					body: JSON.stringify(page),
					signal: options.signal
				})
			);
		},
		async getSettings(options = {}) {
			return readJson(
				await auth.authFetch('/settings', {
					headers: sessionHeaders(sessionId()),
					signal: options.signal
				})
			);
		},
		async updateSettings(settings, options = {}) {
			return readJson(
				await auth.authFetch('/settings', {
					method: 'PATCH',
					headers: { 'content-type': 'application/json', ...sessionHeaders(sessionId()) },
					body: JSON.stringify(settings),
					signal: options.signal
				})
			);
		}
	};
}

export const pagesApi: PagesApi = createPagesApi();

/** The page API for one signed-in session, such as an account that is not the active one. */
export const pagesApiForSession = (sessionId: string) => createPagesApi(() => sessionId);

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
	authorLabel?: string
): Promise<T> {
	return readJson(
		await auth.authFetch(path, {
			method,
			headers: {
				...(authorLabel ? { 'x-ez-author-label': authorLabel } : {}),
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
	return fetch(input, { ...init, signal });
}
