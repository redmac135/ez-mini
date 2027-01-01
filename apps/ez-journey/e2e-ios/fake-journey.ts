import { startFakeApi, type FakeRoute } from '../../../packages/native/testing/fake-api';
import type { RemoteJourneyEntry } from '../src/lib/journey/sync';

export const EMAIL = 'a@example.test';

const session = {
	sessionId: 'session-a',
	userId: '0a0a0a0a-0000-4000-8000-00000000000a',
	email: EMAIL,
	username: 'Account A',
	displayName: 'Account A',
	createdAt: 1,
	lastUsedAt: 2,
	active: true
};

/** Journey's API and its database, for one account. */
export async function startFakeJourney() {
	const entries = new Map<string, RemoteJourneyEntry>();
	const photos = new Map<string, { body: Buffer; contentType: string }>();
	let changes = 0;

	/** Keeps an entry as the database does, which says when it took it in. */
	function keep(entry: RemoteJourneyEntry) {
		const at = new Date(Date.UTC(2027, 0, 1) + (changes += 1)).toISOString();
		const kept = { ...entry, user_id: session.userId, sync_updated_at: at };
		entries.set(kept.id, kept);
		return kept;
	}

	class Device {
		private signedIn = false;
		signIn() {
			this.signedIn = true;
		}
		sessions() {
			const sessions = this.signedIn ? [session] : [];
			return { activeSession: sessions[0] ?? null, sessions };
		}
	}

	function answer(device: Device, route: FakeRoute) {
		const request = route.request();
		const url = new URL(request.url());
		const path = url.pathname.replace('/v1', '');
		const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
		if (path === '/auth/session' || path === '/auth/accounts') return json(device.sessions());
		if (path.startsWith('/places/')) return json({ place: null, places: [], suggestions: [] });
		if (!device.sessions().activeSession) return json({ error: 'Sign in first.' }, 401);

		if (path === '/journey/entries') {
			if (request.method() === 'POST') {
				return json(keep(request.postDataJSON() as RemoteJourneyEntry));
			}
			const since = url.searchParams.get('since') ?? '';
			const changed = [...entries.values()].filter((entry) => entry.sync_updated_at > since);
			return json({ entries: changed, nextCursor: null });
		}
		const photo = /^\/photos\/(\w+)$/.exec(path)?.[1];
		if (photo && request.method() === 'PUT') {
			const contentType = request.headers()['content-type'] ?? '';
			photos.set(photo, { body: request.postDataBuffer(), contentType });
			return json({ id: photo });
		}
		if (photo) {
			const kept = photos.get(photo);
			return kept ? route.fulfill(kept) : json({ error: 'No such photo.' }, 404);
		}
		if (path === '/repeat/habits' || path === '/repeat/completions') return json([]);
		if (path === '/connect/records') return json({ records: [], nextCursor: null });
		return json({});
	}

	const api = await startFakeApi(EMAIL, () => new Device(), answer);
	return {
		...api,
		photos,
		texts: () => [...entries.values()].map((entry) => entry.text),
		add(text: string) {
			const at = new Date().toISOString();
			keep({
				id: crypto.randomUUID(),
				user_id: session.userId,
				text,
				created_at: at,
				updated_at: at,
				sync_updated_at: at,
				deleted_at: null
			});
		}
	};
}
