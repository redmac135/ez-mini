<script lang="ts">
	import type { Snippet } from 'svelte';
	import {
		alphabeticalSections,
		displayName,
		matchesQuery,
		nextUpSections,
		type ContactSort,
		type ContactStatus
	} from '../connect/model.ts';
	import ConnectIcon from './ConnectIcon.svelte';
	import ContactRow from './ContactRow.svelte';

	let {
		statuses,
		loaded = true,
		sort = $bindable('az'),
		onOpen,
		onLogMeetup,
		onNewContact,
		onCatchUp,
		menu
	}: {
		statuses: ContactStatus[];
		loaded?: boolean;
		sort?: ContactSort;
		onOpen: (id: string) => void;
		onLogMeetup: () => void;
		onNewContact: () => void;
		onCatchUp: () => void;
		menu?: Snippet;
	} = $props();

	const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'.split('');

	let searchOpen = $state(false);
	let query = $state('');
	let searchInput = $state<HTMLInputElement>();

	const visible = $derived(
		query.trim() ? statuses.filter((status) => matchesQuery(status.contact, query)) : statuses
	);
	const sections = $derived(
		sort === 'next' ? nextUpSections(visible) : alphabeticalSections(visible)
	);
	const overdue = $derived(
		nextUpSections(statuses).find((section) => section.label === 'Overdue')?.items ?? []
	);
	const sectionLetters = $derived(new Set(sections.map((section) => section.label)));

	function overdueSummary(items: ContactStatus[]) {
		const names = items.map(
			(status) => status.contact.data.firstName || displayName(status.contact.data)
		);
		return names.length > 3
			? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
			: names.join(', ');
	}

	function toggleSearch() {
		searchOpen = !searchOpen;
		if (searchOpen) requestAnimationFrame(() => searchInput?.focus());
		else query = '';
	}

	function jumpTo(letter: string) {
		document.getElementById(`section-${letter}`)?.scrollIntoView({ block: 'start' });
	}
</script>

<section class="ec-screen list-screen" aria-label="Contacts">
	<header class="ec-header">
		<h1>Contacts</h1>
		<div class="header-actions">
			<div class="sort" role="radiogroup" aria-label="Sort contacts">
				<button
					type="button"
					role="radio"
					aria-checked={sort === 'az'}
					onclick={() => (sort = 'az')}>A–Z</button
				>
				<button
					type="button"
					role="radio"
					aria-checked={sort === 'next'}
					onclick={() => (sort = 'next')}>Next up</button
				>
			</div>
			<button
				type="button"
				class="ec-icon-button"
				aria-label={searchOpen ? 'Close search' : 'Search contacts'}
				aria-expanded={searchOpen}
				onclick={toggleSearch}
			>
				<ConnectIcon name={searchOpen ? 'close' : 'search'} />
			</button>
			{@render menu?.()}
		</div>
	</header>

	{#if searchOpen}
		<div class="search">
			<input
				bind:this={searchInput}
				bind:value={query}
				class="ec-input"
				type="search"
				placeholder="Search by name or city"
				aria-label="Search contacts"
				onkeydown={(event) => {
					if (event.key === 'Escape') toggleSearch();
				}}
			/>
		</div>
	{/if}

	{#if overdue.length && !query}
		<button type="button" class="catch-up" onclick={onCatchUp}>
			<span class="ec-dot"></span>
			<span class="catch-up-text">
				<span class="catch-up-title">{overdue.length} to catch up with</span>
				<span class="ec-muted">{overdueSummary(overdue)}</span>
			</span>
			<ConnectIcon name="forward" size={16} />
		</button>
	{/if}

	<div class="list" class:with-strip={sort === 'az' && !query}>
		{#each sections as section (section.label)}
			<div class="section" id={sort === 'az' ? `section-${section.label}` : undefined}>
				<h2 class="section-label">{section.label}</h2>
				{#each section.items as status (status.contact.id)}
					<ContactRow {status} showDue={sort === 'next'} {onOpen} />
				{/each}
			</div>
		{/each}

		{#if loaded && statuses.length === 0}
			<div class="empty">
				<p>No contacts yet.</p>
				<button type="button" class="ec-secondary" onclick={onNewContact}>Add someone</button>
			</div>
		{:else if loaded && visible.length === 0}
			<p class="empty ec-muted">No one matches “{query}”.</p>
		{/if}

		{#if sort === 'az' && !query && statuses.length > 0}
			<nav class="jump" aria-label="Jump to letter">
				{#each LETTERS as letter (letter)}
					<button
						type="button"
						disabled={!sectionLetters.has(letter)}
						onclick={() => jumpTo(letter)}>{letter}</button
					>
				{/each}
			</nav>
		{/if}
	</div>

	<div class="ec-bottom-bar">
		<div>
			<button type="button" class="ec-primary" onclick={onLogMeetup}>
				<ConnectIcon name="people" size={18} />Log meetup
			</button>
			<button type="button" class="ec-secondary" aria-label="New contact" onclick={onNewContact}>
				<ConnectIcon name="plus" />
			</button>
		</div>
	</div>
</section>

<style>
	.list-screen {
		padding-bottom: calc(6rem + env(safe-area-inset-bottom));
	}

	.header-actions {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}

	.sort {
		display: flex;
		gap: 2px;
		padding: 2px;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
	}

	.sort button {
		min-height: 2rem;
		padding: var(--space-1) var(--space-2);
		border: 0;
		border-radius: calc(var(--radius-2) - 2px);
		background: transparent;
		color: var(--color-muted);
		font: inherit;
		font-size: var(--font-size-sm);
		white-space: nowrap;
		cursor: pointer;
	}

	.sort button[aria-checked='true'] {
		background: var(--color-hover);
		color: var(--color-fg);
	}

	.search {
		padding: 0 var(--space-4) var(--space-2);
	}

	.catch-up {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		box-sizing: border-box;
		width: calc(100% - 2 * var(--space-4));
		margin: var(--space-2) var(--space-4) 0;
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.catch-up:hover {
		background: var(--color-hover);
	}

	.catch-up-text {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
		font-size: var(--font-size-sm);
	}

	.catch-up-title {
		font-size: var(--font-size-md);
		font-weight: 500;
	}

	.list {
		position: relative;
		padding-top: var(--space-2);
	}

	.section-label {
		position: sticky;
		top: 3.5rem;
		z-index: 1;
		margin: 0;
		padding: var(--space-3) 2rem var(--space-1) var(--space-4);
		border-bottom: 1px solid var(--color-border);
		background: var(--color-bg);
		color: var(--color-subtle);
		font-size: var(--font-size-2xs);
		font-weight: var(--font-weight-normal);
		letter-spacing: var(--letter-spacing-count);
		text-transform: uppercase;
	}

	.section {
		scroll-margin-top: 3.5rem;
	}

	.jump {
		position: fixed;
		top: 50%;
		right: max(2px, env(safe-area-inset-right));
		z-index: 4;
		display: flex;
		flex-direction: column;
		transform: translateY(-50%);
	}

	@media (min-width: 40rem) {
		.jump {
			right: calc(50% - 20rem + 2px);
		}
	}

	.jump button {
		min-width: 1.5rem;
		padding: 0 var(--space-1);
		border: 0;
		background: transparent;
		color: var(--color-muted);
		font: inherit;
		font-size: 0.625rem;
		line-height: 1.45;
		cursor: pointer;
	}

	.jump button:disabled {
		color: var(--color-border);
		cursor: default;
	}

	.empty {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-5) var(--space-4);
	}

	.empty p {
		margin: 0;
	}
</style>
