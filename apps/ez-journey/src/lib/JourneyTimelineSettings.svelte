<script lang="ts">
	import type { TextFont } from '@ez/editor';
	import { Button, Modal, SegmentedControl } from '@ez/ui';
	import { FONTS } from './journey/font';
	import type { TimelineSources } from './journey/life-log';

	let {
		sources,
		habits = [],
		signedIn = false,
		autoLocation = true,
		font = 'sans',
		onChange = () => {},
		onAutoLocation = () => {},
		onFont = () => {},
		onClose = () => {}
	}: {
		sources: TimelineSources;
		habits?: { id: string; title: string }[];
		signedIn?: boolean;
		/** New entries and photos start with the city you're in. Kept on this device. */
		autoLocation?: boolean;
		/** The font for entries. Kept on this device. */
		font?: TextFont;
		onChange?: (sources: TimelineSources) => void;
		onAutoLocation?: (on: boolean) => void;
		onFont?: (font: TextFont) => void;
		onClose?: () => void;
	} = $props();

	type Kind = 'meetups' | 'checkins' | 'people';
	const KINDS: { key: Kind; label: string }[] = [
		{ key: 'meetups', label: 'Meetups' },
		{ key: 'checkins', label: 'Check-ins' },
		{ key: 'people', label: 'New people' }
	];

	function toggleKind(key: Kind) {
		onChange({ ...sources, [key]: !sources[key] });
	}

	function toggleHabit(id: string) {
		const hidden = sources.hiddenHabits.includes(id)
			? sources.hiddenHabits.filter((habitId) => habitId !== id)
			: [...sources.hiddenHabits, id];
		onChange({ ...sources, hiddenHabits: hidden });
	}
</script>

<Modal title="Settings" {onClose}>
	<div class="sources-row font-row">
		<span>Font</span>
		<SegmentedControl options={FONTS} ariaLabel="Font" bind:value={() => font, onFont} />
	</div>
	<label class="sources-row">
		<span>Automatically set location</span>
		<input
			type="checkbox"
			role="switch"
			checked={autoLocation}
			onchange={(event) => onAutoLocation(event.currentTarget.checked)}
		/>
	</label>
	{#if signedIn}
		<h3 class="sources-heading">From connect</h3>
		{#each KINDS as kind (kind.key)}
			<label class="sources-row">
				<span>{kind.label}</span>
				<input
					type="checkbox"
					role="switch"
					checked={sources[kind.key]}
					onchange={() => toggleKind(kind.key)}
				/>
			</label>
		{/each}
		<h3 class="sources-heading">From repeat</h3>
		{#each habits as habit (habit.id)}
			<label class="sources-row">
				<span>{habit.title}</span>
				<input
					type="checkbox"
					role="switch"
					checked={!sources.hiddenHabits.includes(habit.id)}
					onchange={() => toggleHabit(habit.id)}
				/>
			</label>
		{:else}
			<p class="sources-note">No habits yet.</p>
		{/each}
	{:else}
		<p class="sources-note">Sign in for connect and repeat integration</p>
	{/if}
	<svelte:fragment slot="actions">
		<Button variant="primary" onclick={onClose}>Done</Button>
	</svelte:fragment>
</Modal>

<style>
	.sources-heading {
		margin: var(--space-4) 0 var(--space-1);
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
		font-weight: var(--font-weight-normal);
		letter-spacing: 0.02em;
	}
	.sources-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		min-height: 2.75rem;
		border-top: 1px solid color-mix(in srgb, var(--color-fg) 8%, transparent);
		cursor: pointer;
	}
	.font-row {
		padding-bottom: var(--space-2);
		border-top: 0;
		cursor: default;
	}
	.sources-row input {
		width: 1.1rem;
		height: 1.1rem;
		accent-color: var(--color-fg);
	}
	.sources-note {
		margin: var(--space-3) 0 0;
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
		line-height: 1.5;
	}
</style>
