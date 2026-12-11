/**
 * Release and compatibility versions shared by the apps and the API Worker.
 *
 * docs/versioning.md explains when to change each value. `pnpm release:check` keeps them in
 * step with the root package.json, docs/releases.md, and supabase/migrations.
 */

/** Release version of every deployed app and the API Worker. Each release is tagged `v<version>`. */
export const RELEASE_VERSION = '0.2.0';

/**
 * Wire protocol between app clients and the API. Bump it when an API change needs clients to
 * behave differently, and describe the change in docs/versioning.md.
 *
 * 1. Clients released before versioning. They send no protocol header.
 * 2. Clients send their app version and protocol on every API request.
 */
export const SYNC_PROTOCOL_VERSION = 2;

/** Oldest protocol the API still serves. Older clients get a 426 and keep their local data. */
export const MIN_SYNC_PROTOCOL_VERSION = 1;

/** Protocol assumed for requests without a protocol header. */
export const LEGACY_SYNC_PROTOCOL_VERSION = 1;

/** Newest supabase/migrations file this release's API Worker requires. */
export const DATABASE_MIGRATION = '20261211000000_blank_page_doc_read_guard';

/** Request header naming the calling app and its release, such as `blank@0.1.0`. */
export const CLIENT_HEADER = 'x-ez-client';
/** Request header carrying the client's protocol version. */
export const CLIENT_PROTOCOL_HEADER = 'x-ez-sync-protocol';
/** Response header carrying the API Worker's release version. */
export const API_VERSION_HEADER = 'x-ez-api-version';
/** Response header carrying the API's current protocol version. */
export const API_PROTOCOL_HEADER = 'x-ez-api-sync-protocol';
/** Response header carrying the oldest protocol the API serves. */
export const API_MIN_PROTOCOL_HEADER = 'x-ez-api-sync-protocol-min';
/** Response header carrying the newest released client version. */
export const LATEST_CLIENT_HEADER = 'x-ez-latest-client';

export const CLIENT_REQUEST_HEADERS = [CLIENT_HEADER, CLIENT_PROTOCOL_HEADER] as const;
export const API_RESPONSE_HEADERS = [
	API_VERSION_HEADER,
	API_PROTOCOL_HEADER,
	API_MIN_PROTOCOL_HEADER,
	LATEST_CLIENT_HEADER
] as const;

/** Error code for a client whose protocol is older than the API serves. */
export const CLIENT_UNSUPPORTED_CODE = 'client_unsupported';
/** Error code for a client whose protocol is newer than the deployed API. */
export const API_OUTDATED_CODE = 'api_outdated';

export type ClientApp = 'blank' | 'repeat' | 'journey';

export interface SyncProtocolPolicy {
	current: number;
	minimum: number;
}

export const SYNC_PROTOCOL_POLICY: SyncProtocolPolicy = {
	current: SYNC_PROTOCOL_VERSION,
	minimum: MIN_SYNC_PROTOCOL_VERSION
};

export interface ApiVersionInfo {
	worker: string;
	syncProtocol: SyncProtocolPolicy;
	latestClient: string;
	databaseMigration: string;
}

export const API_VERSION_INFO: ApiVersionInfo = {
	worker: RELEASE_VERSION,
	syncProtocol: SYNC_PROTOCOL_POLICY,
	latestClient: RELEASE_VERSION,
	databaseMigration: DATABASE_MIGRATION
};

/** Headers an app sends with every API request. */
export function clientVersionHeaders(app: ClientApp): Record<string, string> {
	return {
		[CLIENT_HEADER]: `${app}@${RELEASE_VERSION}`,
		[CLIENT_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION)
	};
}

/** Headers the API sends with every response. */
export function apiVersionHeaders(info: ApiVersionInfo = API_VERSION_INFO): Record<string, string> {
	return {
		[API_VERSION_HEADER]: info.worker,
		[API_PROTOCOL_HEADER]: String(info.syncProtocol.current),
		[API_MIN_PROTOCOL_HEADER]: String(info.syncProtocol.minimum),
		[LATEST_CLIENT_HEADER]: info.latestClient
	};
}

export interface ClientIdentity {
	app: string;
	version: string;
}

export type ClientCompatibility =
	| { status: 'compatible'; protocol: number; client: ClientIdentity | null }
	| { status: 'unsupported'; protocol: number; client: ClientIdentity | null }
	| { status: 'api_outdated'; protocol: number; client: ClientIdentity | null }
	| { status: 'invalid'; reason: string };

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const CLIENT_VALUE = /^([a-z][a-z0-9-]{0,31})@(\S{1,64})$/;
const PROTOCOL_VALUE = /^[1-9]\d{0,3}$/;

/**
 * Decides whether the API can serve a request from the client that sent these headers.
 *
 * The headers are claims made by the caller. They choose compatible behavior only; they never
 * grant access, so a caller gains nothing by sending a different version.
 */
export function evaluateClientCompatibility(
	headers: { get(name: string): string | null },
	policy: SyncProtocolPolicy = SYNC_PROTOCOL_POLICY
): ClientCompatibility {
	const rawClient = headers.get(CLIENT_HEADER);
	const rawProtocol = headers.get(CLIENT_PROTOCOL_HEADER);

	let client: ClientIdentity | null = null;
	if (rawClient !== null) {
		const match = CLIENT_VALUE.exec(rawClient.trim());
		if (!match || !SEMVER.test(match[2]!)) {
			return { status: 'invalid', reason: 'Invalid client version header.' };
		}
		client = { app: match[1]!, version: match[2]! };
	}

	let protocol = LEGACY_SYNC_PROTOCOL_VERSION;
	if (rawProtocol !== null) {
		if (!PROTOCOL_VALUE.test(rawProtocol.trim())) {
			return { status: 'invalid', reason: 'Invalid sync protocol header.' };
		}
		protocol = Number(rawProtocol.trim());
	}

	if (protocol < policy.minimum) return { status: 'unsupported', protocol, client };
	if (protocol > policy.current) return { status: 'api_outdated', protocol, client };
	return { status: 'compatible', protocol, client };
}

export function isReleaseVersion(value: string) {
	return SEMVER.test(value);
}

/** Compares two `major.minor.patch` versions. */
export function compareReleaseVersions(left: string, right: string) {
	const a = parseReleaseVersion(left);
	const b = parseReleaseVersion(right);
	for (let index = 0; index < 3; index += 1) {
		const difference = a[index]! - b[index]!;
		if (difference !== 0) return Math.sign(difference);
	}
	return 0;
}

function parseReleaseVersion(value: string) {
	const match = SEMVER.exec(value);
	if (!match) throw new Error(`Invalid release version: ${value}`);
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}
