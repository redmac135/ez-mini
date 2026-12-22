import test from 'node:test';
import assert from 'node:assert/strict';
import {
	API_VERSION_INFO,
	APP_SYNC_PROTOCOLS,
	API_MIN_PROTOCOL_HEADER,
	API_PROTOCOL_HEADER,
	API_VERSION_HEADER,
	CLIENT_HEADER,
	CLIENT_PROTOCOL_HEADER,
	LATEST_CLIENT_HEADER,
	LEGACY_SYNC_PROTOCOL_VERSION,
	MIN_SYNC_PROTOCOL_VERSION,
	RELEASE_VERSION,
	SYNC_PROTOCOL_VERSION,
	apiVersionHeaders,
	clientVersionHeaders,
	claimedApp,
	compareReleaseVersions,
	evaluateClientCompatibility,
	isReleaseVersion,
	policyForClient,
	syncProtocolPolicyFor
} from '../src/index.ts';

const policy = { current: 3, minimum: 2 };

test('the release and protocol versions are well formed', () => {
	assert.equal(isReleaseVersion(RELEASE_VERSION), true);
	assert.ok(MIN_SYNC_PROTOCOL_VERSION <= SYNC_PROTOCOL_VERSION);
	assert.ok(LEGACY_SYNC_PROTOCOL_VERSION <= SYNC_PROTOCOL_VERSION);
});

test("clients send their app, release version, and their own app's protocol", () => {
	assert.deepEqual(clientVersionHeaders('blank'), {
		[CLIENT_HEADER]: `blank@${RELEASE_VERSION}`,
		[CLIENT_PROTOCOL_HEADER]: String(APP_SYNC_PROTOCOLS.blank.current)
	});
	for (const app of ['repeat', 'journey', 'connect', 'distance'] as const) {
		assert.equal(
			clientVersionHeaders(app)[CLIENT_PROTOCOL_HEADER],
			String(APP_SYNC_PROTOCOLS[app].current)
		);
	}
});

