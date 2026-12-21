<script lang="ts">
	import {
		formatNational,
		formatPhone,
		maxNationalDigits,
		phoneCountry,
		readPhone,
		searchPhoneCountries
	} from '../connect/phone.ts';
	import ConnectIcon from './ConnectIcon.svelte';

	let {
		value = $bindable(),
		label,
		channelId,
		homeIso
	}: {
		/** Saved as shown, such as "+1 (416) 555-0142"; "" when empty. */
		value: string;
		/** "Phone" or "WhatsApp". */
		label: string;
		channelId: string;
		/** The country a new number starts in. */
		homeIso: string;
	} = $props();

	// svelte-ignore state_referenced_locally
	const start = readPhone(value, homeIso);
	let iso = $state(start.iso);
	let digits = $state(start.digits);
	let pickerOpen = $state(false);
	let search = $state('');
	let searchInput = $state<HTMLInputElement>();
	let numberInput = $state<HTMLInputElement>();

	const country = $derived(phoneCountry(iso));
	const national = $derived(formatNational(country, digits));
	const matches = $derived(searchPhoneCountries(search));
	const placeholder = $derived(
		country.groups === 'nanp' ? '(416) 555-0100' : formatNational(country, '5'.repeat(9))
	);

	function save() {
		value = formatPhone(country, digits);
	}

	function type(event: Event & { currentTarget: HTMLInputElement }) {
		const next = readPhone(event.currentTarget.value, iso);
		iso = next.iso;
		digits = next.digits;
		save();
		// The spacing changes as you type, so put the caret back at the end.
		event.currentTarget.value = formatNational(phoneCountry(iso), digits);
	}

	function pick(nextIso: string) {
		iso = nextIso;
		digits = digits.slice(0, maxNationalDigits(phoneCountry(nextIso)));
		pickerOpen = false;
		search = '';
		save();
		numberInput?.focus();
	}

	function toggle() {
		pickerOpen = !pickerOpen;
		search = '';
		if (pickerOpen) requestAnimationFrame(() => searchInput?.focus());
	}
</script>

<svelte:window
	onpointerdown={(event) => {
		if (pickerOpen && !(event.target as Element | null)?.closest?.('[data-country-anchor]'))
			pickerOpen = false;
	}}
/>

<div class="phone" data-country-anchor>
	<button
		type="button"
		class="code"
		aria-haspopup="listbox"
		aria-expanded={pickerOpen}
		aria-label={`${label} country code, now ${country.name} +${country.dial}`}
		onclick={toggle}
	>
		<span class="iso">{country.iso}</span>+{country.dial}
		<ConnectIcon name="chevron-down" size={12} />
	</button>
	<input
		bind:this={numberInput}
		class="number"
		data-channel-id={channelId}
		value={national}
		oninput={type}
		{placeholder}
		inputmode="tel"
		autocomplete="off"
		aria-label={`${label} number`}
	/>
	{#if pickerOpen}
		<div class="picker" role="dialog" aria-label="Country code">
			<label class="search">
				<ConnectIcon name="search" size={16} />
				<input
					bind:this={searchInput}
					bind:value={search}
					placeholder="Country or code"
					aria-label="Search countries"
					autocomplete="off"
					onkeydown={(event) => {
						if (event.key === 'Escape') {
							event.stopPropagation();
							pickerOpen = false;
						} else if (event.key === 'Enter') {
							event.preventDefault();
							if (matches[0]) pick(matches[0].iso);
						}
					}}
				/>
			</label>
			<div class="countries" role="listbox" aria-label="Countries">
				{#each matches as option (option.iso)}
					<button
						type="button"
						role="option"
						class="country"
						aria-selected={option.iso === iso}
						onclick={() => pick(option.iso)}
					>
						<span class="iso-tile">{option.iso}</span>
						<span class="name">{option.name}</span>
						<span class="dial">+{option.dial}</span>
					</button>
				{:else}
					<p class="none">No country matches.</p>
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.phone {
		display: flex;
		flex: 1;
		align-items: center;
		min-width: 0;
	}

	.code {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 4px;
		height: 1.875rem;
		padding: 0 var(--space-2) 0 6px;
		border: 0;
		border-right: 1px solid var(--color-border);
		border-radius: 0;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: 16px;
		cursor: pointer;
	}

	.code :global(svg) {
		color: var(--color-subtle);
	}

	.iso {
		color: var(--color-subtle);
		font-size: 0.625rem;
		letter-spacing: 0.04em;
	}

	.number {
		flex: 1;
		min-width: 0;
		height: 2.75rem;
		padding: 0 var(--space-1) 0 var(--space-2);
		border: 0;
		outline: none;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: 16px;
	}

	.picker {
		position: absolute;
		top: calc(100% + var(--space-1));
		left: 2.5rem;
		z-index: 9;
		width: min(19rem, calc(100vw - 4rem));
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--ec-surface);
		box-shadow: 0 12px 30px var(--color-shadow);
	}

	.search {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2);
		border-bottom: 1px solid var(--color-border);
		color: var(--color-subtle);
	}

	.search input {
		flex: 1;
		min-width: 0;
		height: 2rem;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: 16px;
	}

	.countries {
		max-height: 18rem;
		overflow-y: auto;
		padding: var(--space-1);
	}

	.country {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		min-height: 2.75rem;
		padding: 0 var(--space-2);
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.country:hover,
	.country[aria-selected='true'] {
		background: var(--color-hover);
	}

	.iso-tile {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 1.75rem;
		height: 1.375rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-1);
		color: var(--color-muted);
		font-size: 0.625rem;
		letter-spacing: 0.04em;
	}

	.name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.dial {
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}

	.none {
		margin: 0;
		padding: var(--space-3);
		color: var(--color-subtle);
	}
</style>
