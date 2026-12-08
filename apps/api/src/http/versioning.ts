import {
	API_OUTDATED_CODE,
	API_VERSION_INFO,
	CLIENT_UNSUPPORTED_CODE,
	SYNC_PROTOCOL_POLICY,
	apiVersionHeaders,
	evaluateClientCompatibility,
	type SyncProtocolPolicy
} from '@ez/version';
import { ApiError } from './errors.ts';

export const VERSION_PATH = '/version';

/** Adds the Worker's release version, protocol range, and latest client version. */
export function setApiVersionHeaders(headers: Headers) {
	for (const [name, value] of Object.entries(apiVersionHeaders())) headers.set(name, value);
}

/** Public, non-sensitive description of the deployed Worker. */
export function getVersionInfo() {
	return API_VERSION_INFO;
}

/**
 * Rejects sync requests from clients whose protocol this Worker does not serve. Version headers
 * are client claims: they only select compatible behavior, and every route still authorizes the
 * request from its session.
 */
export function assertCompatibleClient(
	request: Request,
	policy: SyncProtocolPolicy = SYNC_PROTOCOL_POLICY
) {
	const compatibility = evaluateClientCompatibility(request.headers, policy);
	switch (compatibility.status) {
		case 'compatible':
			return compatibility;
		case 'invalid':
			throw new ApiError(400, compatibility.reason);
		case 'unsupported':
			throw new ApiError(
				426,
				'This version of the app can no longer sync. Reload the app to update. Your edits remain saved on this device.',
				{
					code: CLIENT_UNSUPPORTED_CODE,
					minimumSyncProtocol: policy.minimum,
					latestClient: API_VERSION_INFO.latestClient
				}
			);
		case 'api_outdated':
			throw new ApiError(
				503,
				'The sync service is being updated. Your edits remain saved on this device. Try again shortly.',
				{ code: API_OUTDATED_CODE, syncProtocol: policy.current }
			);
	}
}
