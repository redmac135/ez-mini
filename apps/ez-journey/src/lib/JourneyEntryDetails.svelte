<script lang="ts">
	import { Button, FloatingMenu, Icon } from '@ez/ui';
	import type { JourneyEntry } from './journey';
	import { entryDetails } from './journey/entry-details';

	/** The info icon in a saved entry's top bar: when it was written and last changed. */
	let { entry }: { entry: JourneyEntry } = $props();

	let open = $state(false);
	const details = $derived(entryDetails(entry));
	const format = new Intl.DateTimeFormat(undefined, {
		month: 'short',
		day: 'numeric',
		year: 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	});
</script>

<div class="details-control">
	<Button
		size="icon"
		ariaLabel="Entry details"
		ariaHaspopup="dialog"
		ariaExpanded={open}
		onclick={() => (open = !open)}
	>
		<Icon name="info" />
	</Button>
	{#if open}
		<FloatingMenu label="Entry details" role="dialog" onDismiss={() => (open = false)}>
			<dl>
				<div>
					<dt>Created</dt>
					<dd>
						<time datetime={details.created.toISOString()}>{format.format(details.created)}</time>
					</dd>
				</div>
				<div>
					<dt>Last modified</dt>
					<dd>
						{#if details.modified}
							<time datetime={details.modified.toISOString()}
								>{format.format(details.modified)}</time
							>
						{:else}
							<span aria-hidden="true">—</span><span class="visually-hidden">Never</span>
						{/if}
					</dd>
				</div>
			</dl>
		</FloatingMenu>
	{/if}
</div>

<style>
	.details-control {
		position: relative;
		display: flex;
	}

	dl {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		margin: 0;
		padding: var(--space-2) var(--space-3);
		white-space: nowrap;
	}

	dt {
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}

	dd {
		margin: 0;
		line-height: 1.5;
	}

	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
