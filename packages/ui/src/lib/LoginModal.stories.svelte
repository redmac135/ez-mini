<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect } from 'storybook/test';
	import { getAuthProviderLabel } from '@ez/auth/providers';
	import LoginModal from './LoginModal.svelte';
	const { Story } = defineMeta({ title: 'Components/Patterns/Login Modal', component: LoginModal });
</script>

<script lang="ts">
	let verifiedCode = $state('');
	let submittedEmail = $state('');
	let selectedProvider = $state('');
</script>

<Story
	name="Submits the entered email"
	args={{ step: 'email', email: '' }}
	play={async ({ canvas, userEvent }) => {
		await userEvent.type(canvas.getByLabelText('Email'), 'reader@example.com');
		await userEvent.click(canvas.getByRole('button', { name: 'Send Email' }));
		await expect(canvas.getByText('Submitted email: reader@example.com')).toBeInTheDocument();
	}}
>
	{#snippet template(args)}
		<LoginModal {...args} onClose={() => {}} onSubmitEmail={(email) => (submittedEmail = email)} />
		<p aria-live="polite">
			{submittedEmail ? `Submitted email: ${submittedEmail}` : 'No email submitted'}
		</p>
	{/snippet}
</Story>

<Story
	name="Starts GitHub sign-in"
	args={{ step: 'email', email: '' }}
	play={async ({ canvas, userEvent }) => {
		const button = canvas.getByRole('button', { name: 'GitHub' });
		const logo = button.querySelector('svg');
		expect(logo).not.toBeNull();
		expect(logo!.getBoundingClientRect().width).toBe(logo!.getBoundingClientRect().height);
		await userEvent.click(button);
		await expect(canvas.getByText('Starting GitHub sign-in')).toBeVisible();
	}}
>
	{#snippet template(args)}
		<LoginModal
			{...args}
			onClose={() => {}}
			onSubmitEmail={() => {}}
			onOAuthSignIn={(provider) => (selectedProvider = provider)}
		/>
		<p aria-live="polite">
			{selectedProvider
				? `Starting ${getAuthProviderLabel(selectedProvider)} sign-in`
				: 'No provider selected'}
		</p>
	{/snippet}
</Story>

<Story
	name="Starts Google sign-in"
	args={{ step: 'email', email: '' }}
	play={async ({ canvas, userEvent }) => {
		const buttons = canvas
			.getAllByRole('button')
			.filter((button) => button.classList.contains('provider-button'));
		await expect(buttons.map((button) => button.textContent?.trim())).toEqual([
			'Google',
			'GitHub',
			'Microsoft'
		]);
		const google = canvas.getByRole('button', { name: 'Google' });
		const github = canvas.getByRole('button', { name: 'GitHub' });
		const microsoft = canvas.getByRole('button', { name: 'Microsoft' });
		// Google has a row of its own; GitHub and Microsoft share the next one.
		expect(github.getBoundingClientRect().top).toBeGreaterThan(google.getBoundingClientRect().top);
		expect(microsoft.getBoundingClientRect().top).toBe(github.getBoundingClientRect().top);
		const logo = google.querySelector('svg');
		expect(logo).not.toBeNull();
		expect(logo!.getBoundingClientRect().width).toBe(logo!.getBoundingClientRect().height);
		await userEvent.click(google);
		await expect(canvas.getByText('Starting Google sign-in')).toBeVisible();
	}}
>
	{#snippet template(args)}
		<LoginModal
			{...args}
			onClose={() => {}}
			onSubmitEmail={() => {}}
			onOAuthSignIn={(provider) => (selectedProvider = provider)}
		/>
		<p aria-live="polite">
			{selectedProvider
				? `Starting ${getAuthProviderLabel(selectedProvider)} sign-in`
				: 'No provider selected'}
		</p>
	{/snippet}
</Story>

<Story name="Google sign-in in progress" args={{ step: 'email', oauthBusyProvider: 'google' }}>
	{#snippet template(args)}
		<LoginModal {...args} onClose={() => {}} onSubmitEmail={() => {}} />
	{/snippet}
</Story>

<Story name="Microsoft sign-in in progress" args={{ step: 'email', oauthBusyProvider: 'azure' }}>
	{#snippet template(args)}
		<LoginModal {...args} onClose={() => {}} onSubmitEmail={() => {}} />
	{/snippet}
</Story>

<Story
	name="Offline sign-in keeps a retryable message"
	args={{ step: 'email', message: "You're offline. Connect to the internet to continue." }}
>
	{#snippet template(args)}
		<LoginModal {...args} onClose={() => {}} onSubmitEmail={() => {}} onOAuthSignIn={() => {}} />
	{/snippet}
</Story>

<Story
	name="Accepts verification code autofill and paste"
	args={{ step: 'otp', email: 'reader@example.com', otp: '' }}
	play={async ({ canvas, userEvent }) => {
		const codeInput = canvas.getByLabelText('8-digit verification code');
		codeInput.value = '12345678';
		codeInput.dispatchEvent(
			new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' })
		);
		await expect(await canvas.findByText('Verified code: 12345678')).toBeInTheDocument();
		await userEvent.clear(codeInput);
		await userEvent.paste('87654321');
		await expect(canvas.getByText('Verified code: 87654321')).toBeInTheDocument();
	}}
>
	{#snippet template(args)}
		<LoginModal {...args} onClose={() => {}} onVerifyOtp={(code) => (verifiedCode = code)} />
		<p aria-live="polite">{verifiedCode ? `Verified code: ${verifiedCode}` : 'Waiting for code'}</p>
	{/snippet}
</Story>

<Story
	name="One time code"
	args={{ step: 'otp', email: 'reader@example.com', otp: '381', resendCooldownRemaining: 20 }}
>
	{#snippet template(args)}<LoginModal
			{...args}
			onClose={() => {}}
			onVerifyOtp={() => {}}
			onResendOtp={() => {}}
			onBackToEmail={() => {}}
		/>{/snippet}
</Story>
