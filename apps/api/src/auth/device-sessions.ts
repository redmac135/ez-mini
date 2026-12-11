import type { Env } from '../types.ts';

const RECORD_PREFIX = 'session:';
const IMPORTED_KEY = 'imported-kv';

type Op =
	| { op: 'list'; deviceId: string }
	| { op: 'get'; deviceId: string; sessionId: string }
	| { op: 'put'; deviceId: string; sessionId: string; value: unknown; ttlSeconds: number }
	| { op: 'delete'; deviceId: string; sessionId: string };

interface StoredRecord {
	value: unknown;
	storedUntil: number;
}

/**
 * The device's session records. One object per device, so a write is visible to the
 * next request from that device. KV `list()` and `get()` can lag a `put()`.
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
				const values: unknown[] = [];
				for (const [key, record] of records) {
					if (record.storedUntil > now) values.push(record.value);
					else await storage.delete(key);
				}
				return Response.json(values);
			}
			case 'get': {
				const key = RECORD_PREFIX + body.sessionId;
				const record = await storage.get<StoredRecord>(key);
				if (record && record.storedUntil <= now) await storage.delete(key);
				return Response.json(record && record.storedUntil > now ? record.value : null);
			}
			case 'put':
				await storage.put(RECORD_PREFIX + body.sessionId, {
					value: body.value,
					storedUntil: now + body.ttlSeconds * 1000
				} satisfies StoredRecord);
				return Response.json(null);
			case 'delete':
				await storage.delete(RECORD_PREFIX + body.sessionId);
				return Response.json(null);
		}
	}

	/** Sessions saved to KV before this object existed are copied in once. */
	private async importKvSessions(deviceId: string) {
		if (await this.state.storage.get(IMPORTED_KEY)) return;
		await this.state.blockConcurrencyWhile(async () => {
			if (await this.state.storage.get(IMPORTED_KEY)) return;
			const prefix = `device:${deviceId}:session:`;
			const list = await this.env.SESSIONS.list({ prefix });
			for (const entry of list.keys) {
				const value = await this.env.SESSIONS.get(entry.name, 'json');
				if (!value) continue;
				await this.state.storage.put(RECORD_PREFIX + entry.name.slice(prefix.length), {
					value,
					storedUntil: entry.expiration ? entry.expiration * 1000 : Infinity
				} satisfies StoredRecord);
			}
			await this.state.storage.put(IMPORTED_KEY, true);
		});
	}
}
