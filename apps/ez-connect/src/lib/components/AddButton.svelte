<script lang="ts" module>
	export type AddChoice = 'checkin' | 'meetup' | 'contact';
</script>

<script lang="ts">
	import { AddButton } from '@ez/ui';
	import ConnectIcon from './ConnectIcon.svelte';

	let { onPick }: { onPick: (choice: AddChoice) => void } = $props();

	const OPTIONS: Array<{ id: AddChoice; label: string }> = [
		{ id: 'checkin', label: 'Log a check-in' },
		{ id: 'meetup', label: 'Log a meetup' },
		{ id: 'contact', label: 'New contact' }
	];
	const ICONS = { checkin: 'message', meetup: 'people', contact: 'person-add' } as const;
</script>

<!-- The shared Add button; connect only brings its choices and icons. -->
<AddButton options={OPTIONS} {onPick}>
	{#snippet icon(id: AddChoice)}<ConnectIcon name={ICONS[id]} size={18} />{/snippet}
</AddButton>
