// The city list lives in @ez/places so journey can share it.
import { findPlace, type Place } from '@ez/places';

export * from '@ez/places';

/** Searches the API's fuller city list; null with no API, and it fails offline. */
export type CitySearch = (query: string, signal?: AbortSignal) => Promise<Place[]>;

let search: CitySearch | null = null;

/** `api.ts` plugs the API in, so components never need the app env. */
export function setCitySearch(next: CitySearch | null) {
	search = next;
}

export function citySearch() {
	return search;
}

/** At most this many cities are looked up online in one import, so a big file stays quick. */
const ONLINE_LOOKUPS = 40;

/**
 * Where each typed city is: the device's list first, then the API's fuller list for the rest
 * while online. A city found nowhere is left out, so it comes in as typed.
 */
export async function locateCities(
	cities: string[],
	list: Place[] | null,
	online: CitySearch | null = search
): Promise<Map<string, Place>> {
	const found = new Map<string, Place>();
	const missing: string[] = [];
	for (const city of new Set(cities.map((value) => value.trim()).filter(Boolean))) {
		const place = list ? findPlace(list, city) : null;
		if (place) found.set(city, place);
		else missing.push(city);
	}
	if (!online) return found;
	for (const city of missing.slice(0, ONLINE_LOOKUPS)) {
		try {
			const name = city.split(',')[0]!.trim();
			const place = findPlace(await online(name), city);
			if (place) found.set(city, place);
		} catch {
			// Offline or the API is down: the rest come in as typed.
			break;
		}
	}
	return found;
}
