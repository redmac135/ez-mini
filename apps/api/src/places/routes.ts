import { requireActiveSession } from '../auth/session-store.ts';
import { NEAR_KM } from '@ez/places';
import { ApiError } from '../http/errors.ts';
import type { Env, RequestContext } from '../types.ts';

/**
 * Place search for tagging entries, through Google Places (New) so the key stays on the server.
 *
 * - `GET /places/autocomplete?q=&lat=&lng=` suggests places as you type, those near you first:
 *   near the position the device sent, or else roughly where the request came from.
 * - `GET /places/nearby?lat=&lng=` lists a few places around you.
 *
 * Only signed-in accounts can search, so nobody else spends the quota. Google's terms let an app
 * keep a place's id for good but its position for 30 days at most, so neither route returns a
 * position: an entry keeps the id and the name, and a map can look positions up again later.
 */
const AUTOCOMPLETE_URL = 'https://places.googleapis.com/v1/places:autocomplete';
const NEARBY_URL = 'https://places.googleapis.com/v1/places:searchNearby';
const MAX_QUERY_LENGTH = 120;
/** Suggestions lean toward places within this distance of you, without hiding farther ones. */
const BIAS_RADIUS_METERS = 30_000;
/** Suggestions this close are listed first. */
const NEAR_METERS = NEAR_KM * 1000;
const NEARBY_RADIUS_METERS = 400;
const NEARBY_COUNT = 8;

export type PlaceSuggestion = { placeId: string; name: string; detail: string };
export type NearbyPlace = PlaceSuggestion & { meters: number };

export function isPlacesPath(path: string) {
	return path === '/places/autocomplete' || path === '/places/nearby';
}

export async function handlePlaces(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string
): Promise<unknown> {
	if (request.method !== 'GET') throw new ApiError(405, 'Method not allowed.');
	await requireActiveSession(env, context);
	const key = env.GOOGLE_PLACES_API_KEY;
	if (!key) throw new ApiError(503, 'Place search is not set up.');
	const url = new URL(request.url);
	const position = readPosition(url.searchParams);

	if (path === '/places/autocomplete') {
		const query = (url.searchParams.get('q') ?? '').trim();
		if (!query) return { suggestions: [] };
		if (query.length > MAX_QUERY_LENGTH) throw new ApiError(400, 'Search is too long.');
		const body: Record<string, unknown> = { input: query, includeQueryPredictions: false };
		// With no bias Google uses the caller's IP address, which is this Worker's and not yours.
		const around = position ?? requestPosition(request);
		if (around) {
			const center = { latitude: around.lat, longitude: around.lng };
			body.origin = center;
			body.locationBias = {
				circle: { center, radius: BIAS_RADIUS_METERS }
			};
		}
		const result = await googlePlaces<{
			suggestions?: Array<{
				placePrediction?: {
					placeId?: string;
					distanceMeters?: number;
					text?: { text?: string };
					structuredFormat?: { mainText?: { text?: string }; secondaryText?: { text?: string } };
				};
			}>;
		}>(AUTOCOMPLETE_URL, key, body);
		const near: PlaceSuggestion[] = [];
		const others: PlaceSuggestion[] = [];
		for (const item of result.suggestions ?? []) {
			const prediction = item.placePrediction;
			const placeId = prediction?.placeId;
			const name = prediction?.structuredFormat?.mainText?.text ?? prediction?.text?.text;
			if (!placeId || !name) continue;
			const close = (prediction.distanceMeters ?? Infinity) <= NEAR_METERS;
			(close ? near : others).push({
				placeId,
				name,
				detail: prediction.structuredFormat?.secondaryText?.text ?? ''
			});
		}
		return { suggestions: [...near, ...others] };
	}

	if (!position) throw new ApiError(400, 'Nearby places need lat and lng.');
	const result = await googlePlaces<{
		places?: Array<{
			id?: string;
			displayName?: { text?: string };
			shortFormattedAddress?: string;
			location?: { latitude?: number; longitude?: number };
		}>;
	}>(
		NEARBY_URL,
		key,
		{
			maxResultCount: NEARBY_COUNT,
			rankPreference: 'DISTANCE',
			locationRestriction: {
				circle: {
					center: { latitude: position.lat, longitude: position.lng },
					radius: NEARBY_RADIUS_METERS
				}
			}
		},
		'places.id,places.displayName,places.shortFormattedAddress,places.location'
	);
	const places: NearbyPlace[] = [];
	for (const place of result.places ?? []) {
		const name = place.displayName?.text;
		if (!place.id || !name) continue;
		const lat = place.location?.latitude;
		const lng = place.location?.longitude;
		places.push({
			placeId: place.id,
			name,
			detail: place.shortFormattedAddress ?? '',
			// Only the distance leaves the server; the position itself is not kept anywhere.
			meters:
				typeof lat === 'number' && typeof lng === 'number'
					? Math.round(distanceMeters(position, { lat, lng }))
					: 0
		});
	}
	return { places };
}

function readPosition(params: URLSearchParams) {
	const latText = params.get('lat');
	const lngText = params.get('lng');
	if (latText === null && lngText === null) return null;
	const lat = Number(latText);
	const lng = Number(lngText);
	if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
		throw new ApiError(400, 'Invalid position.');
	}
	return { lat, lng };
}

/** Roughly where the request came from, as Cloudflare places its IP address. */
function requestPosition(request: Request) {
	const { latitude, longitude } = (request.cf ?? {}) as { latitude?: string; longitude?: string };
	const lat = Number(latitude || NaN);
	const lng = Number(longitude || NaN);
	return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

async function googlePlaces<T>(
	url: string,
	key: string,
	body: unknown,
	fieldMask?: string
): Promise<T> {
	const headers: Record<string, string> = {
		'content-type': 'application/json',
		'x-goog-api-key': key
	};
	if (fieldMask) headers['x-goog-fieldmask'] = fieldMask;
	let response: Response;
	try {
		response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
	} catch {
		throw new ApiError(502, 'Place search is unavailable right now.');
	}
	if (response.status === 429) throw new ApiError(429, 'Place search is busy. Try again soon.');
	if (!response.ok) throw new ApiError(502, 'Place search is unavailable right now.');
	return (await response.json()) as T;
}

export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
	const radians = (degrees: number) => (degrees * Math.PI) / 180;
	const dLat = radians(b.lat - a.lat);
	const dLng = radians(b.lng - a.lng);
	const h =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLng / 2) ** 2;
	return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}
