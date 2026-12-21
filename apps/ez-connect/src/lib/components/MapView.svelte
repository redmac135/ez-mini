<script lang="ts" module>
	// Kept between visits, so coming back from a contact shows the same city.
	const remembered: { selected: string | null } = { selected: null };
</script>

<script lang="ts">
	import { flushSync } from 'svelte';
	import {
		compareByLastName,
		groupByCity,
		type CityGroup,
		type ContactStatus
	} from '../connect/model.ts';
	import {
		MAP_HEIGHT,
		MAP_WIDTH,
		distanceKm,
		formatDistance,
		projectToMap
	} from '../connect/places.ts';
	import type { LatLon, StoredContact } from '../connect/types.ts';
	import ConnectIcon from './ConnectIcon.svelte';
	import ContactRow from './ContactRow.svelte';

	let {
		statuses,
		locate,
		ready,
		here = null,
		onOpen
	}: {
		statuses: ContactStatus[];
		locate: (contact: StoredContact) => LatLon | null;
		/** False until the city list has loaded, for contacts saved with a typed city. */
		ready: boolean;
		here?: { label: string; location: LatLon } | null;
		onOpen: (id: string) => void;
	} = $props();

	const MAX_ZOOM = 6;

	type Pin = CityGroup & { x: number; y: number };

	let zoom = $state(1);
	/** Zoomed all the way out, the whole world fits the width of the screen. */
	let minZoom = $state(0.4);
	let selected = $state<string | null>(remembered.selected);
	let scroller = $state<HTMLDivElement>();
	let centered = false;

	const width = $derived(MAP_WIDTH * zoom);
	const height = $derived(MAP_HEIGHT * zoom);

	const located = $derived(groupByCity(statuses, locate));

	/** Pins at this zoom, pushed apart where cities would overlap (London and Paris). */
	const pins = $derived.by((): Pin[] => {
		const placed = located.groups.map((group) => {
			const point = projectToMap(group.where);
			return { ...group, x: point.x * zoom, y: point.y * zoom };
		});
		const gap = 30;
		for (let round = 0; round < 24; round += 1) {
			let moved = false;
			for (let i = 0; i < placed.length; i += 1) {
				for (let j = i + 1; j < placed.length; j += 1) {
					const a = placed[i]!;
					const b = placed[j]!;
					let dx = b.x - a.x;
					let dy = b.y - a.y;
					const distance = Math.hypot(dx, dy);
					if (distance >= gap) continue;
					if (distance < 0.01) {
						dx = 0;
						dy = 1;
					}
					const push = (gap - distance) / 2 / Math.max(distance, 1);
					a.x -= dx * push;
					a.y -= dy * push;
					b.x += dx * push;
					b.y += dy * push;
					moved = true;
				}
			}
			if (!moved) break;
		}
		return placed;
	});

	/** The city whose people show in the panel; the panel stays closed until you tap one. */
	const current = $derived(pins.find((pin) => pin.key === selected) ?? null);
	/** Where the map opens: the city you last picked, where you are, or the biggest group. */
	const focus = $derived.by(() => {
		if (current) return { x: current.x, y: current.y };
		if (here) {
			const point = projectToMap(here.location);
			return { x: point.x * zoom, y: point.y * zoom };
		}
		const biggest = [...pins].sort((a, b) => b.people.length - a.people.length)[0];
		return biggest ? { x: biggest.x, y: biggest.y } : null;
	});

	const currentPeople = $derived(
		current ? [...current.people].sort((a, b) => compareByLastName(a.contact, b.contact)) : []
	);

	function centerOn(x: number, y: number) {
		if (!scroller) return;
		scroller.scrollLeft = x - scroller.clientWidth / 2;
		scroller.scrollTop = y - scroller.clientHeight / 2;
	}

	$effect(() => {
		// Start centred on the chosen city, or on where you are.
		if (centered || !scroller) return;
		if (!focus) return;
		centerOn(focus.x, focus.y);
		centered = true;
	});

	/** Zooms so the map point under (x, y), in the scroller's own pixels, stays put. */
	function zoomAround(next: number, x: number, y: number) {
		if (!scroller) return;
		const clamped = Math.min(MAX_ZOOM, Math.max(minZoom, next));
		const pointX = (scroller.scrollLeft + x) / zoom;
		const pointY = (scroller.scrollTop + y) / zoom;
		flushSync(() => (zoom = clamped));
		scroller.scrollLeft = pointX * clamped - x;
		scroller.scrollTop = pointY * clamped - y;
	}

	function zoomBy(factor: number) {
		if (!scroller) return;
		zoomAround(zoom * factor, scroller.clientWidth / 2, scroller.clientHeight / 2);
	}

	// Gestures on the map move the map, not the page: one finger (or the mouse) drags it,
	// two fingers pinch to zoom, and ctrl or ⌘ with the wheel or a trackpad pinch zooms too.
	// Plain bookkeeping for the gesture; nothing renders from it.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const pointers = new Map<number, { x: number; y: number }>();
	let pinchStart: { distance: number; zoom: number } | null = null;
	let dragDistance = 0;

	function local(event: { clientX: number; clientY: number }) {
		const rect = scroller!.getBoundingClientRect();
		return { x: event.clientX - rect.left, y: event.clientY - rect.top };
	}

	function pinchState() {
		const [a, b] = [...pointers.values()];
		return {
			distance: Math.hypot(a!.x - b!.x, a!.y - b!.y),
			middle: { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 }
		};
	}

	function pointerDown(event: PointerEvent) {
		if (!scroller || (event.pointerType === 'mouse' && event.button !== 0)) return;
		pointers.set(event.pointerId, local(event));
		if (pointers.size === 1) dragDistance = 0;
		if (pointers.size === 2) pinchStart = { distance: pinchState().distance, zoom };
	}

	function pointerMove(event: PointerEvent) {
		const last = pointers.get(event.pointerId);
		if (!last || !scroller) return;
		const now = local(event);
		if (pointers.size >= 2 && pinchStart) {
			const before = pinchState();
			pointers.set(event.pointerId, now);
			const after = pinchState();
			// Pan with the fingers' midpoint, then zoom around it.
			scroller.scrollLeft -= after.middle.x - before.middle.x;
			scroller.scrollTop -= after.middle.y - before.middle.y;
			zoomAround(
				pinchStart.zoom * (after.distance / Math.max(pinchStart.distance, 1)),
				after.middle.x,
				after.middle.y
			);
			dragDistance = Infinity;
			return;
		}
		pointers.set(event.pointerId, now);
		scroller.scrollLeft -= now.x - last.x;
		scroller.scrollTop -= now.y - last.y;
		dragDistance += Math.hypot(now.x - last.x, now.y - last.y);
	}

	function pointerUp(event: PointerEvent) {
		pointers.delete(event.pointerId);
		if (pointers.size < 2) pinchStart = null;
	}

	function wheel(event: WheelEvent) {
		if (!event.ctrlKey && !event.metaKey) return;
		event.preventDefault();
		const at = local(event);
		zoomAround(zoom * Math.exp(-event.deltaY / 200), at.x, at.y);
	}

	function clickCapture(event: MouseEvent) {
		// A drag that ends on a pin isn't a tap on it.
		if (dragDistance > 8) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		// A tap on the map away from the pins closes the panel.
		if (!(event.target as Element | null)?.closest?.('.pin')) select(null);
	}

	function select(key: string | null) {
		selected = key;
		remembered.selected = key;
	}

	$effect(() => {
		if (!scroller) return;
		const element = scroller;
		const fit = () => {
			minZoom = Math.min(1, element.clientWidth / MAP_WIDTH);
			if (zoom < minZoom) zoom = minZoom;
		};
		fit();
		const observer = new ResizeObserver(fit);
		observer.observe(element);
		// Wheel needs a non-passive listener to stop the page zooming.
		element.addEventListener('wheel', wheel, { passive: false });
		return () => {
			observer.disconnect();
			element.removeEventListener('wheel', wheel);
		};
	});

	function cityMeta(pin: Pin) {
		const count = `${pin.people.length} ${pin.people.length === 1 ? 'person' : 'people'}`;
		return here ? `${count} · ${formatDistance(distanceKm(here.location, pin.where))}` : count;
	}
