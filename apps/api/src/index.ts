import {
	getAccountSessionsResponse,
	getSessionResponse,
	getRequestContext
} from './auth/session-store.ts';
import { authBroadcastFrame } from './auth/broadcast-frame.ts';
import { login, logout, switchSession, useAnonymous, verifyOtp } from './auth/routes.ts';
import {
	completeOAuth,
	listOAuthIdentities,
	startOAuth,
	unlinkOAuthIdentity
} from './auth/oauth.ts';
import { getProfile, updateProfile } from './auth/profile.ts';
import { getUsername, updateUsername } from './auth/username.ts';
import { beginEmailChange, completeEmailChange } from './auth/email-change.ts';
import { getCorsHeaders, stripApiPrefix } from './http/cors.ts';
import { logServerError } from './http/error-log.ts';
import { ApiError, publicErrorMessage } from './http/errors.ts';
import { assertStateChangingRequestAllowed } from './http/guard.ts';
import { limitRequest, RequestRateLimitError } from './http/rate-limit.ts';
import { json } from './http/json.ts';
import {
	VERSION_PATH,
	assertCompatibleClient,
	getVersionInfo,
	setApiVersionHeaders
} from './http/versioning.ts';
import { handlePages, isPagesPath } from './pages/routes.ts';
import { handlePageDocs, handlePageLinkDocs, isPageDocPath } from './pages/crdt.ts';
import {
	handlePageLinks,
	isLinkVisitorPath,
	isPageLinkPath,
	resolvePageLink
} from './pages/links.ts';
import { handlePageShares, isPageSharePath } from './pages/shares.ts';
import { handlePageLive, isPageLivePath, liveVersionHeaders } from './pages/live.ts';
import { handleConnect } from './connect/routes.ts';
import { handleDistance } from './distance/routes.ts';
import { handleJourney } from './journey/routes.ts';
import { handleRepeat } from './repeat/routes.ts';
import { handleSettings } from './settings/routes.ts';
import { FOLDERS_PATH, handleFolders } from './pages/folders.ts';
import { handlePhoto, isPhotoPath, isPhotoUpload } from './photos/routes.ts';
import { handlePlaces, isPlacesPath } from './places/routes.ts';
import { handleCities, isCityPath } from './places/cities.ts';
import type { Env } from './types.ts';
export { DeviceSessions } from './auth/device-sessions.ts';
export { IdentityUnlinkCoordinator } from './auth/identity-unlink-coordinator.ts';
export { PageLiveRoom } from './pages/live.ts';

export type { Env } from './types.ts';

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		return handleRequest(request, { ...env, ENVIRONMENT: env.ENVIRONMENT ?? 'production' });
	}
};

