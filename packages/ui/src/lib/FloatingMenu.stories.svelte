<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect, waitFor } from 'storybook/test';
	import FloatingMenu from './FloatingMenu.svelte';
	const { Story } = defineMeta({
		title: 'Components/Patterns/Floating Menu',
		component: FloatingMenu
	});
</script>

<script lang="ts">
	let menuOpen = $state(false);
	let windowMenuOpen = $state(false);
	const windowMenuItems = ['1x', '2x', '3x', '4x', '5x'];

	function toggleWindowMenu() {
		windowMenuOpen = !windowMenuOpen;
	}
</script>

<Story name="Menu items">
	{#snippet template()}
		<div class="anchor">
			<button type="button">Open menu</button><FloatingMenu label="Example actions"
				><button type="button">Rename</button><button type="button">Duplicate</button>
				<div class="menu-stat">Synced just now</div></FloatingMenu
			>
		</div>
	{/snippet}
</Story>

<Story
	name="Dismiss on outside click"
	play={async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole('button', { name: 'Open menu' }));
		await expect(canvas.getByRole('menu', { name: 'Example actions' })).toBeInTheDocument();
		await userEvent.click(canvas.getByRole('button', { name: 'Outside area' }));
		await expect(canvas.queryByRole('menu', { name: 'Example actions' })).not.toBeInTheDocument();
	}}
>
	{#snippet template()}
		<div class="anchor">
			<button type="button" onclick={() => (menuOpen = !menuOpen)}>Open menu</button>
			{#if menuOpen}
				<FloatingMenu label="Example actions" onDismiss={() => (menuOpen = false)}>
					<button type="button">Rename</button>
				</FloatingMenu>
			{/if}
		</div>
		<button type="button">Outside area</button>
	{/snippet}
</Story>

<Story
	name="Inside a window"
	play={async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole('button', { name: 'Open window menu' }));
		const menu = canvas.getByRole('menu', { name: 'Window actions' });
		// It floats above the window, so the window's scrolling body neither clips it nor scrolls.
		await waitFor(() => expect(menu.matches(':popover-open')).toBe(true));
		const body = canvas.getByTestId('window-body');
		await expect(body.scrollHeight).toBeLessThanOrEqual(body.clientHeight + 1);
		const last = canvas.getByRole('button', { name: '5x' });
		await waitFor(() => {
			const box = last.getBoundingClientRect();
			const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
			expect(hit).toBe(last);
		});
		const box = menu.getBoundingClientRect();
		await expect(box.left).toBeGreaterThanOrEqual(0);
		await expect(box.right).toBeLessThanOrEqual(window.innerWidth);
		await expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
		await userEvent.keyboard('{Escape}');
		await expect(canvas.queryByRole('menu', { name: 'Window actions' })).not.toBeInTheDocument();
	}}
>
	{#snippet template()}
		<div class="window" role="dialog" aria-modal="true" aria-label="Example window">
			<div class="window-body" data-testid="window-body">
				<div class="anchor-inline">
					<button type="button" onclick={toggleWindowMenu}>Open window menu</button>
					{#if windowMenuOpen}
						<FloatingMenu label="Window actions" onDismiss={() => (windowMenuOpen = false)}>
							{#each windowMenuItems as item (item)}
								<button type="button">{item}</button>
							{/each}
						</FloatingMenu>
					{/if}
				</div>
			</div>
		</div>
	{/snippet}
</Story>

<style>
	.anchor {
		position: relative;
		min-width: 16rem;
		min-height: 9rem;
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		color: var(--color-fg);
	}
	.window {
		width: 16rem;
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		transform: translateX(0);
		color: var(--color-fg);
	}
	.window-body {
		max-height: 4rem;
		overflow-y: auto;
	}
	.anchor-inline {
		position: relative;
		display: inline-block;
	}
	.anchor > button,
	.anchor-inline > button {
		padding: var(--space-2);
		border: 0;
		background: var(--color-hover);
		color: inherit;
		font: inherit;
	}
</style>
