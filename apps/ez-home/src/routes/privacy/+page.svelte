<script lang="ts">
	import { resolve } from '$app/paths';
	import { PRIVACY_EFFECTIVE_DATE } from '$lib/apps';
	import { PRIVACY_SECTIONS, type Part } from '$lib/privacy';
</script>

{#snippet text(parts: Part[])}
	{#each parts as part, index (index)}
		{#if typeof part === 'string'}
			{part}
		{:else if 'strong' in part}
			<strong>{part.strong}</strong>
		{:else if 'code' in part}
			<code>{part.code}</code>
		{:else}
			<a href={part.href} rel="external">{part.text}</a>
		{/if}
	{/each}
{/snippet}

<svelte:head>
	<title>Privacy policy · ez-mini</title>
	<meta name="description" content="How ez-mini handles your data." />
</svelte:head>

<p class="back"><a href={resolve('/')}>ez-mini</a></p>

<article>
	<h1>Privacy policy</h1>
	<p class="date">Effective {PRIVACY_EFFECTIVE_DATE}</p>

	{#each PRIVACY_SECTIONS as section, index (index)}
		{#if section.heading}
			<h2>{section.heading}</h2>
		{/if}
		{#each section.blocks as block, blockIndex (blockIndex)}
			{#if 'paragraph' in block}
				<p>{@render text(block.paragraph)}</p>
			{:else}
				<ul>
					{#each block.list as item, itemIndex (itemIndex)}
						<li>{@render text(item)}</li>
					{/each}
				</ul>
			{/if}
		{/each}
	{/each}
</article>

<style>
	.back {
		margin: 0 0 2rem;
		font-size: var(--font-size-md);
	}

	h1 {
		margin: 0;
		font-size: 1.6rem;
	}

	.date {
		margin: 0.25rem 0 2rem;
		color: var(--color-muted);
		font-size: var(--font-size-md);
	}

	h2 {
		margin: 2rem 0 0.5rem;
		font-size: 1.05rem;
	}

	p,
	li {
		font-size: var(--font-size-xl);
	}

	ul {
		padding-left: 1.25rem;
	}

	li + li {
		margin-top: 0.4rem;
	}

	code {
		padding: 0 0.2rem;
		border-radius: 0.2rem;
		background: var(--color-code);
	}
</style>
