<script lang="ts">
	import ConnectIcon from './ConnectIcon.svelte';
	import type { DayKey } from '../connect/dates.ts';
	import { displayName, searchCompanions, splitName, suggestCompanions } from '../connect/model.ts';
	import type { MeetupDraft, StoredContact, StoredInteraction } from '../connect/types.ts';
	import WhenPicker from './WhenPicker.svelte';

	let {
		contacts,
		interactions,
		today,
		preselected = [],
		onCancel,
		onSave
	}: {
		contacts: StoredContact[];
		interactions: StoredInteraction[];
		today: DayKey;
		preselected?: string[];
		onCancel: () => void;
		onSave: (draft: MeetupDraft) => void;
	} = $props();

	type Chosen = { key: string; label: string; contactId: string | null };

	// svelte-ignore state_referenced_locally
	let chosen = $state<Chosen[]>(
		preselected.flatMap((id) => {
			const contact = contacts.find((item) => item.id === id);
			return contact ? [{ key: id, label: displayName(contact.data), contactId: id }] : [];
		})
	);
	let query = $state('');
	// svelte-ignore state_referenced_locally
	let date = $state<DayKey>(today);
	let place = $state('');
	let note = $state('');
	let queryInput = $state<HTMLInputElement>();
	let highlighted = $state(0);

	const chosenIds = $derived(chosen.flatMap((item) => (item.contactId ? [item.contactId] : [])));
	const matches = $derived(searchCompanions(contacts, interactions, chosenIds, query));
	const suggestions = $derived(
		query.trim() ? [] : suggestCompanions(contacts, interactions, chosenIds)
	);
	const typedName = $derived(query.trim());
	const offerNew = $derived(
		typedName.length > 0 &&
			!matches.some(
				(match) => displayName(match.contact.data).toLowerCase() === typedName.toLowerCase()
			) &&
			!chosen.some((item) => item.label.toLowerCase() === typedName.toLowerCase())
	);
	const options = $derived([
		...matches.map((match) => ({ kind: 'contact' as const, match })),
		...(offerNew ? [{ kind: 'new' as const }] : [])
	]);
	const suggestTitle = $derived.by(() => {
		const firsts = chosen.map((item) => item.label.split(' ')[0]);
		const names =
			firsts.length > 2 ? `${firsts.slice(0, 2).join(', ')} and more` : firsts.join(' and ');
		return `Usually with ${names}`;
	});

	$effect(() => {
		if (preselected.length === 0) queryInput?.focus();
	});

	function addContact(contact: StoredContact) {
		chosen.push({ key: contact.id, label: displayName(contact.data), contactId: contact.id });
		query = '';
		highlighted = 0;
		queryInput?.focus();
	}

	function addNew() {
		if (!typedName) return;
		chosen.push({ key: `new:${crypto.randomUUID()}`, label: typedName, contactId: null });
		query = '';
		highlighted = 0;
		queryInput?.focus();
	}

	function pick(index: number) {
		const option = options[index];
		if (!option) return;
		if (option.kind === 'contact') addContact(option.match.contact);
		else addNew();
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown' && options.length) {
			event.preventDefault();
			highlighted = (highlighted + 1) % options.length;
		} else if (event.key === 'ArrowUp' && options.length) {
			event.preventDefault();
			highlighted = (highlighted - 1 + options.length) % options.length;
		} else if (event.key === 'Enter') {
			event.preventDefault();
			if (options.length) pick(Math.min(highlighted, options.length - 1));
		} else if (event.key === 'Backspace' && !query && chosen.length) {
			chosen.pop();
		}
	}

	function save() {
		if (!chosen.length) return;
		onSave({
			contactIds: chosenIds,
			newPeople: chosen.filter((item) => !item.contactId).map((item) => splitName(item.label)),
			date,
			place: place.trim(),
			note: note.trim()
		});
	}
</script>

