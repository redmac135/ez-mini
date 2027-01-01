<script lang="ts">
	import RenderedImage from './RenderedImage.svelte';
	import { splitListPrefix } from './basic/parser';
	import { parseRendered, type RenderedBlock, type RenderedInline } from './basic/rendered';

	/**
	 * Markdown drawn with its marks hidden: the rendered view, and journey's minimized entries.
	 * Lists look as they do in the editor. Sizes follow the text around it.
	 */
	let {
		text,
		links = true,
		resolveImage,
		onOpenLink
	}: {
		text: string;
		/** Off inside something that is itself pressed: links then only look like links. */
		links?: boolean;
		/** As the editor's: turns a picture line's source into a URL to show. */
		resolveImage?: (src: string) => Promise<string | null> | string | null;
		/** Opens a page link's target. Without it, page links only look like links. */
		onOpenLink?: (target: string) => void;
	} = $props();

	const blocks = $derived(parseRendered(text));
</script>

{#snippet inline(nodes: RenderedInline[])}
	{#each nodes as node, index (index)}
		{#if node.type === 'text'}{node.text}
		{:else if node.type === 'code'}<code>{node.text}</code>
		{:else if node.type === 'strong'}<strong>{@render inline(node.children)}</strong>
		{:else if node.type === 'emphasis'}<em>{@render inline(node.children)}</em>
		{:else if node.type === 'strike'}<s>{@render inline(node.children)}</s>
		{:else if node.type === 'link'}
			{#if links}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- another site -->
				<a href={node.href} target="_blank" rel="noopener noreferrer"
					>{@render inline(node.children)}</a
				>
			{:else}<span class="link">{@render inline(node.children)}</span>
			{/if}
		{:else if links && onOpenLink}<button
				type="button"
				class="link"
				onclick={() => onOpenLink(node.target)}>{node.text}</button
			>
		{:else}<span class="link">{node.text}</span>
		{/if}
	{/each}
{/snippet}

{#snippet draw(list: RenderedBlock[])}
	{#each list as block, index (index)}
		{#if block.type === 'heading'}
			<svelte:element this={`h${block.level}`} data-line={block.line}
				>{@render inline(block.children)}</svelte:element
			>
		{:else if block.type === 'paragraph'}
			<p>
				{#each block.rows as row (row.line)}
					<span class="row" data-line={row.line}>{@render inline(row.children)}</span>
				{/each}
			</p>
		{:else if block.type === 'list'}
			<div class="list">
				{#each block.rows as row (row.line)}
					{@const { indent, mark, space } = splitListPrefix(row.prefix)}
					<div
						class="item"
						class:ordered={row.ordered}
						data-line={row.line}
						style:--level={row.level}
						style:--mark={mark.length + space.length}
					>
						{#if row.ordered}<span class="mark">{indent}</span><span class="number">{mark}</span>
						{:else}<span class="mark">{indent + mark}</span>
						{/if}{space}{@render inline(row.children)}
					</div>
				{/each}
			</div>
		{:else if block.type === 'code'}
			<pre data-line={block.line}>{#if block.language}<small>{block.language}</small>{/if}<code
					>{#each block.rows as row (row.line)}<span class="row" data-line={row.line}
							>{row.text}</span
						>{/each}</code
				></pre>
		{:else if block.type === 'quote'}
			<blockquote>{@render draw(block.blocks)}</blockquote>
		{:else if block.type === 'image'}
			<figure data-line={block.line}>
				<RenderedImage src={block.src} alt={block.alt} {resolveImage} />
				{#if block.alt}<figcaption>{block.alt}</figcaption>{/if}
			</figure>
		{:else if block.type === 'table'}
			<div class="table">
				<table>
					<thead>
						<tr data-line={block.line}>
							{#each block.head as cell, column (column)}<th>{@render inline(cell)}</th>{/each}
						</tr>
					</thead>
					<tbody>
						{#each block.rows as row (row.line)}
							<tr data-line={row.line}>
								{#each row.cells as cell, column (column)}<td>{@render inline(cell)}</td>{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else if block.type === 'divider'}
			<hr data-line={block.line} />
		{:else}
			<div class="blank" data-line={block.line}></div>
		{/if}
	{/each}
{/snippet}

<div class="rendered">{@render draw(blocks)}</div>

<style>
	.rendered {
		font-family: var(--font-family-text, var(--font-family-mono));
		font-variant-numeric: normal;
		line-height: 1.7;
		overflow-wrap: anywhere;
	}

	/* The space between blocks is the empty lines that were typed, each a row tall as in the editor. */
	.blank {
		height: 1.7em;
	}

	.rendered :where(p, blockquote) {
		margin: 0;
	}

	.rendered :where(pre, figure, .table) {
		margin: var(--space-1) 0;
	}

	.rendered :where(h1, h2, h3, h4, h5, h6) {
		margin: 0;
		font-size: 1em;
		font-weight: var(--font-weight-bold);
		line-height: 1.35;
	}

	.rendered h1 {
		font-size: 1.6em;
		line-height: 1.2;
		letter-spacing: -0.02em;
	}

	.rendered h2 {
		font-size: 1.3em;
		line-height: 1.25;
		letter-spacing: -0.01em;
	}

	.rendered h3 {
		font-size: 1.12em;
	}

	.rendered h5,
	.rendered h6 {
		color: var(--color-muted);
	}

	.rendered h6 {
		font-size: 0.88em;
	}

	.row {
		display: block;
	}

	/* As the editor's list lines: a wrapped row lines up under the text. */
	.item {
		--hang: calc(
			(var(--mark) - 1 + var(--level) * 4) * var(--mark-column, 1ch) + var(--mark-space, 1ch)
		);
		padding-left: var(--hang);
		text-indent: calc(-1 * var(--hang));
	}

	.item.ordered {
		--hang: calc(
			var(--level) * 4 * var(--mark-column, 1ch) + (var(--mark) - 2) * var(--mark-digit, 1ch) +
				var(--mark-dot, 1ch) + var(--mark-space, 1ch)
		);
	}

	.number {
		font-variant-numeric: tabular-nums;
	}

	.mark {
		font-family: var(--font-family-mono);
		line-height: 1;
		white-space: pre;
	}

	code {
		padding: 0 var(--space-1);
		border-radius: var(--radius-1);
		background: var(--color-code);
		font: inherit;
		font-family: var(--font-family-mono);
		line-height: 1;
	}

	pre {
		padding: var(--space-3);
		border-radius: var(--radius-1);
		background: var(--color-code);
		font: inherit;
		font-size: 0.9em;
		line-height: 1.6;
		overflow-x: auto;
	}

	pre code {
		padding: 0;
		line-height: inherit;
		background: none;
	}

	pre .row {
		min-height: 1.6em;
	}

	pre small {
		display: block;
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}

	/* The line stands where the > was, on the same left edge as the rest of the text. */
	blockquote {
		position: relative;
		padding-left: 2ch;
	}

	blockquote::before {
		content: '';
		position: absolute;
		inset: 0 auto 0 0;
		width: 2px;
		background: var(--color-fg);
	}

	hr {
		height: 1px;
		margin: 0.85em 0;
		border: 0;
		background: var(--color-border);
	}

	a,
	.link {
		color: inherit;
		text-decoration: underline;
		text-decoration-color: var(--color-subtle);
		text-underline-offset: 0.2em;
	}

	button.link {
		display: inline;
		padding: 0;
		border: 0;
		background: none;
		font: inherit;
		text-align: left;
		text-indent: 0;
		cursor: pointer;
	}

	s {
		color: var(--color-muted);
	}

	figcaption {
		margin-top: var(--space-1);
		color: var(--color-muted);
		font-size: 0.78em;
		line-height: 1.5;
	}

	.table {
		overflow-x: auto;
	}

	table {
		border-collapse: collapse;
		font-size: 0.9em;
		line-height: 1.5;
	}

	th,
	td {
		padding: var(--space-1) var(--space-5) var(--space-1) 0;
		border-bottom: 1px solid var(--color-border);
		overflow-wrap: normal;
		text-align: left;
		vertical-align: top;
	}
</style>
