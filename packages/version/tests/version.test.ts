import test from 'node:test';
import assert from 'node:assert/strict';
import {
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
	compareReleaseVersions,
	evaluateClientCompatibility,
	isReleaseVersion
} from '../src/index.ts';

const policy = { current: 3, minimum: 2 };

test('the release and protocol versions are well formed', () => {
	assert.equal(isReleaseVersion(RELEASE_VERSION), true);
	assert.ok(MIN_SYNC_PROTOCOL_VERSION <= SYNC_PROTOCOL_VERSION);
	assert.ok(LEGACY_SYNC_PROTOCOL_VERSION <= SYNC_PROTOCOL_VERSION);
});

test('clients send their app, release version, and protocol', () => {
	assert.deepEqual(clientVersionHeaders('blank'), {
		[CLIENT_HEADER]: `blank@${RELEASE_VERSION}`,
		[CLIENT_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION)
	});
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
