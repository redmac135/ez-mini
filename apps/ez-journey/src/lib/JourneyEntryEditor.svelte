<script lang="ts">
	import { onMount } from 'svelte';
	import { Button, Icon } from '@ez/ui';
	import { Editor, PhotoBar, type EditorState } from '@ez/editor';
	import { findPhotoRefs } from '@ez/media';
	import JourneyDayChip from './JourneyDayChip.svelte';
	import JourneyPlaceChip from './JourneyPlaceChip.svelte';
	import { addJourneyPhotos, resolveJourneyImage } from './journey/photos';
	import { animateEntryReveal, entryClipPath, readBounds } from './journey';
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
		saving = false,
		saveError = '',
		onSave = () => {},
		onRequestClose = () => {},
		onChange = () => {},
		onDayChange = () => {},
		onPlaceChange = () => {},
		onPhotosAdded = () => {},
		onPhotoError = () => {},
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
		saving?: boolean;
		saveError?: string;
		onSave?: () => void;
		onRequestClose?: () => void;
		onChange?: (state: EditorState) => void;
		onDayChange?: (day: string) => void;
		onPlaceChange?: (place: EntryPlace | null) => void;
		/** Photo ids added here, so the page can bin any that don't make it into the saved text. */
		onPhotosAdded?: (ids: string[]) => void;
		onPhotoError?: (message: string) => void;
		onClosed?: () => void;
	} = $props();

	let editorRef = $state<{ insertLines(lines: string[]): void }>();
	let photoInput = $state<HTMLInputElement>();
	let editorFocused = $state(false);
	let addingPhotos = $state(false);
	let busy = $derived(closing || saving || addingPhotos);

	async function addPhotos(files: File[]) {
		if (files.length === 0 || busy) return;
		addingPhotos = true;
		try {
			const lines = await addJourneyPhotos(files);
			onPhotosAdded(lines.flatMap((line) => findPhotoRefs(line).map((ref) => ref.id)));
			editorRef?.insertLines(lines);
		} catch (error) {
			onPhotoError(error instanceof Error ? error.message : 'Could not add that photo.');
		} finally {
			addingPhotos = false;
		}
	}

	let surface: HTMLElement;
	let closeStarted = false;
	let disposed = false;
	let animation: Animation | undefined;
	const openClip = 'inset(0px 0px 0px 0px)';

	onMount(() => {
		animation = animateEntryReveal(
			surface,
			entryClipPath(sourceBounds, readBounds(surface)),
			openClip
		);
		return () => {
			disposed = true;
			animation?.cancel();
		};
	});

	$effect(() => {
		if (closing && !closeStarted) {
			closeStarted = true;
			void animateClosed();
		}
	});

	async function animateClosed() {
		// An interrupted opening closes from its current visible rectangle, not the final frame.
		const currentClip = getComputedStyle(surface).clipPath;
		animation?.cancel();
		animation = animateEntryReveal(
			surface,
			currentClip === 'none' ? openClip : currentClip,
			entryClipPath(sourceBounds, readBounds(surface)),
			true
		);
		if (animation) {
			try {
				await animation.finished;
			} catch {
				// Unmount cancels the animation.
			}
		}
		if (!disposed) onClosed();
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

<div
	bind:this={surface}
	class="entry-editor fullscreen"
	role="dialog"
	aria-modal="true"
	aria-label={entry ? 'Edit journal entry' : 'New journal entry'}
	inert={closing}
>
	<header class="entry-toolbar" aria-label="Entry actions">
		<Button
			size="icon"
			ariaLabel={entry ? 'Close journal entry' : 'Close new entry'}
			disabled={busy}
			onclick={onRequestClose}
		>
			<Icon name="x-mark" />
		</Button>
		<div class="entry-tools">
			<span class="pointer-only">
				<Button
					size="icon"
					ariaLabel="Add a photo"
					disabled={busy}
					onclick={() => photoInput?.click()}
				>
					<Icon name="photo-plus" />
				</Button>
			</span>
			<Button
				size="icon"
				ariaLabel="Save journal entry"
				disabled={busy || !editorState.text.trim()}
				onclick={onSave}
			>
				<Icon name="check" />
			</Button>
		</div>
	</header>
	{#if saveError}<p class="save-error" role="alert">{saveError}</p>{/if}
	<div class="entry-scroll" inert={saving || closing}>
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
		</div>
	</div>
	<PhotoBar visible={editorFocused && !busy} onPhotos={(files) => void addPhotos(files)} />
</div>

<style>
	.entry-editor {
		position: fixed;
		inset: 0;
		z-index: 26;
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		overflow: hidden;
		background: var(--color-bg);
		color: var(--color-fg);
	}

	.entry-toolbar {
		flex: none;
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: max(var(--space-3), env(safe-area-inset-top))
			max(var(--space-3), env(safe-area-inset-right)) var(--space-3)
			max(var(--space-3), env(safe-area-inset-left));
		background: var(--color-bg);
		border-bottom: 1px solid var(--color-border);
	}

	.entry-tools {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}

	.entry-tools :global(svg) {
		width: 1.25rem;
		height: 1.25rem;
	}

	.entry-scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-gutter: stable both-edges;
	}

	.entry-content {
		display: flex;
		flex-direction: column;
		min-height: 100%;
		width: min(680px, calc(100% - 2 * var(--space-5)));
		margin: 0 auto;
	}

	.entry-content :global(.editor) {
		flex: 1;
		display: flex;
		flex-direction: column;
	}

	.save-error {
		margin: 0;
		padding: var(--space-2) var(--space-5);
		color: var(--color-danger);
		font-size: var(--font-size-xs);
	}

	@media (hover: none) and (pointer: coarse) {
		.pointer-only {
			display: none;
		}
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

	.entry-editor :global(.editable) {
		flex: 1;
		min-height: 8rem;
		padding: 0 var(--space-5) calc(var(--space-8) + env(safe-area-inset-bottom));
	}
</style>
