// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
	namespace App {
		interface PageState {
			/** The page the drawer opened, kept in history so Back returns to the one before. */
			view?: import('./lib/journey').JourneyView;
		}
	}
}

export {};
