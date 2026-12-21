/**
 * The OAuth sign-in providers every EZ Mini app offers, in the order they are shown.
 *
 * The API, the auth client and the shared sign-in and Profile screens all read this list, so
 * adding a provider here adds it everywhere. `id` is the Supabase Auth provider name.
 */
export const OAUTH_PROVIDERS = [
	{ id: 'google', label: 'Google' },
	{ id: 'github', label: 'GitHub' },
	{ id: 'azure', label: 'Microsoft' }
] as const;

export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number]['id'];

export const OAUTH_PROVIDER_IDS: readonly OAuthProvider[] = OAUTH_PROVIDERS.map(
	(provider) => provider.id
);

export function isOAuthProvider(value: unknown): value is OAuthProvider {
	return typeof value === 'string' && (OAUTH_PROVIDER_IDS as readonly string[]).includes(value);
}

/** The name shown for a sign-in method, including `email` and providers this list doesn't know. */
export function getAuthProviderLabel(provider: string) {
	if (provider === 'email') return 'Email';
	const known = OAUTH_PROVIDERS.find((entry) => entry.id === provider);
	if (known) return known.label;
	return provider.slice(0, 1).toUpperCase() + provider.slice(1);
}
