<script lang="ts">
	import {
		CHANNEL_LABELS,
		CHANNEL_PLACEHOLDERS,
		bareHandle,
		channelLabel,
		instagramValue,
		isLinkedInProfile,
		linkedInName,
		linkedInValue
	} from '../connect/channels.ts';
	import { devicePhoneCountry, displayPhone, isPhoneLike } from '../connect/phone.ts';
	import type { Channel, ChannelType } from '../connect/types.ts';
	import ConnectIcon from './ConnectIcon.svelte';
	import PhoneField from './PhoneField.svelte';
	import ServiceIcon from './ServiceIcon.svelte';

	let { channels = $bindable() }: { channels: Channel[] } = $props();

	/** The order the kind popover lists them in. */
	const KINDS: ChannelType[] = [
		'whatsapp',
		'discord',
		'instagram',
		'phone',
		'email',
		'imessage',
		'telegram',
		'linkedin',
		'website',
		'other'
	];

	let kindFor = $state<string | null>(null);
	let dragging = $state<string | null>(null);
	let overRemove = $state(false);
	let removed = $state<{ channel: Channel; index: number } | null>(null);
	let list = $state<HTMLDivElement>();
	let removeZone = $state<HTMLDivElement>();
	let pointerId: number | null = null;
	/** The iMessage row whose suggestions are showing. */
	let suggestFor = $state<string | null>(null);

	// A new number starts in the country you are in, going by this device's time zone.
	const homeIso = devicePhoneCountry();

	/** iMessage can use any phone number or email already on this contact. */
	const reachable = $derived.by(() => {
		const seen: string[] = [];
		const out: Array<{ value: string; type: ChannelType; label: string }> = [];
		for (const channel of channels) {
			if (channel.type === 'imessage') continue;
			const raw = channel.value.trim();
			const isEmail = channel.type === 'email' && raw.includes('@');
			const numberKind = channel.type === 'phone' || channel.type === 'whatsapp';
			const isNumber = numberKind && isPhoneLike(raw);
			if (!isEmail && !isNumber) continue;
			const value = isNumber ? displayPhone(raw) : raw;
			const key = isNumber ? value.replace(/\D/g, '') : value.toLowerCase();
			if (seen.includes(key)) continue;
			seen.push(key);
			out.push({ value, type: channel.type, label: channelLabel(channel) });
		}
		return out;
	});

	function suggestionsFor(channel: Channel) {
		const typed = channel.value.trim().toLowerCase();
		const typedDigits = typed.replace(/\D/g, '');
		return reachable.filter((option) => {
			const text = option.value.toLowerCase();
			if (text === typed) return false;
			if (!typed) return true;
			if (text.includes(typed)) return true;
			return typedDigits.length > 1 && option.value.replace(/\D/g, '').includes(typedDigits);
		});
	}

	function useSuggestion(id: string, value: string) {
		channels = channels.map((channel) => (channel.id === id ? { ...channel, value } : channel));
		suggestFor = null;
	}

	function focusValue(id: string) {
		requestAnimationFrame(() =>
			list?.querySelector<HTMLInputElement>(`[data-channel-id="${id}"]`)?.focus()
		);
	}

	function add() {
		const id = crypto.randomUUID();
		channels = [...channels, { id, type: 'phone', value: '' }];
		removed = null;
		kindFor = id;
	}

	function setKind(id: string, type: ChannelType) {
		channels = channels.map((channel) => (channel.id === id ? { ...channel, type } : channel));
		kindFor = null;
		focusValue(id);
	}

	function remove(id: string) {
		const index = channels.findIndex((channel) => channel.id === id);
		if (index < 0) return;
		removed = { channel: channels[index]!, index };
		channels = channels.filter((channel) => channel.id !== id);
		kindFor = null;
	}

	function undo() {
		if (!removed) return;
		const next = [...channels];
		next.splice(Math.min(removed.index, next.length), 0, removed.channel);
		channels = next;
		removed = null;
	}

	function move(id: string, to: number) {
		const from = channels.findIndex((channel) => channel.id === id);
		if (from < 0 || to < 0 || to >= channels.length || from === to) return;
		const next = [...channels];
		const [item] = next.splice(from, 1);
		next.splice(to, 0, item!);
		channels = next;
	}

	// Dragging by the grip works with a finger or a mouse: rows swap as the pointer passes them,
	// and letting go over "Drop here to remove" removes the channel.
	function dragStart(event: PointerEvent, id: string) {
		if (event.button !== 0) return;
		event.preventDefault();
		pointerId = event.pointerId;
		dragging = id;
		kindFor = null;
		removed = null;
		// Listen on the window: rows move in the page as they swap, which can drop a capture.
		window.addEventListener('pointermove', dragMove);
		window.addEventListener('pointerup', dragEnd);
		window.addEventListener('pointercancel', dragEnd);
	}

	function overZone(y: number, x: number) {
		const rect = removeZone?.getBoundingClientRect();
		return Boolean(rect && y >= rect.top && y <= rect.bottom && x >= rect.left && x <= rect.right);
	}

	function dragMove(event: PointerEvent) {
		if (!dragging || event.pointerId !== pointerId) return;
		overRemove = overZone(event.clientY, event.clientX);
		if (overRemove || !list) return;
		const rows = [...list.querySelectorAll<HTMLElement>('[data-row-id]')];
		const from = rows.findIndex((row) => row.dataset.rowId === dragging);
		for (const [index, row] of rows.entries()) {
			if (index === from) continue;
			const rect = row.getBoundingClientRect();
			const middle = rect.top + rect.height / 2;
			if ((index < from && event.clientY < middle) || (index > from && event.clientY > middle)) {
				move(dragging, index);
				break;
			}
		}
	}

	function dragEnd(event: PointerEvent) {
		if (!dragging || event.pointerId !== pointerId) return;
		window.removeEventListener('pointermove', dragMove);
		window.removeEventListener('pointerup', dragEnd);
		window.removeEventListener('pointercancel', dragEnd);
		if (event.type === 'pointerup' && overZone(event.clientY, event.clientX)) remove(dragging);
		dragging = null;
		overRemove = false;
		pointerId = null;
	}

	function gripKey(event: KeyboardEvent, id: string, index: number) {
		if (event.key === 'ArrowUp') {
			event.preventDefault();
			move(id, index - 1);
		} else if (event.key === 'ArrowDown') {
			event.preventDefault();
			move(id, index + 1);
		} else if (event.key === 'Delete' || event.key === 'Backspace') {
			event.preventDefault();
			remove(id);
		}
	}
