import {
	fold,
	loadPlaces,
	mergePlaces,
	nearestPlace,
	searchPlaces,
	shortPlaceName,
	zonePlace,
	type CitySearch,
	type LatLon,
	type Place
} from '@ez/places';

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

const COMMON_LIMIT = 6;
/** Only the latest entries count, so a home you moved away from makes room for the new one. */
const COMMON_FROM = 100;

/**
 * The places you write about most, from the entries themselves: the account's, on every device it
 * syncs to. Most used first, then the latest.
 */
export function commonPlaces(
	entries: { createdAt: string; place?: string | null; placeId?: string | null }[]
): EntryPlace[] {
	const placed = entries
		.filter((entry) => entry.place?.trim())
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
		.slice(0, COMMON_FROM);
	const counts = new Map<string, { place: EntryPlace; count: number }>();
	for (const entry of placed) {
		const place = { name: entry.place!.trim(), placeId: entry.placeId ?? null };
		const used = counts.get(fold(place.name));
		if (!used) {
			counts.set(fold(place.name), { place, count: 1 });
			continue;
		}
		used.count += 1;
		used.place.placeId ??= place.placeId;
	}
	// Sorting keeps the order of equals, which is the latest first.
	return [...counts.values()]
		.sort((a, b) => b.count - a.count)
		.slice(0, COMMON_LIMIT)
		.map(({ place }) => place);
}

/** Your own places with a word that starts like what you typed: "ho" finds Home. */
export function matchPlaces(places: EntryPlace[], query: string): EntryPlace[] {
	const needle = fold(query);
	if (!needle) return [];
	return places.filter(({ name }) => {
		const folded = fold(name);
		return folded.startsWith(needle) || folded.split(/\s+/).some((word) => word.startsWith(needle));
	});
}

let citySearch: CitySearch | null = null;

/** `api.ts` plugs in the API's fuller city list. It needs no account. */
export function setCitySearch(next: CitySearch | null) {
	citySearch = next;
}

export const CITIES_SHOWN = 5;

