<script lang="ts">
	import { Button, Modal } from '@ez/ui';
	import {
		DEFAULT_KEYBINDINGS,
		SHORTCUT_ACTIONS,
		chordFor,
		describeChord,
		rebind,
		type AppShortcut,
		type Keybindings
	} from './editor/shortcuts';

	let {
		bindings,
		vimMode,
		onChange,
		onVimModeChange,
		onClose
	}: {
		bindings: Keybindings;
		vimMode: boolean;
		onChange: (bindings: Keybindings) => void;
		onVimModeChange: (on: boolean) => void;
		onClose: () => void;
	} = $props();

	const VIM_NOTE = 'Normal, insert and visual modes, motions, operators and :w in the editor.';
	const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
	/** The action waiting for its new chord. */
	let recording = $state<AppShortcut | null>(null);
	let hint = $state('');

	function chordLabel(action: AppShortcut) {
		return recording === action ? 'Press keys…' : describeChord(bindings[action], mac);
	}

	function status() {
		if (hint) return hint;
		return recording
			? 'Press the new shortcut. Backspace clears it, Escape keeps the old one.'
			: 'Click a shortcut to change it.';
	}

	function resetAll() {
		recording = null;
		hint = '';
		onChange({ ...DEFAULT_KEYBINDINGS });
	}

	function record(action: AppShortcut) {
		recording = recording === action ? null : action;
		hint = '';
	}

	function handleKeydown(event: KeyboardEvent) {
		if (!recording) {
			if (event.key === 'Escape') {
				event.preventDefault();
				onClose();
			}
			return;
		}
		// While recording, every key belongs to this page, even the app's own shortcuts.
		event.preventDefault();
		event.stopPropagation();
		if (event.key === 'Escape') {
			recording = null;
			return;
		}
		if (event.key === 'Backspace' || event.key === 'Delete') {
			onChange(rebind(bindings, recording, null));
			recording = null;
			return;
		}
		const chord = chordFor(event);
		if (!chord) {
			if (!['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) {
				hint = `Use ${mac ? '⌘' : 'Ctrl'} with a key, so the shortcut never types.`;
			}
			return;
		}
		const previous = SHORTCUT_ACTIONS.find(({ id }) => id !== recording && bindings[id] === chord);
		onChange(rebind(bindings, recording, chord));
		hint = previous ? `${describeChord(chord, mac)} no longer does ${previous.label}.` : '';
		recording = null;
	}
</script>

<svelte:window onkeydowncapture={handleKeydown} />

<Modal title="Keyboard shortcuts" {onClose}>
	<div class="shortcuts">
		<label class="vim-toggle">
			<input
				type="checkbox"
				checked={vimMode}
				onchange={(event) => onVimModeChange(event.currentTarget.checked)}
			/>
			<span>
				<strong>Vim mode</strong>
				<span class="note">{VIM_NOTE}</span>
			</span>
		</label>
		<ul>
			{#each SHORTCUT_ACTIONS as action (action.id)}
				<li>
					<span>{action.label}</span>
					<button
						type="button"
						class="chord"
						class:recording={recording === action.id}
						aria-label={`${action.label}: ${chordLabel(action.id)}. Change`}
						onclick={() => record(action.id)}
					>
						{chordLabel(action.id)}
					</button>
				</li>
			{/each}
		</ul>
		<p class="note" role="status">{status()}</p>
	</div>
	<svelte:fragment slot="actions">
		<Button onclick={resetAll}>Reset to defaults</Button>
		<Button variant="primary" onclick={onClose}>Done</Button>
	</svelte:fragment>
</Modal>

<style>
	.shortcuts {
		display: grid;
		gap: var(--space-3);
		min-width: min(26rem, 80vw);
	}

	.vim-toggle {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		cursor: pointer;
	}

	.vim-toggle input {
		margin-top: 0.3em;
	}

	.vim-toggle span {
		display: grid;
		gap: 2px;
	}

	ul {
		display: grid;
		gap: var(--space-1);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
	}

	.chord {
		min-width: 6rem;
		padding: var(--space-1) var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-1);
		background: transparent;
		color: inherit;
		font: inherit;
		font-family: var(--font-family-mono);
		font-size: var(--font-size-sm);
		cursor: pointer;
	}

	.chord:hover,
	.chord:focus-visible {
		background: var(--color-hover);
	}

	.chord.recording {
		border-color: var(--color-fg);
	}

	.note {
		margin: 0;
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}
</style>
