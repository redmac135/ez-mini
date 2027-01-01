<script lang="ts">
	export let maxWidth = '680px';
	export let topPadding: 'default' | 'compact' | 'none' = 'default';
	export let fullHeight = false;
</script>

<main
	class:compactTop={topPadding === 'compact'}
	class:noTop={topPadding === 'none'}
	class:fullHeight
	class="workspace"
	style={`--workspace-max-width: ${maxWidth}`}
>
	<slot />
</main>

<style>
	.workspace {
		width: 100%;
		max-width: var(--workspace-max-width);
		min-height: 100vh;
		box-sizing: border-box;
		margin: 0 auto;
		/* Clear of the clock, and of the camera when a phone lies on its side. */
		padding: calc(var(--space-8) + env(safe-area-inset-top))
			max(var(--space-5), env(safe-area-inset-right)) var(--space-6)
			max(var(--space-5), env(safe-area-inset-left));
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		font-family: var(--font-family-mono);
	}

	@media (max-width: 560px) {
		.workspace {
			padding-top: calc(var(--space-8) + var(--space-2) + env(safe-area-inset-top));
			gap: var(--space-4);
		}
	}

	.workspace.compactTop {
		padding-top: var(--space-8);
	}

	.workspace.noTop {
		padding-top: env(safe-area-inset-top);
	}

	.workspace.fullHeight {
		height: 100dvh;
		min-height: 0;
	}
</style>
