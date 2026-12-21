<script lang="ts">
	import { CADENCE_UNITS, cadenceDays, cadenceOf, type CadenceUnit } from '../connect/cadence.ts';

	let {
		label,
		presets,
		value = $bindable()
	}: {
		label: string;
		presets: Array<{ label: string; days: number }>;
		/** Days between, or null when off. */
		value: number | null;
	} = $props();

	const start = value === null ? null : cadenceOf(value);
	// svelte-ignore state_referenced_locally
	let other = $state(value !== null && !presets.some((preset) => preset.days === value));
	let count = $state(String(start?.count ?? 6));
	let unit = $state<CadenceUnit>(start?.unit ?? 'weeks');

	const choice = $derived(
		value === null
			? 'off'
			: other
				? 'other'
				: (presets.find((preset) => preset.days === value)?.label ?? 'other')
	);

	function applyOther() {
		const n = Number.parseInt(count, 10);
		if (n > 0) value = cadenceDays({ count: Math.min(n, 99), unit });
	}
</script>

<div class="cadence" role="group" aria-label={label}>
	<span>{label}</span>
	<div class="ec-chips">
		{#each presets as preset (preset.label)}
			<button
				type="button"
				class="ec-chip"
				aria-pressed={choice === preset.label}
				onclick={() => {
					other = false;
					value = preset.days;
				}}>{preset.label}</button
			>
		{/each}
		<button
			type="button"
			class="ec-chip"
			aria-pressed={choice === 'other'}
			onclick={() => {
				other = true;
				applyOther();
			}}>Other</button
		>
		<button
			type="button"
			class="ec-chip"
			aria-pressed={choice === 'off'}
			onclick={() => {
				other = false;
				value = null;
			}}>Off</button
		>
	</div>
	{#if choice === 'other'}
		<div class="every">
			<span class="ec-muted">Every</span>
			<input
				class="count"
				value={count}
				inputmode="numeric"
				maxlength="2"
				aria-label={`${label}: how many`}
				oninput={(event) => {
					count = event.currentTarget.value.replace(/\D/g, '');
					applyOther();
				}}
			/>
			<div class="units" role="radiogroup" aria-label={`${label}: unit`}>
				{#each CADENCE_UNITS as option (option)}
					<button
						type="button"
						class="ec-chip"
						role="radio"
						aria-checked={unit === option}
						onclick={() => {
							unit = option;
							applyOther();
						}}>{option}</button
					>
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.cadence {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.every {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	.count {
		box-sizing: border-box;
		width: 3.5rem;
		height: 2.25rem;
		padding: var(--space-1);
		border: 1px solid var(--color-fg);
		border-radius: var(--radius-2);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: 16px;
		text-align: center;
	}

	.units {
		display: flex;
		gap: var(--space-1);
	}
</style>
