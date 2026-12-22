<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { Editor, PhotoBar, type EditorState } from '@ez/editor';
	import { findPhotoRefs } from '@ez/media';
	import JourneyDayChip from './JourneyDayChip.svelte';
	import JourneyPlaceChip from './JourneyPlaceChip.svelte';
	import { addJourneyPhotos, resolveJourneyImage } from './journey/photos';
	import { animateBounds, clearFixedBounds, readBounds, setFixedBounds } from './journey';
	import type { ElementBounds, JourneyEntry } from './journey';
	import type { EntryPlace, Position } from './journey/places';

	/**
	 * The one place an entry is written: a new one from the Add button, or one opened from the
	 * timeline. It grows out of what was tapped. Close and Save sit in the top bar, which on
	 * computers also has the photo button; phones get the Photo bar above the keyboard instead.
	 */
	let {
		entry = null,
		sourceBounds,
		editorState,
		day,
		today,
		place = null,
		placeAuto = false,
		position = null,
		city = null,
		closing = false,
		onChange = () => {},
		onDayChange = () => {},
		onPlaceChange = () => {},
		onPhotosAdded = () => {},
		onPhotoError = () => {},
		onOpened = () => {},
		onClosed = () => {}
	}: {
		/** Null for a new entry. */
		entry?: JourneyEntry | null;
		sourceBounds: ElementBounds;
		editorState: EditorState;
		/** `YYYY-MM-DD` the entry is for. */
		day: string;
		today: string;
		place?: EntryPlace | null;
		/** The place came from where you are, not from you. */
		placeAuto?: boolean;
		position?: Position | null;
		city?: EntryPlace | null;
		closing?: boolean;
		onChange?: (state: EditorState) => void;
		onDayChange?: (day: string) => void;
		onPlaceChange?: (place: EntryPlace | null) => void;
		/** Photo ids added here, so the page can bin any that don't make it into the saved text. */
		onPhotosAdded?: (ids: string[]) => void;
		onPhotoError?: (message: string) => void;
		/** The screen has finished growing; the top bar's controls come in after it. */
		onOpened?: () => void;
		onClosed?: () => void;
	} = $props();

	let editorRef = $state<{ insertLines(lines: string[]): void }>();
	let photoInput = $state<HTMLInputElement>();
	let editorFocused = $state(false);

	async function addPhotos(files: File[]) {
		if (files.length === 0) return;
		try {
			const lines = await addJourneyPhotos(files);
			onPhotosAdded(lines.flatMap((line) => findPhotoRefs(line).map((ref) => ref.id)));
			editorRef?.insertLines(lines);
		} catch (error) {
			onPhotoError(error instanceof Error ? error.message : 'Could not add that photo.');
		}
	}

	/** The top bar's photo button on computers. */
	export function pickPhotos() {
		photoInput?.click();
	}

	let surface: HTMLElement;
	let fullscreen = $state(false);
	let closeStarted = false;
	let animation: Animation | undefined;

	onMount(async () => {
		const from = readBounds(surface);
		fullscreen = true;
		clearFixedBounds(surface);
		await tick();
		const to = readBounds(surface);
		animation = animateBounds(surface, from, to);
		if (animation) {
			try {
				await animation.finished;
			} catch {
				// Closed before it finished opening.
				return;
			}
		}
		if (!closeStarted) onOpened();
	});

	$effect(() => {
		if (closing && !closeStarted) {
			closeStarted = true;
			void animateClosed();
		}
	});

	async function animateClosed() {
		const from = readBounds(surface);
		animation?.cancel();
		setFixedBounds(surface, from);
		fullscreen = false;
		await tick();
		clearFixedBounds(surface);
		const to = readBounds(surface);
		animation = animateBounds(surface, from, to);

		if (animation) {
			try {
				await animation.finished;
			} catch {
				// The parent may remove the editor while its close motion is running.
			}
		}

		onClosed();
	}

	const createdAt = $derived(new Date(entry?.createdAt ?? Date.now()));
	const dateLabel = $derived(
		new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' }).format(
			createdAt
		)
	);
	const timeLabel = $derived(
		new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(createdAt)
	);
