<script lang="ts">
	import { onMount } from 'svelte';
	import { Button, Icon } from '@ez/ui';
	import { Editor, EditorViews, type EditorState, type EditorView } from '@ez/editor';
	import { findPhotoRefs } from '@ez/media';
	import JourneyDayChip from './JourneyDayChip.svelte';
	import JourneyEntryDetails from './JourneyEntryDetails.svelte';
	import JourneyPlaceChip from './JourneyPlaceChip.svelte';
	import JourneyTimeChip from './JourneyTimeChip.svelte';
	import { addJourneyPhotos, resolveJourneyImage } from './journey/photos';
	import {
		photosReady,
		playEntryMotion,
		prefersReducedMotion,
		type EntryMotion
	} from './journey/entry-motion';
	import { followVisibleArea } from './journey/visible-area';
	import { readBounds, type ElementBounds, type JourneyEntry } from './journey';
	import type { EntryPlace, FindMyCity, Position } from './journey/places';

	/**
	 * The one place an entry is written: a new one from the Add button, or one opened from the
	 * timeline. It grows out of what was tapped (see `entry-motion.ts`). The top bar stays in sight
	 * while you write, and so does Save at the bottom, where the Add button was: on a phone it sits
	 * right above the keyboard.
	 */
	let {
		entry = null,
		sourceBounds,
		findCard = () => null,
		editorState,
		day,
		today,
		time = null,
		place = null,
		placeAuto = false,
		position = null,
		city = null,
		common = [],
		locating = false,
		closing = false,
		saving = false,
		saveError = '',
		view = 'source',
		onView = () => {},
		onSave = () => {},
		onRequestClose = () => {},
		onDiscard = () => {},
		onDelete = () => {},
		onChange = () => {},
		onDayChange = () => {},
		onTimeChange = () => {},
		onPlaceChange = () => {},
		onLocate = async () => null,
		onPhotosAdded = () => {},
		onPhotoError = () => {},
		onClosed = () => {}
	}: {
		/** Null for a new entry. */
		entry?: JourneyEntry | null;
		/** What was tapped, for when there is no card to close into. */
		sourceBounds: ElementBounds;
		/** The entry's card on the timeline as it is now, so its photos travel to and from it. */
		findCard?: () => HTMLElement | null;
		editorState: EditorState;
		/** `YYYY-MM-DD` the entry is for. */
		day: string;
		today: string;
		/** `HH:MM` chosen for the entry, or null when none is. */
		time?: string | null;
		place?: EntryPlace | null;
		/** The place came from where you are, not from you. */
		placeAuto?: boolean;
		position?: Position | null;
		city?: EntryPlace | null;
		/** The places you write about most, offered in the picker. */
		common?: EntryPlace[];
		/** Looking for where you are, to fill the place in. */
		locating?: boolean;
		closing?: boolean;
		saving?: boolean;
		saveError?: string;
		/** Source is for writing, rendered for reading. */
		view?: EditorView;
		onView?: (view: EditorView) => void;
		onSave?: () => void;
		/** The close button: asks first when something would be lost. */
		onRequestClose?: () => void;
		/** Closes without saving, and without asking. */
		onDiscard?: () => void;
		/** The trash icon of a saved entry; the page asks before it deletes. */
		onDelete?: () => void;
		onChange?: (state: EditorState) => void;
		onDayChange?: (day: string) => void;
		onTimeChange?: (time: string | null) => void;
		onPlaceChange?: (place: EntryPlace | null) => void;
		/** "Use my location" in the place picker. */
		onLocate?: FindMyCity;
		/** Photo ids added here, so the page can bin any that don't make it into the saved text. */
		onPhotosAdded?: (ids: string[]) => void;
		onPhotoError?: (message: string) => void;
		onClosed?: () => void;
	} = $props();

	let editorRef = $state<{ insertLines(lines: string[]): void }>();
	let photoInput = $state<HTMLInputElement>();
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

	function requestDelete() {
		// A phone's keyboard would cover the question.
		const focused = document.activeElement;
		if (focused instanceof HTMLElement && focused.isContentEditable) focused.blur();
		onDelete();
	}

	function switchView() {
		onView(view === 'rendered' ? 'source' : 'rendered');
	}

	/**
	 * Escape closes without saving; Ctrl+Enter or Cmd+Enter saves and closes; Ctrl+E or Cmd+E
	 * switches views, as in blank and Obsidian. Listens in the capture phase, so a menu or window
	 * that the same key closes is still open here.
	 */
	function handleKeydown(event: KeyboardEvent) {
		// Keys pressed while composing belong to the input method (229).
		if (event.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey) return;
		const command = event.ctrlKey || event.metaKey;
		if (command && event.key.toLowerCase() === 'e') {
			event.preventDefault();
			if (!busy) switchView();
			return;
		}
		const saves = command && event.key === 'Enter';
		const discards = !command && event.key === 'Escape';
		if (!saves && !discards) return;
		// The key is for whatever is open on top of the entry.
		if (document.querySelector('[role="dialog"]:not(.entry-editor)')) return;
		event.preventDefault();
		// Held down, Escape would close a menu and then throw the entry away too.
		if (busy || event.repeat) return;
		if (saves) onSave();
		else onDiscard();
	}

	let surface: HTMLElement;
	let sheet: HTMLElement;
	let photoLayer: HTMLElement;
	let toolbar: HTMLElement;
	let scroller: HTMLElement;
	let saveDock: HTMLElement;
	/** `waiting` holds the screen back until its photos can be drawn; `moving` is the motion. */
	let phase = $state<'waiting' | 'moving' | 'still'>('waiting');
	let closeStarted = false;
	let disposed = false;
	let motion: EntryMotion | undefined;

	function play(direction: 'open' | 'close') {
		const card = findCard();
		const bounds = card && readBounds(card);
		// Off the screen, or hidden: fold back to where the tap was instead.
		const shown =
			bounds &&
			bounds.height > 0 &&
			bounds.top < window.innerHeight &&
			bounds.top + bounds.height > 0;
		return playEntryMotion(
			direction,
			{ sheet, photoLayer, contents: [toolbar, scroller, saveDock], editor: scroller },
			shown ? bounds : sourceBounds,
			shown ? card : null
		);
	}

	function settle() {
		motion?.clear();
		motion = undefined;
		phase = 'still';
	}

	/** A photo that loads after the caret was placed pushes it down, behind Save or off the screen. */
	function showCaret() {
		const selection = window.getSelection();
		if (!selection?.rangeCount || !scroller.contains(selection.focusNode)) return;
		const caret = selection.getRangeAt(0).getClientRects()[0];
		if (!caret) return;
		const room = parseFloat(getComputedStyle(scroller).scrollPaddingBottom) + 4;
		const below = caret.bottom - (scroller.getBoundingClientRect().bottom - room);
		if (below > 0) scroller.scrollTop += below;
	}

	async function animateOpen() {
		if (prefersReducedMotion()) {
			phase = 'still';
			return;
		}
		await photosReady(findCard(), scroller);
		if (closeStarted || disposed) return;
		showCaret();
		const opening = play('open');
		motion = opening;
		phase = 'moving';
		// The motion was measured with the writing where it is now. If it is scrolled meanwhile,
		// the photos would arrive in the wrong place, so finish at once.
		const writing = scroller;
		const scrollTop = writing.scrollTop;
		const onScroll = () => {
			if (Math.abs(writing.scrollTop - scrollTop) > 1) opening.finish();
		};
		writing.addEventListener('scroll', onScroll, { passive: true });
		// Clearing a motion part-way cancels it; whoever cleared it takes over from there.
		await opening.finished.catch(() => {});
		writing.removeEventListener('scroll', onScroll);
		if (!closeStarted && !disposed) settle();
	}

	async function animateClosed() {
		if (phase !== 'waiting' && !prefersReducedMotion()) {
			// Closed while still opening: turn round from where it is.
			const played = motion ? motion.reverse() : (motion = play('close')).finished;
			phase = 'moving';
			await played.catch(() => {});
		}
		if (!disposed) onClosed();
	}

	onMount(() => {
		const stopFollowing = followVisibleArea(surface, sheet);
		void animateOpen();
		return () => {
			disposed = true;
			stopFollowing();
			motion?.clear();
		};
	});

	$effect(() => {
		if (closing && !closeStarted) {
			closeStarted = true;
			void animateClosed();
		}
	});
