<script lang="ts">
	import { CHANNEL_LABELS, CHANNEL_PLACEHOLDERS, channelLabel } from '../connect/channels.ts';
	import { parseBirthday } from '../connect/dates.ts';
	import { allTimeZones, guessTimeZone } from '../connect/timezones.ts';
	import {
		CHANNEL_TYPES,
		CHECK_IN_OPTIONS,
		MEETUP_OPTIONS,
		emptyContactData,
		type ChannelType,
		type ContactData
	} from '../connect/types.ts';
	import ConnectIcon from './ConnectIcon.svelte';

	let {
		initial = null,
		onCancel,
		onSave,
		onDelete
	}: {
		initial?: ContactData | null;
		onCancel: () => void;
		onSave: (data: ContactData) => void;
		onDelete?: () => void;
	} = $props();

	const MONTHS = [
		'January',
		'February',
		'March',
		'April',
		'May',
		'June',
		'July',
		'August',
		'September',
		'October',
		'November',
		'December'
	];

	// The form edits its own copy, so cancelling leaves the contact as it was.
	// svelte-ignore state_referenced_locally
	const start = structuredClone($state.snapshot(initial) ?? emptyContactData()) as ContactData;
	let draft = $state<ContactData>(start);
	const startBirthday = parseBirthday(start.birthday);
	let birthMonth = $state(startBirthday ? String(startBirthday.month) : '');
	let birthDay = $state(startBirthday ? String(startBirthday.day) : '');
	let birthYear = $state(startBirthday?.year ? String(startBirthday.year) : '');
	/** True once the time zone was picked by hand, so typing a city no longer changes it. */
	let zoneChosen = $state(Boolean(start.timeZone));
	let firstNameInput = $state<HTMLInputElement>();
	let error = $state('');

	const zones = allTimeZones();
	const isNew = $derived(initial === null);
	const canSave = $derived(Boolean(draft.firstName.trim() || draft.lastName.trim()));

	$effect(() => {
		if (isNew) firstNameInput?.focus();
	});

	function updateCity(value: string) {
		draft.city = value;
		if (!zoneChosen) draft.timeZone = guessTimeZone(value);
	}

	function addChannel(type: ChannelType) {
		const id = crypto.randomUUID();
		draft.channels.push({ id, type, value: '' });
		if (!draft.pinnedChannelId) draft.pinnedChannelId = id;
		requestAnimationFrame(() =>
			document.querySelector<HTMLInputElement>(`[data-channel-id="${id}"]`)?.focus()
		);
	}

	function removeChannel(id: string) {
		draft.channels = draft.channels.filter((channel) => channel.id !== id);
		if (draft.pinnedChannelId === id) draft.pinnedChannelId = draft.channels[0]?.id ?? null;
	}

	function birthdayValue(): string | null | false {
		if (!birthMonth && !birthDay && !birthYear) return null;
		const month = Number(birthMonth);
		const day = Number(birthDay);
		if (!month || !day) return false;
		const year = birthYear.trim();
		if (year && !/^\d{4}$/.test(year)) return false;
		const value = `${year ? `${year}-` : ''}${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
		return parseBirthday(value) ? value : false;
	}

	function save(event: SubmitEvent) {
		event.preventDefault();
		if (!canSave) {
			error = 'Add a name first.';
			return;
		}
		const birthday = birthdayValue();
		if (birthday === false) {
			error = 'That birthday is not a real date.';
			return;
		}
		error = '';
		onSave({ ...$state.snapshot(draft), birthday } as ContactData);
	}
</script>

<form class="ec-screen editor" onsubmit={save} aria-label={isNew ? 'New contact' : 'Edit contact'}>
	<header class="ec-header form-header">
		<button type="button" class="ec-text-button" onclick={onCancel}>Cancel</button>
		<h1>{isNew ? 'New contact' : 'Edit contact'}</h1>
		<button type="submit" class="ec-primary small" disabled={!canSave}>Save</button>
	</header>

	<div class="fields">
		{#if error}<p class="error" role="alert">{error}</p>{/if}
		<div class="pair">
			<label class="ec-field"
				><span>First name</span><input
					bind:this={firstNameInput}
					class="ec-input"
					bind:value={draft.firstName}
					autocomplete="off"
					autocapitalize="words"
				/></label
			>
			<label class="ec-field"
				><span>Last name</span><input
					class="ec-input"
					bind:value={draft.lastName}
					autocomplete="off"
					autocapitalize="words"
				/></label
			>
		</div>

		<label class="ec-field"
			><span>City</span><input
				class="ec-input"
				value={draft.city}
				oninput={(event) => updateCity(event.currentTarget.value)}
				placeholder="Lisbon, Portugal"
				autocomplete="off"
			/></label
		>
		<label class="ec-field"
			><span>Time zone</span>
			<select
				class="ec-input"
				value={draft.timeZone ?? ''}
				onchange={(event) => {
					draft.timeZone = event.currentTarget.value || null;
					zoneChosen = Boolean(draft.timeZone);
				}}
			>
				<option value="">Not set</option>
				{#if draft.timeZone && !zones.includes(draft.timeZone)}
					<option value={draft.timeZone}>{draft.timeZone}</option>
				{/if}
				{#each zones as zone (zone)}<option value={zone}>{zone.replaceAll('_', ' ')}</option>{/each}
			</select>
			{#if !zoneChosen && draft.timeZone}<span class="ec-hint">From the city</span>{/if}
		</label>

		<fieldset class="ec-field birthday">
			<legend>Birthday</legend>
			<div class="birthday-row">
				<select class="ec-input" bind:value={birthMonth} aria-label="Birthday month">
					<option value="">Month</option>
					{#each MONTHS as month, index (month)}<option value={String(index + 1)}>{month}</option
						>{/each}
				</select>
				<input
					class="ec-input"
					bind:value={birthDay}
					inputmode="numeric"
					placeholder="Day"
					aria-label="Birthday day"
					maxlength="2"
				/>
				<input
					class="ec-input"
					bind:value={birthYear}
					inputmode="numeric"
					placeholder="Year"
					aria-label="Birthday year (optional)"
					maxlength="4"
				/>
			</div>
		</fieldset>

		<div>
			<h2 class="ec-section-label flush">Channels</h2>
			<div class="channels">
				{#each draft.channels as channel (channel.id)}
					{@const pinned = draft.pinnedChannelId === channel.id}
					<div class="channel">
						<select class="ec-input kind" bind:value={channel.type} aria-label="Channel type">
							{#each CHANNEL_TYPES as type (type)}<option value={type}
									>{CHANNEL_LABELS[type]}</option
								>{/each}
						</select>
						<input
							class="ec-input"
							data-channel-id={channel.id}
							bind:value={channel.value}
							placeholder={CHANNEL_PLACEHOLDERS[channel.type]}
							aria-label={`${channelLabel(channel)} handle`}
							autocomplete="off"
							autocapitalize="none"
						/>
						<button
							type="button"
							class="ec-icon-button"
							class:off={!pinned}
							aria-label={pinned
								? 'Usual channel'
								: `Make ${channelLabel(channel)} the usual channel`}
							aria-pressed={pinned}
							onclick={() => (draft.pinnedChannelId = channel.id)}
						>
							<ConnectIcon name="pin" size={18} filled={pinned} />
						</button>
						<button
							type="button"
							class="ec-icon-button off"
							aria-label={`Remove ${channelLabel(channel)}`}
							onclick={() => removeChannel(channel.id)}
						>
							<ConnectIcon name="close" size={16} />
						</button>
					</div>
				{/each}
			</div>
			<div class="ec-chips add">
				{#each CHANNEL_TYPES as type (type)}
					<button type="button" class="ec-chip" onclick={() => addChannel(type)}
						>+ {CHANNEL_LABELS[type]}</button
					>
				{/each}
			</div>
		</div>

		<div>
			<h2 class="ec-section-label flush">Keep in touch</h2>
			<div class="goals">
				<div class="goal" role="group" aria-label="Check in">
					<span>Check in</span>
					<div class="ec-chips">
						{#each CHECK_IN_OPTIONS as option (option.label)}
							<button
								type="button"
								class="ec-chip"
								aria-pressed={draft.checkInDays === option.days}
								onclick={() => (draft.checkInDays = option.days)}>{option.label}</button
							>
						{/each}
					</div>
				</div>
				<div class="goal" role="group" aria-label="Meet up">
					<span>Meet up</span>
					<div class="ec-chips">
						{#each MEETUP_OPTIONS as option (option.label)}
							<button
								type="button"
								class="ec-chip"
								aria-pressed={draft.meetupDays === option.days}
								onclick={() => (draft.meetupDays = option.days)}>{option.label}</button
							>
						{/each}
					</div>
				</div>
			</div>
		</div>

		<label class="ec-field"
			><span>Notes</span><textarea class="ec-input notes" rows="3" bind:value={draft.notes}
			></textarea></label
		>

		{#if onDelete}
			<button type="button" class="delete" onclick={onDelete}>Delete contact</button>
		{/if}
	</div>
</form>

<style>
	.fields {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-4);
	}

	.error {
		margin: 0;
		color: var(--color-danger);
	}

	.pair {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-2);
	}

	.birthday {
		margin: 0;
		padding: 0;
		border: 0;
	}

	.birthday legend {
		padding: 0 0 var(--space-2);
	}

	.birthday-row {
		display: grid;
		grid-template-columns: 2fr 1fr 1.2fr;
		gap: var(--space-2);
	}

	.flush {
		padding: var(--space-3) 0 var(--space-2);
	}

	.channels {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.channel {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}

	.channel .kind {
		flex: none;
		width: 7.5rem;
	}

	.channel input {
		flex: 1;
		min-width: 0;
	}

	.off {
		color: var(--color-subtle);
	}

	.add {
		margin-top: var(--space-3);
	}

	.goals {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.goal {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.notes {
		resize: vertical;
		line-height: 1.5;
	}

	.delete {
		align-self: flex-start;
		margin-top: var(--space-4);
		padding: var(--space-2) 0;
		border: 0;
		background: transparent;
		color: var(--color-danger);
		font: inherit;
		cursor: pointer;
	}
</style>
