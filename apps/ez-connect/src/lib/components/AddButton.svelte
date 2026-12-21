<script lang="ts" module>
	export type AddChoice = 'checkin' | 'meetup' | 'contact';
</script>

<script lang="ts">
	import ConnectIcon from './ConnectIcon.svelte';

	let { onPick }: { onPick: (choice: AddChoice) => void } = $props();

	const OPTIONS: Array<{
		id: AddChoice;
		label: string;
		icon: 'message' | 'people' | 'person-add';
	}> = [
		{ id: 'checkin', label: 'Log a check-in', icon: 'message' },
		{ id: 'meetup', label: 'Log a meetup', icon: 'people' },
		{ id: 'contact', label: 'New contact', icon: 'person-add' }
	];

	let open = $state(false);
	/** The option under the finger while pressing and sliding. */
	let hot = $state<AddChoice | null>(null);
	let pressing = false;
	let wasOpen = false;
	let moved = false;
	let pointerId: number | null = null;

	function optionAt(x: number, y: number): AddChoice | null {
		const element = document.elementFromPoint(x, y);
		const item = element?.closest<HTMLElement>('[data-add]');
		return (item?.dataset.add as AddChoice | undefined) ?? null;
	}

	function pick(choice: AddChoice) {
		open = false;
		hot = null;
		onPick(choice);
	}

	// Tap opens the menu; press, slide onto an option and let go picks it in one move.
	function down(event: PointerEvent) {
		if (event.button !== 0) return;
		pressing = true;
		wasOpen = open;
		moved = false;
		pointerId = event.pointerId;
		(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
		open = true;
		hot = null;
	}

	function move(event: PointerEvent) {
		if (!pressing || event.pointerId !== pointerId) return;
		const next = optionAt(event.clientX, event.clientY);
		if (next) moved = true;
		hot = next;
	}

	function up(event: PointerEvent) {
		if (!pressing || event.pointerId !== pointerId) return;
		pressing = false;
		const choice = optionAt(event.clientX, event.clientY);
		if (choice) {
			pick(choice);
			return;
		}
		hot = null;
		// A plain tap on an open menu closes it, as does a slide that ends off the options.
		if (moved || wasOpen) open = false;
	}

	function cancel() {
		pressing = false;
		hot = null;
	}

	function keyToggle(event: MouseEvent) {
		// Keyboard activation sends a click with no pointer press before it.
		if (event.detail === 0) open = !open;
	}
</script>

<svelte:window
	onkeydown={(event) => {
		if (event.key === 'Escape' && open) open = false;
	}}
/>

{#if open}
	<button
		type="button"
		class="add-scrim"
		aria-label="Close add menu"
		tabindex="-1"
		onclick={() => (open = false)}
	></button>
	<div class="add-menu" role="menu" aria-label="Add">
		{#each OPTIONS as option (option.id)}
			<button
				type="button"
				role="menuitem"
				class="add-option"
				class:hot={hot === option.id}
				data-add={option.id}
				onclick={() => pick(option.id)}
			>
				<ConnectIcon name={option.icon} size={18} />{option.label}
			</button>
		{/each}
	</div>
{/if}

<div class="add-dock">
	<button
		type="button"
		class="add-button"
		aria-haspopup="menu"
		aria-expanded={open}
		onpointerdown={down}
		onpointermove={move}
		onpointerup={up}
		onpointercancel={cancel}
		onclick={keyToggle}
		oncontextmenu={(event) => event.preventDefault()}
	>
		<ConnectIcon name={open ? 'close' : 'plus'} size={18} />
		{open ? 'Close' : 'Add'}
	</button>
</div>

<style>
	.add-scrim {
		position: fixed;
		inset: 0;
		z-index: 20;
		border: 0;
		background: var(--color-scrim);
		cursor: default;
	}

	.add-dock {
		position: fixed;
		right: 0;
		bottom: calc(var(--space-5) + env(safe-area-inset-bottom));
		left: 0;
		z-index: 22;
		display: flex;
		justify-content: center;
		pointer-events: none;
	}

	.add-button {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		height: 3rem;
		padding: 0 var(--space-5);
		border: 0;
		border-radius: var(--radius-round);
		background: var(--color-fg);
		color: var(--color-bg);
		font: inherit;
		font-size: var(--font-size-xl);
		font-weight: 500;
		box-shadow: 0 8px 24px var(--color-shadow);
		cursor: pointer;
		pointer-events: auto;
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
	}

	.add-menu {
		position: fixed;
		bottom: calc(var(--space-5) + 3.75rem + env(safe-area-inset-bottom));
		left: 50%;
		z-index: 22;
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		width: 15rem;
		padding: var(--space-1);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--ec-surface);
		box-shadow: 0 12px 30px var(--color-shadow);
		transform: translateX(-50%);
	}

	/* In dark mode the button is an outline, so solid white doesn't glare. */
	:global(body[data-theme='dark']) .add-button {
		border: 1.5px solid var(--color-fg);
		background: var(--color-bg);
		color: var(--color-fg);
	}

	.add-option {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 2.75rem;
		padding: var(--space-2) var(--space-3);
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.add-option:hover,
	.add-option.hot {
		background: var(--color-hover);
	}
</style>