</script>

<section
	bind:this={surface}
	class="entry-editor"
	class:fullscreen
	style={`--origin-top: ${sourceBounds.top}px; --origin-left: ${sourceBounds.left}px; --origin-width: ${sourceBounds.width}px; --origin-height: ${sourceBounds.height}px`}
	aria-label={entry ? 'Edit journal entry' : 'New journal entry'}
>
	<div class="entry-content">
		<header class="entry-meta">
			<div class="entry-chips">
				<JourneyDayChip {day} {today} onChange={onDayChange} />
				<JourneyPlaceChip {place} auto={placeAuto} {position} {city} onChange={onPlaceChange} />
			</div>
			{#if entry}
				<time datetime={entry.createdAt}>{dateLabel} · {timeLabel}</time>
			{:else if day !== today}
				<span class="entry-note">Writing for an earlier day</span>
			{/if}
			<input
				bind:this={photoInput}
				type="file"
				accept="image/*"
				multiple
				hidden
				onchange={(event) => {
					const input = event.currentTarget;
					void addPhotos(Array.from(input.files ?? []));
					input.value = '';
				}}
			/>
		</header>
		<Editor
			bind:this={editorRef}
			initialState={editorState}
			placeholder="What’s on your mind?"
			resolveImage={resolveJourneyImage}
			onImageFiles={(files) => void addPhotos(files)}
			onFocusChange={(focused) => (editorFocused = focused)}
			{onChange}
		/>
		<PhotoBar visible={editorFocused} onPhotos={(files) => void addPhotos(files)} />
	</div>
</section>

<style>
	.entry-editor {
		--navbar-clearance: calc(max(var(--space-3), env(safe-area-inset-top)) + 2rem);

		position: fixed;
		top: var(--origin-top);
		left: var(--origin-left);
		z-index: 10;
		width: var(--origin-width);
		height: var(--origin-height);
		box-sizing: border-box;
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-panel);
		color: var(--color-fg);
		transition:
			background-color var(--duration-slow) var(--ease-standard),
			border-color var(--duration-slow) var(--ease-standard),
			border-radius var(--duration-slow) var(--ease-standard);
	}

	.entry-content {
		position: absolute;
		top: 0;
		left: 0;
		width: var(--origin-width);
		height: 100dvh;
		overflow: visible;
		transition:
			top 360ms cubic-bezier(0.2, 0, 0, 1),
			left 360ms cubic-bezier(0.2, 0, 0, 1),
			width 360ms cubic-bezier(0.2, 0, 0, 1),
			transform 360ms cubic-bezier(0.2, 0, 0, 1);
	}

	.entry-editor.fullscreen {
		top: var(--navbar-clearance);
		right: 0;
		bottom: 0;
		left: 0;
		width: 100vw;
		height: auto;
		border: 0;
		border-radius: 0;
		background: var(--color-bg);
	}

	.entry-editor.fullscreen .entry-content {
		top: calc(-1 * var(--navbar-clearance));
		left: 50%;
		width: min(680px, calc(100vw - 2 * var(--space-5)));
		transform: translateX(-50%);
	}

	.entry-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2) var(--space-3);
		padding: var(--space-4) var(--space-5) var(--space-3);
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}

	.entry-chips {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
	}

	.entry-note {
		color: var(--color-warning);
	}

	.entry-editor.fullscreen .entry-meta {
		padding: var(--navbar-clearance) var(--space-5) var(--space-3);
	}

	.entry-editor :global(.editable) {
		min-height: calc(100dvh - 2 * var(--space-8));
		/* Room for the Photo bar above the keyboard. */
		padding: 0 var(--space-5) var(--space-8);
	}
</style>
