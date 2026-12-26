import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareReloadMessage, reloadHiddenWindows, type OpenWindow } from '../src/open-windows.ts';

const PREPARE_RELOAD = prepareReloadMessage('journey');

interface FakeWindow extends OpenWindow {
	messages: string[];
	navigated: number;
}

/** A window as the service worker sees it. `says` is what its page replies when asked. */
function fakeWindow(
	id: string,
	state: {
		visibility: string;
		says?: unknown[];
		afterMs?: number;
		onAsked?: (window: FakeWindow) => void;
	}
): FakeWindow {
	const window: FakeWindow = {
		id,
		url: `https://app.test/${id}`,
		visibilityState: state.visibility,
		messages: [],
		navigated: 0,
		postMessage(message, transfer) {
			window.messages.push((message as { type: string }).type);
			state.onAsked?.(window);
			const [port] = transfer as unknown as MessagePort[];
			setTimeout(() => {
				for (const reply of state.says ?? []) port!.postMessage(reply);
			}, state.afterMs ?? 0);
		},
		async navigate() {
			window.navigated += 1;
			return window;
		}
	};
	return window;
}

const quick = { app: 'journey', sleep: async () => {}, answerMs: 60 };
const ready = [{ ack: true }, { ready: true }];

test('only hidden windows are reloaded; a visible one is not even asked', async () => {
	const visible = fakeWindow('visible', { visibility: 'visible', says: ready });
	const hidden = fakeWindow('hidden', { visibility: 'hidden', says: ready });
	const reloaded = await reloadHiddenWindows({
		...quick,
		listWindows: async () => [visible, hidden]
	});

	assert.deepEqual(reloaded, ['hidden']);
	assert.equal(visible.navigated, 0);
	assert.deepEqual(visible.messages, []);
	assert.deepEqual(hidden.messages, [PREPARE_RELOAD]);
	assert.equal(hidden.navigated, 1);
});

test('a page that never answers is not reloaded, such as one from before it could', async () => {
	const silent = fakeWindow('silent', { visibility: 'hidden' });
	const acknowledged = fakeWindow('acknowledged', { visibility: 'hidden', says: [{ ack: true }] });
	const garbled = fakeWindow('garbled', { visibility: 'hidden', says: ['yes please', null] });
	const reloaded = await reloadHiddenWindows({
		...quick,
		listWindows: async () => [silent, acknowledged, garbled]
	});

	assert.deepEqual(reloaded, []);
	assert.equal(silent.navigated + acknowledged.navigated + garbled.navigated, 0);
});

test('a page that says a reload would lose something is not reloaded', async () => {
	const window = fakeWindow('w', {
		visibility: 'hidden',
		says: [{ ack: true }, { ready: false }]
	});
	assert.deepEqual(await reloadHiddenWindows({ ...quick, listWindows: async () => [window] }), []);
	assert.equal(window.navigated, 0);
});

test('a page that is slow to save is waited for', async () => {
	const window = fakeWindow('w', { visibility: 'hidden', says: ready, afterMs: 30 });
	const reloaded = await reloadHiddenWindows({ ...quick, listWindows: async () => [window] });
	assert.deepEqual(reloaded, ['w']);
});

test('a window looked at during the quiet period is not asked', async () => {
	const window = fakeWindow('w', { visibility: 'hidden', says: ready });
	await reloadHiddenWindows({
		...quick,
		sleep: async () => {
			window.visibilityState = 'visible';
		},
		listWindows: async () => [window]
	});
	assert.deepEqual(window.messages, []);
	assert.equal(window.navigated, 0);
});

test('a window looked at while its page answers is not reloaded', async () => {
	const window = fakeWindow('w', {
		visibility: 'hidden',
		says: ready,
		onAsked: (asked) => (asked.visibilityState = 'visible')
	});
	await reloadHiddenWindows({ ...quick, listWindows: async () => [window] });
	assert.equal(window.navigated, 0);
});

test('a window that closes, can not be messaged or fails to reload does not stop the others', async () => {
	const closing = fakeWindow('closing', { visibility: 'hidden', says: ready });
	const detached = fakeWindow('detached', { visibility: 'hidden' });
	detached.postMessage = () => {
		throw new Error('detached');
	};
	const failing = fakeWindow('failing', { visibility: 'hidden', says: ready });
	failing.navigate = async () => {
		throw new Error('not allowed');
	};
	const fine = fakeWindow('fine', { visibility: 'hidden', says: ready });
	let lists = 0;
	const reloaded = await reloadHiddenWindows({
		...quick,
		listWindows: async () =>
			++lists === 1 ? [closing, detached, failing, fine] : [detached, failing, fine]
	});

	assert.deepEqual(reloaded, ['fine']);
	assert.equal(closing.navigated, 0);
});

test('with no hidden window it ends at once', async () => {
	let slept = false;
	const reloaded = await reloadHiddenWindows({
		...quick,
		sleep: async () => void (slept = true),
		listWindows: async () => []
	});
	assert.deepEqual(reloaded, []);
	assert.equal(slept, false);
});
