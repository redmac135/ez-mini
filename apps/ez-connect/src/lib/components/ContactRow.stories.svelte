<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect } from 'storybook/test';
	import { contactStatus } from '../connect/model.ts';
	import { createContact } from '../connect/records.ts';
	import { emptyContactData } from '../connect/types.ts';
	import ContactRow from './ContactRow.svelte';
	import './connect.css';

	const { Story } = defineMeta({
		title: 'Apps/Connect/Contact Row',
		component: ContactRow
	});

	const maya = createContact(
		'user-a',
		{
			...emptyContactData(),
			firstName: 'Maya',
			lastName: 'Okafor',
			city: 'Lisbon, Portugal',
			checkInDays: 30
		},
		{ now: () => '2026-10-01T12:00:00.000Z', newId: () => 'maya' }
	);
	const overdue = contactStatus(maya, [], '2026-12-21');
	const onTrack = contactStatus(maya, [], '2026-10-10');
</script>

<script lang="ts">
	let opened = $state('');
</script>

<Story
	name="Overdue, sorted by next up"
	play={async ({ canvas, userEvent }) => {
		await expect(canvas.getByRole('img', { name: 'Overdue' })).toBeInTheDocument();
		await expect(canvas.getByText('2 months over')).toBeInTheDocument();
		await userEvent.click(canvas.getByRole('button', { name: /Maya\s+Okafor/ }));
		await expect(canvas.getByText('Opened maya')).toBeInTheDocument();
	}}
>
	{#snippet template()}
		<div class="frame">
			<ContactRow status={overdue} showDue onOpen={(id) => (opened = id)} />
			{#if opened}<p>Opened {opened}</p>{/if}
		</div>
	{/snippet}
</Story>

<Story
	name="On track, A–Z"
	play={async ({ canvas }) => {
		await expect(canvas.queryByRole('img', { name: 'Overdue' })).toBeNull();
		await expect(canvas.getByText('Lisbon, Portugal')).toBeInTheDocument();
	}}
>
	{#snippet template()}
		<div class="frame">
			<ContactRow status={onTrack} onOpen={() => {}} />
		</div>
	{/snippet}
</Story>

<style>
	.frame {
		width: min(24rem, 90vw);
		color: var(--color-fg);
		font-family: var(--font-family-mono);
	}
</style>
