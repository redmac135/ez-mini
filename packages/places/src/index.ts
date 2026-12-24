/**
 * Cities for the city picker, the map and sorting by distance.
 *
 * The list on the device is Natural Earth's populated places (public domain, about 7,300 cities
 * with their time zones), so search works offline. It is a separate chunk loaded on first use, so
 * startup never waits for it. The API keeps a fuller list (`@ez/places/cities`, about 29,000
 * cities and towns from GeoNames) and apps add its answers when they are online.
 */
/** A position in degrees. */
export type LatLon = { lat: number; lon: number };

export type Place = LatLon & {
	/** "Lisbon, Portugal", or "London, Ontario, Canada" where the short form is taken. */
	label: string;
	/** IANA time zone, or null for the few places Natural Earth has none for. */
	zone: string | null;
};

let places: Place[] | null = null;
let loading: Promise<Place[]> | null = null;

export function parsePlaces(text: string, zones: string[]): Place[] {
	return text.split('\n').map((line) => {
		const [label = '', lat = '0', lon = '0', zone = ''] = line.split('|');
		return {
			label,
			lat: Number(lat),
			lon: Number(lon),
			zone: zone === '' ? null : (zones[Number(zone)] ?? null)
		};
	});
}

/** The city list, once loaded. */
export function loadedPlaces() {
	return places;
}

export function loadPlaces(): Promise<Place[]> {
	if (places) return Promise.resolve(places);
	loading ??= import('./places-data.ts')
		.then((module) => (places = parsePlaces(module.PLACES, module.ZONES)))
		.catch((error) => {
			loading = null;
			throw error;
		});
	return loading;
}

export function fold(value: string) {
	return value
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.trim();
}

/**
 * Cities whose name starts with the query ("lis" finds Lisbon), then cities with a word that
 * does ("paulo" finds São Paulo). Biggest first within each, since the list is in that order.
 * With `near`, places close to it and then in its country come first; see `nearFirst`.
 */
export function searchPlaces(
	list: Place[],
	query: string,
	limit = 6,
	near: LatLon | null = null
): Place[] {
	const needle = fold(query).replace(/\s*,\s*/g, ', ');
	if (!needle) return [];
	const labels = foldedLabels(list);
	const starts: Place[] = [];
	const words: Place[] = [];
	const enough = near ? Infinity : limit;
	for (const [index, place] of list.entries()) {
		const label = labels[index]!;
		if (label.startsWith(needle)) starts.push(place);
		else if (
			words.length < enough &&
			label.split(/[\s,()-]+/).some((word) => word.startsWith(needle))
		)
			words.push(place);
		if (starts.length >= enough) break;
	}
	if (near) return nearFirst(list, starts, words, needle, limit, near);
	return [...starts, ...words].slice(0, limit);
}

/** Close enough to be a day trip: Toronto to London, Ontario is 170 km. */
export const NEAR_KM = 300;

/**
 * Orders matches for someone at `near`: "London" in Toronto is London, Canada, then London, UK.
 *
 * Cities with exactly the name typed come before longer names. Within each, places in reach come
 * first, then the same country, then the rest, biggest first. The biggest match anywhere is always
 * kept in the list, so a short query still finds it, and a typed country ("London, UK") decides.
 */
function nearFirst(
	list: Place[],
	starts: Place[],
	words: Place[],
	needle: string,
	limit: number,
	near: LatLon
): Place[] {
	const country = (place: Place) => fold(place.label).split(', ').at(-1);
	const home = nearestPlace(list, near, Infinity);
	const homeCountry = home && country(home);
	const reach = (place: Place) => {
		if (distanceKm(near, place) <= NEAR_KM) return 0;
		return country(place) === homeCountry ? 1 : 2;
	};
	const seen = new Set<string>();
	const ranked = [
		...starts.map((place) => {
			const exact = fold(shortPlaceName(place)) === needle;
			return { place, rank: (exact ? 0 : 10) + reach(place) };
		}),
		...words.map((place) => ({ place, rank: 20 + reach(place) }))
	]
		.sort((a, b) => a.rank - b.rank)
		// Two towns can share a label; the nearer or bigger one is kept.
		.filter(({ place }) => !seen.has(place.label) && seen.add(place.label))
		.map(({ place }) => place);
	const top = ranked.slice(0, limit);
	const biggest = starts[0] ?? words[0];
	if (biggest && !top.some(({ label }) => label === biggest.label)) {
		top.splice(limit - 1, 1, biggest);
	}
	return top;
}

/** The biggest city in a time zone, as a rough idea of where someone is without their position. */
export function zonePlace(list: Place[], zone: string): Place | null {
	return list.find((place) => place.zone === zone) ?? null;
}

const folded = new WeakMap<Place[], string[]>();

/** Each label folded once per list, since the API searches its long list on every request. */
function foldedLabels(list: Place[]) {
	let labels = folded.get(list);
	if (!labels || labels.length !== list.length) {
		labels = list.map((place) => fold(place.label));
		folded.set(list, labels);
	}
	return labels;
}

/**
 * The device's matches with the API's added: the API's come first, since its list is fuller and
 * in the same order, and a city on both lists shows once.
 */