export async function handleRequest(request: Request, env: Env): Promise<Response> {
	const corsHeaders = getCorsHeaders(request, env);
	if (request.method === 'OPTIONS') {
		return new Response(null, { status: 204, headers: corsHeaders });
	}

	const responseHeaders = new Headers(corsHeaders);
	responseHeaders.set('content-type', 'application/json');
	setApiVersionHeaders(responseHeaders, request);

	try {
		const url = new URL(request.url);
		const path = stripApiPrefix(url.pathname);
		if (request.method === 'GET' && path === '/auth/broadcast-frame') {
			return authBroadcastFrame(env);
		}
		if (request.method === 'GET' && path === VERSION_PATH) {
			return json(getVersionInfo(), { headers: responseHeaders });
		}
		if (isSyncPath(path)) {
			assertCompatibleClient(
				isPageLivePath(path) ? new Request(url, { headers: liveVersionHeaders(url) }) : request
			);
		}

		assertStateChangingRequestAllowed(request, env, isPhotoUpload(request, path));
		await limitRequest(request, env, path);
		const context = await getRequestContext(request, env, responseHeaders);
		if (request.method === 'GET' && path === '/auth/oauth/start') {
			return await startOAuth(request, env, context, responseHeaders, 'sign-in');
		}
		if (request.method === 'POST' && path === '/auth/oauth/link') {
			return await startOAuth(request, env, context, responseHeaders, 'link');
		}
		if (request.method === 'GET' && path === '/auth/oauth/callback') {
			if (url.searchParams.has('email_flow'))
				return await completeEmailChange(request, env, responseHeaders);
			return await completeOAuth(request, env, context, responseHeaders);
		}
		if (request.method === 'POST' && path === '/auth/email/change') {
			return json(await beginEmailChange(request, env, context), { headers: responseHeaders });
		}

		if (request.method === 'POST' && path === '/auth/login') {
			return json(await login(request, env), { headers: responseHeaders });
		}
		if (request.method === 'POST' && path === '/auth/verify') {
			return json(await verifyOtp(request, env, context), { headers: responseHeaders });
		}
		if (request.method === 'GET' && path === '/auth/session') {
			return json(await getSessionResponse(env, context), { headers: responseHeaders });
		}
		if (request.method === 'GET' && path === '/auth/accounts') {
			return json(await getAccountSessionsResponse(env, context), { headers: responseHeaders });
		}
		if (request.method === 'POST' && path === '/auth/switch') {
			return json(await switchSession(request, env, context, responseHeaders), {
				headers: responseHeaders
			});
		}
		if (request.method === 'POST' && path === '/auth/anonymous') {
			return json(await useAnonymous(env, context, responseHeaders), {
				headers: responseHeaders
			});
		}
		if (request.method === 'POST' && path === '/auth/logout') {
			return json(await logout(request, env, context, responseHeaders), {
				headers: responseHeaders
			});
		}
		if (request.method === 'GET' && path === '/auth/identities') {
			return json(await listOAuthIdentities(env, context), { headers: responseHeaders });
		}
		if (request.method === 'GET' && path === '/auth/profile') {
			return json(await getProfile(env, context), { headers: responseHeaders });
		}
		if (request.method === 'PUT' && path === '/auth/profile') {
			return json(await updateProfile(request, env, context), { headers: responseHeaders });
		}
		if (request.method === 'GET' && path === '/auth/username') {
			return json(await getUsername(env, context), { headers: responseHeaders });
		}
		if (request.method === 'PUT' && path === '/auth/username') {
			return json(await updateUsername(request, env, context), { headers: responseHeaders });
		}
		if (request.method === 'DELETE' && path.startsWith('/auth/identities/')) {
			const identityId = path.slice('/auth/identities/'.length);
			return json(await unlinkOAuthIdentity(decodeURIComponent(identityId), env, context), {
				headers: responseHeaders
			});
		}
		if (isPageLivePath(path)) {
			return await handlePageLive(request, env, context, path);
		}
		if (path === '/links/resolve' || isLinkVisitorPath(path)) {
			// The answer depends on the x-ez-link-key header, which a shared cache would not key on.
			responseHeaders.set('cache-control', 'no-store');
		}
		if (path === '/links/resolve') {
			if (request.method !== 'GET') throw new ApiError(405, 'Method not allowed.');
			return json(await resolvePageLink(request, env, context), { headers: responseHeaders });
		}
		if (isLinkVisitorPath(path)) {
			return json(await handlePageLinkDocs(request, env, context, path), {
				headers: responseHeaders
			});
		}
		if (isPageDocPath(path)) {
			return json(await handlePageDocs(request, env, context, path), { headers: responseHeaders });
		}
		if (isPageLinkPath(path)) {
			return json(await handlePageLinks(request, env, context, path), { headers: responseHeaders });
		}
		if (isPagesPath(path)) {
			return json(await handlePages(request, env, context, path), { headers: responseHeaders });
		}
		if (isPageSharePath(path)) {
			return json(await handlePageShares(request, env, context, path), {
				headers: responseHeaders
			});
		}
		if (path === '/settings') {
			return json(await handleSettings(request, env, context), { headers: responseHeaders });
		}
		if (path === FOLDERS_PATH) {
			return json(await handleFolders(request, env, context), { headers: responseHeaders });
		}
		if (path === '/journey/entries') {
			return json(await handleJourney(request, env, context, path), { headers: responseHeaders });
		}
		if (path === '/repeat/habits' || path === '/repeat/completions') {
			return json(await handleRepeat(request, env, context, path), { headers: responseHeaders });
		}
		if (path === '/connect/records') {
			return json(await handleConnect(request, env, context, path), { headers: responseHeaders });
		}
		if (path === '/distance/pages') {
			return json(await handleDistance(request, env, context, path), { headers: responseHeaders });
		}
		if (isPhotoPath(path)) {
			return await handlePhoto(request, env, context, path, responseHeaders);
		}
		if (isCityPath(path)) {
			// The same answer for everyone, so browsers and the edge can keep it for a day.
			responseHeaders.set('cache-control', 'public, max-age=86400');
			return json(handleCities(request, path), { headers: responseHeaders });
		}
		if (isPlacesPath(path)) {
			responseHeaders.set('cache-control', 'no-store');
			return json(await handlePlaces(request, env, context, path), { headers: responseHeaders });
		}

		return json({ error: 'Not found' }, { status: 404, headers: responseHeaders });
	} catch (error) {
		logServerError(error, request.method, stripApiPrefix(new URL(request.url).pathname));
		const status = error instanceof ApiError ? error.status : 500;
		if (error instanceof RequestRateLimitError) responseHeaders.set('retry-after', '60');
		const message = publicErrorMessage(error);
		const details = error instanceof ApiError ? error.details : undefined;
		return json({ ...details, error: message }, { status, headers: responseHeaders });
	}
}

/** Routes that read or write synced app data, and so depend on the client's sync protocol. */
function isSyncPath(path: string) {
	return (
		path === '/pages' ||
		path.startsWith('/pages/') ||
		path.startsWith('/links/') ||
		path === '/settings' ||
		path === '/folders' ||
		path.startsWith('/journey/') ||
		path.startsWith('/repeat/') ||
		path.startsWith('/connect/') ||
		path.startsWith('/distance/')
	);
}
