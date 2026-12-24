<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect } from 'storybook/test';
	import Icon from './Icon.svelte';
	const { Story } = defineMeta({ title: 'Components/Primitives/Icon', component: Icon });
	const names = [
		'archive-box',
		'bars-3',
		'calendar',
		'calendar-days',
		'check',
		'chevron-left',
		'chevron-right',
		'clock',
		'ellipsis-horizontal',
		'edit',
		'delete',
		'info',
		'photo',
		'photo-plus',
		'plus',
		'search',
		'timeline',
		'x-mark'
	] as const;
</script>

<Story
	name="Icon set"
	play={async ({ canvas }) => {
		const editLabel = canvas.getByText('edit');
		const deleteLabel = canvas.getByText('delete');
		const calendarLabel = canvas.getByText('calendar');
		const searchLabel = canvas.getByText('search');
		await expect(editLabel.parentElement?.querySelector('svg path')?.getAttribute('d')).toContain(
			'M16.862'
		);
		await expect(deleteLabel.parentElement?.querySelector('svg path')?.getAttribute('d')).toContain(
			'M4 7h16'
		);
		await expect(
			calendarLabel.parentElement?.querySelector('svg path')?.getAttribute('d')
		).toContain('M7 3v4');
		await expect(searchLabel.parentElement?.querySelector('svg path')?.getAttribute('d')).toContain(
			'M20.25 20.25'
		);
	}}
>
	{#snippet template()}
		<div class="icons">
			{#each names as name (name)}<div><Icon {name} /><code>{name}</code></div>{/each}
		</div>
	{/snippet}
</Story>

<style>
	.icons {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(6rem, 1fr));
		gap: var(--space-3);
		color: var(--color-fg);
	}
	.icons div {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	code {
		font-size: var(--font-size-xs);
	}
</style>