export function mergePlaces(local: Place[], remote: Place[], limit = 6): Place[] {
	const seen = new Set<string>();
	const merged: Place[] = [];
	for (const place of [...remote, ...local]) {
		const key = fold(place.label);
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(place);
	}
	return merged.slice(0, limit);
}

/** Reads one place from an API answer, or null when it isn't one. */
export function readPlace(value: unknown): Place | null {
	if (!value || typeof value !== 'object') return null;
	const { label, lat, lon, zone } = value as Record<string, unknown>;
	if (typeof label !== 'string' || !label.trim()) return null;
	if (typeof lat !== 'number' || !Number.isFinite(lat) || Math.abs(lat) > 90) return null;
	if (typeof lon !== 'number' || !Number.isFinite(lon) || Math.abs(lon) > 180) return null;
	if (zone !== null && typeof zone !== 'string') return null;
	return { label: label.slice(0, 120), lat, lon, zone };
}

/** Searches the API's fuller city list, places around `near` first. It fails offline. */
export type CitySearch = (
	query: string,
	signal?: AbortSignal,
	near?: LatLon | null
) => Promise<Place[]>;

/**
 * City search through the API, for the towns the list on the device lacks. It needs no account.
 * `getJson` is a plain GET with no extra headers, so the browser needs no preflight for it.
 */
export function createCitySearch(
	apiUrl: string,
	getJson: (url: string, signal?: AbortSignal) => Promise<unknown>,
	limit = 6
): CitySearch {
	return async (query, signal, near) => {
		const params = new URLSearchParams({ q: query, limit: String(limit) });
		if (near) {
			// About 10 km is plenty to rank cities, and gives away no more than that.
			params.set('lat', near.lat.toFixed(1));
			params.set('lon', near.lon.toFixed(1));
		}
		const body = await getJson(`${apiUrl.replace(/\/$/, '')}/places/cities?${params}`, signal);
		const { places } = (body ?? {}) as { places?: unknown };
		return Array.isArray(places) ? places.flatMap((value) => readPlace(value) ?? []) : [];
	};
}

/**
 * The place a typed city most likely means: an exact label match, else the biggest city with
 * that name, in that country when one is given ("London, Canada").
 */
export function findPlace(list: Place[], city: string): Place | null {
	const wanted = fold(city);
	if (!wanted) return null;
	const exact = list.find((place) => fold(place.label) === wanted);
	if (exact) return exact;
	const [name = '', ...rest] = wanted.split(',').map((part) => part.trim());
	const country = rest.at(-1) ?? '';
	return (
		list.find((place) => {
			const parts = fold(place.label).split(', ');
			return parts[0] === name && (!country || parts.at(-1) === country);
		}) ?? null
	);
}

/** Great-circle distance in kilometres. */
export function distanceKm(a: LatLon, b: LatLon) {
	const rad = Math.PI / 180;
	const dLat = (b.lat - a.lat) * rad;
	const dLon = (b.lon - a.lon) * rad;
	const h =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
	return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The city you're in: the closest one on the list, if it is within `maxKm`. The list covers
 * about 7,300 cities, so the answer is a city or town, never a street.
 */
export function nearestPlace(list: Place[], position: LatLon, maxKm = 60): Place | null {
	let best: Place | null = null;
	let bestKm = Infinity;
	for (const place of list) {
		const km = distanceKm(position, place);
		if (km < bestKm) {
			best = place;
			bestKm = km;
		}
	}
	return bestKm <= maxKm ? best : null;
}

/** The short name of a place: "Toronto" for "Toronto, Canada". */
export function shortPlaceName(place: Place) {
	return place.label.split(', ')[0] ?? place.label;
}

/** "near you" within 50 km, else rounded: "550 km", "5,700 km". */
export function formatDistance(km: number) {
	if (km < 50) return 'near you';
	const step = km < 1000 ? 10 : 100;
	return `${(Math.round(km / step) * step).toLocaleString('en-US')} km`;
}

/*
 * The map uses the Natural Earth projection, cropped to 84°N–58°S, 960 units wide. These
 * numbers match scripts/generate-places.py, which drew static/world-land.svg the same way.
 */
export const MAP_WIDTH = 960;
export const MAP_HEIGHT = 420.2;
const MAP_SCALE = 175.47806;
const MAP_TOP = 242.57093;

/** Where a point falls on the 960-wide map. */
export function projectToMap({ lat, lon }: LatLon) {
	const lambda = (lon * Math.PI) / 180;
	const phi = (Math.max(-58, Math.min(84, lat)) * Math.PI) / 180;
	const phi2 = phi * phi;
	const phi4 = phi2 * phi2;
	const x =
		lambda *
		(0.8707 - 0.131979 * phi2 + phi4 * (-0.013791 + phi4 * (0.003971 * phi2 - 0.001529 * phi4)));
	const y =
		phi * (1.007226 + phi2 * (0.015085 + phi4 * (-0.044475 + 0.028874 * phi2 - 0.005916 * phi4)));
	return { x: MAP_WIDTH / 2 + x * MAP_SCALE, y: MAP_TOP - y * MAP_SCALE };
}
