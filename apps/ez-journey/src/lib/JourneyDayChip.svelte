<script lang="ts">
	import { Icon } from '@ez/ui';
	import { journeyDateKey } from './journey/navigation';

	/**
	 * The day an entry or photo is for. Amber when it isn't today, so writing for another day is
	 * never a surprise. The calendar in the top bar only scrolls the timeline; this picks the day.
	 */
	let {
		day,
		today,
		suffix = '',
		onChange
	}: {
		/** `YYYY-MM-DD`. */
		day: string;
		/** Today's `YYYY-MM-DD`, from the page's clock. */
		today: string;
		/** Added to the label, such as a photo's time. */
		suffix?: string;
		onChange: (day: string) => void;
	} = $props();

	let open = $state(false);
	const dayFormat = new Intl.DateTimeFormat(undefined, {
		weekday: 'short',
		month: 'short',
		day: 'numeric'
	});
	const yesterday = $derived(
		journeyDateKey(new Date(new Date(`${today}T12:00:00`).getTime() - 86_400_000))
	);
	const label = $derived(
		day === today
			? 'Today'
			: day === yesterday
				? 'Yesterday'
				: dayFormat.format(new Date(`${day}T12:00:00`))
	);

	function pick(next: string) {
		if (!next || next > today) return;
		onChange(next);
		open = false;
	}
</script>

<div class="day-control">
	<button
		type="button"
		class="chip"
		class:past={day !== today}
		aria-haspopup="dialog"
		aria-expanded={open}
		aria-label={`For ${label}${suffix}. Change the day`}
		onclick={() => (open = !open)}
	>
		<Icon name="calendar-days" />{label}{suffix}
	</button>
	{#if open}
		<button
			type="button"
			class="day-scrim"
			aria-label="Close"
			tabindex="-1"
			onclick={() => (open = false)}
		></button>
		<div class="day-sheet" role="dialog" aria-label="Pick the day">
			<button type="button" onclick={() => pick(today)}>Today</button>
			<button type="button" onclick={() => pick(yesterday)}>Yesterday</button>
			<label>
				<span>Another day</span>
				<input
					type="date"
					max={today}
					value={day}
					onchange={(event) => pick(event.currentTarget.value)}
				/>
			</label>
		</div>
	{/if}
</div>

<style>
	.day-control {
		position: relative;
		flex: none;
	}

	.chip {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		height: 2rem;
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
		font-size: var(--font-size-xs);
		white-space: nowrap;
		cursor: pointer;
	}

	.chip :global(svg) {
		flex: none;
		width: 0.95rem;
		height: 0.95rem;
	}

	.chip.past {
		border-color: transparent;
		background: var(--color-warning-surface);
		color: var(--color-warning);
	}

	.day-scrim {
		position: fixed;
		inset: 0;
		z-index: 19;
		border: 0;
		background: transparent;
		cursor: default;
	}

	.day-sheet {
		position: absolute;
		top: calc(100% + var(--space-2));
		left: 0;
		z-index: 20;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		width: 13rem;
		padding: var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-panel);
		box-shadow: 0 12px 30px var(--color-shadow);
	}

	.day-sheet button {
		padding: var(--space-2);
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.day-sheet button:hover {
		background: var(--color-hover);
	}

	.day-sheet label {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding: var(--space-2);
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}

	.day-sheet input {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-1);
		padding: var(--space-1) var(--space-2);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
	}
</style>