<section class="ec-screen meetup" aria-label="Log a meetup">
	<header class="ec-header form-header">
		<button
			type="button"
			class="ec-icon-button"
			aria-label="Close without logging"
			onclick={onCancel}
		>
			<ConnectIcon name="close" />
		</button>
		<h1>Log a meetup</h1>
		<span></span>
	</header>

	<div class="fields">
		<div>
			<h2 class="ec-section-label flush">Who</h2>
			<div class="who">
				{#each chosen as item (item.key)}
					<button
						type="button"
						class="person"
						aria-label={`Remove ${item.label}`}
						onclick={() => (chosen = chosen.filter((other) => other.key !== item.key))}
						>{item.label}{#if !item.contactId}<span class="new">new</span>{/if}<span
							aria-hidden="true">×</span
						></button
					>
				{/each}
				<input
					bind:this={queryInput}
					bind:value={query}
					oninput={() => (highlighted = 0)}
					onkeydown={handleKeydown}
					placeholder={chosen.length ? 'Add someone' : 'Type a name'}
					aria-label="Add a person"
					role="combobox"
					aria-expanded={options.length > 0}
					aria-controls="meetup-options"
					aria-autocomplete="list"
					autocomplete="off"
					autocapitalize="words"
				/>
			</div>
			{#if options.length}
				<div class="options" id="meetup-options" role="listbox" aria-label="People">
					{#each options as option, index (option.kind === 'contact' ? option.match.contact.id : 'new')}
						<button
							type="button"
							role="option"
							class="option"
							aria-selected={index === highlighted}
							onclick={() => pick(index)}
						>
							{#if option.kind === 'contact'}
								<span>{displayName(option.match.contact.data)}</span>
								{#if option.match.score}<span class="ec-muted hint"
										>together {option.match.score}×</span
									>{/if}
							{:else}
								<span>Add “{typedName}” as a new contact</span>
							{/if}
						</button>
					{/each}
				</div>
			{/if}
			{#if suggestions.length}
				<h2 class="ec-section-label flush suggest">{suggestTitle}</h2>
				<div class="ec-chips">
					{#each suggestions as suggestion (suggestion.contact.id)}
						<button type="button" class="ec-chip" onclick={() => addContact(suggestion.contact)}
							>+ {displayName(suggestion.contact.data)}
							<span class="ec-muted">{suggestion.score}×</span></button
						>
					{/each}
				</div>
			{/if}
		</div>

		<div>
			<h2 class="ec-section-label flush">When</h2>
			<WhenPicker {today} bind:value={date} />
		</div>
		<label class="ec-field"
			><span>Where · optional</span><input
				class="ec-input"
				bind:value={place}
				placeholder="Toronto"
				autocomplete="off"
			/></label
		>
		<label class="ec-field"
			><span>What you did · optional</span><input
				class="ec-input"
				bind:value={note}
				placeholder="Dinner on Ossington"
				autocomplete="off"
			/></label
		>
	</div>

	<div class="ec-bottom-bar">
		<div>
			<button type="button" class="ec-primary" disabled={!chosen.length} onclick={save}>
				{chosen.length
					? `Log meetup with ${chosen.length} ${chosen.length === 1 ? 'person' : 'people'}`
					: 'Add someone first'}
			</button>
		</div>
	</div>
</section>

<style>
	.meetup {
		padding-bottom: calc(6rem + env(safe-area-inset-bottom));
	}

	.fields {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-2) var(--space-4);
	}

	.flush {
		padding: var(--space-3) 0 var(--space-2);
	}

	.suggest {
		padding-top: var(--space-4);
	}

	.who {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2);
		border: 1px solid var(--color-fg);
		border-radius: var(--radius-2);
	}

	.person {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border: 0;
		border-radius: var(--radius-round);
		background: var(--color-fg);
		color: var(--color-bg);
		font: inherit;
		font-size: var(--font-size-sm);
		cursor: pointer;
	}

	.person .new {
		opacity: 0.7;
		font-size: var(--font-size-2xs);
	}

	.who input {
		flex: 1;
		min-width: 7rem;
		padding: var(--space-2);
		border: 0;
		outline: none;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: 16px;
	}

	.options {
		margin-top: var(--space-1);
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
		box-shadow: 0 12px 38px var(--color-shadow);
	}

	.option {
		display: flex;
		justify-content: space-between;
		gap: var(--space-2);
		width: 100%;
		padding: var(--space-3);
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.option:hover,
	.option[aria-selected='true'] {
		background: var(--color-hover);
	}

	.hint {
		font-size: var(--font-size-sm);
	}
</style>
