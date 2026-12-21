<script lang="ts">
	import ConnectIcon from './ConnectIcon.svelte';
	import type { DayKey } from '../connect/dates.ts';
	import { displayName, orderedChannels, searchCompanions } from '../connect/model.ts';
	import type { CheckInDraft, StoredContact, StoredInteraction } from '../connect/types.ts';
	import ServiceIcon from './ServiceIcon.svelte';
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
		onSave: (draft: CheckInDraft) => void;
	} = $props();

	/** How you caught up. Stored as the channel type, or "call", "video call", "in person". */
	const HOWS: Array<{ id: string; label: string }> = [
		{ id: 'whatsapp', label: 'WhatsApp' },
		{ id: 'instagram', label: 'Instagram' },
		{ id: 'discord', label: 'Discord' },
		{ id: 'email', label: 'Email' },
		{ id: 'call', label: 'Call' },
		{ id: 'video call', label: 'Video' },
		{ id: 'in person', label: 'In person' },
		{ id: 'other', label: 'Other' }
	];

	// svelte-ignore state_referenced_locally
	let chosen = $state<string[]>(preselected.filter((id) => contacts.some((c) => c.id === id)));
	let query = $state('');
	let highlighted = $state(0);
	let queryInput = $state<HTMLInputElement>();
	// svelte-ignore state_referenced_locally
	let how = $state(defaultHow(chosen[0]));
	// svelte-ignore state_referenced_locally
	let date = $state<DayKey>(today);
	let note = $state('');
	let error = $state('');

	const byId = $derived(new Map(contacts.map((contact) => [contact.id, contact])));
	const matches = $derived(searchCompanions(contacts, interactions, chosen, query));

	function defaultHow(contactId: string | undefined) {
		const contact = contacts.find((item) => item.id === contactId);
		const usual = contact ? orderedChannels(contact.data)[0]?.type : undefined;
		if (usual === 'phone') return 'call';
		return usual && HOWS.some((option) => option.id === usual) ? usual : 'in person';
	}

	$effect(() => {
		if (preselected.length === 0) queryInput?.focus();
	});

	function add(contact: StoredContact) {
		if (chosen.length === 0) how = defaultHow(contact.id);
		chosen.push(contact.id);
		query = '';
		highlighted = 0;
		error = '';
		queryInput?.focus();
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown' && matches.length) {
			event.preventDefault();
			highlighted = (highlighted + 1) % matches.length;
		} else if (event.key === 'ArrowUp' && matches.length) {
			event.preventDefault();
			highlighted = (highlighted - 1 + matches.length) % matches.length;
		} else if (event.key === 'Enter') {
			event.preventDefault();
			const match = matches[Math.min(highlighted, matches.length - 1)];
			if (match) add(match.contact);
		} else if (event.key === 'Backspace' && !query && chosen.length) {
			chosen.pop();
		}
	}

	function save() {
		if (!chosen.length) {
			error = 'Pick who you checked in with.';
			queryInput?.focus();
			return;
		}
		onSave({ contactIds: [...chosen], channel: how, date, note: note.trim() });
	}
</script>

