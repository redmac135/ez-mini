<script lang="ts">
	import { resolve } from '$app/paths';
	import { MINI_APPS, SOURCE_URL } from '$lib/apps';
</script>

<svelte:head>
	<title>ez-mini</title>
	<meta name="description" content="ez-mini: minimal apps that just work." />
</svelte:head>

<header>
	<h1>ez-mini</h1>
	<p class="tagline">minimal apps that just work</p>
</header>

<ul class="apps">
	{#each MINI_APPS as app (app.name)}
		<li>
			{#if app.url}
				<a class="app" href={app.url} rel="external">
					<span class="name">{app.name}</span>
					<span class="description">{app.description}</span>
				</a>
			{:else}
				<div class="app soon">
					<span class="name">{app.name} <span class="badge">coming soon</span></span>
					<span class="description">{app.description}</span>
				</div>
			{/if}
		</li>
	{/each}
</ul>

<footer>
	<a href={resolve('/privacy')}>Privacy</a>
	<a href={SOURCE_URL} rel="external">Source</a>
</footer>

<style>
	h1 {
		margin: 0;
		font-size: 2rem;
		font-weight: var(--font-weight-bold);
	}

	.tagline {
		margin: 0.25rem 0 0;
		color: var(--color-muted);
	}

	.apps {
		display: grid;
		gap: 0.75rem;
		margin: 2.5rem 0;
		padding: 0;
		list-style: none;
	}

	.app {
		display: grid;
		gap: 0.15rem;
		padding: 0.9rem 1rem;
		border: 1px solid var(--color-border);
		border-radius: 0.5rem;
		text-decoration: none;
		transition: var(--theme-transition);
	}

	a.app:hover,
	a.app:focus-visible {
		background: var(--color-hover);
	}

	.name {
		font-weight: var(--font-weight-bold);
	}

	.description {
		color: var(--color-muted);
		font-size: var(--font-size-md);
	}

	.soon {
		color: var(--color-subtle);
	}

	.badge {
		margin-left: 0.4rem;
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
		font-weight: var(--font-weight-normal);
	}

	footer {
		display: flex;
		gap: 1.25rem;
		color: var(--color-muted);
		font-size: var(--font-size-md);
	}
</style>
