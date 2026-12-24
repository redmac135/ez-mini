<script lang="ts">
	import { Icon } from '@ez/ui';
	import JourneyPlacePicker from './JourneyPlacePicker.svelte';
	import type { EntryPlace, FindMyCity, Position } from './journey/places';

	/**
	 * An entry's place. Tapping it opens the picker; the x takes it off. A place filled in from
	 * where you are says so, so it is never mistaken for one you chose. While it
	 * looks for you it says so, and it goes back to plain when it can't find you.
	 */
	let {
		place,
		auto = false,
		position = null,
		city = null,
		common = [],
		locating = false,
		onLocate = async () => null,
		onChange
	}: {
		place: EntryPlace | null;
		/** Filled in from where you are, not picked. */
		auto?: boolean;
		position?: Position | null;
		/** The city you're in, offered first in the picker. */
		city?: EntryPlace | null;
		/** The places you write about most, offered in the picker. */
		common?: EntryPlace[];
		/** Looking for where you are, to fill the place in. */
		locating?: boolean;
		/** "Use my location" in the picker. */
		onLocate?: FindMyCity;
		onChange: (place: EntryPlace | null) => void;
	} = $props();

	let picking = $state(false);
</script>

{#if place}
	<span class="chip filled" class:auto>
		<button
			type="button"
			class="chip-main"
			aria-label={`Place: ${place.name}${auto ? ', where you are now' : ''}. Change it`}
			onclick={() => (picking = true)}
		>
			<Icon name="map-pin" /><span class="chip-name">{place.name}</span>
		</button>
		<button
			type="button"
			class="chip-clear"
			aria-label="Remove place"
			onclick={() => onChange(null)}
		>
			<Icon name="x-mark" />
		</button>
	</span>
{:else}
	<button type="button" class="chip empty" onclick={() => (picking = true)}>
		<Icon name="map-pin" />{locating ? 'Finding you…' : 'Place'}
	</button>
{/if}

{#if picking}
	<JourneyPlacePicker
		{position}
		{city}
		{common}
		{onLocate}
		onPick={(next) => {
			picking = false;
			onChange(next);
		}}
		onClose={() => (picking = false)}
	/>
{/if}

<style>
	.chip {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-width: 0;
		height: 2rem;
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
		font-size: var(--font-size-xs);
		white-space: nowrap;
	}

	.chip :global(svg) {
		flex: none;
		width: 0.95rem;
		height: 0.95rem;
	}

	.chip.empty {
		border-style: dashed;
		color: var(--color-subtle);
		cursor: pointer;
	}

	.chip.filled {
		padding-right: var(--space-1);
	}

	.chip-main {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-width: 0;
		border: 0;
		padding: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}

	.chip-name {
		max-width: 12rem;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.chip-clear {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.5rem;
		height: 1.5rem;
		border: 0;
		border-radius: var(--radius-round);
		background: transparent;
		color: var(--color-subtle);
		cursor: pointer;
	}

	.chip-clear:hover {
		background: var(--color-hover);
	}

	.chip-clear :global(svg) {
		width: 0.8rem;
		height: 0.8rem;
	}
</style>
