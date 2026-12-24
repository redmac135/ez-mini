import { nearestPlace, parsePlaces, searchPlaces, type Place } from '@ez/places';
import { PLACES, ZONES } from '@ez/places/cities';
import { ApiError } from '../http/errors.ts';

/**
 * The fuller city list, so the apps can keep a short one on the device and still find towns
 * like Mississauga when they are online.
 *
 * - `GET /places/cities?q=&limit=&lat=&lon=` finds cities by name, biggest first; with a
 *   position, those around it and in its country come first.
 * - `GET /places/cities/nearest?lat=&lon=` names the city at a position, if one is near.
 *
 * The list is GeoNames' (CC BY 4.0), kept in the Worker, so no account or outside service is
 * needed and answers can be cached.
 */
const MAX_QUERY_LENGTH = 80;
const DEFAULT_LIMIT = 6;
const MAX_LIMIT = 10;

let cities: Place[] | null = null;

/** Parsed on the first request, so the Worker starts without it. */
function cityList() {
	cities ??= parsePlaces(PLACES, ZONES);
	return cities;
}

export function isCityPath(path: string) {
	return path === '/places/cities' || path === '/places/cities/nearest';
}

export function handleCities(request: Request, path: string): unknown {
	if (request.method !== 'GET') throw new ApiError(405, 'Method not allowed.');
	const params = new URL(request.url).searchParams;

	if (path === '/places/cities/nearest') {
		const position = readPosition(params);
		if (!position) throw new ApiError(400, 'Invalid position.');
		return { place: nearestPlace(cityList(), position) };
	}

	const query = (params.get('q') ?? '').trim();
	if (query.length > MAX_QUERY_LENGTH) throw new ApiError(400, 'Search is too long.');
	const limitText = params.get('limit');
	const limit = limitText === null ? DEFAULT_LIMIT : Number(limitText);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
		throw new ApiError(400, 'Invalid limit.');
	}
	if (!query) return { places: [] };
	return { places: searchPlaces(cityList(), query, limit, readPosition(params)) };
}

/** `lat` and `lon`, or null when neither is given. */
function readPosition(params: URLSearchParams) {
	if (!params.has('lat') && !params.has('lon')) return null;
	const lat = Number(params.get('lat'));
	const lon = Number(params.get('lon'));
	if (
		!params.get('lat') ||
		!params.get('lon') ||
		!Number.isFinite(lat) ||
		!Number.isFinite(lon) ||
		Math.abs(lat) > 90 ||
		Math.abs(lon) > 180
	) {
		throw new ApiError(400, 'Invalid position.');
	}
	return { lat, lon };
}
