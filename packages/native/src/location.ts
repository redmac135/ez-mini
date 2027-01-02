import { invoke } from '@tauri-apps/api/core';

/** What `GeolocationPositionError` calls them. */
const DENIED = 1;
const UNAVAILABLE = 2;

/**
 * The phone's location from the app itself, in the shape of `navigator.geolocation`, which would
 * make iOS ask a second time, at every start (packages/native/rust/src/ios/location.rs).
 */
export const phoneLocation: Pick<Geolocation, 'getCurrentPosition'> = {
	getCurrentPosition(found, failed) {
		const fail = (code: number) => failed?.({ code } as GeolocationPositionError);
		invoke<{ lat: number; lng: number } | null>('locate').then(
			(place) => {
				if (!place) return fail(DENIED);
				found({
					coords: { latitude: place.lat, longitude: place.lng }
				} as GeolocationPosition);
			},
			() => fail(UNAVAILABLE)
		);
	}
};
