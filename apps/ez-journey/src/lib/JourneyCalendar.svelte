<script lang="ts">
	import { onMount } from 'svelte';
	import JourneyDatePicker from './JourneyDatePicker.svelte';
	import type { JourneyEntry } from './journey';
	import { dotsByDay } from './journey/activity';
	import { journeyDateKey } from './journey/navigation';
	let {
		selectedDate,
		entries,
		onSelect,
		onClose
	}: {
		selectedDate: string;
		entries: JourneyEntry[];
		onSelect: (date: string) => void;
		onClose: () => void;
	} = $props();
	const dots = $derived(dotsByDay(entries));
	function dismiss(event: KeyboardEvent) {
		if (event.key === 'Escape') onClose();
	}
	onMount(() => {
		window.addEventListener('keydown', dismiss);
		return () => window.removeEventListener('keydown', dismiss);
	});
</script>

<div
	class="backdrop"
	onclick={(event) => {
		if (event.target === event.currentTarget) onClose();
	}}
	role="presentation"
>
	<section class="picker" aria-label="Choose a date">
		<JourneyDatePicker
			selected={selectedDate}
			today={journeyDateKey(new Date())}
			{dots}
			{onSelect}
		/>
	</section>
</div>

<style>
	.backdrop {
		position: fixed;
		inset: 0;
		/* Over the Add button (22), which would cover the last week on a phone. */
		z-index: 23;
	}
	.picker {
		position: absolute;
		right: var(--space-5);
		top: calc(max(var(--space-3), env(safe-area-inset-top)) + 3.25rem);
		width: 19rem;
		padding: var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
		box-shadow: 0 12px 38px #0002;
		animation: appear 140ms ease-out;
		--day-height: 2.4rem;
	}
	@keyframes appear {
		from {
			opacity: 0;
			transform: translateY(-4px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}
	@media (max-width: 600px) {
		.backdrop {
			background: #0005;
		}
		.picker {
			inset: auto 0 0;
			width: auto;
			border-radius: var(--radius-2) var(--radius-2) 0 0;
			padding: var(--space-5) var(--space-5) calc(var(--space-5) + env(safe-area-inset-bottom));
			animation: sheet 180ms ease-out;
			--day-height: 2.9rem;
		}
		@keyframes sheet {
			from {
				transform: translateY(20px);
				opacity: 0.7;
			}
			to {
				transform: translateY(0);
				opacity: 1;
			}
		}
	}
</style>
