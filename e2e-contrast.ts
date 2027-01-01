import { expect, type Page } from 'playwright/test';

export interface ContrastProblem {
	text: string;
	ink: string;
	surface: string;
	ratio: number;
	/** The painted backgrounds under the text, nearest first, to show where the surface came from. */
	under: string;
}

/**
 * Every piece of visible text on the page, measured against the surface it sits on, with the
 * colours the browser actually resolved (so a missing or hard-coded colour shows up, whatever
 * caused it). Text below `minimum` contrast comes back as a problem.
 */
export async function findLowContrastText(page: Page, minimum = 3): Promise<ContrastProblem[]> {
	// A theme switch and a menu fade in, so measure once nothing is still moving.
	await page.waitForFunction(() =>
		document
			.getAnimations()
			.every(
				(animation) =>
					animation.playState !== 'running' ||
					animation.effect?.getComputedTiming().endTime === Infinity
			)
	);
	return page.evaluate((min) => {
		type RGBA = [number, number, number, number];
		const probe = document.createElement('div');
		document.body.append(probe);
		const parse = (value: string): RGBA | null => {
			probe.style.color = '';
			probe.style.color = value;
			const resolved = getComputedStyle(probe).color;
			const nums = resolved.match(/[\d.]+/g)?.map(Number);
			if (!nums || nums.length < 3) return null;
			// color(srgb r g b / a) comes back in 0-1, rgb() in 0-255.
			const scale = resolved.startsWith('color(') ? 255 : 1;
			return [nums[0]! * scale, nums[1]! * scale, nums[2]! * scale, nums[3] ?? 1];
		};
		probe.style.background = 'Canvas';
		const canvas = parse(getComputedStyle(probe).backgroundColor) ?? [255, 255, 255, 1];
		const over = (top: RGBA, under: RGBA): RGBA => {
			const a = top[3];
			return [
				top[0] * a + under[0] * (1 - a),
				top[1] * a + under[1] * (1 - a),
				top[2] * a + under[2] * (1 - a),
				1
			];
		};
		const luminance = ([r, g, b]: RGBA) => {
			const c = [r, g, b].map((v) => {
				const s = v / 255;
				return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
		};
		const ratio = (a: RGBA, b: RGBA) => {
			const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
			return (hi! + 0.05) / (lo! + 0.05);
		};
		const surfaceOf = (el: Element): RGBA | null => {
			const layers: RGBA[] = [];
			for (let node: Element | null = el; node; node = node.parentElement) {
				const style = getComputedStyle(node);
				if (style.backgroundImage !== 'none') return null;
				const bg = parse(style.backgroundColor);
				if (bg && bg[3] > 0) {
					layers.push(bg);
					if (bg[3] >= 1) break;
				}
			}
			let surface = canvas;
			for (let i = layers.length - 1; i >= 0; i--) surface = over(layers[i]!, surface);
			return surface;
		};
		const under = (el: Element) => {
			const parts: string[] = [];
			for (let node: Element | null = el; node; node = node.parentElement) {
				const bg = getComputedStyle(node).backgroundColor;
				if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
					parts.push(
						`${node.tagName.toLowerCase()}${node.className && typeof node.className === 'string' ? `.${node.className.split(' ')[0]}` : ''} ${bg}`
					);
				}
			}
			return parts.join(' < ') || `canvas ${fmt(canvas)}`;
		};
		const problems: Array<{
			text: string;
			ink: string;
			surface: string;
			ratio: number;
			under: string;
		}> = [];
		const fmt = (c: RGBA) => `rgb(${c.slice(0, 3).map(Math.round).join(' ')})`;
		for (const el of document.body.querySelectorAll('*')) {
			if (el === probe || el.closest('svg')) continue;
			const text = [...el.childNodes]
				.filter((n) => n.nodeType === Node.TEXT_NODE)
				.map((n) => n.textContent ?? '')
				.join('')
				.trim();
			if (!text) continue;
			if ((el as HTMLButtonElement).disabled) continue;
			if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
			const box = el.getBoundingClientRect();
			if (box.width < 1 || box.height < 1) continue;
			const ink = parse(getComputedStyle(el).color);
			const surface = surfaceOf(el);
			if (!ink || !surface) continue;
			let alpha = ink[3];
			for (let node: Element | null = el; node; node = node.parentElement) {
				alpha *= Number(getComputedStyle(node).opacity);
			}
			const seen = over([ink[0], ink[1], ink[2], alpha], surface);
			const r = ratio(seen, surface);
			if (r < min) {
				problems.push({
					text: text.slice(0, 40),
					ink: fmt(seen),
					surface: fmt(surface),
					ratio: Math.round(r * 100) / 100,
					under: under(el)
				});
			}
		}
		probe.remove();
		return problems;
	}, minimum);
}

/** Fails with the list of text that is too faint for its surface. */
export async function expectReadableText(page: Page, where: string, minimum = 3) {
	expect(await findLowContrastText(page, minimum), where).toEqual([]);
}
