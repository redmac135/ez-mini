import test from 'node:test';
import assert from 'node:assert/strict';
import {
	ANSWER_WAIT_MS,
	PREPARE_RELOAD,
	UPDATE_READY,
	updateOpenWindows,
	type UpdateWindow
} from '../src/lib/pwa/update-windows.ts';
import { listenForUpdate, safeToReload } from '../src/lib/pwa/update-listener.ts';

interface FakeWindow extends UpdateWindow {
	messages: string[];
	navigated: number;
}

/**
 * A window as the service worker sees it. `answer` is what the page replies to "can I reload":
 * a value replies with it, `undefined` is a page that never answers (an older version). `ack`
 * makes the page acknowledge first, as a page of this version does, and `answerAfterMs` delays
 * the final answer.
 */
function fakeWindow(
	id: string,
	state: {
		visibility: string;
		answer?: { ready: boolean };
		ack?: boolean;
		answerAfterMs?: number;
		navigateError?: boolean;
	}
): FakeWindow {
	const window: FakeWindow = {
		id,
		url: `https://app.test/${id}`,
		visibilityState: state.visibility,
		messages: [],
		navigated: 0,
		postMessage(message, transfer) {
			const { type } = message as { type: string };
			window.messages.push(type);
			if (type !== PREPARE_RELOAD) return;
			const [port] = transfer as unknown as MessagePort[];
			if (state.ack) port!.postMessage({ ack: true });
			const answer = state.answer;
			if (!answer) return;
			if (state.answerAfterMs === undefined) port!.postMessage(answer);
			else setTimeout(() => port!.postMessage(answer), state.answerAfterMs);
		},
		async navigate() {
			if (state.navigateError) throw new Error('not allowed');
			window.navigated += 1;
			return window;
		}
	};
	return window;
}

const quick = { sleep: async () => {}, quietMs: 0, answerMs: 30 };
const outcomes = (reports: Array<{ id: string; outcome: string }>) =>
	Object.fromEntries(reports.map((report) => [report.id, report.outcome]));

test('only hidden windows are reloaded; a visible one is told and left alone', async () => {
	const visible = fakeWindow('visible', { visibility: 'visible', answer: { ready: true } });
	const hidden = fakeWindow('hidden', { visibility: 'hidden', answer: { ready: true } });
	const reports = await updateOpenWindows({ ...quick, listWindows: async () => [visible, hidden] });

	assert.deepEqual(outcomes(reports), { visible: 'warned', hidden: 'reloaded' });
	assert.equal(visible.navigated, 0);
	assert.deepEqual(visible.messages, [UPDATE_READY]);
	assert.equal(hidden.navigated, 1);
});

test('a window that is not hidden is never reloaded, whatever it reports', async () => {
	for (const visibility of ['visible', 'prerender', 'unloaded', '']) {
		const window = fakeWindow('w', { visibility, answer: { ready: true } });
		await updateOpenWindows({ ...quick, listWindows: async () => [window] });
		assert.equal(window.navigated, 0, visibility);
	}
});

test('a window that turns visible during the quiet period is told, not reloaded', async () => {
	const window = fakeWindow('w', { visibility: 'hidden', answer: { ready: true } });
	const reports = await updateOpenWindows({
		...quick,
		sleep: async () => {
			window.visibilityState = 'visible';
		},
		listWindows: async () => [window]
	});

	assert.equal(window.navigated, 0);
	assert.deepEqual(outcomes(reports), { w: 'warned' });
	assert.ok(window.messages.includes(UPDATE_READY));
	assert.ok(!window.messages.includes(PREPARE_RELOAD), 'it was not even asked');
});

test('a window that turns visible while its page is answering is not reloaded', async () => {
	const window = fakeWindow('w', { visibility: 'hidden' });
	const post = window.postMessage;
	window.postMessage = (message, transfer) => {
		post(message, transfer);
		if ((message as { type: string }).type === PREPARE_RELOAD) {
			window.visibilityState = 'visible';
			(transfer as unknown as MessagePort[])[0]!.postMessage({ ready: true });
		}
	};
	const reports = await updateOpenWindows({ ...quick, listWindows: async () => [window] });

	assert.equal(window.navigated, 0);
	assert.deepEqual(outcomes(reports), { w: 'warned' });
});