/** Where to look first: your position, or else the biggest city in the device's time zone. */
async function searchFrom(position: Position | null): Promise<LatLon | null> {
	if (position) return { lat: position.lat, lon: position.lng };
	return zonePlace(await loadPlaces(), new Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/** Cities on this device's list, near ones first, so an answer is there at once and offline too. */
export async function findCities(query: string, position: Position | null): Promise<Place[]> {
	return searchPlaces(await loadPlaces(), query, CITIES_SHOWN, await searchFrom(position));
}

/** The same with the API's towns added, or null when it can't be reached. */
export async function findMoreCities(
	query: string,
	position: Position | null,
	signal?: AbortSignal,
	search: CitySearch | null = citySearch
): Promise<Place[] | null> {
	if (!search || (typeof navigator !== 'undefined' && navigator.onLine === false)) return null;
	try {
		const [local, remote] = await Promise.all([
			findCities(query, position).catch(() => []),
			search(query, signal, await searchFrom(position).catch(() => null))
		]);
		return mergePlaces(local, remote, CITIES_SHOWN);
	} catch {
		return null;
	}
}

/** A city as an entry's place, named the way "Use my location" names it. */
export function cityPlace(city: Place): EntryPlace {
	return { name: shortPlaceName(city), placeId: null };
}

/** Google's suggestions without the cities already listed: "Toronto" in "ON, Canada". */
export function withoutCities(suggestions: PlaceSuggestion[], cities: Place[]) {
	const listed = new Set(
		cities.flatMap((city) => {
			const parts = fold(city.label).split(', ');
			// A name with its region spelled out has namesakes, and Google's may be another one.
			return parts.length === 2 ? [`${parts[0]}|${parts[1]}`] : [];
		})
	);
	return suggestions.filter(
		({ name, detail }) => !listed.has(`${fold(name)}|${fold(detail).split(', ').at(-1)}`)
	);
}

const AUTO_LOCATION_KEY = 'ez-journey-auto-location';

/** "Automatically set location", per device: on until it fails once or you turn it off. */
export function readAutoLocation() {
	try {
		return localStorage.getItem(AUTO_LOCATION_KEY) !== 'off';
	} catch {
		return true;
	}
}

export function writeAutoLocation(on: boolean) {
	try {
		localStorage.setItem(AUTO_LOCATION_KEY, on ? 'on' : 'off');
	} catch {
		// Kept for this visit only.
	}
}

let geolocationInUse: Pick<Geolocation, 'getCurrentPosition'> | null = null;

/** `api.ts` plugs in the installed app's own, which asks the person once and for good. */
export function setGeolocation(next: Pick<Geolocation, 'getCurrentPosition'>) {
	geolocationInUse = next;
}

let lastPosition: { at: number; position: Position } | null = null;
const POSITION_MAX_AGE_MS = 10 * 60 * 1000;

/** Looks for your city when you ask. `wanted` turns false once the answer has nowhere to go. */
export type FindMyCity = (wanted: () => boolean) => Promise<EntryPlace | null>;

/** The site's own location permission; its state stays current. */
type SitePermission = { state: PermissionState; onchange: PermissionStatus['onchange'] };

export type PositionOptions = {
	geolocation?: Pick<Geolocation, 'getCurrentPosition'> | null;
	/** Null where the browser can't say. */
	permission?: () => Promise<SitePermission | null>;
	/** How long to look, all requests together. Time spent on the browser's prompt is not counted. */
	limitMs?: number;
	pauseMs?: number;
};

export const LOCATE_LIMIT_MS = 10_000;
const PERMISSION_DENIED = 1;
let pendingPosition: Promise<Position | null> | null = null;

/**
 * Where this device is, from the browser, which asks the person the first time. Null when the
 * browser or the device says no, or no position comes in time.
 *
 * Saying yes to the browser is often not the end of it: Windows then asks for itself, and until
 * that is answered the browser can say no. So an allowed request that fails is made again while
 * there is time left.
 */
export function currentPosition(options: PositionOptions = {}): Promise<Position | null> {
	if (lastPosition && Date.now() - lastPosition.at < POSITION_MAX_AGE_MS) {
		return Promise.resolve(lastPosition.position);
	}
	pendingPosition ??= findPosition(options).finally(() => (pendingPosition = null));
	return pendingPosition;
}

async function findPosition({
	geolocation = geolocationInUse ??
		(typeof navigator === 'undefined' ? null : navigator.geolocation),
	permission = locationPermission,
	limitMs = LOCATE_LIMIT_MS,
	pauseMs = 1000
}: PositionOptions): Promise<Position | null> {
	if (!geolocation) return null;
	let startedAt = Date.now();
	const asking = permission().then((site) => {
		// The browser's own timeout starts once the site is allowed, and so does this one.
		if (site) site.onchange = () => (startedAt = Date.now());
		return site;
	});
	let timeLeft = limitMs;
	while (true) {
		const answer = await askOnce(geolocation, timeLeft);
		if (typeof answer !== 'number') {
			lastPosition = { at: Date.now(), position: answer };
			return answer;
		}
		// Refused although this site is allowed: the device's own location switch is off, or its
		// prompt is still open.
		const allowed = answer !== PERMISSION_DENIED || (await asking)?.state === 'granted';
		timeLeft = limitMs - (Date.now() - startedAt) - pauseMs;
		if (!allowed || timeLeft <= 0) return null;
		await new Promise((resolve) => setTimeout(resolve, pauseMs));
	}
}

/** One request: a position, or the browser's error code. */
function askOnce(geolocation: Pick<Geolocation, 'getCurrentPosition'>, timeoutMs: number) {
	return new Promise<Position | number>((resolve) => {
		geolocation.getCurrentPosition(
			(result) => resolve({ lat: result.coords.latitude, lng: result.coords.longitude }),
			(error) => resolve(error.code),
			{ timeout: timeoutMs, maximumAge: POSITION_MAX_AGE_MS }
		);
	});
}

async function locationPermission(): Promise<SitePermission | null> {
	try {
		return await navigator.permissions.query({ name: 'geolocation' });
	} catch {
		return null;
	}
}

/** Names the city at a position from the API's fuller list. Needs no account. */
export type CityLookup = (position: Position) => Promise<Place | null>;

let cityLookup: CityLookup | null = null;

export function setCityLookup(next: CityLookup | null) {
	cityLookup = next;
}

/**
 * The city you're in: the API's fuller list names towns like Mississauga when online, and the
 * shorter list on this device answers offline or when the API doesn't.
 */
export async function currentCity(
	position: Position | null,
	lookup: CityLookup | null = cityLookup
): Promise<EntryPlace | null> {
	if (!position) return null;
	const online = typeof navigator === 'undefined' || navigator.onLine !== false;
	if (lookup && online) {
		try {
			const place = await lookup(position);
			if (place) return { name: shortPlaceName(place), placeId: null };
		} catch {
			// Offline or the API is down: the device's list answers below.
		}
	}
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
