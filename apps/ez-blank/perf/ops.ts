import type { CDPSession, Page } from 'playwright/test';

export const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!;
export const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)]!;
const one = (value: number) => Math.round(value * 10) / 10;

/** Notes how long each key takes until its frame has been drawn. */
export const addTimers = (page: Page) =>
	page.evaluate(() => {
		const w = window as any;
		if (w.perf) return;
		w.afterPaint = () =>
			new Promise<void>((done) =>
				requestAnimationFrame(() => {
					const channel = new MessageChannel();
					channel.port1.onmessage = () => done();
					channel.port2.postMessage(0);
				})
			);
		w.perf = { keys: [] as number[], armed: false };
		window.addEventListener('keydown', () => {
			if (!w.perf.armed) return;
			// From when the page starts on the key, so the driver's own delay is left out.
			const from = performance.now();
			void w.afterPaint().then(() => w.perf.keys.push(performance.now() - from));
		}, { capture: true });
	});

export async function keyTimes(page: Page, press: () => Promise<void>, count: number, gap = 60) {
	await page.evaluate(() => Object.assign((window as any).perf, { keys: [], armed: true }));
	for (let index = 0; index < count; index += 1) {
		await press();
		await page.waitForFunction((n) => (window as any).perf.keys.length > n, index, { timeout: 120_000, polling: 20 });
		await page.waitForTimeout(gap);
	}
	const keys = await page.evaluate(() => ((window as any).perf.armed = false, (window as any).perf.keys as number[]));
	return { key: one(median(keys)), keyP95: one(p95(keys)) };
}

/** Frames drawn while the wheel turns for about two seconds, and the longest waits between them. */
export async function scrolling(page: Page) {
	await page.evaluate(() => {
		const w = window as any;
		w.frames = [];
		let last = performance.now();
		w.watching = true;
		const step = () => {
			const now = performance.now();
			w.frames.push(now - last);
			last = now;
			if (w.watching) requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	});
	for (let index = 0; index < 60; index += 1) {
		await page.mouse.wheel(0, 700);
		await page.waitForTimeout(30);
	}
	const frames = await page.evaluate(() => ((window as any).watching = false, (window as any).frames.slice(2) as number[]));
	return { scrollP95: one(p95(frames)), scrollWorst: one(Math.max(...frames)) };
}

export const pasteText = (page: Page, text: string) =>
	page.evaluate(async (pasted) => {
		const editor = document.querySelector<HTMLElement>('[role="textbox"], .cm-content')!;
		const data = new DataTransfer();
		data.setData('text/plain', pasted);
		const from = performance.now();
		editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
		await (window as any).afterPaint();
		return Math.round(performance.now() - from);
	}, text);

export async function memory(cdp: CDPSession | null) {
	if (!cdp) return {};
	await cdp.send('HeapProfiler.collectGarbage');
	const { usedSize } = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number };
	const { nodes } = (await cdp.send('Memory.getDOMCounters')) as { nodes: number };
	return { heapMB: Math.round(usedSize / 1e5) / 10, nodes };
}
