<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect, waitFor } from 'storybook/test';
	import ToastStack from './ToastStack.svelte';
	const { Story } = defineMeta({ title: 'Components/Patterns/Toast Stack', component: ToastStack });
	const topOf = (element: Element) => element.getBoundingClientRect().top;
	const initialNotices = [
		{ id: 1, message: 'Changes saved on this device.' },
		{ id: 2, message: 'Your account is back in sync.' }
	];
</script>

<script lang="ts">
	let notices = $state([...initialNotices]);
	let barVisible = $state(true);

	function dismiss(id: number) {
		notices = notices.filter((notice) => notice.id !== id);
	}
</script>

<Story
	name="Stacked notices can be dismissed"
	play={async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole('button', { name: 'Changes saved on this device.' }));
		await expect(canvas.queryByText('Changes saved on this device.')).not.toBeInTheDocument();
	}}
>
	{#snippet template()}<ToastStack {notices} onDismiss={dismiss} />{/snippet}
</Story>

<Story
	name="Notices take the corner while the top bar is hidden"
	play={async ({ canvas, userEvent }) => {
		const first = canvas.getByRole('button', { name: 'Changes saved on this device.' });
		const second = canvas.getByRole('button', { name: 'Your account is back in sync.' });
		const bar = canvas.getByTestId('bar');
		await expect(topOf(first)).toBeGreaterThanOrEqual(bar.getBoundingClientRect().bottom);
		const gap = topOf(second) - topOf(first);

		await userEvent.click(canvas.getByRole('button', { name: 'Toggle the bar' }));
		await waitFor(() => expect(topOf(first)).toBeLessThanOrEqual(12));
		// The stack moves as one, so several notices keep their order and spacing.
		await expect(Math.round(topOf(second) - topOf(first))).toBe(Math.round(gap));

		await userEvent.click(canvas.getByRole('button', { name: 'Toggle the bar' }));
		await waitFor(() =>
			expect(topOf(first)).toBeGreaterThanOrEqual(bar.getBoundingClientRect().bottom)
		);
	}}
>
	{#snippet template()}
		<div
			data-testid="bar"
			style="position: fixed; inset: 0 0 auto; height: 3.5rem; border-bottom: 1px solid var(--color-border)"
			style:visibility={barVisible ? 'visible' : 'hidden'}
		></div>
		<button style="margin-top: 8rem" onclick={() => (barVisible = !barVisible)}>
			Toggle the bar
		</button>
		<ToastStack {notices} onDismiss={dismiss} raised={!barVisible} />
	{/snippet}
</Story>
