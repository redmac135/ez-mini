import { chromium, firefox, test, webkit } from 'playwright/test';
import { addTimers, keyTimes, median, memory, pasteText, scrolling } from './ops';
import { pageText } from './text';
import { serveBuild } from './server.mjs';

const ENGINE = process.env.ENGINE ?? 'chromium';
const engine = { chromium, firefox, webkit }[ENGINE]!;
const SIZES = (process.env.SIZES ?? '1000,10000,100000').split(',').map(Number);
for (const lines of SIZES) {
	for (const variant of ['now', 'groups', 'window', 'cm']) {
		test(`${variant} ${lines}`, async () => {
			test.setTimeout(300_000);
			const site = await serveBuild(process.env.VARIANTS!);
			const browser = await engine.launch({ channel: process.env.CHANNEL || undefined });
			const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
			page.on('pageerror', (error) => console.log('PAGE ERROR', variant, lines, String(error).slice(0, 200)));
			const cdp = ENGINE === 'chromium' ? await page.context().newCDPSession(page) : null;
			const result: Record<string, unknown> = {};
			const step = async (name: string, run: () => Promise<unknown>) => {
				try {
					result[name] = await run();
				} catch (error) {
					result[name] = `failed: ${String(error).split('\n')[0]!.slice(0, 90)}`;
				}
			};
			const opens: number[] = [];
			for (let round = 0; round < (lines >= 100_000 ? 2 : 3); round += 1) {
				await page.goto(`${site.url}/?v=${variant}&lines=${lines}`);
				await page.waitForFunction(() => (window as any).openMs > 0, null, { timeout: 120_000 });
				opens.push(await page.evaluate(() => (window as any).openMs));
			}
			result.open = median(opens);
			await addTimers(page);
			await step('memory', () => memory(cdp));
			const at = (n: number) => n - (n % 5);
			for (const [where, line] of [['start', 5], ['middle', at(lines >> 1)], ['end', at(lines - 5)]] as const) {
				await step(where, async () => {
					await page.evaluate((n) => (window as any).variant.caretAt(n), line);
					await page.waitForTimeout(400);
					const before = await page.evaluate(() => (window as any).variant.text().length);
					const times = await keyTimes(page, () => page.keyboard.press('k'), lines >= 100_000 ? 12 : 25);
					const typed = (await page.evaluate(() => (window as any).variant.text().length)) - before;
					return [times.key, times.keyP95, typed];
				});
			}
			if (variant !== 'groups')
				await step('enter', async () => (await keyTimes(page, () => page.keyboard.press('Enter'), 5)).key);
			await step('scroll', async () => {
				await page.mouse.move(600, 400);
				await page.evaluate(() => scrollTo(0, 0));
				await page.waitForTimeout(400);
				const times = await scrolling(page);
				return [times.scrollP95, times.scrollWorst];
			});
			await step('selectAll', async () => (await keyTimes(page, () => page.keyboard.press('ControlOrMeta+a'), 1)).key);
			if (variant !== 'groups')
				await step('paste10k', async () => {
					await page.evaluate((n) => (window as any).variant.caretAt(n), at(lines >> 1));
					return pasteText(page, pageText(10_000));
				});
			console.log(`VARIANT ${JSON.stringify({ engine: process.env.CHANNEL || ENGINE, variant, lines, ...result })}`);
			await browser.close();
			await site.close();
		});
	}
}