test('a page that says it is unsaved is not reloaded', async () => {
	const window = fakeWindow('w', { visibility: 'hidden', answer: { ready: false } });
	const reports = await updateOpenWindows({ ...quick, listWindows: async () => [window] });

	assert.equal(window.navigated, 0);
	assert.deepEqual(outcomes(reports), { w: 'unsaved' });
});

test('an older page that never answers is reloaded only after it stayed hidden', async () => {
	const order: string[] = [];
	const window = fakeWindow('w', { visibility: 'hidden' });
	const reports = await updateOpenWindows({
		...quick,
		sleep: async () => void order.push('quiet'),
		listWindows: async () => {
			order.push('list');
			return [window];
		}
	});

	assert.deepEqual(outcomes(reports), { w: 'reloaded' });
	assert.equal(window.navigated, 1);
	assert.equal(order.indexOf('quiet') > 0, true, 'it waited before looking again');
	assert.equal(
		order.filter((entry) => entry === 'list').length >= 3,
		true,
		'and checked again before the reload'
	);
});

test('a page that acknowledged is waited for past the acknowledgement window, and reloaded only on its answer', async () => {
	const window = fakeWindow('w', {
		visibility: 'hidden',
		ack: true,
		answer: { ready: true },
		answerAfterMs: ANSWER_WAIT_MS + 300
	});
	const asked = Date.now();
	let answeredAt = 0;
	const navigate = window.navigate.bind(window);
	window.navigate = async (url) => {
		answeredAt = Date.now();
		return navigate(url);
	};
	const reports = await updateOpenWindows({
		sleep: async () => {},
		quietMs: 0,
		listWindows: async () => [window]
	});

	assert.deepEqual(outcomes(reports), { w: 'reloaded' });
	assert.equal(window.navigated, 1);
	assert.ok(answeredAt - asked >= ANSWER_WAIT_MS + 300, 'not before the page had answered');
});

test('a page that acknowledged but never answers is not reloaded', async () => {
	const window = fakeWindow('w', { visibility: 'hidden', ack: true });
	const reports = await updateOpenWindows({
		...quick,
		finalAnswerMs: 100,
		listWindows: async () => [window]
	});

	assert.equal(window.navigated, 0);
	assert.deepEqual(outcomes(reports), { w: 'unsaved' });
});

test('a page that acknowledged and then says it is not ready is not reloaded', async () => {
	const window = fakeWindow('w', {
		visibility: 'hidden',
		ack: true,
		answer: { ready: false },
		answerAfterMs: 60
	});
	const reports = await updateOpenWindows({ ...quick, listWindows: async () => [window] });

	assert.equal(window.navigated, 0);
	assert.deepEqual(outcomes(reports), { w: 'unsaved' });
});

test('a window that turns visible while its page finishes saving is not reloaded', async () => {
	const window = fakeWindow('w', {
		visibility: 'hidden',
		ack: true,
		answer: { ready: true },
		answerAfterMs: 80
	});
	setTimeout(() => (window.visibilityState = 'visible'), 40);
	const reports = await updateOpenWindows({ ...quick, listWindows: async () => [window] });

	assert.equal(window.navigated, 0);
	assert.deepEqual(outcomes(reports), { w: 'warned' });
});

test('a garbled answer counts as no answer, not as permission or refusal', async () => {
	const window = fakeWindow('w', { visibility: 'hidden' });
	const post = window.postMessage;
	window.postMessage = (message, transfer) => {
		post(message, transfer);
		if ((message as { type: string }).type === PREPARE_RELOAD) {
			(transfer as unknown as MessagePort[])[0]!.postMessage('yes please');
		}
	};
	const reports = await updateOpenWindows({ ...quick, listWindows: async () => [window] });

	assert.deepEqual(outcomes(reports), { w: 'reloaded' });
});

