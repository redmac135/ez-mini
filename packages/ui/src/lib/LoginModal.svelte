<script lang="ts">
	import Button from './Button.svelte';
	import Modal from './Modal.svelte';
	import OtpInput from './OtpInput.svelte';
	import ProviderIcon from './ProviderIcon.svelte';
	import TextInput from './TextInput.svelte';
	import { OAUTH_PROVIDERS, type OAuthProvider } from '@ez/auth/providers';

	export let emailOnly = false;
	export let step: 'email' | 'otp' = 'email';
	export let embedded = false;
	export let email = '';
	export let otp = '';
	export let message = '';
	export let loginSubmitting = false;
	export let otpVerifying = false;
	export let otpShake = false;
	export let resendCooldownRemaining = 0;
	export let oauthBusyProvider: OAuthProvider | null = null;
	export let onClose: () => void = () => {};
	export let onSubmitEmail: (value: string) => void = () => {};
	export let onVerifyOtp: (value: string) => void = () => {};
	export let onResendOtp: () => void = () => {};
	export let onBackToEmail: () => void = () => {};
	export let onOAuthSignIn: (provider: OAuthProvider) => void = () => {};
</script>

<Modal title="Login" {embedded} {onClose}>
	{#if step === 'email'}
		<label class="auth-field">
			<span>Email</span>
			<TextInput
				bind:value={email}
				type="email"
				placeholder="you@example.com"
				autocomplete="email"
				onkeydown={(event) => {
					if (event.key === 'Enter') {
						event.preventDefault();
						onSubmitEmail(email);
					}
				}}
			/>
		</label>
		{#if !emailOnly}
			<div class="provider-options" aria-label="Other sign-in options">
				<div class="provider-divider"><span>or continue with</span></div>
				{#each OAUTH_PROVIDERS as provider, index (provider.id)}
					<button
						class="provider-button"
						class:wide={index === 0 && OAUTH_PROVIDERS.length % 2 === 1}
						type="button"
						disabled={loginSubmitting || oauthBusyProvider !== null}
						on:click={() => onOAuthSignIn(provider.id)}
					>
						<ProviderIcon provider={provider.id} />
						{oauthBusyProvider === provider.id ? 'Connecting…' : provider.label}
					</button>
				{/each}
			</div>
		{/if}
	{:else}
		<div class="auth-field">
			<span>Code sent to {email.trim()}</span>
			<OtpInput
				value={otp}
				disabled={otpVerifying}
				shake={otpShake}
				onChange={(nextValue) => (otp = nextValue)}
				onComplete={onVerifyOtp}
			/>
		</div>
	{/if}
	{#if message}
		<p class="auth-message">{message}</p>
	{/if}
	<svelte:fragment slot="actions">
		{#if step === 'otp'}
			<Button
				disabled={resendCooldownRemaining > 0 || loginSubmitting || otpVerifying}
				onclick={onResendOtp}
			>
				{#if resendCooldownRemaining > 0}
					Resend code ({resendCooldownRemaining}s)
				{:else}
					Resend code
				{/if}
			</Button>
			<Button disabled={otpVerifying} onclick={onBackToEmail}>Back</Button>
			<div class="auth-status" aria-live="polite">
				{otpVerifying ? 'Verifying…' : ''}
			</div>
		{:else}
			<Button onclick={onClose}>Cancel</Button>
			<Button variant="primary" disabled={loginSubmitting} onclick={() => onSubmitEmail(email)}>
				{loginSubmitting ? 'Sending…' : 'Send Email'}
			</Button>
		{/if}
	</svelte:fragment>
</Modal>

<style>
	.auth-field {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		font-size: var(--font-size-2xs);
	}

	.auth-message {
		margin: var(--space-2) 0 0;
		font-size: var(--font-size-md);
		color: var(--color-muted);
	}

	.auth-status {
		min-width: 4.5rem;
		text-align: right;
		font: inherit;
		font-size: var(--font-size-xs);
		color: var(--color-muted);
	}

	.provider-options {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-2);
		margin-top: var(--space-3);
	}

	.provider-divider {
		grid-column: 1 / -1;
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--font-size-xs);
		color: var(--color-muted);
	}

	.provider-divider::before,
	.provider-divider::after {
		content: '';
		flex: 1;
		border-top: 1px solid var(--color-border);
	}

	.provider-button {
		min-height: 2.5rem;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-1);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
		cursor: pointer;
	}

	/* With an odd number of providers, the first takes a row of its own. */
	.provider-button.wide {
		grid-column: 1 / -1;
	}

	.provider-button:hover:not(:disabled) {
		background: var(--color-hover);
	}
	.provider-button:disabled {
		cursor: wait;
		opacity: 0.6;
	}
	.provider-button :global(svg) {
		display: block;
		flex: 0 0 1rem;
		width: 1rem;
		height: 1rem;
		fill: currentColor;
	}
</style>
