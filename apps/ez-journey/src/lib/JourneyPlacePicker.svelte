<script lang="ts">
	import { onMount } from 'svelte';
	import { Icon } from '@ez/ui';
	import { fold, type Place } from '@ez/places';
	import {
		cityPlace,
		findCities,
		findMoreCities,
		formatMeters,
		matchPlaces,
		placeSearch,
		withoutCities,
		type EntryPlace,
		type FindMyCity,
		type NearbyPlace,
		type PlaceSuggestion,
		type Position
	} from './journey/places';

	/**
	 * Where was this? Type to search the places you use, cities and, signed in, Google's places; or
	 * use the city you're in, a place near you or one you use a lot. Whatever you type can also be
	 * used as it is.
	 */
	let {
		position = null,
		city = null,
		common = [],
		onLocate = async () => null,
		onPick,
		onClose
	}: {
		position?: Position | null;
		city?: EntryPlace | null;
		/** The places you write about most. */
		common?: EntryPlace[];
		onLocate?: FindMyCity;
		onPick: (place: EntryPlace) => void;
		onClose: () => void;
	} = $props();

	const SEARCH_DELAY_MS = 300;
	let query = $state('');
	let results = $state<PlaceSuggestion[]>([]);
	let cities = $state<Place[]>([]);
	let nearby = $state<NearbyPlace[]>([]);
	const typed = $derived(query.trim());
	const mine = $derived(matchPlaces(common, typed));
	/** The city you're in is already the first row. */
	const often = $derived(common.filter(({ name }) => name !== city?.name));
	const specific = $derived(withoutCities(results, cities));
	const showsCities = $derived(typed !== '' && cities.length > 0);
	const showsGoogle = $derived(typed ? specific.length > 0 : nearby.length > 0);
	let searchError = $state('');
	let searching = $state(false);
	let input = $state<HTMLInputElement>();
	const search = placeSearch();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let request = 0;
	let askedNearby = false;

	onMount(() => {
		requestAnimationFrame(() => input?.focus());
		return () => {
			closed = true;
			clearTimeout(timer);
		};
	});

	let closed = false;
	let finding = $state(false);

	/** Picks the city you're in, unless you close the picker or start typing meanwhile. */
	async function useMyLocation() {
		if (finding) return;
		finding = true;
		const wanted = () => !closed && query.trim() === '';
		const found = await onLocate(wanted);
		finding = false;
		if (found && wanted()) onPick(found);
	}

	// Your position can arrive while this is open.
	$effect(() => {
		if (!search || !position || askedNearby) return;
		askedNearby = true;
		search
			.nearby(position)
			.then((places) => (nearby = places))
			.catch(() => {});
	});

	// The device's cities answer at once, offline too; the API's towns join when they come.
	$effect(() => {
		const text = typed;
		if (!text) {
			cities = [];
			return;
		}
		const controller = new AbortController();
		let answered = false;
		findCities(text).then(
			(found) => {
				if (!answered && !controller.signal.aborted) cities = found;
			},
			() => {}
		);
		const wait = setTimeout(async () => {
			const found = text.length < 2 ? null : await findMoreCities(text, controller.signal);
			if (!found || controller.signal.aborted) return;
			answered = true;
			cities = found;
		}, 200);
		return () => {
			clearTimeout(wait);
			controller.abort();
		};
	});

	/** Enter takes a place or city named just that, then Google's first, then what you typed. */
	function pickTyped() {
		const same = (name: string) => fold(name) === fold(typed);
		const own = mine.find(({ name }) => same(name));
		const named = cities.find((place) => same(cityPlace(place).name) || same(place.label));
		const first = results[0];
		if (own) onPick(own);
		else if (named) onPick(cityPlace(named));
		else if (first) onPick({ name: first.name, placeId: first.placeId });
		else useTyped();
	}

	function onInput() {
		clearTimeout(timer);
		const text = query.trim();
		searchError = '';
		if (!search || text.length < 2) {
			results = [];
			searching = false;
			return;
		}
		searching = true;
		const current = ++request;
		// Waits for a pause in typing, so each word costs one search, not one per letter.
		timer = setTimeout(() => {
			search
				.autocomplete(text, position)
				.then((found) => {
					if (current === request) results = found;
				})
				.catch(() => {
					if (current === request) {
						results = [];
						searchError = 'Place search isn’t available right now.';
					}
				})
				.finally(() => {
					if (current === request) searching = false;
				});
		}, SEARCH_DELAY_MS);
	}

	function useTyped() {
		const name = query.trim();
		if (name) onPick({ name, placeId: null });
	}
</script>

