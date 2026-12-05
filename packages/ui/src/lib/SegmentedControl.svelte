<script lang="ts" generics="Value extends string">
	type Option = { value: Value; label: string };
	let {
		options,
		value = $bindable(),
		ariaLabel,
		disabled = false
	}: { options: readonly Option[]; value: Value; ariaLabel: string; disabled?: boolean } = $props();

	function handleKeydown(event: KeyboardEvent) {
		const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
		if (!step) return;
		event.preventDefault();
		const index = options.findIndex((option) => option.value === value);
		const next = (index + step + options.length) % options.length;
		value = options[next].value;
		(event.currentTarget as HTMLElement).querySelectorAll('button')[next]?.focus();
	}
</script>

<div class="segmented" role="radiogroup" aria-label={ariaLabel} aria-disabled={disabled}>
	{#each options as option (option.value)}
		<button
			type="button"
			role="radio"
			aria-checked={value === option.value}
			tabindex={value === option.value ? 0 : -1}
			{disabled}
			onclick={() => (value = option.value)}
			onkeydown={handleKeydown}>{option.label}</button
		>
	{/each}
</div>

<style>
	.segmented {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: 1fr;
		gap: var(--space-1);
		padding: var(--space-1);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
	}

	button {
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-muted);
		font: inherit;
		font-size: var(--font-size-md);
		padding: var(--space-2) var(--space-3);
		cursor: pointer;
	}

	button:hover,
	button[aria-checked='true'] {
		color: var(--color-fg);
	}

	button[aria-checked='true'] {
		background: var(--color-hover);
	}

	button:focus-visible {
		outline: 2px solid var(--color-border);
		outline-offset: -2px;
	}

	.segmented[aria-disabled='true'] {
		opacity: 0.55;
	}
</style>
