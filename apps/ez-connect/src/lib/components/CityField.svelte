<script lang="ts">
	import {
		citySearch,
		fold,
		loadPlaces,
		loadedPlaces,
		mergePlaces,
		searchPlaces,
		type Place
	} from '../connect/places.ts';
	import { localTimeIn } from '../connect/timezones.ts';

	let {
		value,
		label = 'City',
		placeholder = 'Lisbon, Portugal',
		autofocus = false,
		onType,
		onPick
	}: {
		value: string;
		label?: string;
		placeholder?: string;
		autofocus?: boolean;
		/** Typed text that is not (yet) a city from the list. */
		onType: (text: string) => void;
		onPick: (place: Place) => void;
	} = $props();

	const listId = `city-options-${Math.random().toString(36).slice(2, 10)}`;
	let open = $state(false);
	let highlighted = $state(0);
	let places = $state<Place[] | null>(loadedPlaces());
	let failed = $state(false);
	let input = $state<HTMLInputElement>();
	const now = new Date();

	/** The API's answer for a query, once it comes back. */
	let online = $state<{ query: string; places: Place[] } | null>(null);
	const SHOWN = 5;

	const local = $derived(places && open ? searchPlaces(places, value, SHOWN) : []);
	// The device's list answers at once, offline too; the API's fuller list joins when it answers.
	const matches = $derived(
		open && online && fold(online.query) === fold(value)
			? mergePlaces(local, online.places, SHOWN)
			: local
	);

	$effect(() => {
		if (autofocus) input?.focus();
	});

	$effect(() => {
		const query = value.trim();
		const search = citySearch();
		if (!open || query.length < 2 || !search) return;
		if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
		const controller = new AbortController();
		const timer = setTimeout(() => {
			search(query, controller.signal).then(
				(found) => (online = { query, places: found }),
				() => {
					// Offline or the API is down: the device's list is enough.
				}
			);
		}, 200);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});

	function ensurePlaces() {
		if (places || failed) return;
		loadPlaces().then(
			(list) => (places = list),
			() => (failed = true)
		);
	}

	function pick(place: Place) {
		onPick(place);
		open = false;
		highlighted = 0;
	}

	function zoneCity(zone: string | null) {
		return zone ? (zone.split('/').at(-1) ?? zone).replaceAll('_', ' ') : '';
	}

	function handleKeydown(event: KeyboardEvent) {
		if (!open || !matches.length) return;
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			highlighted = (highlighted + 1) % matches.length;
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			highlighted = (highlighted - 1 + matches.length) % matches.length;
		} else if (event.key === 'Enter') {
			event.preventDefault();
			pick(matches[Math.min(highlighted, matches.length - 1)]!);
		} else if (event.key === 'Escape') {
			open = false;
		}
	}
</script>

<div class="city-field">
	<input
		bind:this={input}
		class="ec-input"
		{value}
		{placeholder}
		aria-label={label}
		role="combobox"
		aria-expanded={matches.length > 0}
		aria-controls={listId}
		aria-autocomplete="list"
		autocomplete="off"
		autocapitalize="words"
		onfocus={() => {
			ensurePlaces();
			open = true;
		}}
		oninput={(event) => {
			ensurePlaces();
			open = true;
			highlighted = 0;
			onType(event.currentTarget.value);
		}}
		onkeydown={handleKeydown}
		onblur={() => setTimeout(() => (open = false), 150)}
	/>
	{#if matches.length}
		<div class="options" id={listId} role="listbox" aria-label="Cities">
			{#each matches as place, index (place.label)}
				<button
					type="button"
					role="option"
					class="option"
					tabindex="-1"
					aria-selected={index === highlighted}
					onpointerdown={(event) => event.preventDefault()}
					onclick={() => pick(place)}
				>
					<span>{place.label}</span>
					{#if place.zone}
						<span class="zone">{zoneCity(place.zone)} · {localTimeIn(place.zone, now)}</span>
					{/if}
				</button>
			{/each}
		</div>
	{/if}
</div>

<style>
	.city-field {
		position: relative;
	}

	.options {
		position: absolute;
		top: calc(100% + 4px);
		right: 0;
		left: 0;
		z-index: 8;
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--ec-surface);
		box-shadow: 0 12px 30px var(--color-shadow);
		letter-spacing: 0;
		text-transform: none;
	}

	.option {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-2);
		width: 100%;
		min-height: 2.75rem;
		padding: var(--space-2) var(--space-3);
		border: 0;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: var(--font-size-md);
		text-align: left;
		cursor: pointer;
	}

	.option:hover,
	.option[aria-selected='true'] {
		background: var(--color-hover);
	}

	.zone {
		flex: none;
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}
</style>
