<script lang="ts">
	import { addDays, type DayKey } from '../connect/dates.ts';

	let { today, value = $bindable() }: { today: DayKey; value: DayKey } = $props();

	const yesterday = $derived(addDays(today, -1));
	let picking = $state(false);
	const mode = $derived(
		picking ? 'pick' : value === today ? 'today' : value === yesterday ? 'yesterday' : 'pick'
	);
</script>

<div class="ec-chips">
	<button
		type="button"
		class="ec-chip"
		aria-pressed={mode === 'today'}
		onclick={() => {
			picking = false;
			value = today;
		}}>Today</button
	>
	<button
		type="button"
		class="ec-chip"
		aria-pressed={mode === 'yesterday'}
		onclick={() => {
			picking = false;
			value = yesterday;
		}}>Yesterday</button
	>
	<button
		type="button"
		class="ec-chip"
		aria-pressed={mode === 'pick'}
		onclick={() => (picking = true)}>Pick a date</button
	>
</div>
{#if mode === 'pick'}
	<input
		class="ec-input date"
		type="date"
		max={today}
		{value}
		aria-label="Date"
		onchange={(event) => {
			if (event.currentTarget.value) value = event.currentTarget.value;
		}}
	/>
{/if}

<style>
	.date {
		margin-top: var(--space-2);
	}
</style>
