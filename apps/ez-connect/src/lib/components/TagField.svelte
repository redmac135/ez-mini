<script lang="ts">
	import { addTag, cleanTag, sameTag, suggestTags, type TagCount } from '../connect/tags.ts';
	import ConnectIcon from './ConnectIcon.svelte';

	let {
		tags = $bindable(),
		known
	}: {
		tags: string[];
		/** Every tag already in use, with how many people have it. */
		known: TagCount[];
	} = $props();

	let query = $state('');
	let open = $state(false);
	/** The option picked with the arrow keys, if any. */
	let chosen = $state<number | null>(null);
	let input = $state<HTMLInputElement>();

	const typed = $derived(cleanTag(query));
	const matches = $derived(suggestTags(known, tags, query));
	const exact = $derived(
		Boolean(typed) &&
			(known.some((tag) => sameTag(tag.name, typed)) || tags.some((tag) => sameTag(tag, typed)))
	);
	const canCreate = $derived(Boolean(typed) && !exact);
	/** The suggestions, then "New tag" when what was typed is new. */
	const options = $derived([
		...matches.map((tag) => ({ name: tag.name, count: tag.count, isNew: false })),
		...(canCreate ? [{ name: typed, count: 0, isNew: true }] : [])
	]);
	const showList = $derived(open && options.length > 0);
	// Enter takes this option: one picked with the arrows, else a suggestion that starts with
	// what was typed, else the "New tag" row. With none, Enter makes a tag of the typed text.
	const active = $derived.by(() => {
		if (chosen !== null && chosen < options.length) return chosen;
		if (!typed) return -1;
		const start = typed.toLowerCase();
		const first = options[0];
		if (first && (first.isNew || first.name.toLowerCase().startsWith(start))) return 0;
		return options.findIndex((option) => option.isNew);
	});
	const activeId = $derived(showList && active >= 0 ? `contact-tag-option-${active}` : undefined);

	function commit(text: string) {
		tags = addTag(tags, text, known);
		query = '';
		chosen = null;
	}

	function type(event: Event & { currentTarget: HTMLInputElement }) {
		const value = event.currentTarget.value;
		open = true;
		chosen = null;
		if (!value.includes(',')) {
			query = value;
			return;
		}
		// A comma ends a tag, which also turns a pasted "a, b, c" into three.
		const parts = value.split(',');
		const rest = parts.pop() ?? '';
		let next = tags;
		for (const part of parts) next = addTag(next, part, known);
		tags = next;
		query = rest;
	}

	function key(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			const pick = showList ? options[active] : undefined;
			if (pick) commit(pick.name);
			else if (typed) commit(typed);
		} else if (event.key === 'Backspace' && !query && tags.length) {
			tags = tags.slice(0, -1);
		} else if (event.key === 'ArrowDown' && options.length) {
			event.preventDefault();
			open = true;
			chosen = (active + 1) % options.length;
		} else if (event.key === 'ArrowUp' && options.length) {
			event.preventDefault();
			chosen = (Math.max(active, 0) - 1 + options.length) % options.length;
		} else if (event.key === 'Escape' && open) {
			event.stopPropagation();
			open = false;
		}
	}

	function remove(tag: string) {
		tags = tags.filter((item) => item !== tag);
		input?.focus();
	}
</script>

<div class="tag-field">
	<label class="label" for="contact-tags">Tags</label>
	<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
	<div class="box" class:focused={open} onclick={() => input?.focus()}>
		{#each tags as tag (tag)}
			<span class="chip">
				{tag}
				<button
					type="button"
					class="remove"
					aria-label={`Remove tag ${tag}`}
					onclick={(event) => {
						event.stopPropagation();
						remove(tag);
					}}
				>
					<ConnectIcon name="close" size={12} />
				</button>
			</span>
		{/each}
		<input
			bind:this={input}
			id="contact-tags"
			value={query}
			oninput={type}
			onkeydown={key}
			onfocus={() => (open = true)}
			onblur={() => {
				open = false;
				if (typed) commit(typed);
			}}
			placeholder={tags.length ? 'Add a tag' : 'Add tags, like hba or family'}
			autocomplete="off"
			autocapitalize="none"
			role="combobox"
			aria-expanded={showList}
			aria-controls="contact-tag-options"
			aria-autocomplete="list"
			aria-activedescendant={activeId}
		/>
	</div>
	{#if showList}
		<div class="options" id="contact-tag-options" role="listbox" aria-label="Tag suggestions">
			{#each options as option, index (`${option.isNew ? 'new' : 'tag'}:${option.name}`)}
				<button
					type="button"
					role="option"
					id={`contact-tag-option-${index}`}
					class="option"
					class:new={option.isNew}
					aria-selected={index === active}
					onmousedown={(event) => event.preventDefault()}
					onclick={() => commit(option.name)}
				>
					{#if option.isNew}
						<ConnectIcon name="plus" size={16} />
						<span class="grow">New tag “{option.name}”</span>
					{:else}
						<ConnectIcon name="tag" size={16} />
						<span class="grow">{option.name}</span>
						<span class="count">{option.count === 1 ? '1 person' : `${option.count} people`}</span>
					{/if}
				</button>
			{/each}
		</div>
	{/if}
</div>

<style>
	.tag-field {
		position: relative;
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

	.box {
		box-sizing: border-box;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		min-height: 2.75rem;
		padding: 6px;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		cursor: text;
	}

	.box.focused {
		border-color: var(--color-fg);
	}

	.chip {
		display: inline-flex;
		align-items: center;
		height: 1.875rem;
		padding: 0 2px 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		color: var(--color-fg);
		font-size: var(--font-size-sm);
	}

	.remove {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.625rem;
		height: 1.625rem;
		padding: 0;
		border: 0;
		border-radius: var(--radius-round);
		background: transparent;
		color: var(--color-subtle);
		cursor: pointer;
	}

	.remove:hover {
		background: var(--color-hover);
		color: var(--color-fg);
	}

	input {
		flex: 1;
		min-width: 6rem;
		height: 1.875rem;
		padding: 0 6px;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: 16px;
	}

	.options {
		position: absolute;
		top: 100%;
		right: 0;
		left: 0;
		z-index: 8;
		margin-top: var(--space-1);
		padding: var(--space-1);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--ec-surface);
		box-shadow: 0 12px 30px var(--color-shadow);
	}

	.option {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		min-height: 2.75rem;
		padding: 0 var(--space-3);
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.option :global(svg) {
		flex: none;
		color: var(--color-subtle);
	}

	.option.new {
		border-top: 1px solid var(--color-border);
		border-radius: 0 0 var(--radius-1) var(--radius-1);
	}

	.option.new :global(svg) {
		color: var(--color-fg);
	}

	.option:hover,
	.option[aria-selected='true'] {
		background: var(--color-hover);
	}

	.grow {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.count {
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}
</style>
