<script lang="ts">
	import ConnectIcon from './ConnectIcon.svelte';
	import { parseBirthday } from '../connect/dates.ts';
	import { orderedChannels } from '../connect/model.ts';
	import type { Place } from '../connect/places.ts';
	import type { TagCount } from '../connect/tags.ts';
	import { guessTimeZone, isTimeZone } from '../connect/timezones.ts';
	import {
		CHECK_IN_PRESETS,
		MEETUP_PRESETS,
		emptyContactData,
		type ContactData
	} from '../connect/types.ts';
	import CadencePicker from './CadencePicker.svelte';
	import ChannelEditor from './ChannelEditor.svelte';
	import CityField from './CityField.svelte';
	import TagField from './TagField.svelte';
	import TimeZonePicker from './TimeZonePicker.svelte';

	let {
		initial = null,
		knownTags = [],
		onCancel,
		onSave,
		onDelete
	}: {
		initial?: ContactData | null;
		/** Every tag already in use, for suggestions. */
		knownTags?: TagCount[];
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
	start.channels = orderedChannels(start);
	let draft = $state<ContactData & { tags: string[]; meetsRegularly: boolean }>({
		...emptyContactData(),
		...start,
		company: start.company ?? '',
		howWeMet: start.howWeMet ?? '',
		tags: Array.isArray(start.tags) ? start.tags : [],
		meetsRegularly: Boolean(start.meetsRegularly),
		location: start.location ?? null
	});
	const startBirthday = parseBirthday(start.birthday);
	let birthMonth = $state(startBirthday ? String(startBirthday.month) : '');
	let birthDay = $state(startBirthday ? String(startBirthday.day) : '');
	let birthYear = $state(startBirthday?.year ? String(startBirthday.year) : '');
	/** True once the time zone was picked by hand, so the city no longer changes it. */
	let zoneChosen = $state(false);
	let zoneOpen = $state(false);
	let firstNameInput = $state<HTMLInputElement>();
	let error = $state('');

	const isNew = $derived(initial === null);
	const canSave = $derived(Boolean(draft.firstName.trim() || draft.lastName.trim()));
	const zoneLabel = $derived(
		draft.timeZone && isTimeZone(draft.timeZone)
			? (draft.timeZone.split('/').at(-1) ?? draft.timeZone).replaceAll('_', ' ')
			: 'not set'
	);

	$effect(() => {
		if (isNew) firstNameInput?.focus();
	});

	function typeCity(text: string) {
		draft.city = text;
		draft.location = null;
		if (!zoneChosen) draft.timeZone = guessTimeZone(text) ?? (text.trim() ? draft.timeZone : null);
	}

	function pickCity(place: Place) {
		draft.city = place.label;
		draft.location = { lat: place.lat, lon: place.lon };
		if (!zoneChosen && place.zone) draft.timeZone = place.zone;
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
		const data = $state.snapshot(draft) as ContactData;
		const channels = data.channels
			.map((channel) => ({ ...channel, value: channel.value.trim() }))
			.filter((channel) => channel.value);
		onSave({
			...data,
			firstName: data.firstName.trim(),
			lastName: data.lastName.trim(),
			company: data.company?.trim() ?? '',
			howWeMet: data.howWeMet?.trim() ?? '',
			tags: data.tags ?? [],
			city: data.city.trim(),
			channels,
			// The first channel is the usual one.
			pinnedChannelId: channels[0]?.id ?? null,
			birthday
		});
	}
</script>

<form class="ec-screen editor" onsubmit={save} aria-label={isNew ? 'New contact' : 'Edit contact'}>
	<header class="ec-header form-header">
		<button
			type="button"
			class="ec-icon-button"
			aria-label="Close without saving"
			onclick={onCancel}
		>
			<ConnectIcon name="close" />
		</button>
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
			><span>Company</span><input
				class="ec-input"
				bind:value={draft.company}
				autocomplete="off"
				autocapitalize="words"
			/></label
		>

		<TagField bind:tags={draft.tags} known={knownTags} />

		<div class="ec-field">
			<span>City</span>
			<CityField value={draft.city} onType={typeCity} onPick={pickCity} />
			<span class="ec-hint"
				>Time zone {zoneLabel} ·
				<button type="button" class="link" onclick={() => (zoneOpen = true)}>change</button></span
			>
		</div>

		<label class="ec-field"
			><span>How you met</span><input
				class="ec-input"
				bind:value={draft.howWeMet}
				placeholder="HBA, 2024. Intro from Daniel."
				autocomplete="off"
			/></label
		>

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
			<h2 class="ec-section-label flush">
				Channels{#if draft.channels.length > 1}&nbsp;· drag to reorder{/if}
			</h2>
			<ChannelEditor bind:channels={draft.channels} />
		</div>

		<div class="goals">
			<h2 class="ec-section-label flush">Keep in touch</h2>
			<CadencePicker label="Check in" presets={CHECK_IN_PRESETS} bind:value={draft.checkInDays} />
			<CadencePicker label="Meet up" presets={MEETUP_PRESETS} bind:value={draft.meetupDays} />
			<label class="regular">
				<input type="checkbox" role="switch" bind:checked={draft.meetsRegularly} />
				<span class="regular-text">
					<span>Meets regularly</span>
					<span class="ec-hint">You see them often, so neither goal counts down.</span>
				</span>
			</label>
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

{#if zoneOpen}
	<TimeZonePicker
		value={draft.timeZone}
		onBack={() => (zoneOpen = false)}
		onPick={(zone) => {
			draft.timeZone = zone;
			zoneChosen = true;
			zoneOpen = false;
		}}
	/>
{/if}

<style>
	.fields {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		padding: var(--space-5) var(--space-4) var(--space-6);
	}

	.error {
		margin: 0;
		color: var(--color-danger);
	}

	.pair {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-3);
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
		padding: 0 0 var(--space-3);
	}

	.goals {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.goals .flush {
		padding-bottom: 0;
	}

	.regular {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		cursor: pointer;
	}

	.regular-text {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 2px;
	}

	/* A small switch: a pill with a knob that slides right when on. */
	.regular input {
		position: relative;
		flex: none;
		order: 2;
		width: 2.75rem;
		height: 1.625rem;
		margin: 0;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		background: transparent;
		appearance: none;
		cursor: pointer;
		transition: background var(--duration-normal, 0.2s);
	}

	.regular input::after {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 1.25rem;
		height: 1.25rem;
		border-radius: var(--radius-round);
		background: var(--color-subtle);
		content: '';
		transition: transform var(--duration-normal, 0.2s);
	}

	.regular input:checked {
		border-color: var(--color-fg);
		background: var(--color-fg);
	}

	.regular input:checked::after {
		background: var(--color-bg);
		transform: translateX(1.125rem);
	}

	.regular input:focus-visible {
		outline: 2px solid var(--color-fg);
		outline-offset: 2px;
	}

	.notes {
		resize: vertical;
		line-height: 1.5;
	}

	.delete {
		align-self: flex-start;
		padding: var(--space-2) 0;
		border: 0;
		background: transparent;
		color: var(--color-danger);
		font: inherit;
		cursor: pointer;
	}
</style>
