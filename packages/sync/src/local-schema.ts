/**
 * Ordered upgrade steps for an app's local IndexedDB database.
 *
 * Each step moves the database from `version - 1` to `version`. Steps run inside the
 * `versionchange` transaction that `indexedDB.open` creates, so an upgrade is all or nothing:
 * if any step throws, the browser aborts the transaction, the database stays at its old
 * version with its records intact, and the next open retries every pending step.
 *
 * Steps must be synchronous IndexedDB work on the given transaction. They transform records in
 * place and never drop records that have not synced yet. See docs/versioning.md.
 */
export interface LocalSchemaStep<Db = IDBDatabase, Tx = IDBTransaction> {
	/** The database version this step produces. */
	version: number;
	/** What the step changes, kept for docs/releases.md. */
	description: string;
	upgrade(context: { db: Db; transaction: Tx; oldVersion: number }): void;
}

export interface LocalSchema<Db = IDBDatabase, Tx = IDBTransaction> {
	/** The version to pass to `indexedDB.open`. */
	version: number;
	steps: readonly LocalSchemaStep<Db, Tx>[];
	/** Runs every step newer than `oldVersion`, oldest first. */
	upgrade(db: Db, transaction: Tx, oldVersion: number): void;
}

/**
 * Validates an app's upgrade steps and returns its schema. The first step is the app's baseline:
 * it must bring any older database, including an empty one, to its version. Each later step
 * must be exactly one version newer than the step before it.
 */
export function defineLocalSchema<Db = IDBDatabase, Tx = IDBTransaction>(
	steps: readonly LocalSchemaStep<Db, Tx>[]
): LocalSchema<Db, Tx> {
	if (steps.length === 0) throw new Error('A local schema needs at least one step.');
	steps.forEach((step, index) => {
		if (!Number.isSafeInteger(step.version) || step.version < 1) {
			throw new Error(`Local schema step ${index} has an invalid version: ${step.version}`);
		}
		if (!step.description.trim()) {
			throw new Error(`Local schema step ${step.version} needs a description.`);
		}
		const previous = steps[index - 1];
		if (previous && step.version !== previous.version + 1) {
			throw new Error(
				`Local schema steps must be sequential: ${previous.version} is followed by ${step.version}.`
			);
		}
	});

	const version = steps.at(-1)!.version;
	return {
		version,
		steps,
		upgrade(db, transaction, oldVersion) {
			if (oldVersion > version) {
				throw new Error(`Local data version ${oldVersion} is newer than this app (${version}).`);
			}
			for (const step of steps) {
				if (step.version > oldVersion) step.upgrade({ db, transaction, oldVersion });
			}
		}
	};
}
