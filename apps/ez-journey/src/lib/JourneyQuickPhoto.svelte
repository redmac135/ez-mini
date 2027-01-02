<script lang="ts">
	import { onMount } from 'svelte';
	import { readExifTakenAt } from '@ez/media';
	import { Button, Modal } from '@ez/ui';
	import JourneyDayChip from './JourneyDayChip.svelte';
	import JourneyPlaceChip from './JourneyPlaceChip.svelte';
	import JourneyTimeChip from './JourneyTimeChip.svelte';
	import { pickedMoment, startingTime, timeOfDay, timeOnDay } from './journey/entry-time';
	import { journeyDateKey } from './journey/navigation';
	import type { EntryPlace, FindMyCity, Position } from './journey/places';
	import { followVisibleArea } from './journey/visible-area';

	/**
	 * A photo with a caption, saved as its own entry. It goes on the day and time the camera
	 * recorded, or now when it recorded none; the place starts as where you are. An x takes the
	 * time or the place off.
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
	let area: HTMLElement;
	let page: HTMLElement;
	const started = new Date();

	onMount(() => {
		const stopFollowing = followVisibleArea(area, page);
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
		return () => {
			stopFollowing();
			URL.revokeObjectURL(preview);
		};
	});

	const day = $derived(pickedDay ?? (takenAt ? journeyDateKey(takenAt) : today));
	const time = $derived.by(() => {
		if (pickedTime !== undefined) return pickedTime;
		return takenAt ? timeOfDay(takenAt) : startingTime(day, started);
	});

	function when() {
		return time === null ? timeOnDay(day, new Date()) : pickedMoment(day, time, takenAt ?? started);
	}
</script>

<div class="quick-page" bind:this={page}></div>
<div class="quick-area" bind:this={area}>
	<Modal title="New photo" titleHidden onClose={onCancel}>
		<form
			class="quick-photo"
			onsubmit={(event) => {
				event.preventDefault();
				onSave({ caption, createdAt: when(), timeSet: time !== null });
			}}
		>
			{#if preview}<img class="quick-preview" src={preview} alt="Preview of what you picked" />{/if}
			<input
				class="quick-caption"
				bind:this={captionInput}
				bind:value={caption}
				maxlength="300"
				placeholder="Add a caption"
				aria-label="Caption"
			/>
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
			{#if error}<p class="quick-error" role="alert">{error}</p>{/if}
			<div class="quick-actions">
				<Button type="button" onclick={onCancel} disabled={busy}>Cancel</Button>
				<Button type="submit" variant="primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
			</div>
		</form>
	</Modal>
</div>

<style>
	/* The dialog is in the middle of this box, which a phone's keyboard makes smaller. */
	.quick-area,
	.quick-page {
		position: fixed;
		inset: 0;
	}
	.quick-area {
		z-index: 31;
		contain: layout;
	}
	.quick-page {
		visibility: hidden;
		pointer-events: none;
	}
	/* Below the clock, and with a picture small enough to leave the caption in sight. */
	.quick-area:global([data-keyboard]) {
		--modal-middle: calc(50% + env(safe-area-inset-top) / 2);
		--modal-room: calc(100% - env(safe-area-inset-top));
	}
	.quick-area:global([data-keyboard]) .quick-preview {
		max-height: 20vh;
	}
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
	.quick-caption {
		border: 0;
		border-bottom: 1px solid var(--color-border);
		padding: var(--space-2) 0;
		background: transparent;
		color: inherit;
		font: inherit;
		outline: none;
	}
	.quick-caption:focus {
		border-bottom-color: var(--color-fg);
	}
	.quick-chips {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.quick-error {
		margin: 0;
		color: var(--color-danger);
		font-size: var(--font-size-xs);
	}
	.quick-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}
</style>