{#snippet ownPlace(place: EntryPlace)}
	<button type="button" class="row" onclick={() => onPick(place)}>
		<Icon name="map-pin" /><span class="row-text"><span>{place.name}</span></span>
	</button>
{/snippet}

<svelte:window
	onkeydown={(event) => {
		if (event.key === 'Escape') onClose();
	}}
/>

<div
	class="picker-backdrop"
	role="presentation"
	onclick={(event) => {
		if (event.target === event.currentTarget) onClose();
	}}
>
	<div class="picker" role="dialog" aria-modal="true" aria-label="Where was this?">
		<header>
			<h2>Where was this?</h2>
			<button type="button" class="close" aria-label="Close" onclick={onClose}>
				<Icon name="x-mark" />
			</button>
		</header>
		<form
			onsubmit={(event) => {
				event.preventDefault();
				pickTyped();
			}}
		>
			<input
				bind:this={input}
				bind:value={query}
				oninput={onInput}
				maxlength="200"
				placeholder={search ? 'Search places' : 'Search cities'}
				aria-label="Search places"
				autocomplete="off"
			/>
		</form>

		<div class="rows">
			{#if typed}
				{#each mine as place (place.name)}
					{@render ownPlace(place)}
				{/each}
				{#each cities as place (place.label)}
					<button type="button" class="row" onclick={() => onPick(cityPlace(place))}>
						<Icon name="map-pin" />
						<span class="row-text">
							<span>{cityPlace(place).name}</span>
							<small>{place.label.split(', ').slice(1).join(', ')}</small>
						</span>
					</button>
				{/each}
				{#each specific as result (result.placeId)}
					<button
						type="button"
						class="row"
						onclick={() => onPick({ name: result.name, placeId: result.placeId })}
					>
						<Icon name="map-pin" /><span class="row-text"
							><span>{result.name}</span>{#if result.detail}<small>{result.detail}</small
								>{/if}</span
						>
					</button>
				{/each}
				<button type="button" class="row quiet" onclick={useTyped}>
					<Icon name="plus" /><span class="row-text">Use “{typed}”</span>
				</button>
				{#if searching}<p class="note">Searching…</p>{/if}
				{#if searchError}<p class="note">{searchError}</p>{/if}
			{:else}
				<button type="button" class="row" aria-busy={finding} onclick={() => void useMyLocation()}>
					<Icon name="map-pin" />
					<span class="row-text">
						<span>{finding ? 'Finding you…' : 'Use my location'}</span>
						{#if city}<small>{city.name}</small>{/if}
					</span>
				</button>
				{#if nearby.length}
					<h3>Near you</h3>
					{#each nearby as place (place.placeId)}
						<button
							type="button"
							class="row"
							onclick={() => onPick({ name: place.name, placeId: place.placeId })}
						>
							<Icon name="map-pin" /><span class="row-text"><span>{place.name}</span></span><small
								>{formatMeters(place.meters)}</small
							>
						</button>
					{/each}
				{/if}
				{#if often.length}
					<h3>Often used</h3>
					{#each often as place (place.name)}
						{@render ownPlace(place)}
					{/each}
				{/if}
			{/if}
			{#if !search}<p class="note">Sign in for more specific locations.</p>{/if}
		</div>
		<!-- Below the scrolling rows, since Google's terms want the credit in view with its results. -->
		{#if showsCities || showsGoogle}
			<p class="sources">
				{#if showsCities}<span>cities by GeoNames</span>{/if}
				{#if showsGoogle}<span>locations by <span translate="no">Google Maps</span></span>{/if}
			</p>
		{/if}
	</div>
</div>

<style>
	.picker-backdrop {
		position: fixed;
		inset: 0;
		z-index: 40;
		box-sizing: border-box;
		padding: max(6vh, env(safe-area-inset-top)) var(--space-4) 0;
		background: var(--color-scrim);
	}

	.picker {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		width: min(30rem, 100%);
		max-height: 70dvh;
		margin: 0 auto;
		box-sizing: border-box;
		padding: var(--space-3) var(--space-4) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-panel);
		box-shadow: 0 18px 50px var(--color-shadow);
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	h2 {
		margin: 0;
		font-size: var(--font-size-md);
	}

	h3 {
		margin: var(--space-3) 0 var(--space-1);
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
		font-weight: 400;
	}

	.close {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 2rem;
		height: 2rem;
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-fg);
		cursor: pointer;
	}

	.close :global(svg) {
		width: 1.1rem;
		height: 1.1rem;
	}

	input {
		width: 100%;
		box-sizing: border-box;
		height: 2.75rem;
		padding: 0 var(--space-3);
		border: 1px solid var(--color-fg);
		border-radius: var(--radius-1);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
		/* 16px keeps iOS from zooming in on focus. */
		font-size: max(16px, var(--font-size-md));
		outline: none;
	}

	.rows {
		display: flex;
		flex-direction: column;
		overflow-y: auto;
	}

	.row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 2.9rem;
		padding: var(--space-1) var(--space-2);
		border: 0;
		border-bottom: 1px solid var(--color-border);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.row:hover {
		background: var(--color-hover);
	}

	.row.quiet {
		color: var(--color-subtle);
	}

	.row :global(svg) {
		flex: none;
		width: 1.1rem;
		height: 1.1rem;
		color: var(--color-subtle);
	}

	.row-text {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	small {
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}

	.note {
		margin: var(--space-2) 0 0;
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}

	.sources {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 0 var(--space-4);
		margin: 0;
		/* Google asks for at least 12px and 4.5:1, a little more than the other notes have. */
		color: var(--color-muted);
		font-size: 0.75rem;
	}

	.sources span {
		white-space: nowrap;
	}
</style>