test('the API reports its own version, protocol range, and the latest client', () => {
	assert.deepEqual(apiVersionHeaders(), {
		[API_VERSION_HEADER]: RELEASE_VERSION,
		[API_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
		[API_MIN_PROTOCOL_HEADER]: String(MIN_SYNC_PROTOCOL_VERSION),
		[LATEST_CLIENT_HEADER]: RELEASE_VERSION
	});
});

test('current clients sent by this release are compatible with this release', () => {
	const result = evaluateClientCompatibility(new Headers(clientVersionHeaders('repeat')));
	assert.deepEqual(result, {
		status: 'compatible',
		protocol: SYNC_PROTOCOL_VERSION,
		client: { app: 'repeat', version: RELEASE_VERSION }
	});
});

test('requests without version headers are treated as the legacy protocol', () => {
	assert.deepEqual(evaluateClientCompatibility(new Headers()), {
		status: 'compatible',
		protocol: LEGACY_SYNC_PROTOCOL_VERSION,
		client: null
	});
	assert.equal(
		evaluateClientCompatibility(new Headers(), { current: 3, minimum: 2 }).status,
		'unsupported'
	);
});

test('older supported protocols stay compatible', () => {
	const headers = new Headers({ [CLIENT_HEADER]: 'blank@0.0.9', [CLIENT_PROTOCOL_HEADER]: '2' });
	assert.equal(evaluateClientCompatibility(headers, policy).status, 'compatible');
});

test('protocols below the minimum are unsupported', () => {
	const headers = new Headers({ [CLIENT_HEADER]: 'journey@0.0.1', [CLIENT_PROTOCOL_HEADER]: '1' });
	assert.deepEqual(evaluateClientCompatibility(headers, policy), {
		status: 'unsupported',
		protocol: 1,
		client: { app: 'journey', version: '0.0.1' }
	});
});

test('protocols newer than the API report an outdated API', () => {
	const headers = new Headers({ [CLIENT_PROTOCOL_HEADER]: '4' });
	assert.equal(evaluateClientCompatibility(headers, policy).status, 'api_outdated');
});

test('malformed version headers are rejected', () => {
	for (const values of [
		{ [CLIENT_PROTOCOL_HEADER]: 'two' },
		{ [CLIENT_PROTOCOL_HEADER]: '0' },
		{ [CLIENT_PROTOCOL_HEADER]: '-1' },
		{ [CLIENT_PROTOCOL_HEADER]: '99999' },
		{ [CLIENT_HEADER]: 'blank' },
		{ [CLIENT_HEADER]: 'blank@latest' },
		{ [CLIENT_HEADER]: 'Blank@1.0.0' }
	]) {
		assert.equal(
			evaluateClientCompatibility(new Headers(values), policy).status,
			'invalid',
			JSON.stringify(values)
		);
	}
});

test('release versions compare numerically', () => {
	assert.equal(compareReleaseVersions('0.10.0', '0.9.9'), 1);
	assert.equal(compareReleaseVersions('1.0.0', '1.0.0'), 0);
	assert.equal(compareReleaseVersions('0.0.1', '0.1.0'), -1);
	assert.throws(() => compareReleaseVersions('v1.0.0', '1.0.0'), /Invalid release version/);
});

const releasedBlank = new Headers({
	[CLIENT_HEADER]: 'blank@0.2.0',
	[CLIENT_PROTOCOL_HEADER]: '2'
});
const currentBlank = new Headers(clientVersionHeaders('blank'));

test('every app has its own protocol row, and none requires more than it speaks', () => {
	assert.deepEqual(Object.keys(APP_SYNC_PROTOCOLS).sort(), [
		'blank',
		'connect',
		'distance',
		'journey',
		'repeat'
	]);
	for (const [app, row] of Object.entries(APP_SYNC_PROTOCOLS)) {
		assert.ok(row.minimum >= 1 && row.minimum <= row.current, app);
	}
	assert.ok(APP_SYNC_PROTOCOLS.blank.current > SYNC_PROTOCOL_VERSION);
});

test('a client that names no known app is held to the default policy', () => {
	for (const app of [undefined, null, '', 'unknown', 'constructor', '__proto__', 'toString']) {
		assert.deepEqual(syncProtocolPolicyFor(app), {
			current: SYNC_PROTOCOL_VERSION,
			minimum: MIN_SYNC_PROTOCOL_VERSION
		});
	}
	assert.equal(claimedApp(new Headers()), null);
	assert.equal(claimedApp(new Headers({ [CLIENT_HEADER]: 'blank@0.2.0' })), 'blank');
	assert.equal(claimedApp(new Headers({ [CLIENT_HEADER]: 'blank' })), null);
	assert.deepEqual(policyForClient(new Headers()), syncProtocolPolicyFor(null));
});

test('Blank before protocol 4 is refused, because whole-text page sync is retired', () => {
	// Raising a minimum is a release decision. Blank 4 made it: older Blank tabs keep their
	// pages on the device but can no longer sync them.
	assert.equal(evaluateClientCompatibility(releasedBlank).status, 'unsupported');
	assert.equal(evaluateClientCompatibility(currentBlank).status, 'compatible');
});

test("raising one app's minimum refuses that app's older protocol and no other app", () => {
	const table = {
		...APP_SYNC_PROTOCOLS,
		blank: { current: 4, minimum: 4 }
	};
	const blankPolicy = syncProtocolPolicyFor('blank', table);
	assert.equal(evaluateClientCompatibility(releasedBlank, blankPolicy).status, 'unsupported');
	assert.equal(evaluateClientCompatibility(currentBlank, blankPolicy).status, 'compatible');

	for (const app of ['repeat', 'journey'] as const) {
		const headers = new Headers({ [CLIENT_HEADER]: `${app}@0.2.0`, [CLIENT_PROTOCOL_HEADER]: '2' });
		assert.equal(
			evaluateClientCompatibility(headers, syncProtocolPolicyFor(app, table)).status,
			'compatible',
			app
		);
	}
});

test("an app cannot be served under another app's newer protocol", () => {
	const repeatAtThree = new Headers({
		[CLIENT_HEADER]: 'repeat@0.2.0',
		[CLIENT_PROTOCOL_HEADER]: '3'
	});
	assert.equal(evaluateClientCompatibility(repeatAtThree).status, 'api_outdated');
	assert.equal(evaluateClientCompatibility(currentBlank).status, 'compatible');
});

test('response headers carry the range of the app the request names', () => {
	assert.equal(apiVersionHeaders(API_VERSION_INFO, 'blank')[API_PROTOCOL_HEADER], '4');
	assert.equal(apiVersionHeaders(API_VERSION_INFO, 'repeat')[API_PROTOCOL_HEADER], '2');
	for (const app of [undefined, null, 'unknown']) {
		assert.deepEqual(apiVersionHeaders(API_VERSION_INFO, app), apiVersionHeaders());
	}
});
