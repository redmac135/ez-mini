<script lang="ts">
	import {
		alphabeticalSections,
		displayName,
		distanceSections,
		nextUpSections,
		type ContactSection,
		type ContactSort,
		type ContactStatus
	} from '../connect/model.ts';
	import type { LatLon, StoredContact } from '../connect/types.ts';
	import ConnectIcon from './ConnectIcon.svelte';
	import ContactRow from './ContactRow.svelte';

	let {
		statuses,
		loaded = true,
		sort,
		here = null,
		locate,
		locating = false,
		onChangeHere,
		onOpen,
		onNewContact,
		onCatchUp
	}: {
		statuses: ContactStatus[];
		loaded?: boolean;
		sort: ContactSort;
		/** Where "distance from you" is measured from, once known. */
		here?: { label: string; location: LatLon } | null;
		/** A contact's place on the map, or null when unknown. */
		locate: (contact: StoredContact) => LatLon | null;
		/** True while finding where you are or loading the city list. */
		locating?: boolean;
		onChangeHere: () => void;
		onOpen: (id: string) => void;
		onNewContact: () => void;
		onCatchUp: () => void;
	} = $props();

	const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'.split('');

	const sections = $derived.by((): ContactSection[] => {
		if (sort === 'due') return nextUpSections(statuses);
		if (sort === 'distance' && here) return distanceSections(statuses, here.location, locate);
		return alphabeticalSections(statuses);
	});
	const showAz = $derived(sort === 'az' || (sort === 'distance' && !here));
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

	function jumpTo(letter: string) {
		document.getElementById(`section-${letter}`)?.scrollIntoView({ block: 'start' });
	}
</script>

<section class="list-screen" aria-label="Contacts">
	{#if overdue.length}
		<button type="button" class="catch-up" onclick={onCatchUp}>
			<span class="ec-dot"></span>
			<span class="catch-up-text">
				<span class="catch-up-title">{overdue.length} to catch up with</span>
				<span class="ec-muted"> · {overdueSummary(overdue)}</span>
			</span>
			<ConnectIcon name="forward" size={16} />
		</button>
	{/if}

	{#if sort === 'distance'}
		<p class="from">
			{#if here}
				Distance from {here.label} ·
				<button type="button" class="link" onclick={onChangeHere}>change</button>
			{:else if locating}
				Finding where you are…
			{:else}
				<button type="button" class="link" onclick={onChangeHere}>Set where you are</button> to sort by
				distance.
			{/if}
		</p>
	{/if}

	<div class="list" class:with-strip={showAz}>
		{#each sections as section (section.label)}
			<div class="section" id={showAz ? `section-${section.label}` : undefined}>
				<h2 class="section-label">{section.label}</h2>
				{#each section.items as status (status.contact.id)}
					<ContactRow
						{status}
						showDue={sort === 'due'}
						showCity={!(sort === 'distance' && here)}
						{onOpen}
					/>
				{/each}
			</div>
		{/each}

		{#if loaded && statuses.length === 0}
			<div class="empty">
				<p>No contacts yet.</p>
				<button type="button" class="ec-secondary" onclick={onNewContact}>Add someone</button>
			</div>
		{/if}

		{#if showAz && statuses.length > 0}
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
</section>

<style>
	.list-screen {
		box-sizing: border-box;
		width: min(100%, 40rem);
		margin: 0 auto;
		padding-bottom: calc(7rem + env(safe-area-inset-bottom));
		font-size: var(--font-size-md);
	}

	.catch-up {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		box-sizing: border-box;
		width: calc(100% - 2 * var(--space-4));
		margin: var(--space-1) var(--space-4) var(--space-2);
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
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.catch-up-title {
		font-weight: 500;
	}

	.from {
		margin: 0;
		padding: var(--space-2) var(--space-4) 0;
		color: var(--color-muted);
		font-size: var(--font-size-sm);
	}

	.link {
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
	}

	.list {
		position: relative;
	}

	.list.with-strip :global(.ec-row) {
		padding-right: 1.75rem;
	}

	.section-label {
		position: sticky;
		top: calc(3.5rem + env(safe-area-inset-top));
		z-index: 1;
		margin: 0;
		padding: var(--space-4) 1.75rem var(--space-2) var(--space-4);
		border-bottom: 1px solid var(--color-border);
		background: var(--color-bg);
		color: var(--color-subtle);
		font-size: var(--font-size-2xs);
		font-weight: var(--font-weight-normal);
		letter-spacing: var(--letter-spacing-count);
		text-transform: uppercase;
	}

	.section {
		scroll-margin-top: calc(3.5rem + env(safe-area-inset-top));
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
