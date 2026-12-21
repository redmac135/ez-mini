<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect } from 'storybook/test';
	import { getAuthProviderLabel } from '@ez/auth/providers';
	import ConnectedAccountsModal from './ConnectedAccountsModal.svelte';

	const { Story } = defineMeta({
		title: 'Components/Patterns/Profile and Login Methods',
		component: ConnectedAccountsModal
	});

	const identities = [
		{
			id: 'identity-email',
			provider: 'email',
			displayName: 'Taylor',
			email: 'taylor@example.com',
			createdAt: '2026-01-01T00:00:00.000Z'
		},
		{
			id: 'identity-github',
			provider: 'github',
			displayName: 'taylor-dev',
			email: 'taylor@example.com',
			createdAt: '2026-01-02T00:00:00.000Z'
		}
	];
</script>

<script lang="ts">
	let actionMessage = $state('');
	let blankMessage = $state('');
	let blankDraft = $state('Taylor Zhao');
	let profileDraft = $state('Taylor Zhao');
</script>

<Story
	name="Email and GitHub connected"
	args={{
		identities,
		primaryEmail: 'taylor@example.com',
		onChangeEmail: async () => {},
		displayName: 'Taylor Zhao',
		displayNameDraft: 'Taylor Zhao',
		showUsername: true,
		username: 'taylor-dev',
		usernameDraft: 'taylor-dev'
	}}
	play={async ({ canvas }) => {
		await expect(canvas.getByText('Email')).toBeVisible();
		await expect(canvas.getByText('GitHub')).toBeVisible();
		await expect(canvas.getByText('Username')).toBeVisible();
		await expect(canvas.getByRole('button', { name: 'Change' })).toBeVisible();
		await expect(canvas.getAllByRole('button', { name: 'Connect' })).toHaveLength(2);
		await expect(canvas.getByRole('button', { name: 'Disconnect' })).toBeVisible();
	}}
