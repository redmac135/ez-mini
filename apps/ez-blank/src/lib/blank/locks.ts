/**
 * Named locks shared by every tab of the browser profile (the Web Locks API). Sync holds one
 * per account while it compares the server's list of pages with the device's, so two tabs
 * never act on different answers at once: a pass that sees a share revoked and one that sees
 * it granted again run one after the other, in order.
 */
export interface Locks {
	run<T>(name: string, task: () => Promise<T>): Promise<T>;
}

interface LockManagerLike {
	request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export function browserLocks(): Locks {
	const manager = (globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks;
	if (manager && typeof manager.request === 'function') {
		return { run: (name, task) => manager.request(name, () => task()) };
	}
	// Without Web Locks only this tab's own work is ordered. Every step is still safe to run
	// twice, so other tabs at worst repeat a request.
	return createMemoryLocks();
}

/** Locks within one JavaScript realm, for tests and for browsers without Web Locks. */
export function createMemoryLocks(): Locks {
	const tails = new Map<string, Promise<unknown>>();
	return {
		run(name, task) {
			const previous = tails.get(name) ?? Promise.resolve();
			const run = previous.then(task, task);
			const tail = run.catch(() => {});
			tails.set(name, tail);
			void tail.then(() => {
				if (tails.get(name) === tail) tails.delete(name);
			});
			return run;
		}
	};
}
