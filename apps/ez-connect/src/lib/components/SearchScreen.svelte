<script lang="ts" module>
	// Kept between visits, so coming back from a contact shows the same results.
	const remembered: {
		query: string;
		field: 'all' | 'name' | 'city' | 'company';
		within: { key: 'city' | 'company'; name: string } | null;
	} = { query: '', field: 'all', within: null };
</script>

<script lang="ts">
	import {
		compareByLastName,
		matchesQuery,
		matchingGroups,
		sameName,
		type ContactStatus,
		type SearchField
	} from '../connect/model.ts';
	import ConnectIcon from './ConnectIcon.svelte';
	import ContactRow from './ContactRow.svelte';

	let {
		statuses,
		onBack,
		onOpen
	}: {
		statuses: ContactStatus[];
		onBack: () => void;
		onOpen: (id: string) => void;
	} = $props();

	const FILTERS: Array<{ id: SearchField; label: string }> = [
		{ id: 'all', label: 'All' },
		{ id: 'name', label: 'Name' },
		{ id: 'city', label: 'City' },
		{ id: 'company', label: 'Company' }
	];

	let query = $state(remembered.query);
	let field = $state<SearchField>(remembered.field);
	/** A city or company picked from the matches; the list then shows only its people. */
	let within = $state<{ key: 'city' | 'company'; name: string } | null>(remembered.within);
	let input = $state<HTMLInputElement>();

	const contacts = $derived(statuses.map((status) => status.contact));
	const people = $derived.by(() => {
		const scoped = within
			? statuses.filter((status) => sameName(status.contact.data[within!.key], within!.name))
			: statuses;
		const found = query.trim()
			? scoped.filter((status) => matchesQuery(status.contact, query, field))
			: within
				? scoped
				: [];
		return [...found].sort((a, b) => compareByLastName(a.contact, b.contact));
	});
	const cities = $derived(
		!within && (field === 'all' || field === 'city') ? matchingGroups(contacts, 'city', query) : []
	);
	const companies = $derived(
		!within && (field === 'all' || field === 'company')
			? matchingGroups(contacts, 'company', query)
			: []
	);
	const placeholder = $derived(
		{
			all: 'Name, city or company',
			name: 'First or last name',
			city: 'City',
			company: 'Company'
		}[field]
	);

	$effect(() => {
		remembered.query = query;
		remembered.field = field;
		remembered.within = within ? { ...within } : null;
	});

	$effect(() => {
		input?.focus();
	});

	function pickGroup(key: 'city' | 'company', name: string) {
		within = { key, name };
		query = '';
		input?.focus();
	}

	function countLabel(count: number) {
		return `${count} ${count === 1 ? 'person' : 'people'}`;
	}
</script>

<section class="ec-screen search-screen" aria-label="Search contacts">
	<header class="search-head">
		<button type="button" class="ec-icon-button" aria-label="Back to contacts" onclick={onBack}>
			<ConnectIcon name="back" />
		</button>
		<div class="box">
			<ConnectIcon name="search" size={16} />
			<input
				bind:this={input}
				bind:value={query}
				type="search"
				{placeholder}
				aria-label="Search contacts"
				autocomplete="off"
				enterkeyhint="search"
				onkeydown={(event) => {
					if (event.key === 'Escape') onBack();
				}}
			/>
			{#if query}
				<button
					type="button"
					class="ec-icon-button clear"
					aria-label="Clear search"
					onclick={() => {
						query = '';
						input?.focus();
					}}
				>
					<ConnectIcon name="close" size={16} />
				</button>
			{/if}
		</div>
	</header>

	<div class="filters" role="radiogroup" aria-label="Search in">
		{#each FILTERS as filter (filter.id)}
			<button
				type="button"
				class="ec-chip"
				role="radio"
				aria-checked={field === filter.id}
				onclick={() => (field = filter.id)}>{filter.label}</button
			>
		{/each}
		{#if within}
			<button
				type="button"
				class="ec-chip scope"
				aria-label={`Stop limiting to ${within.name}`}
				onclick={() => (within = null)}
				>{within.key === 'city' ? 'in' : 'at'} {within.name} ×</button
			>
		{/if}
	</div>

	{#if cities.length}
		<h2 class="ec-section-label">Cities</h2>
		{#each cities as city (city.name)}
			<button type="button" class="group-row" onclick={() => pickGroup('city', city.name)}>
				<span class="tile"><ConnectIcon name="pin-drop" size={16} /></span>
				<span class="grow">{city.name}</span>
				<span class="ec-muted small">{countLabel(city.count)}</span>
			</button>
		{/each}
	{/if}

	{#if companies.length}
		<h2 class="ec-section-label">Companies</h2>
		{#each companies as company (company.name)}
			<button type="button" class="group-row" onclick={() => pickGroup('company', company.name)}>
				<span class="tile"><ConnectIcon name="building" size={16} /></span>
				<span class="grow">{company.name}</span>
				<span class="ec-muted small">{countLabel(company.count)}</span>
			</button>
		{/each}
	{/if}

	{#if query.trim() || within}
		<h2 class="ec-section-label">People · {people.length}</h2>
		{#each people as status (status.contact.id)}
			<ContactRow {status} {onOpen} />
		{/each}
		{#if people.length === 0}
			<p class="nobody ec-muted">Nobody matches.</p>
		{/if}
	{/if}
</section>

<style>
	.search-head {
		position: sticky;
		top: 0;
		z-index: 5;
		display: flex;
		align-items: center;
		gap: var(--space-1);
		padding: calc(env(safe-area-inset-top) + var(--space-2)) var(--space-4) var(--space-2)
			var(--space-2);
		background: var(--color-bg);
	}

	.box {
		display: flex;
		flex: 1;
		align-items: center;
		gap: var(--space-2);
		height: 2.75rem;
		padding: 0 var(--space-1) 0 var(--space-3);
		border: 1px solid var(--color-fg);
		border-radius: var(--radius-2);
		color: var(--color-subtle);
	}

	.box input {
		flex: 1;
		min-width: 0;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: 16px;
	}

	.box input::-webkit-search-cancel-button {
		display: none;
	}

	.clear {
		width: 2.25rem;
		height: 2.25rem;
		color: var(--color-fg);
	}

	.filters {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-4) var(--space-2);
	}

	.scope {
		border-color: var(--color-fg);
		color: var(--color-fg);
	}

	.group-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		box-sizing: border-box;
		width: 100%;
		min-height: 3.25rem;
		padding: var(--space-2) var(--space-4);
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.group-row:hover {
		background: var(--color-hover);
	}

	.tile {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: 2.25rem;
		height: 2.25rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
	}

	.grow {
		flex: 1;
	}

	.small {
		font-size: var(--font-size-sm);
	}

	.nobody {
		margin: var(--space-2) var(--space-4);
	}
</style>
