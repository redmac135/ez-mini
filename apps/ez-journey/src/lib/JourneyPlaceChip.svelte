<script lang="ts">
	import { Icon } from '@ez/ui';
	import JourneyPlacePicker from './JourneyPlacePicker.svelte';
	import type { EntryPlace, LocateStatus, Position } from './journey/places';

	/**
	 * An entry's place. Tapping it opens the picker; the x takes it off. A place filled in from
	 * where you are says so, so it is never mistaken for one you chose. While there is none, it says
	 * when it is still looking for you and when it couldn't.
	 */
	let {
		place,
		auto = false,
		position = null,
		city = null,
		locateStatus = 'idle',
		onLocate = () => {},
		onChange
	}: {
		place: EntryPlace | null;
		/** Filled in from where you are, not picked. */
		auto?: boolean;
		position?: Position | null;
		/** The city you're in, offered first in the picker. */
		city?: EntryPlace | null;
		locateStatus?: LocateStatus;
		/** Looks for where you are again. */
		onLocate?: () => void;
		onChange: (place: EntryPlace | null) => void;
	} = $props();

	let picking = $state(false);

	/** Said beside the chip. A standing refusal is only explained in the picker. */
	const problems: Partial<Record<LocateStatus, string>> = {
		refused: 'Your location is off for this browser.',
		unavailable: 'Couldn’t find your location.',
		'no-city': 'No city found near you.'
	};
	let problem = $derived(problems[locateStatus]);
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
		<Icon name="map-pin" />{locateStatus === 'finding' ? 'Finding you…' : 'Place'}
	</button>
	{#if problem}
		<span class="place-problem">
			<span role="status">{problem}</span>
			<button type="button" onclick={onLocate}>Try again</button>
		</span>
	{/if}
{/if}

{#if picking}
	<JourneyPlacePicker
		{position}
		{city}
		{locateStatus}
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

	.place-problem {
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}

	.place-problem button {
		border: 0;
		padding: 0;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
	}

	.chip-clear :global(svg) {
		width: 0.8rem;
		height: 0.8rem;
	}
</style>
