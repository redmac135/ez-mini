// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		interface PageState {
			/** The page a history entry shows; back and forward go by it. */
			pageId?: string;
		}
		// interface Platform {}
	}
}

export {};
