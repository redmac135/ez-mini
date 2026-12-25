import type { CDPSession, Page } from 'playwright/test';
import { addTimers, keyTimes, memory, pasteText, scrolling } from './ops';
import { pageText } from './text';

type Numbers = Record<string, number | string>;
/** Everything done to an open page, the same for the website and the installed app. */
export async function usePage(page: Page, cdp: CDPSession | null, lines: number, log: (n: Numbers) => void) {
	await addTimers(page);
	const step = async (what: string, run: () => Promise<Numbers>) => {
		const from = Date.now();
		try {
			log({ what, ...(await run()) });
		} catch (error) {
			log({ what, failed: String(error).split('\n')[0]!.slice(0, 160), after: Date.now() - from });
		}
	};
	const caretAt = (line: number) =>
		page.evaluate((index) => {
			const editor = document.querySelector<HTMLElement>('.editable')!;
			const element = editor.children[index]!;
			element.scrollIntoView({ block: 'center' });
			editor.focus({ preventScroll: true });
			const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
			let node = walker.nextNode() as Text | null;
			for (let next = node; next; next = walker.nextNode() as Text | null) node = next;
			getSelection()!.collapse(node ?? element, node?.length ?? 0);
		}, line);
	await step('memory open', async () => await memory(cdp) as Numbers);
	const keys = lines >= 100_000 ? 12 : 30;
	const at = (n: number) => n - (n % 5);
	for (const [where, line] of [['start', 5], ['middle', at(lines >> 1)], ['end', at(lines - 5)]] as const) {
		await step(`type ${where}`, async () => {
			await caretAt(line);
			await page.waitForTimeout(500);
			return keyTimes(page, () => page.keyboard.press('k'), keys);
		});
	}
	await step('enter middle', async () => {
		await caretAt(at(lines >> 1));
		return keyTimes(page, () => page.keyboard.press('Enter'), 6);
	});
	await step('scroll', async () => {
		await page.evaluate(() => (document.scrollingElement!.scrollTop = 0));
		await page.mouse.move(600, 400);
		await page.waitForTimeout(500);
		return scrolling(page);
	});
	await step('select all', async () => {
		await caretAt(5);
		return keyTimes(page, () => page.keyboard.press('ControlOrMeta+a'), 1);
	});
	await step('undo memory, 100 steps', async () => {
		await caretAt(5);
		const before = await memory(cdp) as { heapMB: number };
		for (let index = 0; index < (lines >= 100_000 ? 25 : 50); index += 1) {
			await page.keyboard.press('k');
			await page.keyboard.press('Backspace');
		}
		await page.waitForTimeout(1500);
		const after = await memory(cdp) as { heapMB: number };
		return { steps: lines >= 100_000 ? 50 : 100, beforeMB: before.heapMB, afterMB: after.heapMB };
	});
	await step('undo', async () => keyTimes(page, () => page.keyboard.press('ControlOrMeta+z'), 5));
	await step('paste 10,000 lines', async () => {
		await caretAt(at(lines >> 1));
		return { ms: await pasteText(page, pageText(10_000)) };
	});
	await step('undo the paste', async () => keyTimes(page, () => page.keyboard.press('ControlOrMeta+z'), 1));
	await step('rendered view', async () => keyTimes(page, () => page.keyboard.press('ControlOrMeta+e'), 1));
	await step('back to source', async () => keyTimes(page, () => page.keyboard.press('ControlOrMeta+e'), 1));
}
