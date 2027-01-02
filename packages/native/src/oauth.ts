import { invoke } from '@tauri-apps/api/core';
import type { BrowserOAuth } from '@ez/account';
import type { AuthClient } from '@ez/auth';

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * Google, GitHub and Microsoft in the person's own browser, where they are signed in already and
 * can see whose page it is. The provider's answer comes back over this computer or from the
 * iPhone's browser sheet (RFC 8252; sign_in.rs), and the app finishes with its own cookies, as a web app's page would.
 */
export function createBrowserOAuth(
	auth: Pick<AuthClient, 'authFetch' | 'beginOAuthLink' | 'getOAuthStartUrl'>,
	app: Invoke = invoke
): BrowserOAuth {
	/** The address a request is answered with, which the app follows itself or not at all. */
	async function redirectOf(path: string) {
		const address = (await auth.authFetch(path)).headers.get('location');
		if (!address) throw new Error('The API did not answer with an address.');
		return address;
	}

	return async (provider, intent, { signal, onOpened }) => {
		// Only an answer to this address, which nobody else knows, is this sign-in's.
		const returnTo = (await app('sign_in_listen', { key: crypto.randomUUID() })) as string;
		const stop = () => void app('sign_in_stop').catch(() => {});
		signal.addEventListener('abort', stop, { once: true });
		try {
			const address =
				intent === 'link'
					? (await auth.beginOAuthLink!(provider, returnTo)).authorizationUrl
					: await redirectOf(auth.getOAuthStartUrl!(provider, returnTo));
			signal.throwIfAborted();
			// The API can refuse before there is a provider's page to show.
			if (address.startsWith(returnTo)) return new URL(address);
			const wait = app('sign_in_open', { address });
			onOpened();
			const answer = new URL((await wait) as string, returnTo);
			return answer.searchParams.has('flow')
				? new URL(await redirectOf(`/auth/oauth/callback${answer.search}`))
				: answer;
		} finally {
			signal.removeEventListener('abort', stop);
		}
	};
}
