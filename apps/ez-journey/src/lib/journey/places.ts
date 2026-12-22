import { loadPlaces, nearestPlace, shortPlaceName } from '@ez/places';

/**
 * Where an entry happened. `placeId` is Google's id when the place came from search, so a map
 * can look it up again later; a typed place or your city has none.
 */
export type EntryPlace = { name: string; placeId: string | null };

export type PlaceSuggestion = { placeId: string; name: string; detail: string };
export type NearbyPlace = PlaceSuggestion & { meters: number };
export type Position = { lat: number; lng: number };

/** Place search through the API. `api.ts` plugs it in, so components never need the app env. */
export interface PlaceSearch {
	autocomplete(query: string, position: Position | null): Promise<PlaceSuggestion[]>;
	nearby(position: Position): Promise<NearbyPlace[]>;
}

let search: PlaceSearch | null = null;

export function setPlaceSearch(next: PlaceSearch | null) {
	search = next;
}

export function placeSearch() {
	return search;
}

const RECENT_KEY = 'ez-journey-recent-places';
const RECENT_LIMIT = 6;

export function readRecentPlaces(storage: Pick<Storage, 'getItem'> = localStorage): EntryPlace[] {
	try {
		const value = JSON.parse(storage.getItem(RECENT_KEY) ?? '[]');
		if (!Array.isArray(value)) return [];
		return value
			.filter(
				(item): item is EntryPlace =>
					typeof item?.name === 'string' &&
					item.name.trim() !== '' &&
					(item.placeId === null || typeof item.placeId === 'string')
			)
			.slice(0, RECENT_LIMIT);
	} catch {
		return [];
	}
}

/** Puts a place at the front of the recent list, once. */
export function rememberPlace(
	place: EntryPlace,
	storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage
) {
	const name = place.name.trim();
	if (!name) return;
	const rest = readRecentPlaces(storage).filter(
		(item) => item.name.toLowerCase() !== name.toLowerCase()
	);
	try {
		storage.setItem(
			RECENT_KEY,
			JSON.stringify([{ name, placeId: place.placeId }, ...rest].slice(0, RECENT_LIMIT))
		);
	} catch {
		// A full or blocked storage only loses the shortcut list.
	}
}

let lastPosition: { at: number; position: Position } | null = null;
const POSITION_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * Where this device is, from the browser. The browser asks the person the first time; a refusal,
 * a missing sensor or a slow answer simply means no position.
 */
export function currentPosition(timeoutMs = 8000): Promise<Position | null> {
	if (lastPosition && Date.now() - lastPosition.at < POSITION_MAX_AGE_MS) {
		return Promise.resolve(lastPosition.position);
	}
	if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
		return Promise.resolve(null);
	}
	return new Promise((resolve) => {
		navigator.geolocation.getCurrentPosition(
			(result) => {
				const position = { lat: result.coords.latitude, lng: result.coords.longitude };
				lastPosition = { at: Date.now(), position };
				resolve(position);
			},
			() => resolve(null),
			{ timeout: timeoutMs, maximumAge: POSITION_MAX_AGE_MS }
		);
	});
}

/** The city you're in, from the shared city list: no lookup service is asked. */
export async function currentCity(position: Position | null): Promise<EntryPlace | null> {
	if (!position) return null;
	try {
		const place = nearestPlace(await loadPlaces(), { lat: position.lat, lon: position.lng });
		return place ? { name: shortPlaceName(place), placeId: null } : null;
	} catch {
		return null;
	}
}

/** "80 m", "1.2 km". */
export function formatMeters(meters: number) {
	if (meters < 1000) return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
	return `${(meters / 1000).toFixed(1)} km`;
}
