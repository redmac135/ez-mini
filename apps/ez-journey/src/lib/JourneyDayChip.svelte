<script lang="ts">
	import { tick } from 'svelte';
	import { FloatingMenu, Icon } from '@ez/ui';
	import JourneyDatePicker from './JourneyDatePicker.svelte';
	import { journeyDateKey } from './journey/navigation';

	/**
	 * The day an entry or photo is for. Amber when it isn't today, so writing for another day is
	 * never a surprise. The calendar in the top bar only scrolls the timeline; this picks the day.
	 */
	let {
		day,
		today,
		onChange
	}: {
		/** `YYYY-MM-DD`. */
		day: string;
		/** Today's `YYYY-MM-DD`, from the page's clock. */
		today: string;
		onChange: (day: string) => void;
	} = $props();

	let open = $state(false);
	let chip = $state<HTMLButtonElement>();
	let calendar = $state<JourneyDatePicker>();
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

	function toggle() {
		if (open) {
			void close();
			return;
		}
		open = true;
		// The menu goes on screen a moment after it is added; it can't take focus before that.
		requestAnimationFrame(() => calendar?.focus());
	}

	/** Closes the menu and puts the keyboard back on the chip. */
	async function close() {
		open = false;
		await tick();
		chip?.focus();
	}

	function pick(next: string) {
		onChange(next);
		void close();
	}
</script>

<div class="day-control">
	<button
		bind:this={chip}
		type="button"
		class="chip"
		class:past={day !== today}
		aria-haspopup="dialog"
		aria-expanded={open}
		aria-label={`For ${label}. Change the day`}
		onclick={toggle}
	>
		<Icon name="calendar-days" />{label}
	</button>
	{#if open}
		<!-- The shared menu: same surface, ink, shadow and rows as every other menu. -->
		<FloatingMenu label="Pick the day" role="dialog" align="start" onDismiss={() => void close()}>
			<button type="button" onclick={() => pick(today)}>Today</button>
			<button type="button" onclick={() => pick(yesterday)}>Yesterday</button>
			<div class="calendar">
				<JourneyDatePicker
					bind:this={calendar}
					selected={day}
					{today}
					max={today}
					onSelect={pick}
				/>
			</div>
		</FloatingMenu>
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

	.calendar {
		width: 16rem;
		max-width: 100%;
		margin-top: var(--space-1);
		padding: var(--space-2) 0 var(--space-1);
		border-top: 1px solid var(--color-border);
		--day-height: 2rem;
	}

	/* The month starts where the words above it do. */
	.calendar :global(.labels) {
		margin-left: calc(var(--space-3) - 0.35rem);
	}

	/* Days wide and tall enough for a finger. */
	@media (hover: none) and (pointer: coarse) {
		.calendar {
			width: 20rem;
			font-size: var(--font-size-xl);
			--day-height: 2.75rem;
		}
	}
</style>
