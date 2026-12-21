// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
	namespace App {
		interface PageState {
			/** The screen shown over the contact list, kept in history so Back closes it. */
			screen?:
				| { name: 'contact'; id: string }
				| { name: 'edit'; id: string | null }
				| { name: 'meetup'; ids: string[] }
				| { name: 'checkin'; ids: string[] }
				| { name: 'search' }
				| { name: 'catchup' };
		}
	}
}

export {};