</script>

<svelte:window onkeydowncapture={handleKeydown} />

<div
	bind:this={surface}
	class="entry-editor fullscreen"
	class:waiting={phase === 'waiting'}
	class:moving={phase === 'moving'}
	role="dialog"
	aria-modal="true"
	aria-label={entry ? 'Edit journal entry' : 'New journal entry'}
	inert={closing}
>
	<div class="entry-sheet" bind:this={sheet}></div>
	<div class="photo-travel" bind:this={photoLayer} aria-hidden="true"></div>
	<header class="entry-toolbar" bind:this={toolbar} aria-label="Entry actions">
		<Button
			size="icon"
			ariaLabel={entry ? 'Close journal entry' : 'Close new entry'}
			disabled={busy}
			onclick={onRequestClose}
		>
			<Icon name="x-mark" />
		</Button>
		<div class="entry-tools">
			<!-- Pressing it leaves the caret where it is, for the way back. -->
			<span
				role="presentation"
				title={`${view === 'rendered' ? 'Source view' : 'Rendered view'} (Ctrl+E)`}
				onmousedown={(event) => event.preventDefault()}
			>
				<Button
					size="icon"
					ariaLabel={view === 'rendered' ? 'Source view' : 'Rendered view'}
					disabled={busy}
					onclick={switchView}
				>
					<Icon name={view === 'rendered' ? 'edit' : 'book-open'} />
				</Button>
			</span>
			<!-- Pressing it leaves the caret, and a phone's keyboard, where they are. -->
			<span role="presentation" onmousedown={(event) => event.preventDefault()}>
				<Button
					size="icon"
					ariaLabel="Add a photo"
					disabled={busy || view === 'rendered'}
					onclick={() => photoInput?.click()}
				>
					<Icon name="photo-plus" />
				</Button>
			</span>
			{#if entry}
				<JourneyEntryDetails {entry} />
				<Button
					size="icon"
					ariaLabel="Delete journal entry"
					disabled={busy}
					onclick={requestDelete}
				>
					<Icon name="delete" />
				</Button>
			{/if}
		</div>
	</header>
	{#if saveError}<p class="save-error" role="alert">{saveError}</p>{/if}
	<div class="entry-scroll" bind:this={scroller} inert={saving || closing}>
		<div class="entry-content">
			<header class="entry-meta">
				<div class="entry-chips">
					<JourneyDayChip {day} {today} onChange={onDayChange} />
					<JourneyTimeChip {day} {time} onChange={onTimeChange} />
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
				<!-- No `capture`, so a phone offers its own menu: photo library, camera or files. -->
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
			<EditorViews {view} text={editorState.text} resolveImage={resolveJourneyImage}>
				<Editor
					bind:this={editorRef}
					initialState={editorState}
					placeholder="What’s on your mind?"
					resolveImage={resolveJourneyImage}
					onImageFiles={(files) => void addPhotos(files)}
					{onChange}
				/>
			</EditorViews>
		</div>
	</div>
	<div class="save-dock" bind:this={saveDock}>
		<!-- Pressing it leaves the caret, and a phone's keyboard, where they are. -->
		<button
			type="button"
			class="save-chip"
			aria-label="Save journal entry"
			title="Save (Ctrl+Enter)"
			disabled={busy || !editorState.text.trim()}
			onmousedown={(event) => event.preventDefault()}
			onclick={onSave}
		>
			<Icon name="check" />Save
		</button>
	</div>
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
		--save-height: 3rem;
		--save-gap: calc(var(--space-5) + env(safe-area-inset-bottom));
		/* What the writing keeps free below it, so Save never covers the line being written. */
		--save-room: calc(var(--save-height) + var(--save-gap) + var(--space-3));
	}

	/* Over a keyboard there is less to spare, and no home bar to stay clear of. */
	.entry-editor:global([data-keyboard]) {
		--save-gap: var(--space-3);
	}

	/* Focusable from the first moment, so nothing typed straight after the tap is lost. */
	.entry-editor.waiting {
		opacity: 0;
	}

	/* The sheet is the background while it grows; at rest the screen has its own. It covers the
	   whole page, also where a keyboard does, so the timeline never shows below the writing. */
	.entry-editor.moving {
		background: transparent;
	}

	.entry-sheet {
		position: fixed;
		inset: 0;
		z-index: -1;
		background: var(--color-bg);
		pointer-events: none;
	}

	/* Over the writing, under the top bar. Empty except while photos travel. */
	.photo-travel {
		position: fixed;
		inset: 0;
		pointer-events: none;
	}

	.entry-editor.moving .photo-travel {
		z-index: 1;
	}

	.entry-editor.moving .save-dock {
		z-index: 2;
	}

	.entry-editor.moving .entry-toolbar {
		position: relative;
		z-index: 2;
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
		scroll-padding-bottom: var(--save-room);
	}

	.entry-content {
		display: flex;
		flex-direction: column;
		min-height: 100%;
		width: min(680px, calc(100% - 2 * var(--space-5)));
		margin: 0 auto;
		/* Both views. */
		--editor-page-padding: 0 var(--space-5) var(--save-room);
	}

	.entry-content :global(.editor) {
		flex: 1;
		display: flex;
		flex-direction: column;
	}

	.save-dock {
		position: absolute;
		right: 0;
		bottom: var(--save-gap);
		left: 0;
		display: flex;
		justify-content: center;
		pointer-events: none;
	}

	/* The Add button's look and place, so the thumb that started an entry also ends it. */
	.save-chip {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		height: var(--save-height);
		padding: 0 var(--space-5);
		border: 1.5px solid var(--color-fg);
		border-radius: var(--radius-round);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
		font-size: var(--font-size-xl);
		font-weight: 500;
		box-shadow: 0 8px 24px var(--color-shadow);
		cursor: pointer;
		pointer-events: auto;
		user-select: none;
		-webkit-user-select: none;
	}

	/* Only where there is a mouse: after a tap, a phone would keep it filled. */
	@media (hover: hover) {
		.save-chip:hover:not(:disabled) {
			background: var(--color-fg);
			color: var(--color-bg);
		}
	}

	.save-chip:disabled {
		opacity: 0.55;
		cursor: default;
	}

	.save-chip:focus-visible {
		outline: 2px solid var(--color-fg);
		outline-offset: 2px;
	}

	.save-chip :global(svg) {
		width: 18px;
		height: 18px;
	}

	.save-error {
		margin: 0;
		padding: var(--space-2) var(--space-5);
		color: var(--color-danger);
		font-size: var(--font-size-xs);
	}

	/* With nothing to scroll, dragging the writing would drag the whole screen, and the top bar
	   with it, out from under the keyboard. One pixel to scroll keeps the drag in here. */
	@media (hover: none) and (pointer: coarse) {
		.entry-content {
			min-height: calc(100% + 1px);
		}

		.entry-toolbar,
		.save-chip {
			touch-action: none;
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

	.entry-editor :global(.editable) {
		flex: 1;
		min-height: 8rem;
		padding: var(--editor-page-padding);
	}
</style>