>
	{#snippet template(args)}
		<ConnectedAccountsModal {...args} onClose={() => {}} />
	{/snippet}
</Story>

<Story
	name="Edit display name"
	args={{ identities, displayName: 'Taylor Zhao', displayNameDraft: 'Taylor Zhao' }}
	play={async ({ canvas, userEvent }) => {
		const input = canvas.getByRole('textbox', { name: 'Display name' });
		await userEvent.clear(input);
		await expect(input).toHaveAttribute('aria-invalid', 'true');
		await expect(canvas.getByRole('button', { name: 'Save' })).toBeDisabled();
		await expect(canvas.queryByText('Username')).not.toBeInTheDocument();
		await userEvent.type(input, 'Taylor Chen');
		await expect(canvas.getByRole('button', { name: 'Save' })).toBeEnabled();
	}}
>
	{#snippet template(args)}
		<ConnectedAccountsModal
			{...args}
			displayNameDraft={profileDraft}
			onClose={() => {}}
			onDisplayNameInput={(value) => (profileDraft = value)}
			onSaveDisplayName={() => (actionMessage = 'Saved Taylor')}
			onCancelDisplayName={() => (profileDraft = 'Taylor Zhao')}
		/>
		<p aria-live="polite">{actionMessage}</p>
	{/snippet}
</Story>

<Story
	name="Blank Done saves a changed display name"
	args={{
		identities,
		showUsername: true,
		displayName: 'Taylor Zhao',
		displayNameDraft: 'Taylor Zhao',
		username: 'taylor-dev',
		usernameDraft: 'taylor-dev'
	}}
	play={async ({ canvas, userEvent }) => {
		const input = canvas.getByRole('textbox', { name: 'Display name' });
		await userEvent.clear(input);
		await expect(canvas.getByRole('button', { name: 'Done' })).toBeDisabled();
		await userEvent.type(input, 'Taylor Chen');
		await userEvent.click(canvas.getByRole('button', { name: 'Done' }));
		await expect(canvas.getByText('Saved Taylor Chen')).toBeVisible();
		await expect(canvas.queryByText('Closed')).not.toBeInTheDocument();
	}}
>
	{#snippet template(args)}
		<ConnectedAccountsModal
			{...args}
			displayNameDraft={blankDraft}
			onClose={() => (blankMessage = 'Closed')}
			onDisplayNameInput={(value) => (blankDraft = value)}
			onSaveDisplayName={() => (blankMessage = `Saved ${blankDraft}`)}
		/>
		<p aria-live="polite">{blankMessage}</p>
	{/snippet}
</Story>

<Story
	name="Blank username load failure"
	args={{
		identities,
		showUsername: true,
		displayName: 'Taylor Zhao',
		displayNameDraft: 'Taylor Zhao',
		usernameLoadFailed: true,
		usernameError: 'Could not load your public username. Retry before changing it.'
	}}
	play={async ({ canvas }) => {
		await expect(canvas.getByRole('alert')).toHaveTextContent(
			'Could not load your public username'
		);
		await expect(canvas.getByRole('button', { name: 'Change username' })).toBeDisabled();
		await expect(canvas.getByRole('button', { name: 'Retry' })).toBeEnabled();
	}}
/>

<Story
	name="Add Microsoft login method"
	args={{ identities }}
	play={async ({ canvas, userEvent }) => {
		const microsoft = canvas.getByText('Microsoft').closest('li')!;
		await userEvent.click(microsoft.querySelector('button')!);
		await expect(canvas.getByText('Connecting Microsoft')).toBeVisible();
	}}
>
	{#snippet template(args)}
		<ConnectedAccountsModal
			{...args}
			onClose={() => {}}
			onConnect={(provider) => (actionMessage = `Connecting ${getAuthProviderLabel(provider)}`)}
		/>
		<p aria-live="polite">{actionMessage}</p>
	{/snippet}
</Story>

<Story
	name="Add Google login method"
	args={{ identities }}
	play={async ({ canvas, userEvent }) => {
		const google = canvas.getByText('Google').closest('li')!;
		await userEvent.click(google.querySelector('button')!);
		await expect(canvas.getByText('Connecting Google')).toBeVisible();
	}}
>
	{#snippet template(args)}
		<ConnectedAccountsModal
			{...args}
			onClose={() => {}}
			onConnect={(provider) => (actionMessage = `Connecting ${getAuthProviderLabel(provider)}`)}
		/>
		<p aria-live="polite">{actionMessage}</p>
	{/snippet}
</Story>

<Story
	name="Disconnect Google"
	args={{
		identities: [
			...identities,
			{
				id: 'identity-google',
				provider: 'google',
				displayName: 'Taylor Zhao',
				email: 'taylor@example.com',
				createdAt: '2026-01-03T00:00:00.000Z'
			}
		]
	}}
	play={async ({ canvas, userEvent }) => {
		const google = canvas.getByText('Google').closest('li')!;
		await userEvent.click(google.querySelector('button')!);
		const confirmation = canvas.getByRole('dialog', { name: 'Disconnect Google?' });
		await expect(confirmation).toBeVisible();
		await userEvent.click(confirmation.querySelector('button.danger')!);
		await expect(canvas.getByText('Unlinked identity-google')).toBeVisible();
	}}
>
	{#snippet template(args)}
		<ConnectedAccountsModal
			{...args}
			onClose={() => {}}
			onUnlink={(identityId) => (actionMessage = `Unlinked ${identityId}`)}
		/>
		<p aria-live="polite">{actionMessage}</p>
	{/snippet}
</Story>

<Story
	name="Disconnect confirmation"
	args={{ identities }}
	play={async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole('button', { name: 'Disconnect' }));
		const confirmation = canvas.getByRole('dialog', { name: 'Disconnect GitHub?' });
		await expect(confirmation).toBeVisible();
		await userEvent.click(confirmation.querySelector('button.danger')!);
		await expect(canvas.getByText('Unlinked identity-github')).toBeVisible();
	}}
>
	{#snippet template(args)}
		<ConnectedAccountsModal
			{...args}
			onClose={() => {}}
			onUnlink={(identityId) => (actionMessage = `Unlinked ${identityId}`)}
		/>
		<p aria-live="polite">{actionMessage}</p>
	{/snippet}
</Story>

<Story
	name="Loading identities"
	args={{ identities: [], loading: true }}
	play={async ({ canvas }) => {
		await expect(canvas.getByRole('heading', { name: 'Auth methods' })).toBeVisible();
		await expect(canvas.getByRole('status')).toBeVisible();
		await expect(canvas.queryByText('Loading login methods…')).not.toBeInTheDocument();
		await expect(canvas.queryByRole('button', { name: '+ Google' })).not.toBeInTheDocument();
		await expect(canvas.queryByRole('button', { name: '+ GitHub' })).not.toBeInTheDocument();
		await expect(canvas.queryByRole('button', { name: '+ Microsoft' })).not.toBeInTheDocument();
	}}
>
	{#snippet template(args)}<ConnectedAccountsModal {...args} onClose={() => {}} />{/snippet}
</Story>

<Story
	name="Only login method"
	args={{ identities: [identities[0]] }}
	play={async ({ canvas }) => {
		const [email, google, github, microsoft] = canvas.getAllByRole('button', { name: 'Connect' });
		await expect(email).toBeDisabled();
		await expect(google).toBeVisible();
		await expect(github).toBeVisible();
		await expect(microsoft).toBeVisible();
		const googleBounds = google.getBoundingClientRect();
		const githubBounds = github.getBoundingClientRect();
		const microsoftBounds = microsoft.getBoundingClientRect();
		expect(githubBounds.top).toBeGreaterThan(googleBounds.top);
		expect(microsoftBounds.top).toBeGreaterThan(githubBounds.top);
	}}
>
	{#snippet template(args)}<ConnectedAccountsModal {...args} onClose={() => {}} />{/snippet}
</Story>