test('a window closed during the pass is skipped, and a failed reload does not stop the others', async () => {
	const closing = fakeWindow('closing', { visibility: 'hidden', answer: { ready: true } });
	const failing = fakeWindow('failing', {
		visibility: 'hidden',
		answer: { ready: true },
		navigateError: true
	});
	const fine = fakeWindow('fine', { visibility: 'hidden', answer: { ready: true } });
	let lists = 0;
	const reports = await updateOpenWindows({
		...quick,
		listWindows: async () => (++lists === 1 ? [closing, failing, fine] : [failing, fine])
	});

	assert.deepEqual(outcomes(reports), { closing: 'closed', failing: 'failed', fine: 'reloaded' });
	assert.equal(fine.navigated, 1);
});

test('with no windows open nothing happens', async () => {
	assert.deepEqual(await updateOpenWindows({ ...quick, listWindows: async () => [] }), []);
});

test('a window the worker cannot message is still handled', async () => {
	const window = fakeWindow('w', { visibility: 'hidden', answer: { ready: true } });
	window.postMessage = () => {
		throw new Error('detached');
	};
	const reports = await updateOpenWindows({ ...quick, listWindows: async () => [window] });
	assert.deepEqual(outcomes(reports), { w: 'reloaded' });
});

test('a page answers the worker only after it has saved, and not at all about visible updates', async () => {
	const listeners = new Map<string, (event: MessageEvent) => void>();
	const source = {
		addEventListener: (name: string, fn: EventListener) =>
			listeners.set(name, fn as unknown as (event: MessageEvent) => void),
		removeEventListener: (name: string) => void listeners.delete(name)
	};
	const events: string[] = [];
	let release!: (ready: boolean) => void;
	const stop = listenForUpdate(source, {
		readyToReload: () =>
			new Promise<boolean>((resolve) => {
				events.push('saving');
				release = resolve;
			}),
		updateReady: () => void events.push('ready')
	});

	listeners.get('message')!(new MessageEvent('message', { data: { type: UPDATE_READY } }));
	assert.deepEqual(events, ['ready']);

	const channel = new MessageChannel();
	const answered: unknown[] = [];
	channel.port1.onmessage = (event) => answered.push(event.data);
	listeners.get('message')!(
		new MessageEvent('message', { data: { type: PREPARE_RELOAD }, ports: [channel.port2] })
	);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(answered, [{ ack: true }], 'only an acknowledgement while the page is saving');
	release(true);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(answered, [{ ack: true }, { ready: true }]);

	listeners.get('message')!(new MessageEvent('message', { data: { type: 'something-else' } }));
	listeners.get('message')!(new MessageEvent('message', { data: null }));
	assert.deepEqual(events, ['ready', 'saving']);
	stop();
	assert.equal(listeners.size, 0);
	channel.port1.close();
});

test('a page whose save fails answers not ready', async () => {
	const listeners = new Map<string, (event: MessageEvent) => void>();
	const source = {
		addEventListener: (name: string, fn: EventListener) =>
			listeners.set(name, fn as unknown as (event: MessageEvent) => void),
		removeEventListener: () => {}
	};
	listenForUpdate(source, {
		readyToReload: async () => {
			throw new Error('disk full');
		},
		updateReady() {}
	});
	const channel = new MessageChannel();
	const answered: unknown[] = [];
	channel.port1.onmessage = (event) => answered.push(event.data);
	listeners.get('message')!(
		new MessageEvent('message', { data: { type: PREPARE_RELOAD }, ports: [channel.port2] })
	);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(answered, [{ ack: true }, { ready: false }]);
	channel.port1.close();
});

test('a reload is safe only when everything this page holds is on the device', () => {
	const safe = { loaded: true, localSaveFailed: false, savingBlocked: false, promptOpen: false };
	assert.equal(safeToReload(safe), true);
	for (const unsafe of ['loaded', 'localSaveFailed', 'savingBlocked', 'promptOpen'] as const) {
		const state = { ...safe, [unsafe]: unsafe === 'loaded' ? false : true };
		assert.equal(safeToReload(state), false, unsafe);
	}
});
