<script lang="ts">
	import { Modal } from '@ez/ui';

	let { onClose }: { onClose: () => void } = $props();

	const rows: Array<[string, string]> = [
		['Maya, Ben', 'add people'],
		['Maya - Ben', 'know each other'],
		['Maya -- Ben', 'friends'],
		['Maya --- Ben', 'close'],
		['Maya ---- Ben', 'best friends'],
		['Maya x Ben', 'tension'],
		['Maya -- Ben, Jo', 'one to many'],
		['#Band: Jo, Zoe*', 'a group; * marks a leader'],
		['rm Maya', 'remove a person'],
		['rm Maya -- Ben', 'remove a tie'],
		['rm #Band', 'remove a group'],
		['// note', 'ignored']
	];
</script>

<Modal title="Guide" {onClose}>
	<p class="lead">One line per thing. The whole page is plain text you can copy anywhere.</p>
	<dl>
		{#each rows as [code, meaning] (code)}
			<dt><code>{code}</code></dt>
			<dd>{meaning}</dd>
		{/each}
	</dl>
	<p class="note">A later line wins, and names ignore case.</p>
</Modal>

<style>
	.lead,
	.note {
		margin: 0;
		color: var(--color-muted);
	}

	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: var(--space-1) var(--space-4);
		margin: var(--space-3) 0;
	}

	dt,
	dd {
		margin: 0;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	code {
		color: var(--color-fg);
		font-family: var(--font-family-mono);
	}

	dd {
		color: var(--color-muted);
	}
</style>
