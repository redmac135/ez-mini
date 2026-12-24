import { loadPlaces, nearestPlace, shortPlaceName, type Place } from '@ez/places';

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

/** Why there is no position: the browser or the device said no, or it was allowed and none came. */
export type PositionProblem = 'refused' | 'unavailable';
type FoundPosition = { position: Position; problem: null };
type NoPosition = { position: null; problem: PositionProblem };
export type PositionResult = FoundPosition | NoPosition;

export type PickerBounds = { left: number; right: number; bottom: number };

/**
 * Looks for your city when you ask in the place picker. `wanted` turns false once the answer has
 * nowhere to go; `bounds` is where the picker is, so a notice can keep clear of it.
 */
export type FindMyCity = (picker: {
	wanted: () => boolean;
	bounds: () => PickerBounds | null;
}) => Promise<EntryPlace | null>;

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
let pendingPosition: Promise<PositionResult> | null = null;

/**
 * Where this device is, from the browser, which asks the person the first time.
 *
 * Saying yes to the browser is often not the end of it: Windows then asks for itself, and until
 * that is answered the browser can say no. So an allowed request that fails is made again while
 * there is time left.
 */
export function currentPosition(options: PositionOptions = {}): Promise<PositionResult> {
	if (lastPosition && Date.now() - lastPosition.at < POSITION_MAX_AGE_MS) {
		return Promise.resolve({ position: lastPosition.position, problem: null });
	}
	pendingPosition ??= findPosition(options).finally(() => (pendingPosition = null));
	return pendingPosition;
}

async function findPosition({
	geolocation = typeof navigator === 'undefined' ? null : navigator.geolocation,
	permission = locationPermission,
	limitMs = LOCATE_LIMIT_MS,
	pauseMs = 1000
}: PositionOptions): Promise<PositionResult> {
	if (!geolocation) return { position: null, problem: 'unavailable' };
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
			return { position: answer, problem: null };
		}
		const refused = answer === PERMISSION_DENIED;
		// Refused although this site is allowed: the device's own location switch is off, or its
		// prompt is still open.
		const allowed = !refused || (await asking)?.state === 'granted';
		timeLeft = limitMs - (Date.now() - startedAt) - pauseMs;
		if (!allowed || timeLeft <= 0) {
			return { position: null, problem: refused ? 'refused' : 'unavailable' };
		}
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
