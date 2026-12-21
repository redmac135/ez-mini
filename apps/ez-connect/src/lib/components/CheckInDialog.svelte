<script lang="ts">
	import { EXTRA_CHECK_IN_CHANNELS, interactionChannelLabel } from '../connect/channels.ts';
	import type { DayKey } from '../connect/dates.ts';
	import { displayName } from '../connect/model.ts';
	import type { StoredContact } from '../connect/types.ts';
	import WhenPicker from './WhenPicker.svelte';

	let {
		contact,
		today,
		onCancel,
		onSave
	}: {
		contact: StoredContact;
		today: DayKey;
		onCancel: () => void;
		onSave: (checkIn: { channel: string | null; date: DayKey; note: string }) => void;
	} = $props();

	const channelOptions = $derived.by(() => {
		const types = contact.data.channels.map((channel) => channel.type as string);
		const pinned = contact.data.channels.find(
			(channel) => channel.id === contact.data.pinnedChannelId
		);
		const ordered = pinned ? [pinned.type, ...types] : types;
		return [...new Set([...ordered, ...EXTRA_CHECK_IN_CHANNELS])];
	});
	// svelte-ignore state_referenced_locally
	let channel = $state<string | null>(channelOptions[0] ?? null);
	// svelte-ignore state_referenced_locally
	let date = $state<DayKey>(today);
	let note = $state('');

	const headingId = `check-in-${Math.random().toString(36).slice(2, 10)}`;

	function save(event: SubmitEvent) {
		event.preventDefault();
		onSave({ channel, date, note: note.trim() });
	}
</script>

<svelte:window
	onkeydown={(event) => {
		if (event.key === 'Escape') onCancel();
	}}
/>

<button class="scrim" type="button" aria-label="Close dialog" onclick={onCancel}></button>
<div class="sheet" role="dialog" aria-modal="true" aria-labelledby={headingId}>
	<form class="sheet-form" onsubmit={save}>
		<h2 id={headingId}>Check-in with {displayName(contact.data)}</h2>

		<div class="group">
			<span class="label">How</span>
			<div class="ec-chips">
				{#each channelOptions as option (option)}
					<button
						type="button"
						class="ec-chip"
						aria-pressed={channel === option}
						onclick={() => (channel = option)}>{interactionChannelLabel(option)}</button
					>
				{/each}
			</div>
		</div>

		<div class="group">
			<span class="label">When</span>
			<WhenPicker {today} bind:value={date} />
		</div>

		<label class="ec-field"
			><span>What you talked about · optional</span><input
				class="ec-input"
				bind:value={note}
				placeholder="Her new job"
				autocomplete="off"
			/></label
		>

		<div class="actions">
			<button type="button" class="ec-secondary" onclick={onCancel}>Cancel</button>
			<button type="submit" class="ec-primary">Log check-in</button>
		</div>
	</form>
</div>

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 30;
		border: 0;
		background: var(--color-scrim);
	}

	.sheet {
		position: fixed;
		right: 0;
		bottom: 0;
		left: 0;
		z-index: 31;
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		box-sizing: border-box;
		width: min(100%, 36rem);
		max-height: 90dvh;
		margin: 0 auto;
		padding: var(--space-5) var(--space-4) calc(var(--space-4) + env(safe-area-inset-bottom));
		overflow-y: auto;
		border: 1px solid var(--color-border);
		border-bottom: 0;
		border-radius: var(--radius-2) var(--radius-2) 0 0;
		background: var(--color-bg);
		box-shadow: 0 -12px 38px var(--color-shadow);
		font-size: var(--font-size-md);
	}

	.sheet-form {
		display: contents;
	}

	h2 {
		margin: 0;
		font-size: var(--font-size-xl);
	}

	.group {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.label {
		color: var(--color-subtle);
		font-size: var(--font-size-2xs);
		letter-spacing: var(--letter-spacing-count);
		text-transform: uppercase;
	}

	.actions {
		display: flex;
		gap: var(--space-2);
	}

	.actions > * {
		flex: 1;
	}
</style>
