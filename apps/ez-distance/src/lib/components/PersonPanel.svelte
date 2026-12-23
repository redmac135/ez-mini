<script lang="ts">
	import {
		CLOSENESS_LABEL,
		CLOSENESS_LEVELS,
		type Closeness,
		type Network
	} from '../distance/types.ts';
	import DistanceIcon from './DistanceIcon.svelte';

	let {
		net,
		id,
		onSet,
		onRename,
		onRemove,
		onClose
	}: {
		net: Network;
		id: string;
		/** 0 removes the tie. */
		onSet: (otherId: string, k: Closeness | 0) => void;
		onRename: (name: string) => void;
		onRemove: () => void;
		onClose: () => void;
	} = $props();

	const person = $derived(net.people.find((p) => p.id === id) ?? null);
	const groups = $derived(
		net.groups
			.filter((group) => group.members.includes(id))
			.map((group) => (group.leaders.includes(id) ? `${group.name} (lead)` : group.name))
	);
	const rows = $derived.by(() => {
		const level: Record<string, Closeness> = {};
		for (const tie of net.ties) {
			if (tie.a === id) level[tie.b] = tie.k;
			if (tie.b === id) level[tie.a] = tie.k;
		}
		const rank = (k: Closeness | 0) => (k > 0 ? k : k < 0 ? 0.5 : 0);
		return net.people
			.filter((p) => p.id !== id)
			.map((p) => ({ person: p, k: (level[p.id] ?? 0) as Closeness | 0 }))
			.sort((a, b) => rank(b.k) - rank(a.k) || a.person.name.localeCompare(b.person.name));
	});
	const tieCount = $derived(rows.filter((row) => row.k !== 0).length);
	let draftName = $derived(person?.name ?? '');
</script>

{#if person}
	<aside class="panel" aria-label={person.name}>
		<header>
			<form
				class="name"
				onsubmit={(event) => {
					event.preventDefault();
					if (draftName.trim() && draftName.trim() !== person.name) onRename(draftName);
				}}
			>
				<label class="visually-hidden" for="person-name">Name</label>
				<input
					id="person-name"
					bind:value={draftName}
					autocomplete="off"
					spellcheck="false"
					onblur={() => {
						if (draftName.trim() && draftName.trim() !== person.name) onRename(draftName);
					}}
				/>
			</form>
			<button type="button" class="dt-icon-button" aria-label="Close" onclick={onClose}>
				<DistanceIcon name="close" size={18} />
			</button>
		</header>
		<p class="dt-muted groups">{groups.length ? groups.join(' · ') : 'No group'}</p>
		<div class="legend dt-muted">
			<span>{tieCount === 1 ? '1 tie' : `${tieCount} ties`}</span>
			<span>know · friends · close · best · x</span>
		</div>
		<ul>
			{#each rows as row (row.person.id)}
				<li>
					<span class="who" class:none={row.k === 0}>{row.person.name}</span>
					<span class="bars" role="group" aria-label={`${person.name} and ${row.person.name}`}>
						{#each CLOSENESS_LEVELS as level (level)}
							<button
								type="button"
								class="bar"
								class:on={row.k >= level}
								aria-label={CLOSENESS_LABEL[level]}
								aria-pressed={row.k === level}
								onclick={() => onSet(row.person.id, row.k === level ? 0 : level)}
							></button>
						{/each}
						<button
							type="button"
							class="bar x"
							class:on={row.k === -1}
							aria-label="tension"
							aria-pressed={row.k === -1}
							onclick={() => onSet(row.person.id, row.k === -1 ? 0 : -1)}>x</button
						>
					</span>
				</li>
			{/each}
		</ul>
		<button type="button" class="dt-text-button remove" onclick={onRemove}>
			Remove {person.name}
		</button>
	</aside>
{/if}

<style>
	.panel {
		display: flex;
		flex-direction: column;
		min-height: 0;
		height: 100%;
		box-sizing: border-box;
		padding: var(--space-3) 0 var(--space-2);
		background: var(--dt-surface);
		color: var(--color-fg);
		font-size: var(--font-size-md);
	}

	header {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: 0 var(--space-2) 0 var(--space-4);
	}

	.name {
		flex: 1;
		min-width: 0;
	}

	.name input {
		width: 100%;
		box-sizing: border-box;
		padding: var(--space-1) 0;
		border: 0;
		border-bottom: 1px solid transparent;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: 1.1rem;
		font-weight: 500;
	}

	.name input:focus {
		outline: none;
		border-bottom-color: var(--color-border);
	}

	.groups {
		margin: var(--space-1) var(--space-4) var(--space-3);
		font-size: var(--font-size-sm);
	}

	.legend {
		display: flex;
		justify-content: space-between;
		padding: 0 var(--space-4) var(--space-2);
		border-bottom: 1px solid var(--color-border);
		font-size: var(--font-size-2xs);
	}

	ul {
		flex: 1;
		min-height: 0;
		margin: 0;
		padding: var(--space-1) 0;
		overflow-y: auto;
		list-style: none;
	}

	li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		min-height: 2rem;
		padding: 0 var(--space-4);
	}

	li:hover {
		background: var(--color-hover);
	}

	.who {
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.who.none {
		color: var(--color-subtle);
	}

	.bars {
		display: flex;
		align-items: center;
		gap: 3px;
		flex: none;
	}

	.bar {
		width: 0.95rem;
		height: 1.1rem;
		padding: 0;
		border: 1px solid var(--color-border);
		border-radius: 2px;
		background: transparent;
		color: var(--color-subtle);
		font: inherit;
		font-size: 0.65rem;
		line-height: 1;
		cursor: pointer;
	}

	.bar:hover {
		border-color: var(--color-fg);
	}

	.bar.on {
		border-color: var(--color-fg);
		background: var(--color-fg);
	}

	.bar.x {
		margin-left: var(--space-2);
	}

	.bar.x.on {
		background: transparent;
		color: var(--color-fg);
	}

	.remove {
		align-self: flex-start;
		margin: var(--space-2) var(--space-3) 0;
		color: var(--color-danger);
	}

	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
	}
</style>
