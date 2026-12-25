<script lang="ts">
	import { tick } from 'svelte';
	import { FloatingMenu, Icon } from '@ez/ui';
	import { atTime } from './journey/entry-time';

	/**
	 * The time an entry is about. A new entry starts with now, and the x takes the time off; the
	 * chip is then only an outline. It has nothing to do with when the entry was written.
	 */
	let {
		day,
		time,
		onChange
	}: {
		/** `YYYY-MM-DD` the entry is for. */
		day: string;
		/** `HH:MM`, or null when none is set. */
		time: string | null;
		onChange: (time: string | null) => void;
	} = $props();

	const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
	const label = $derived(time ? timeFormat.format(atTime(day, time)) : '');

	let open = $state(false);
	/** What the field starts with. It isn't bound, so a half-typed time isn't wiped as you type. */
	let startingTime = $state('');
	let chip = $state<HTMLButtonElement>();
	let field = $state<HTMLInputElement>();

	function toggle() {
		if (open) {
			open = false;
			return;
		}
		startingTime = time ?? '';
		open = true;
		// The menu goes on screen a moment after it is added; it can't take focus before that.
		requestAnimationFrame(() => field?.focus());
	}

	/** Closes the menu and puts the keyboard back on the chip, whose button may be a new one. */
	async function close() {
		open = false;
		await tick();
		chip?.focus();
	}

	function clear() {
		onChange(null);
		void close();
	}
</script>

<div class="time-control">
	{#if time}
		<span class="chip filled">
			<button
				bind:this={chip}
				type="button"
				class="chip-main"
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-label={`Time: ${label}. Change it`}
				onclick={toggle}
			>
				<Icon name="clock" />{label}
			</button>
			<button type="button" class="chip-clear" aria-label="Remove time" onclick={clear}>
				<Icon name="x-mark" />
			</button>
		</span>
	{:else}
		<button
			bind:this={chip}
			type="button"
			class="chip empty"
			aria-haspopup="dialog"
			aria-expanded={open}
			onclick={toggle}
		>
			<Icon name="clock" />Time
		</button>
	{/if}
	{#if open}
		<FloatingMenu label="Set the time" role="dialog" align="start" onDismiss={() => void close()}>
			<div class="time-picker">
				<input
					bind:this={field}
					type="time"
					aria-label="Time"
					value={startingTime}
					oninput={(event) => onChange(event.currentTarget.value.slice(0, 5) || null)}
					onkeydown={(event) => {
						if (event.key !== 'Enter') return;
						// Enter is Done here; it must not save the form around the chip.
						event.preventDefault();
						void close();
					}}
				/>
				<button class="done" type="button" onclick={() => void close()}>Done</button>
			</div>
		</FloatingMenu>
	{/if}
</div>

<style>
	.time-control {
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
		border: 0;
		padding: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}

	.chip-main:focus-visible {
		border-radius: var(--radius-1);
		outline-offset: 3px;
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

	/* The field sits the same distance from the top and both sides of the menu. */
	.time-picker {
		display: flex;
		flex-direction: column;
		min-width: 11rem;
		padding: var(--space-2) var(--space-2) 0;
	}

	.time-picker input {
		height: 2rem;
		padding: 0 var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-1);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
		font-size: var(--font-size-sm);
		transition: var(--theme-transition);
	}

	/* Its word ends where the field does, so its own padding reaches past the field. */
	.time-picker .done {
		align-self: flex-end;
		min-height: 2rem;
		margin: var(--space-1) calc(-1 * var(--space-2)) 0 0;
		padding: 0 var(--space-2);
	}

	/* Phones zoom the page in when a smaller field takes focus. */
	@media (hover: none) and (pointer: coarse) {
		.time-picker input {
			font-size: max(16px, var(--font-size-sm));
		}
	}
</style>
