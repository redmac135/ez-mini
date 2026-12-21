<script lang="ts">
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

	const ZOOMS = [1, 1.8, 3.2];

	type Pin = CityGroup & { x: number; y: number };

	let zoomIndex = $state(0);
	let selected = $state<string | null>(null);
	let scroller = $state<HTMLDivElement>();
	let centered = false;

	const zoom = $derived(ZOOMS[zoomIndex]!);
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

	const current = $derived(
		pins.find((pin) => pin.key === selected) ??
			[...pins].sort(
				(a, b) =>
					Number(b.overdue) - Number(a.overdue) ||
					b.people.length - a.people.length ||
					a.name.localeCompare(b.name)
			)[0] ??
			null
	);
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
		const point = current
			? { x: current.x, y: current.y }
			: here
				? projectToMap(here.location)
				: null;
		if (!point) return;
		centerOn(point.x, point.y);
		centered = true;
	});

	function setZoom(next: number) {
		if (!scroller || next < 0 || next >= ZOOMS.length) return;
		const before = ZOOMS[zoomIndex]!;
		const after = ZOOMS[next]!;
		const middleX = (scroller.scrollLeft + scroller.clientWidth / 2) / before;
		const middleY = (scroller.scrollTop + scroller.clientHeight / 2) / before;
		zoomIndex = next;
		requestAnimationFrame(() => centerOn(middleX * after, middleY * after));
	}

	function cityMeta(pin: Pin) {
		const count = `${pin.people.length} ${pin.people.length === 1 ? 'person' : 'people'}`;
		return here ? `${count} · ${formatDistance(distanceKm(here.location, pin.where))}` : count;
	}
</script>

<section class="map-view" aria-label="Map">
	<div class="scroller" bind:this={scroller}>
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
					onclick={() => (selected = pin.key)}
				>
					<span class="count"
						>{pin.people.length}{#if pin.overdue}<span class="due"></span>{/if}</span
					>
					<span class="name">{pin.name.split(',')[0]}</span>
				</button>
			{/each}
		</div>
	</div>

	<div class="zoom">
		<button
			type="button"
			class="ec-icon-button"
			aria-label="Zoom in"
			disabled={zoomIndex === ZOOMS.length - 1}
			onclick={() => setZoom(zoomIndex + 1)}><ConnectIcon name="plus" size={18} /></button
		>
		<button
			type="button"
			class="ec-icon-button"
			aria-label="Zoom out"
			disabled={zoomIndex === 0}
			onclick={() => setZoom(zoomIndex - 1)}
			><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"
				><path d="M5 12h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"
				></path></svg
			></button
		>
	</div>

	<section class="sheet" aria-label={current ? `People in ${current.name}` : 'People'}>
		<div class="handle"></div>
		{#if current}
			<div class="sheet-head">
				<h2>{current.name}</h2>
				<span class="ec-muted small">{cityMeta(current)}</span>
			</div>
			{#each currentPeople as status (status.contact.id)}
				<ContactRow {status} showCity={false} {onOpen} />
			{/each}
		{:else if statuses.length === 0}
			<p class="note ec-muted">Add someone with a city and they show up here.</p>
		{:else if !ready}
			<p class="note ec-muted">Loading the map…</p>
		{:else}
			<p class="note ec-muted">Nobody has a city yet. Add one on their contact.</p>
		{/if}
		{#if located.nowhere.length && ready}
			<p class="note ec-muted">
				{located.nowhere.length}
				{located.nowhere.length === 1 ? 'person has' : 'people have'} no city on the map.
			</p>
		{/if}
	</section>
</section>

<style>
	.map-view {
		position: fixed;
		top: calc(3.5rem + env(safe-area-inset-top));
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
		background: var(--color-bg);
		box-shadow: 0 -8px 24px var(--color-shadow);
	}

	.handle {
		width: 2.25rem;
		height: 4px;
		margin: var(--space-2) auto var(--space-1);
		border-radius: var(--radius-round);
		background: var(--color-border);
	}

	.sheet-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-4);
	}

	h2 {
		margin: 0;
		font-size: var(--font-size-xl);
		font-weight: var(--font-weight-bold);
	}

	.small {
		font-size: var(--font-size-sm);
	}

	.note {
		margin: var(--space-2) var(--space-4);
	}
</style>
