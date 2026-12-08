<script lang="ts">
	let {
		values,
		validate,
		oncommit,
		onremove,
		chipHint = () => undefined,
		label,
		placeholder,
		invalidMessage,
		disabled = false
	}: {
		values: readonly string[];
		validate: (text: string) => string | null;
		oncommit: (values: string[]) => void;
		onremove: (value: string) => void;
		chipHint?: (value: string) => string | undefined;
		label: string;
		placeholder?: string;
		invalidMessage: string;
		disabled?: boolean;
	} = $props();

	const id = $props.id();
	let draft = $state('');
	let invalid = $state(false);
	let selected = $state<string>();
	let hint = $state<string>();
	let hintRight = $state(false);
	let input: HTMLInputElement;
	let field: HTMLDivElement;

	function commit(text = draft) {
		if (disabled) return;
		const committed: string[] = [];
		const remaining: string[] = [];
		for (const token of text.split(/[,;\s]+/).filter(Boolean)) {
			const value = validate(token);
			if (value) committed.push(value);
			else remaining.push(token);
		}
		draft = remaining.join(' ');
		invalid = remaining.length > 0;
		selected = undefined;
		if (committed.length) oncommit([...new Set(committed)]);
	}

	function keydown(event: KeyboardEvent) {
		if (event.isComposing) return;
		if (['Enter', ',', 'Tab'].includes(event.key) && draft.trim()) {
			if (event.key !== 'Tab') event.preventDefault();
			commit();
		} else if (event.key === 'Backspace' && !draft && values.length) {
			event.preventDefault();
			const last = values[values.length - 1];
			if (selected === last) remove(last);
			else selected = last;
		} else {
			selected = undefined;
		}
	}

	function remove(value: string) {
		onremove(value);
		selected = undefined;
		hint = undefined;
		input.focus();
	}

	function showHint(value: string, element: HTMLElement) {
		const rect = element.getBoundingClientRect();
		const fieldRect = field.getBoundingClientRect();
		hintRight = fieldRect.right - rect.left < 112 && rect.right - fieldRect.left >= 112;
		hint = value;
	}
</script>

<label for={id}>{label}</label>
<div class="chip-field" bind:this={field}>
	{#each values as value, index (value)}
		{@const warning = chipHint(value)}
		<span class="recipient" class:warning class:selected={selected === value}>
			{#if warning}
				<button
					class="address"
					type="button"
					aria-describedby={`${id}-hint-${index}`}
					onfocus={(event) => showHint(value, event.currentTarget)}
					onblur={() => (hint = undefined)}
					onpointerenter={(event) => showHint(value, event.currentTarget)}
					onpointerleave={(event) => {
						if (document.activeElement !== event.currentTarget) hint = undefined;
					}}
					onclick={(event) => showHint(value, event.currentTarget)}
					onkeydown={(event) => {
						if (event.key === 'Escape' && hint === value) {
							event.stopPropagation();
							hint = undefined;
						}
					}}>{value}</button
				>
				<span
					class="hint"
					class:right={hintRight}
					role="tooltip"
					id={`${id}-hint-${index}`}
					hidden={hint !== value}>{warning}</span
				>
			{:else}
				<span class="address" title={value}>{value}</span>
			{/if}
			<button
				class="remove"
				type="button"
				aria-label={`Remove ${value}`}
				{disabled}
				onclick={() => remove(value)}>×</button
			>
		</span>
	{/each}
	<input
		{id}
		type="text"
		inputmode="email"
		autocomplete="off"
		autocapitalize="none"
		spellcheck={false}
		{placeholder}
		{disabled}
		aria-invalid={invalid}
		aria-describedby={invalid ? `${id}-error` : undefined}
		bind:this={input}
		bind:value={draft}
		oninput={() => (invalid = false)}
		onkeydown={keydown}
		onblur={() => commit()}
		onpaste={(event) => {
			const text = event.clipboardData?.getData('text/plain');
			if (!text) return;
			event.preventDefault();
			const start = input.selectionStart ?? draft.length;
			const end = input.selectionEnd ?? start;
			commit(draft.slice(0, start) + text + draft.slice(end));
		}}
	/>
</div>
{#if invalid}<p id={`${id}-error`} class="error" role="alert">{invalidMessage}</p>{/if}

<style>
	label {
		display: block;
		margin-bottom: var(--space-1);
		font-size: var(--font-size-2xs);
	}

	.chip-field {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
	}

	.chip-field:focus-within {
		border-color: var(--color-fg);
	}

	input {
		flex: 1 1 6rem;
		min-width: 0;
		padding: var(--space-1);
		border: 0;
		outline: 0;
		background: none;
		color: var(--color-fg);
		font: inherit;
	}

	.recipient {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-width: 0;
		max-width: 100%;
		padding: var(--space-1) var(--space-2);
		border: 1px solid transparent;
		border-radius: var(--radius-round);
		background: var(--color-hover);
		color: var(--color-fg);
		font-size: var(--font-size-sm);
	}

	.warning {
		border-color: var(--color-warning);
		background: var(--color-warning-surface);
		color: var(--color-warning);
	}

	.selected {
		outline: 1px solid var(--color-muted);
	}

	.address {
		min-width: 0;
		white-space: nowrap;
		text-overflow: ellipsis;
		overflow: hidden;
	}

	button {
		border: 0;
		padding: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}

	.remove {
		flex: 0 0 1.1rem;
		height: 1.1rem;
		border-radius: var(--radius-round);
	}

	.remove:hover {
		background: var(--color-hover);
	}

	.hint {
		position: absolute;
		z-index: 2;
		top: calc(100% + var(--space-1));
		left: 0;
		width: max-content;
		max-width: 16rem;
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-1);
		background: var(--color-fg);
		color: var(--color-bg);
		font-size: var(--font-size-xs);
	}

	.hint.right {
		left: auto;
		right: 0;
	}
	.error {
		color: var(--color-danger);
	}
</style>
