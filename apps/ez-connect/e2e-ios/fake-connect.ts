import { startFakeApi, type FakeRoute } from '../../../packages/native/testing/fake-api';
import type { RemoteConnectRecord } from '../src/lib/connect/sync';
import { emptyContactData, type Channel } from '../src/lib/connect/types';

const EMAIL = 'a@example.test';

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

/** Connect's API and its database, for one account. */
export async function startFakeConnect() {
	const records = new Map<string, RemoteConnectRecord>();
	let changes = 0;

	/** Keeps a record as the database does, which says when it took it in. */
	function keep(record: RemoteConnectRecord) {
		const at = new Date(Date.UTC(2027, 0, 1) + (changes += 1)).toISOString();
		const kept = { ...record, user_id: session.userId, sync_updated_at: at };
		records.set(kept.id, kept);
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
		// The fuller city list finds no more than the one on the phone.
		if (path.startsWith('/places/')) return json({ places: [] });
		if (!device.sessions().activeSession) return json({ error: 'Sign in first.' }, 401);

		if (path === '/connect/records') {
			if (request.method() === 'POST') {
				return json(keep(request.postDataJSON() as RemoteConnectRecord));
			}
			const since = url.searchParams.get('since') ?? '';
			const changed = [...records.values()].filter((record) => record.sync_updated_at > since);
			return json({ records: changed, nextCursor: null });
		}
		return json({});
	}

	const api = await startFakeApi(EMAIL, () => new Device(), answer);
	return {
		...api,
		/** The first names of those in each check-in. */
		checkIns: () =>
			[...records.values()].flatMap(({ data }) =>
				'contactIds' in data
					? [
							data.contactIds.map((id) => {
								const contact = records.get(id)?.data;
								return contact && 'firstName' in contact ? contact.firstName : id;
							})
						]
					: []
			),
		add(firstName: string, lastName: string, channels: Channel[] = []) {
			const at = new Date().toISOString();
			keep({
				id: crypto.randomUUID(),
				user_id: session.userId,
				kind: 'contact',
				data: {
					...emptyContactData(),
					firstName,
					lastName,
					channels,
					pinnedChannelId: channels[0]?.id ?? null
				},
				created_at: at,
				updated_at: at,
				sync_updated_at: at,
				deleted_at: null
			});
		}
	};
}
