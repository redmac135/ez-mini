<script lang="ts">
	import { chooseHand, shownHand, type Hand } from './hand.ts';
	import SegmentedControl from './SegmentedControl.svelte';

	/** A row for an app's Settings. It shows only on a phone, the one place the hand matters. */
	const HANDS: { value: Hand; label: string }[] = [
		{ value: 'left', label: 'Left' },
		{ value: 'right', label: 'Right' }
	];

	let hand = $state(shownHand());

	function pick(next: Hand) {
		hand = next;
		chooseHand(next);
	}
</script>

<div class="hand-setting">
	<span>Hand</span>
	<SegmentedControl options={HANDS} ariaLabel="Hand" bind:value={() => hand, pick} />
</div>

<style>
	.hand-setting {
		display: none;
		align-items: center;
		justify-content: space-between;
		padding: var(--space-2) 0;
	}

	.hand-setting:not(:first-child) {
		border-top: 1px solid color-mix(in srgb, var(--color-fg) 8%, transparent);
	}

	@media (max-width: 40rem) and (pointer: coarse) {
		.hand-setting {
			display: flex;
		}
	}
</style>
