<script lang="ts">
	import { onMount } from 'svelte';
	import { readExifTakenAt } from '@ez/media';
	import { Button, Modal } from '@ez/ui';

	let {
		file,
		busy = false,
		error = '',
		onSave = () => {},
		onCancel = () => {}
	}: {
		file: File;
		busy?: boolean;
		error?: string;
		/** `takenAt` is the camera's local time, or null for a photo just taken. */
		onSave?: (details: { caption: string; place: string; takenAt: string | null }) => void;
		onCancel?: () => void;
	} = $props();

	let preview = $state('');
	let caption = $state('');
	let place = $state('');
	let takenAt = $state<string | null>(null);
	let captionInput = $state<HTMLInputElement>();

	const whenFormat = new Intl.DateTimeFormat(undefined, {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	});

	onMount(() => {
		preview = URL.createObjectURL(file);
		void file
			.slice(0, 256 * 1024)
			.arrayBuffer()
			.then((bytes) => {
				const read = readExifTakenAt(new Uint8Array(bytes));
				// A photo taken just now carries today's time; only an older one moves the entry.
				if (read && Math.abs(new Date(read).getTime() - Date.now()) > 10 * 60 * 1000)
					takenAt = read;
			})
			.catch(() => {});
		requestAnimationFrame(() => captionInput?.focus());
		return () => URL.revokeObjectURL(preview);
	});

	let whenLabel = $derived(
		takenAt ? `${whenFormat.format(new Date(takenAt))}, from the photo` : 'Now'
	);
</script>

<Modal title="New photo" onClose={onCancel}>
	<form
		class="quick-photo"
		onsubmit={(event) => {
			event.preventDefault();
			onSave({ caption, place, takenAt });
		}}
	>
		{#if preview}<img class="quick-preview" src={preview} alt="Preview of what you picked" />{/if}
		<label class="quick-field">
			<span>Caption</span>
			<input
				bind:this={captionInput}
				bind:value={caption}
				maxlength="300"
				placeholder="Add a caption"
			/>
		</label>
		<label class="quick-field">
			<span>Place</span>
			<input bind:value={place} maxlength="200" placeholder="Optional" />
		</label>
		<p class="quick-when">When: {whenLabel}</p>
		{#if error}<p class="quick-error" role="alert">{error}</p>{/if}
		<div class="quick-actions">
			<Button type="button" onclick={onCancel} disabled={busy}>Cancel</Button>
			<Button type="submit" variant="primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
		</div>
	</form>
</Modal>

<style>
	.quick-photo {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.quick-preview {
		width: 100%;
		max-height: 50vh;
		object-fit: contain;
		border-radius: var(--radius-1);
		background: color-mix(in srgb, var(--color-fg) 6%, var(--color-bg));
	}
	.quick-field {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.quick-field span,
	.quick-when {
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}
	.quick-field input {
		border: 0;
		border-bottom: 1px solid var(--color-border);
		padding: var(--space-2) 0;
		background: transparent;
		color: inherit;
		font: inherit;
		outline: none;
	}
	.quick-field input:focus {
		border-bottom-color: var(--color-fg);
	}
	.quick-when,
	.quick-error {
		margin: 0;
	}
	.quick-error {
		color: var(--color-danger);
		font-size: var(--font-size-xs);
	}
	.quick-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}
</style>