</script>

<section class="map-view" aria-label="Map">
	<div
		class="scroller"
		bind:this={scroller}
		onpointerdown={pointerDown}
		onpointermove={pointerMove}
		onpointerup={pointerUp}
		onpointercancel={pointerUp}
		onpointerleave={(event) => {
			if (event.pointerType === 'mouse') pointerUp(event);
		}}
		onclickcapture={clickCapture}
		role="presentation"
	>
		<div class="canvas" style:width={`${width}px`} style:height={`${height}px`}>
			<img class="land" src="/world-land.svg" alt="" {width} {height} draggable="false" />
			{#each pins as pin (pin.key)}
				<button
					type="button"
					class="pin"
					class:on={current?.key === pin.key}
					style:left={`${pin.x}px`}
					style:top={`${pin.y}px`}
					aria-pressed={current?.key === pin.key}
					aria-label={`${pin.name}, ${pin.people.length} ${pin.people.length === 1 ? 'person' : 'people'}`}
					onclick={() => select(pin.key)}
				>
					<span class="count"
						>{pin.people.length}{#if pin.overdue}<span class="due"></span>{/if}</span
					>
					<span class="name">{pin.name.split(',')[0]}</span>
				</button>
			{/each}
		</div>
	</div>

	{#if ready && located.nowhere.length}
		<p class="nowhere">
			{located.nowhere.length}
			{located.nowhere.length === 1 ? 'person has' : 'people have'} no location
		</p>
	{/if}

	<div class="zoom">
		<button
			type="button"
			class="ec-icon-button"
			aria-label="Zoom in"
			disabled={zoom >= MAX_ZOOM}
			onclick={() => zoomBy(1.6)}><ConnectIcon name="plus" size={18} /></button
		>
		<button
			type="button"
			class="ec-icon-button"
			aria-label="Zoom out"
			disabled={zoom <= minZoom + 0.001}
			onclick={() => zoomBy(1 / 1.6)}
			><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"
				><path d="M5 12h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"
				></path></svg
			></button
		>
	</div>

	{#if current}
		<section class="sheet" aria-label={`People in ${current.name}`}>
			<div class="sheet-head">
				<h2>{current.name}</h2>
				<span class="ec-muted small grow">{cityMeta(current)}</span>
				<button
					type="button"
					class="ec-icon-button"
					aria-label={`Close ${current.name}`}
					onclick={() => select(null)}
				>
					<ConnectIcon name="close" size={18} />
				</button>
			</div>
			{#each currentPeople as status (status.contact.id)}
				<ContactRow {status} showCity={false} {onOpen} />
			{/each}
		</section>
	{/if}
</section>

<style>
	.map-view {
		position: fixed;
		/* Below the top bar, and the tag filter bar when one is showing. */
		top: calc(var(--ec-map-top, 3.5rem) + env(safe-area-inset-top));
		right: 0;
		bottom: 0;
		left: 0;
		display: flex;
		flex-direction: column;
		border-top: 1px solid var(--color-border);
		font-size: var(--font-size-md);
	}

	.scroller {
		position: relative;
		flex: 1;
		min-height: 12rem;
		overflow: auto;
		background: var(--color-bg);
		overscroll-behavior: contain;
		cursor: grab;
		/* The map handles its own drag and pinch, so the page never zooms. */
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
		scrollbar-width: none;
	}

	.scroller::-webkit-scrollbar {
		display: none;
	}

	.canvas {
		position: relative;
		margin: 0 auto;
	}

	.land {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		user-select: none;
		pointer-events: none;
	}

	:global(body[data-theme='dark']) .land {
		filter: invert(0.86);
	}

	.pin {
		position: absolute;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		cursor: pointer;
		transform: translate(-50%, -14px);
	}

	.count {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		box-sizing: border-box;
		min-width: 1.75rem;
		height: 1.75rem;
		padding: 0 6px;
		border: 1.5px solid var(--color-fg);
		border-radius: var(--radius-round);
		background: var(--color-fg);
		color: var(--color-bg);
		font-size: var(--font-size-sm);
		font-weight: var(--font-weight-bold);
	}

	.pin.on .count {
		background: var(--color-bg);
		color: var(--color-fg);
	}

	.due {
		position: absolute;
		top: -2px;
		right: -2px;
		width: 9px;
		height: 9px;
		border: 1.5px solid var(--color-bg);
		border-radius: var(--radius-round);
		background: var(--color-warning);
	}

	.name {
		padding: 0 3px;
		border-radius: 2px;
		background: color-mix(in srgb, var(--color-bg) 85%, transparent);
		font-size: 0.625rem;
		white-space: nowrap;
	}

	.zoom {
		position: absolute;
		top: var(--space-2);
		right: var(--space-2);
		display: flex;
		flex-direction: column;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
	}

	.nowhere {
		position: absolute;
		top: var(--space-2);
		left: var(--space-2);
		margin: 0;
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		background: var(--color-bg);
		color: var(--color-muted);
		font-size: var(--font-size-sm);
		pointer-events: none;
	}

	.zoom button:disabled {
		color: var(--color-border);
		cursor: default;
	}

	.sheet {
		box-sizing: border-box;
		max-height: 45%;
		min-height: 9rem;
		padding-bottom: calc(6rem + env(safe-area-inset-bottom));
		overflow-y: auto;
		border-top: 1px solid var(--color-border);
		border-radius: 12px 12px 0 0;
		background: var(--ec-surface);
		box-shadow: 0 -8px 24px var(--color-shadow);
	}

	.sheet-head {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-2) var(--space-1) var(--space-4);
	}

	.grow {
		flex: 1;
	}

	h2 {
		margin: 0;
		font-size: var(--font-size-xl);
		font-weight: var(--font-weight-bold);
	}

	.small {
		font-size: var(--font-size-sm);
	}
</style>
