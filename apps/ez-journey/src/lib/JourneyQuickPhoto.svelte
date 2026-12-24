<script lang="ts">
	import { onMount } from 'svelte';
	import { readExifTakenAt } from '@ez/media';
	import { Button, Modal } from '@ez/ui';
	import JourneyDayChip from './JourneyDayChip.svelte';
	import JourneyPlaceChip from './JourneyPlaceChip.svelte';
	import JourneyTimeChip from './JourneyTimeChip.svelte';
	import { atTime, timeOfDay, timeOnDay } from './journey/entry-time';
	import { journeyDateKey } from './journey/navigation';
	import type { EntryPlace, FindMyCity, Position } from './journey/places';

	/**
	 * A photo with a caption, saved as its own entry. It goes on the day and time the camera
	 * recorded; the place starts as where you are, and the x takes it off.
	 */
	let {
		file,
		today,
		place = null,
		placeAuto = false,
		position = null,
		city = null,
		common = [],
		locating = false,
		busy = false,
		error = '',
		onPlaceChange = () => {},
		onLocate = async () => null,
		onSave = () => {},
		onCancel = () => {}
	}: {
		file: File;
		today: string;
		place?: EntryPlace | null;
		placeAuto?: boolean;
		position?: Position | null;
		city?: EntryPlace | null;
		/** The places you write about most, offered in the picker. */
		common?: EntryPlace[];
		/** Looking for where you are, to fill the place in. */
		locating?: boolean;
		busy?: boolean;
		error?: string;
		onPlaceChange?: (place: EntryPlace | null) => void;
		/** "Use my location" in the place picker. */
		onLocate?: FindMyCity;
		/** `createdAt` is when the photo was taken, or now, moved to the day and time picked. */
		onSave?: (details: { caption: string; createdAt: Date; timeSet: boolean }) => void;
		onCancel?: () => void;
	} = $props();

	let preview = $state('');
	let caption = $state('');
	let takenAt = $state<Date | null>(null);
	let pickedDay = $state<string | null>(null);
	/** Undefined until the time is changed; null once it is taken off. */
	let pickedTime = $state<string | null | undefined>(undefined);
	let captionInput = $state<HTMLInputElement>();

	onMount(() => {
		preview = URL.createObjectURL(file);
		void file
			.slice(0, 256 * 1024)
			.arrayBuffer()
			.then((bytes) => {
				const read = readExifTakenAt(new Uint8Array(bytes));
				const date = read ? new Date(read) : null;
				// A photo taken just now carries today's time; only an older one moves the entry.
				if (
					date &&
					!Number.isNaN(date.getTime()) &&
					Math.abs(date.getTime() - Date.now()) > 600_000
				)
					takenAt = date;
			})
			.catch(() => {});
		requestAnimationFrame(() => captionInput?.focus());
		return () => URL.revokeObjectURL(preview);
	});

	const day = $derived(pickedDay ?? (takenAt ? journeyDateKey(takenAt) : today));
	const photoTime = $derived(takenAt ? timeOfDay(takenAt) : null);
	const time = $derived(pickedTime === undefined ? photoTime : pickedTime);
	const fromPhoto = $derived.by(() => {
		const parts = [pickedDay === null && 'day', pickedTime === undefined && 'time'].filter(Boolean);
		if (!takenAt || parts.length === 0) return '';
		return parts.length === 2
			? 'Day and time come from the photo.'
			: `The ${parts[0]} comes from the photo.`;
	});

	function when() {
		if (time === null) return timeOnDay(day, new Date());
		// The photo's own time keeps its seconds, so photos from the same minute stay in order.
		return takenAt && time === photoTime ? timeOnDay(day, takenAt) : atTime(day, time);
	}
</script>

<Modal title="New photo" onClose={onCancel}>
	<form
		class="quick-photo"
		onsubmit={(event) => {
			event.preventDefault();
			onSave({ caption, createdAt: when(), timeSet: time !== null });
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
		<div class="quick-chips">
			<JourneyDayChip {day} {today} onChange={(next) => (pickedDay = next)} />
			<JourneyTimeChip {day} {time} onChange={(next) => (pickedTime = next)} />
			<JourneyPlaceChip
				{place}
				auto={placeAuto}
				{position}
				{city}
				{common}
				{locating}
				{onLocate}
				onChange={onPlaceChange}
			/>
		</div>
		{#if fromPhoto}<p class="quick-when">{fromPhoto}</p>{/if}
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
	.quick-chips {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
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
