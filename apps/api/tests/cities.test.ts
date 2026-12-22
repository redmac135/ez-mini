import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, type Env } from '../src/index.ts';

// Intent: the apps keep a short city list on the device and ask the API's fuller list when they
// are online, with no account needed, so towns like Mississauga can be found.

class MemoryKv {
	private values = new Map<string, string>();
	async get(key: string) {
		return this.values.get(key) ?? null;
	}
	async put(key: string, value: string) {
		this.values.set(key, value);
	}
	async delete(key: string) {
		this.values.delete(key);
	}
	async list() {
		return { keys: [] };
	}
}

const env = {
	SESSIONS: new MemoryKv(),
	SUPABASE_URL: 'https://supabase.example.test',
	SUPABASE_PUBLISHABLE_KEY: 'publishable',
	CORS_ORIGINS: 'https://connect.ethanzhao.ca',
	COOKIE_DOMAIN: '.ethanzhao.ca'
} as unknown as Env;

function get(path: string) {
	return handleRequest(
		new Request(`https://api.ethanzhao.ca${path}`, {
			headers: { origin: 'https://connect.ethanzhao.ca' }
		}),
		env
	);
}

test('signed out, a search finds towns the short list lacks, with their time zone', async () => {
	const response = await get('/places/cities?q=mississ');
	assert.equal(response.status, 200);
	assert.match(response.headers.get('cache-control') ?? '', /public/);
	const body = (await response.json()) as {
		places: Array<{ label: string; lat: number; lon: number; zone: string | null }>;
	};
	const place = body.places[0];
	assert.ok(place);
	assert.equal(place.label, 'Mississauga, Canada');
	assert.equal(place.zone, 'America/Toronto');
	assert.ok(Math.abs(place.lat - 43.59) < 0.1 && Math.abs(place.lon + 79.65) < 0.1);
});

test('cities saved from the short list keep their labels', async () => {
	const response = await get('/places/cities?q=new%20york&limit=3');
	const body = (await response.json()) as { places: Array<{ label: string }> };
	assert.equal(body.places[0]?.label, 'New York, USA');
	assert.ok(body.places.length <= 3);
});

test('an empty search finds nothing, and a bad limit or position is refused', async () => {
	const empty = (await (await get('/places/cities?q=%20')).json()) as { places: unknown[] };
	assert.deepEqual(empty.places, []);
	assert.equal((await get('/places/cities?q=to&limit=50')).status, 400);
	assert.equal((await get('/places/cities/nearest?lat=200&lon=0')).status, 400);
	assert.equal((await get('/places/cities/nearest?lat=43.6')).status, 400);
});

test('a position in Mississauga is named Mississauga', async () => {
	const response = await get('/places/cities/nearest?lat=43.59&lon=-79.64');
	const body = (await response.json()) as { place: { label: string } | null };
	assert.equal(body.place?.label, 'Mississauga, Canada');
	const ocean = (await (await get('/places/cities/nearest?lat=30&lon=-40')).json()) as {
		place: unknown;
	};
	assert.equal(ocean.place, null);
});
