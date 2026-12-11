// Runs the real DeviceSessions object over in-memory Durable Object storage, one object
// per name as the runtime does. Alarms run only when a test calls runDueAlarms().
import { DeviceSessions } from '../src/auth/device-sessions.ts';
import { listDeviceSessions } from '../src/auth/session-store.ts';
import type { Env } from '../src/types.ts';

class MemoryStorage {
	readonly values = new Map<string, unknown>();
	alarm: number | null = null;
	/** Puts per key, to check how often a request writes. */
	readonly writes = new Map<string, number>();

	async get(key: string) {
		return structuredClone(this.values.get(key));
	}

	async put(key: string, value: unknown) {
		this.values.set(key, structuredClone(value));
		this.writes.set(key, (this.writes.get(key) ?? 0) + 1);
	}

	async delete(key: string) {
		return this.values.delete(key);
	}

	async deleteAll() {
		this.values.clear();
		this.alarm = null;
	}

	async list({ prefix }: { prefix: string }) {
		return new Map(
			[...this.values]
				.filter(([key]) => key.startsWith(prefix))
				.map(([key, value]) => [key, structuredClone(value)])
		);
	}

	async getAlarm() {
		return this.alarm;
	}

	async setAlarm(at: number) {
		this.alarm = at;
	}
}

export type FakeDeviceSessions = DurableObjectNamespace & {
	/** The storage of a device's object, or undefined if no request reached it. */
	storage(deviceId: string): MemoryStorage | undefined;
	/** Runs every alarm that is due by Date.now(), as the runtime would. */
	runDueAlarms(): Promise<void>;
};

export function deviceSessionsNamespace(env: Env): FakeDeviceSessions {
	const objects = new Map<string, { object: DeviceSessions; storage: MemoryStorage }>();
	return {
		idFromName: (name: string) => name,
		get(id: string) {
			let entry = objects.get(id);
			if (!entry) {
				const storage = new MemoryStorage();
				const state = { storage, blockConcurrencyWhile: (run: () => Promise<void>) => run() };
				entry = {
					object: new DeviceSessions(state as unknown as DurableObjectState, env),
					storage
				};
				objects.set(id, entry);
			}
			const { object } = entry;
			return { fetch: (request: Request) => object.fetch(request) };
		},
		storage: (deviceId: string) => objects.get(deviceId)?.storage,
		async runDueAlarms() {
			for (const { object, storage } of objects.values()) {
				if (storage.alarm !== null && storage.alarm <= Date.now()) {
					storage.alarm = null;
					await object.alarm();
				}
			}
		}
	} as unknown as FakeDeviceSessions;
}

/** A device's stored session, read through the session store, or null once it is gone. */
export async function storedSession(env: Env, deviceId: string, sessionId: string) {
	const sessions = await listDeviceSessions(env, deviceId);
	return sessions.find((session) => session.sessionId === sessionId) ?? null;
}

/** How many times a request wrote a device's session record. */
export function sessionWrites(env: Env, deviceId: string, sessionId: string) {
	const storage = (env.DEVICE_SESSIONS as FakeDeviceSessions).storage(deviceId);
	return storage?.writes.get(`session:${sessionId}`) ?? 0;
}