<section class="ec-screen check-in" aria-label="Log a check-in">
	<header class="ec-header form-header">
		<button
			type="button"
			class="ec-icon-button"
			aria-label="Close without saving"
			onclick={onCancel}
		>
			<ConnectIcon name="close" />
		</button>
		<h1>Check in</h1>
		<span></span>
	</header>

	<div class="fields">
		<div>
			<h2 class="label" id="check-in-with">With</h2>
			<div class="who">
				{#each chosen as id (id)}
					{@const contact = byId.get(id)}
					{#if contact}
						<button
							type="button"
							class="person"
							aria-label={`Remove ${displayName(contact.data)}`}
							onclick={() => (chosen = chosen.filter((other) => other !== id))}
							>{displayName(contact.data)}<span aria-hidden="true">×</span></button
						>
					{/if}
				{/each}
				<input
					bind:this={queryInput}
					bind:value={query}
					oninput={() => (highlighted = 0)}
					onkeydown={handleKeydown}
					placeholder={chosen.length ? 'Add someone' : 'Type a name'}
					aria-labelledby="check-in-with"
					role="combobox"
					aria-expanded={matches.length > 0}
					aria-controls="check-in-options"
					aria-autocomplete="list"
					autocomplete="off"
					autocapitalize="words"
				/>
			</div>
			{#if matches.length}
				<div class="options" id="check-in-options" role="listbox" aria-label="People">
					{#each matches as match, index (match.contact.id)}
						<button
							type="button"
							role="option"
							class="option"
							aria-selected={index === highlighted}
							onclick={() => add(match.contact)}
						>
							<span>{displayName(match.contact.data)}</span>
							{#if match.contact.data.city}<span class="ec-muted hint"
									>{match.contact.data.city}</span
								>{/if}
						</button>
					{/each}
				</div>
			{:else if query.trim()}
				<p class="ec-muted hint none">No contact called “{query.trim()}”.</p>
			{/if}
			{#if error}<p class="error" role="alert">{error}</p>{/if}
		</div>

		<div>
			<h2 class="label" id="check-in-how">How</h2>
			<div class="hows" role="radiogroup" aria-labelledby="check-in-how">
				{#each HOWS as option (option.id)}
					<button
						type="button"
						class="how"
						role="radio"
						aria-checked={how === option.id}
						onclick={() => (how = option.id)}
					>
						<span class="tile"><ServiceIcon kind={option.id} size={16} /></span>
						{option.label}
					</button>
				{/each}
			</div>
		</div>

		<div>
			<h2 class="label">When</h2>
			<WhenPicker {today} bind:value={date} />
		</div>

		<label class="ec-field"
			><span>Note · optional</span><input
				class="ec-input"
				bind:value={note}
				placeholder="What you talked about"
				autocomplete="off"
			/></label
		>
	</div>

	<div class="save-bar">
		<button type="button" class="ec-primary" onclick={save}>Save check-in</button>
	</div>
</section>

<style>
	.check-in {
		padding-bottom: calc(6rem + env(safe-area-inset-bottom));
	}

	.fields {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		padding: var(--space-5) var(--space-4);
	}

	.label {
		margin: 0 0 var(--space-3);
		color: var(--color-subtle);
		font-size: var(--font-size-2xs);
		font-weight: var(--font-weight-normal);
		letter-spacing: var(--letter-spacing-count);
		text-transform: uppercase;
	}

	.who {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		min-height: 2.75rem;
		box-sizing: border-box;
		padding: var(--space-1);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
	}

	.who:focus-within {
		border-color: var(--color-fg);
	}

	.who input {
		flex: 1;
		min-width: 8rem;
		padding: var(--space-2);
		border: 0;
		outline: none;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: 16px;
	}

	.person {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-3);
		border: 0;
		border-radius: var(--radius-round);
		background: var(--color-fg);
		color: var(--color-bg);
		font: inherit;
		font-size: var(--font-size-sm);
		cursor: pointer;
	}

	.options {
		margin-top: var(--space-1);
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
	}

	.option {
		display: flex;
		justify-content: space-between;
		gap: var(--space-2);
		width: 100%;
		min-height: 2.75rem;
		padding: var(--space-2) var(--space-3);
		border: 0;
		background: transparent;
		color: var(--color-fg);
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

	.none {
		margin: var(--space-2) 0 0;
	}

	.error {
		margin: var(--space-2) 0 0;
		color: var(--color-danger);
		font-size: var(--font-size-sm);
	}

	.hows {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: var(--space-2);
	}

	.how {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-2) var(--space-1);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: var(--font-size-2xs);
		cursor: pointer;
	}

	.how[aria-checked='true'] {
		border-color: var(--color-fg);
		background: var(--color-hover);
	}

	.tile {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		box-sizing: border-box;
		width: 2rem;
		height: 2rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
	}

	.save-bar {
		position: fixed;
		right: 0;
		bottom: 0;
		left: 0;
		z-index: 6;
		display: flex;
		justify-content: center;
		padding: var(--space-3) var(--space-4) calc(var(--space-5) + env(safe-area-inset-bottom));
		border-top: 1px solid var(--color-border);
		background: var(--color-bg);
	}

	.save-bar .ec-primary {
		width: min(100%, 38rem);
		min-height: 3rem;
	}
</style>
