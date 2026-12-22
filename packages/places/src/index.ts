/**
 * Cities for the city picker, the map and sorting by distance.
 *
 * The list is Natural Earth's populated places (public domain, about 7,300 cities with their
 * time zones). It is a separate chunk loaded on first use, so startup never waits for it.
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
 */
export function searchPlaces(list: Place[], query: string, limit = 6): Place[] {
	const needle = fold(query).replace(/\s*,\s*/g, ', ');
	if (!needle) return [];
	const starts: Place[] = [];
	const words: Place[] = [];
	for (const place of list) {
		const label = fold(place.label);
		if (label.startsWith(needle)) starts.push(place);
		else if (
			words.length < limit &&
			label.split(/[\s,()-]+/).some((word) => word.startsWith(needle))
		)
			words.push(place);
		if (starts.length >= limit) break;
	}
	return [...starts, ...words].slice(0, limit);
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