</script>

<svelte:window
	onpointerdown={(event) => {
		if (kindFor && !(event.target as Element | null)?.closest?.('[data-kind-anchor]'))
			kindFor = null;
	}}
	onkeydown={(event) => {
		if (event.key === 'Escape') kindFor = null;
	}}
/>

<div class="channel-list" bind:this={list}>
	{#each channels as channel, index (channel.id)}
		<div class="channel" class:lifted={dragging === channel.id} data-row-id={channel.id}>
			<div class="kind-anchor" data-kind-anchor>
				<button
					type="button"
					class="kind-button"
					aria-label={`Change kind, now ${channelLabel(channel)}`}
					aria-haspopup="menu"
					aria-expanded={kindFor === channel.id}
					onclick={() => (kindFor = kindFor === channel.id ? null : channel.id)}
				>
					<span class="tile"><ServiceIcon kind={channel.type} size={16} /></span>
				</button>
				{#if kindFor === channel.id}
					<div class="kinds" role="menu" aria-label="Channel kind">
						{#each KINDS as kind (kind)}
							<button
								type="button"
								role="menuitemradio"
								class="kind"
								aria-checked={channel.type === kind}
								onclick={() => setKind(channel.id, kind)}
							>
								<span class="tile"><ServiceIcon {kind} size={16} /></span>
								{CHANNEL_LABELS[kind]}
							</button>
						{/each}
						<button
							type="button"
							role="menuitem"
							class="kind remove"
							onclick={() => remove(channel.id)}
						>
							<ConnectIcon name="trash" size={16} />Remove
						</button>
					</div>
				{/if}
			</div>
			{#if channel.type === 'phone' || channel.type === 'whatsapp'}
				{#key channel.type}
					<PhoneField
						bind:value={channel.value}
						label={channelLabel(channel)}
						channelId={channel.id}
						{homeIso}
					/>
				{/key}
			{:else if channel.type === 'imessage'}
				{@const suggestions = suggestFor === channel.id ? suggestionsFor(channel) : []}
				<input
					class="value"
					data-channel-id={channel.id}
					bind:value={channel.value}
					placeholder={CHANNEL_PLACEHOLDERS[channel.type]}
					aria-label="iMessage phone or email"
					autocomplete="off"
					autocapitalize="none"
					role="combobox"
					aria-expanded={suggestions.length > 0}
					aria-controls={`imessage-options-${channel.id}`}
					onfocus={() => (suggestFor = channel.id)}
					oninput={() => (suggestFor = channel.id)}
					onblur={() => (suggestFor = null)}
					onkeydown={(event) => {
						if (event.key === 'Escape' && suggestFor) {
							event.stopPropagation();
							suggestFor = null;
						}
					}}
				/>
				{#if suggestions.length}
					<div
						class="suggestions"
						id={`imessage-options-${channel.id}`}
						role="listbox"
						aria-label="Phone numbers and emails on this contact"
					>
						{#each suggestions as option (option.value)}
							<button
								type="button"
								role="option"
								aria-selected="false"
								class="suggestion"
								onmousedown={(event) => event.preventDefault()}
								onclick={() => useSuggestion(channel.id, option.value)}
							>
								<ServiceIcon kind={option.type} size={16} />
								<span class="suggestion-value">{option.value}</span>
								<span class="suggestion-kind">{option.label}</span>
							</button>
						{/each}
					</div>
				{/if}
			{:else if channel.type === 'instagram'}
				<!-- The @ is part of the field, so only the handle is typed. -->
				<span class="at" aria-hidden="true">@</span>
				<input
					class="value handle"
					data-channel-id={channel.id}
					value={bareHandle(channel.value)}
					oninput={(event) => {
						channel.value = instagramValue(event.currentTarget.value);
						event.currentTarget.value = bareHandle(channel.value);
					}}
					placeholder="handle"
					aria-label="Instagram handle"
					autocomplete="off"
					autocapitalize="none"
					spellcheck="false"
				/>
			{:else if channel.type === 'linkedin' && isLinkedInProfile(channel.value)}
				<!-- Like Instagram's @, the "in/" is part of the field; a pasted link becomes its name. -->
				<span class="at" aria-hidden="true">in/</span>
				<input
					class="value handle"
					data-channel-id={channel.id}
					value={linkedInName(channel.value)}
					oninput={(event) => {
						channel.value = linkedInValue(event.currentTarget.value);
						event.currentTarget.value = linkedInName(channel.value);
					}}
					placeholder="name"
					aria-label="LinkedIn profile name"
					autocomplete="off"
					autocapitalize="none"
					spellcheck="false"
				/>
			{:else}
				<input
					class="value"
					data-channel-id={channel.id}
					bind:value={channel.value}
					placeholder={CHANNEL_PLACEHOLDERS[channel.type]}
					aria-label={`${channelLabel(channel)} handle`}
					autocomplete="off"
					autocapitalize="none"
				/>
			{/if}
			{#if index === 0 && channels.length > 1}<span class="usual">USUAL</span>{/if}
			<button
				type="button"
				class="grip"
				aria-label={`Move ${channelLabel(channel)}. Arrow keys reorder, Delete removes.`}
				onpointerdown={(event) => dragStart(event, channel.id)}
				onkeydown={(event) => gripKey(event, channel.id, index)}
			>
				<ConnectIcon name="grip" size={16} />
			</button>
		</div>
	{/each}
</div>

{#if dragging}
	<div class="drop" class:over={overRemove} bind:this={removeZone} aria-hidden="true">
		<ConnectIcon name="trash" size={16} />Drop here to remove
	</div>
{:else}
	<button type="button" class="add" onclick={add}>+ Add channel</button>
{/if}

{#if removed}
	<div class="undo" role="status">
		<span>{channelLabel(removed.channel)} removed</span>
		<button type="button" onclick={undo}>Undo</button>
	</div>
{/if}

<style>
	.channel-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.channel {
		position: relative;
		display: flex;
		align-items: center;
		gap: var(--space-1);
		padding: 0 0 0 2px;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
	}

	.channel:focus-within {
		border-color: var(--color-fg);
	}

	.channel.lifted {
		border-color: var(--color-fg);
		box-shadow: 0 8px 20px var(--color-shadow);
	}

	.kind-anchor {
		position: relative;
	}

	.kind-button {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 2.75rem;
		height: 2.75rem;
		padding: 0;
		border: 0;
		border-radius: var(--radius-2);
		background: transparent;
		color: var(--color-fg);
		cursor: pointer;
	}

	.kind-button:hover {
		background: var(--color-hover);
	}

	.tile {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		box-sizing: border-box;
		width: 2rem;
		height: 2rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
		color: var(--color-fg);
	}

	.value {
		flex: 1;
		min-width: 0;
		padding: var(--space-3) var(--space-1);
		border: 0;
		outline: none;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: 16px;
		letter-spacing: 0;
	}

	.suggestions {
		position: absolute;
		top: calc(100% + var(--space-1));
		right: 0;
		left: 0;
		z-index: 9;
		padding: var(--space-1);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--ec-surface);
		box-shadow: 0 12px 30px var(--color-shadow);
	}

	.suggestion {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		min-height: 2.75rem;
		padding: 0 var(--space-3);
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.suggestion:hover {
		background: var(--color-hover);
	}

	.suggestion-value {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.suggestion-kind {
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}

	.at {
		flex: none;
		padding-left: var(--space-1);
		color: var(--color-subtle);
		font-size: 16px;
	}

	.value.handle {
		padding-left: 1px;
	}

	.usual {
		color: var(--color-subtle);
		font-size: 0.625rem;
		letter-spacing: var(--letter-spacing-count);
	}

	.grip {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 2.25rem;
		height: 2.75rem;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-subtle);
		cursor: grab;
		touch-action: none;
	}

	.lifted .grip {
		cursor: grabbing;
	}

	.kinds {
		position: absolute;
		top: calc(100% + 4px);
		left: 0;
		z-index: 9;
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 2px;
		box-sizing: border-box;
		width: min(18rem, calc(100vw - 2.5rem));
		padding: var(--space-1);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--ec-surface);
		box-shadow: 0 12px 30px var(--color-shadow);
	}

	.kind {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-2) 2px;
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: 0.625rem;
		letter-spacing: 0;
		text-transform: none;
		cursor: pointer;
	}

	.kind:hover,
	.kind[aria-checked='true'] {
		background: var(--color-hover);
	}

	.kind.remove {
		grid-column: 1 / -1;
		flex-direction: row;
		justify-content: center;
		gap: var(--space-2);
		padding: var(--space-3);
		border-top: 1px solid var(--color-border);
		border-radius: 0 0 var(--radius-1) var(--radius-1);
		color: var(--color-danger);
		font-size: var(--font-size-sm);
	}

	.add,
	.drop {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		box-sizing: border-box;
		width: 100%;
		height: 2.75rem;
		margin-top: var(--space-2);
		border: 1px dashed var(--color-border);
		border-radius: var(--radius-2);
		background: transparent;
		color: var(--color-muted);
		font: inherit;
		letter-spacing: 0;
		text-transform: none;
	}

	.add {
		cursor: pointer;
	}

	.add:hover {
		background: var(--color-hover);
	}

	.drop {
		border-color: var(--color-danger);
		color: var(--color-danger);
	}

	.drop.over {
		background: color-mix(in srgb, var(--color-danger) 12%, transparent);
	}

	.undo {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-top: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-2);
		background: var(--color-hover);
		font-size: var(--font-size-sm);
		letter-spacing: 0;
		text-transform: none;
	}

	.undo button {
		padding: var(--space-1);
		border: 0;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
	}
</style>
