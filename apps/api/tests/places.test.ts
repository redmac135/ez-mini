import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, type Env } from '../src/index.ts';
import { putSession } from '../src/auth/session-store.ts';
import { distanceMeters } from '../src/places/routes.ts';
import { deviceSessionsNamespace } from './device-sessions-fake.ts';

// Intent: place search goes through the API so the Google key stays on the server, only signed-in
// accounts can use it, and no position is handed back for an app to keep.

class MemoryKv {
	private values = new Map<string, string>();
	async get(key: string, type?: 'json') {
		const value = this.values.get(key) ?? null;
		return type === 'json' && value ? JSON.parse(value) : value;
	}
	async put(key: string, value: string) {
		this.values.set(key, value);
	}
	async delete(key: string) {
		this.values.delete(key);
	}
	async list({ prefix }: { prefix?: string }) {
		return {
			keys: [...this.values.keys()]
				.filter((key) => !prefix || key.startsWith(prefix))
				.map((name) => ({ name }))
		};
	}
}

const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable',
	CORS_ORIGINS: 'https://journey.ethanzhao.ca',
	COOKIE_DOMAIN: '.ethanzhao.ca',
	GOOGLE_PLACES_API_KEY: 'places-key'
} as unknown as Env;

let googleCalls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
const realFetch = globalThis.fetch;
test.after(() => {
	globalThis.fetch = realFetch;
});

test.beforeEach(async () => {
	googleCalls = [];
	env.GOOGLE_PLACES_API_KEY = 'places-key';
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);
		googleCalls.push({
			url,
			headers: new Headers(init?.headers),
			body: JSON.parse(String(init?.body ?? '{}'))
		});
		if (url.endsWith(':autocomplete')) {
			return Response.json({
				suggestions: [
					{
						placePrediction: {
							placeId: 'place-tati',
							text: { text: 'Café Tati, Queen St W, Toronto' },
							structuredFormat: {
								mainText: { text: 'Café Tati' },
								secondaryText: { text: 'Queen St W, Toronto' }
							}
						}
					},
					{ queryPrediction: { text: { text: 'cafe' } } }
				]
			});
		}
		if (url.endsWith(':searchNearby')) {
			return Response.json({
				places: [
					{
						id: 'place-park',
						displayName: { text: 'Trinity Bellwoods Park' },
						shortFormattedAddress: 'Queen St W',
						location: { latitude: 43.6475, longitude: -79.4135 }
					}
				]
			});
		}
		return new Response('{}', { status: 404 });
	}) as typeof fetch;
	env.SESSIONS = new MemoryKv() as unknown as KVNamespace;
	env.DEVICE_SESSIONS = deviceSessionsNamespace(env);
	await putSession(env, {
		sessionId: 'session-a',
		deviceId: 'device-a',
		userId: 'user-a',
		email: 'a@example.com',
		supabaseAccessToken: 'access-session-a',
		supabaseRefreshToken: 'refresh-session-a',
		expiresAt: Math.floor(Date.now() / 1000) + 3600,
		createdAt: 1,
		lastUsedAt: 1
	});
});

function placesRequest(
	path: string,
	cookie = 'ez_mini_device_id=device-a; ez_mini_active_session_id=session-a'
) {
	return new Request(`https://mini.api.ethanzhao.ca/v1${path}`, {
		headers: { cookie, origin: 'https://journey.ethanzhao.ca' }
	});
}

test('suggestions come back as name and detail, near the position sent', async () => {
	const response = await handleRequest(
		placesRequest('/places/autocomplete?q=caf%C3%A9%20t&lat=43.65&lng=-79.41'),
		env
	);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get('cache-control'), 'no-store');
	assert.deepEqual(await response.json(), {
		suggestions: [{ placeId: 'place-tati', name: 'Café Tati', detail: 'Queen St W, Toronto' }]
	});
	const call = googleCalls[0];
	assert.equal(call.headers.get('x-goog-api-key'), 'places-key');
	assert.equal(call.body.input, 'café t');
	assert.deepEqual((call.body.locationBias as { circle: { center: unknown } }).circle.center, {
		latitude: 43.65,
		longitude: -79.41
	});
});

test('nearby places give a distance but no position', async () => {
	const response = await handleRequest(
		placesRequest('/places/nearby?lat=43.6469&lng=-79.4132'),
		env
	);
	const body = (await response.json()) as { places: Array<Record<string, unknown>> };
	assert.equal(body.places.length, 1);
	assert.equal(body.places[0].name, 'Trinity Bellwoods Park');
	assert.ok(!('location' in body.places[0]));
	assert.ok((body.places[0].meters as number) > 0 && (body.places[0].meters as number) < 200);
	assert.match(googleCalls[0].headers.get('x-goog-fieldmask') ?? '', /places\.displayName/);
});

test('an empty search costs nothing', async () => {
	const response = await handleRequest(placesRequest('/places/autocomplete?q=%20'), env);
	assert.deepEqual(await response.json(), { suggestions: [] });
	assert.equal(googleCalls.length, 0);
});

test('signed-out devices cannot search', async () => {
	const response = await handleRequest(
		placesRequest('/places/autocomplete?q=cafe', 'ez_mini_device_id=device-b'),
		env
	);
	assert.notEqual(response.status, 200);
	assert.equal(googleCalls.length, 0);
});

test('without a key, search says it is not set up', async () => {
	env.GOOGLE_PLACES_API_KEY = undefined;
	const response = await handleRequest(placesRequest('/places/autocomplete?q=cafe'), env);
	assert.equal(response.status, 503);
});

test('a bad position is refused', async () => {
	const response = await handleRequest(placesRequest('/places/nearby?lat=200&lng=0'), env);
	assert.equal(response.status, 400);
});

test('distance', () => {
	const meters = distanceMeters({ lat: 43.6532, lng: -79.3832 }, { lat: 45.5017, lng: -73.5673 });
	assert.ok(meters > 500_000 && meters < 510_000);
});
