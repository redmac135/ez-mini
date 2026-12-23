<script lang="ts" module>
	import type { AppSyncStatus } from '@ez/sync';

	/**
	 * What the corner shows. `live` is the page's live room being joined while sync is
	 * healthy; `local` is a signed-out device, whose private pages never leave it.
	 */
	export type SyncIndicator = AppSyncStatus | 'live' | 'local';

	const LABELS: Record<SyncIndicator, string> = {
		live: 'Live',
		synced: 'Synced',
		syncing: 'Syncing',
		saved_locally: 'Saved locally',
		offline: 'Offline',
		error: 'Sync error',
		update_required: 'Update required',
		local: 'On this device'
	};

	export function syncIndicatorLabel(status: SyncIndicator) {
		return LABELS[status];
	}
</script>

<script lang="ts">
	let {
		status,
		detail = '',
		compact = false,
		onclick
	}: {
		status: SyncIndicator;
		/** A longer explanation, such as the error the server gave. */
		detail?: string;
		/** Only the dot, while someone is writing. */
		compact?: boolean;
		onclick: () => void;
	} = $props();

	const label = $derived(syncIndicatorLabel(status));
	const tone = $derived(
		status === 'live' || status === 'synced'
			? 'good'
			: status === 'syncing' || status === 'saved_locally'
				? 'busy'
				: status === 'error' || status === 'update_required'
					? 'bad'
					: 'idle'
	);
</script>

<button
	class="sync-status"
	class:compact
	type="button"
	data-status={status}
	data-tone={tone}
	aria-label={`Sync status: ${label}. Sync now`}
	title={detail ? `${label}: ${detail}` : `${label}. Click to sync now.`}
	{onclick}
>
	<span class="dot" class:pulse={status === 'syncing' || status === 'live'} aria-hidden="true"
	></span>
	<span class="label">{label}</span>
</button>

<style>
	.sync-status {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 2rem;
		padding: var(--space-1) var(--space-3);
		border: 1px solid transparent;
		border-radius: 999px;
		background: transparent;
		color: var(--color-subtle);
		font: inherit;
		font-size: var(--font-size-sm);
		letter-spacing: var(--letter-spacing-count);
		white-space: nowrap;
		cursor: pointer;
		transition:
			background-color var(--duration-normal) var(--ease-standard),
			border-color var(--duration-normal) var(--ease-standard),
			color var(--duration-normal) var(--ease-standard);
	}

	.sync-status:hover,
	.sync-status:focus-visible {
		border-color: var(--color-border);
		background: var(--color-panel);
		color: var(--color-fg);
	}

	/* Where the page's text can run under the corner, the chip keeps its outline and a solid
	   fill, so the status stays readable over the words and none of them show through. */
	@media (max-width: 1000px) {
		.sync-status {
			border-color: var(--color-border);
			background: var(--color-bg);
		}
	}

	.sync-status[data-tone='bad'] {
		color: var(--color-danger);
	}

	.dot {
		flex: none;
		width: 0.5rem;
		height: 0.5rem;
		border-radius: 50%;
		background: var(--color-subtle);
	}

	[data-tone='good'] .dot {
		background: var(--color-success);
	}

	[data-tone='busy'] .dot {
		background: var(--color-warning);
	}

	[data-tone='bad'] .dot {
		background: var(--color-danger);
	}

	.label {
		overflow: hidden;
		max-width: 10rem;
		transition:
			max-width var(--duration-slow) var(--ease-standard),
			opacity var(--duration-normal) var(--ease-standard);
	}

	.compact .label {
		max-width: 0;
		opacity: 0;
	}

	.compact {
		gap: 0;
	}

	.pulse {
		animation: pulse 2s var(--ease-standard) infinite;
	}

	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.45;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.pulse {
			animation: none;
		}

		.label {
			transition: none;
		}
	}
</style>
