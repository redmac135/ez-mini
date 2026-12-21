<script lang="ts">
	import { allTimeZones, localTimeIn, zoneOffsetMinutes } from '../connect/timezones.ts';
	import ConnectIcon from './ConnectIcon.svelte';

	let {
		value,
		onPick,
		onBack
	}: {
		value: string | null;
		onPick: (zone: string | null) => void;
		onBack: () => void;
	} = $props();

	let query = $state('');
	let input = $state<HTMLInputElement>();
	const now = new Date();

	function fold(text: string) {
		return text
			.normalize('NFKD')
			.replace(/[\u0300-\u036f]/g, '')
			.toLowerCase();
	}

	function offsetLabel(zone: string) {
		const minutes = zoneOffsetMinutes(zone, now);
		const sign = minutes < 0 ? '−' : '+';
		const hours = Math.floor(Math.abs(minutes) / 60);
		const rest = Math.abs(minutes) % 60;
		return `UTC${sign}${hours}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`;
	}

	const zones = allTimeZones().map((zone) => ({
		zone,
		city: (zone.split('/').at(-1) ?? zone).replaceAll('_', ' '),
		words: fold(zone.replaceAll('_', ' ')).split(/[\s/]+/)
	}));

	const rows = $derived.by(() => {
		const needle = fold(query.trim());
		const found = needle
			? zones.filter(
					(row) =>
						row.words.some((word) => word.startsWith(needle)) || fold(row.zone).includes(needle)
				)
			: zones;
		// The current zone first when nothing is typed, so it's easy to see what's set.
		return !needle && value
			? [...found.filter((row) => row.zone === value), ...found.filter((row) => row.zone !== value)]
			: found;
	});

	$effect(() => {
		input?.focus();
	});
</script>

<div class="zone-screen" role="dialog" aria-modal="true" aria-label="Time zone">
	<header class="head">
		<button type="button" class="ec-icon-button" aria-label="Back to the contact" onclick={onBack}>
			<ConnectIcon name="back" />
		</button>
		<h2>Time zone</h2>
	</header>
	<div class="search">
		<ConnectIcon name="search" size={16} />
		<input
			bind:this={input}
			bind:value={query}
			type="search"
			placeholder="City, region or zone"
			aria-label="Search time zones"
			autocomplete="off"
			onkeydown={(event) => {
				if (event.key === 'Escape') onBack();
			}}
		/>
	</div>
	<div class="rows" role="listbox" aria-label="Time zones">
		{#if !query.trim()}
			<button
				type="button"
				role="option"
				class="row"
				aria-selected={value === null}
				onclick={() => onPick(null)}
			>
				<span class="grow">Not set</span>
				<span class="check"
					>{#if value === null}<ConnectIcon name="check" size={16} />{/if}</span
				>
			</button>
		{/if}
		{#each rows as row (row.zone)}
			<button
				type="button"
				role="option"
				class="row"
				aria-selected={row.zone === value}
				onclick={() => onPick(row.zone)}
			>
				<span class="grow">
					<span>{row.city}</span>
					<span class="sub">{row.zone.replaceAll('_', ' ')} · {offsetLabel(row.zone)}</span>
				</span>
				<span class="time">{localTimeIn(row.zone, now)}</span>
				<span class="check"
					>{#if row.zone === value}<ConnectIcon name="check" size={16} />{/if}</span
				>
			</button>
		{/each}
		{#if rows.length === 0}
			<p class="none">No time zone matches “{query.trim()}”.</p>
		{/if}
	</div>
</div>

<style>
	.zone-screen {
		position: fixed;
		inset: 0;
		z-index: 40;
		display: flex;
		flex-direction: column;
		background: var(--color-bg);
		color: var(--color-fg);
		font-size: var(--font-size-md);
		letter-spacing: 0;
		text-transform: none;
	}

	.head {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		padding: calc(env(safe-area-inset-top) + var(--space-2)) var(--space-2) var(--space-2);
	}

	h2 {
		margin: 0;
		font-size: var(--font-size-xl);
	}

	.search {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		height: 2.75rem;
		margin: 0 var(--space-4) var(--space-2);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-fg);
		border-radius: var(--radius-2);
		color: var(--color-subtle);
	}

	.search input {
		flex: 1;
		min-width: 0;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: 16px;
	}

	.rows {
		flex: 1;
		overflow-y: auto;
		padding-bottom: env(safe-area-inset-bottom);
	}

	.row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		box-sizing: border-box;
		width: 100%;
		min-height: 3.25rem;
		padding: var(--space-2) var(--space-4);
		border: 0;
		border-bottom: 1px solid var(--color-border);
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.row:hover {
		background: var(--color-hover);
	}

	.grow {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.sub,
	.time {
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}

	.check {
		display: flex;
		width: 1rem;
	}

	.none {
		margin: var(--space-3) var(--space-4);
		color: var(--color-muted);
	}
</style>
