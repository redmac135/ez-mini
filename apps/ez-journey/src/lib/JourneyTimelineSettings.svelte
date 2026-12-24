<script lang="ts">
	import { Button, Modal } from '@ez/ui';
	import type { TimelineSources } from './journey/life-log';

	let {
		sources,
		habits = [],
		signedIn = false,
		autoLocation = true,
		onChange = () => {},
		onAutoLocation = () => {},
		onClose = () => {}
	}: {
		sources: TimelineSources;
		habits?: { id: string; title: string }[];
		signedIn?: boolean;
		/** New entries and photos start with the city you're in. Kept on this device. */
		autoLocation?: boolean;
		onChange?: (sources: TimelineSources) => void;
		onAutoLocation?: (on: boolean) => void;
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
	<label class="sources-row location-row">
		<span>Automatically set location</span>
		<input
			type="checkbox"
			role="switch"
			checked={autoLocation}
			onchange={(event) => onAutoLocation(event.currentTarget.checked)}
		/>
	</label>
	<p class="sources-note">Pick what shows on your timeline.</p>
	{#if !signedIn}
		<p class="sources-note">Sign in to see what you log in connect and repeat here.</p>
	{/if}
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
	<p class="sources-note">Turning one off only hides it here. It stays in connect or repeat.</p>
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
	.location-row {
		border-top: 0;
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
