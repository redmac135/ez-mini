import test, { afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { CHECK_EVERY_MS, watchForUpdate } from '../src/client.ts';

class FakeContainer extends EventTarget {
	controller: object | null = null;
	checks = 0;
	async getRegistration() {
		return { update: async () => void (this.checks += 1) };
	}
}

class FakeDocument extends EventTarget {
	visibilityState = 'visible';
	dialog: object | null = null;
	querySelector() {
		return this.dialog;
	}
}

let page: FakeDocument;
const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
	page = new FakeDocument();
	(globalThis as { document?: unknown }).document = page;
});
afterEach(() => {
	delete (globalThis as { document?: unknown }).document;
	mock.timers.reset();
});

function watch(container: FakeContainer, readyToReload: () => boolean | Promise<boolean>) {
	let updates = 0;
	const watcher = watchForUpdate(container as unknown as ServiceWorkerContainer, {
		app: 'journey',
		readyToReload,
		updateReady: () => (updates += 1)
	});
	return { watcher, updates: () => updates };
}

/** What the page answers when the service worker asks it. */
async function ask(container: FakeContainer) {
	const channel = new MessageChannel();
	const said: unknown[] = [];
	channel.port1.onmessage = (event) => said.push(event.data);
	container.dispatchEvent(
		new MessageEvent('message', {
			data: { type: 'journey-prepare-reload' },
			ports: [channel.port2]
		})
	);
	await new Promise((resolve) => setTimeout(resolve, 20));
	channel.port1.close();
	return said;
}

test('the first worker is no update, and the next one is', () => {
	const container = new FakeContainer();
	const { updates } = watch(container, () => true);
	container.dispatchEvent(new Event('controllerchange'));
	assert.equal(updates(), 0);
	container.dispatchEvent(new Event('controllerchange'));
	assert.equal(updates(), 1);
});

test('a page that opened from a worker is told of the first change', () => {
	const container = new FakeContainer();
	container.controller = {};
	const { updates, watcher } = watch(container, () => true);
	container.dispatchEvent(new Event('controllerchange'));
	assert.equal(updates(), 1);
	watcher.stop();
	container.dispatchEvent(new Event('controllerchange'));
	assert.equal(updates(), 1, 'and of none once it stopped');
});

test('a page answers at once that it is there, and only then whether it can be reloaded', async () => {
	const container = new FakeContainer();
	watch(container, async () => true);
	assert.deepEqual(await ask(container), [{ ack: true }, { ready: true }]);
});

test('unsaved work, a failed save and an open dialog all say no', async () => {
	const unsaved = new FakeContainer();
	watch(unsaved, () => false);
	assert.deepEqual((await ask(unsaved)).at(-1), { ready: false });

	const failing = new FakeContainer();
	watch(failing, async () => {
		throw new Error('disk full');
	});
	assert.deepEqual((await ask(failing)).at(-1), { ready: false });

	const signingIn = new FakeContainer();
	watch(signingIn, () => true);
	page.dialog = {};
	assert.deepEqual((await ask(signingIn)).at(-1), { ready: false });
});

test("another app's message, and one with nowhere to answer, are left alone", async () => {
	const container = new FakeContainer();
	watch(container, () => assert.fail('not asked'));
	container.dispatchEvent(new MessageEvent('message', { data: { type: 'blank-prepare-reload' } }));
	container.dispatchEvent(
		new MessageEvent('message', { data: { type: 'journey-prepare-reload' } })
	);
	container.dispatchEvent(new MessageEvent('message', { data: null }));
	await settle();
});

test('a page left open looks for a new version when it is looked at again, at most once an hour', async () => {
	mock.timers.enable({ apis: ['Date'] });
	const container = new FakeContainer();
	watch(container, () => true);
	const lookAgain = async () => {
		page.dispatchEvent(new Event('visibilitychange'));
		await settle();
	};
	await lookAgain();
	assert.equal(container.checks, 0);
	mock.timers.tick(CHECK_EVERY_MS);
	page.visibilityState = 'hidden';
	await lookAgain();
	assert.equal(container.checks, 0);
	page.visibilityState = 'visible';
	await lookAgain();
	await lookAgain();
	assert.equal(container.checks, 1);
});
