import type { Env } from '../types.ts';

export const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const RECORD_PREFIX = 'session:';
const IMPORTED_KEY = 'imported-kv';

type Op =
	| { op: 'list'; deviceId: string }
	| { op: 'get'; deviceId: string; sessionId: string }
	| { op: 'put'; deviceId: string; sessionId: string; value: unknown }
	| { op: 'delete'; deviceId: string; sessionId: string };

interface StoredRecord {
	value: unknown;
	storedUntil: number;
}

/** Where sessions were kept before this object; they are read once, then only deleted. */
export function legacySessionKey(deviceId: string, sessionId: string) {
	return `device:${deviceId}:session:${sessionId}`;
}

/**
 * The device's session records. One object per device, so a write is visible to the
 * next request from that device. A record lasts 90 days from its last write; an alarm
 * deletes expired records, and the whole object once none is left.
 */
export class DeviceSessions {
	private readonly state: DurableObjectState;
	private readonly env: Env;

	constructor(state: DurableObjectState, env: Env) {
		this.state = state;
		this.env = env;
	}

	async fetch(request: Request) {
		const body = (await request.json()) as Op;
		await this.importKvSessions(body.deviceId);
		const storage = this.state.storage;
		const now = Date.now();
		switch (body.op) {
			case 'list': {
				const records = await storage.list<StoredRecord>({ prefix: RECORD_PREFIX });
				return Response.json(
					[...records.values()]
						.filter((record) => record.storedUntil > now)
						.map((record) => record.value)
				);
			}
			case 'get': {
				const record = await storage.get<StoredRecord>(RECORD_PREFIX + body.sessionId);
				return Response.json(record && record.storedUntil > now ? record.value : null);
			}
			case 'put':
				await this.store(body.sessionId, { value: body.value, storedUntil: now + SESSION_TTL_MS });
				return Response.json(null);
			case 'delete':
				await storage.delete(RECORD_PREFIX + body.sessionId);
				await this.env.SESSIONS.delete(legacySessionKey(body.deviceId, body.sessionId));
				return Response.json(null);
		}
	}

	async alarm() {
		const storage = this.state.storage;
		const now = Date.now();
		let next = Infinity;
		for (const [key, record] of await storage.list<StoredRecord>({ prefix: RECORD_PREFIX })) {
			if (record.storedUntil <= now) await storage.delete(key);
			else next = Math.min(next, record.storedUntil);
		}
		if (next === Infinity) await storage.deleteAll();
		else await storage.setAlarm(next);
	}

	private async store(sessionId: string, record: StoredRecord) {
		const storage = this.state.storage;
		await storage.put(RECORD_PREFIX + sessionId, record);
		await storage.put(IMPORTED_KEY, true);
		const alarm = await storage.getAlarm();
		if (alarm === null || record.storedUntil < alarm) await storage.setAlarm(record.storedUntil);
	}

	/**
	 * Copies the sessions KV still holds for this device, until one is found or written.
	 * KV `list()` can lag, so a session saved to KV moments before may be missed.
	 */
	private async importKvSessions(deviceId: string) {
		if (await this.state.storage.get(IMPORTED_KEY)) return;
		await this.state.blockConcurrencyWhile(async () => {
			if (await this.state.storage.get(IMPORTED_KEY)) return;
			const prefix = legacySessionKey(deviceId, '');
			const list = await this.env.SESSIONS.list({ prefix });
			const now = Date.now();
			for (const entry of list.keys) {
				const value = await this.env.SESSIONS.get(entry.name, 'json');
				const storedUntil = entry.expiration ? entry.expiration * 1000 : now + SESSION_TTL_MS;
				if (value && storedUntil > now)
					await this.store(entry.name.slice(prefix.length), { value, storedUntil });
			}
		});
	}
}
