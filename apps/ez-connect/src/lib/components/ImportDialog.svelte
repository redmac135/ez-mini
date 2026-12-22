<script lang="ts" module>
	export type ImportResult = { added: number; skipped: number };
</script>

<script lang="ts">
	import { Button, Modal } from '@ez/ui';
	import { formatPhone, phoneCountry, readPhone } from '../connect/phone.ts';
	import { emptyContactData, type Channel, type ContactData } from '../connect/types.ts';
	import { parseVCards } from '../connect/vcard.ts';
	import ConnectIcon from './ConnectIcon.svelte';

	let {
		homeIso,
		onImport,
		onClose
	}: {
		/** The country for numbers saved without a code. */
		homeIso: string;
		/** Saves the new people and says how many were added and how many were already there. */
		onImport: (contacts: ContactData[]) => Promise<ImportResult>;
		onClose: () => void;
	} = $props();

	type Step = 'choose' | 'phone' | 'busy' | 'done';
	let step = $state<Step>('choose');
	let result = $state<ImportResult | null>(null);
	let error = $state('');
	let fileInput = $state<HTMLInputElement>();

	type PickedContact = { name?: string[]; email?: string[]; tel?: string[] };
	type ContactsManager = {
		select: (properties: string[], options: { multiple: boolean }) => Promise<PickedContact[]>;
	};
	// Chrome on Android can open the phone's own contact list; other browsers need the file.
	const picker =
		typeof navigator !== 'undefined' && 'contacts' in navigator
			? (navigator as Navigator & { contacts: ContactsManager }).contacts
			: null;

	async function save(contacts: ContactData[]) {
		if (!contacts.length) {
			error = 'No contacts with a name were found.';
			step = 'phone';
			return;
		}
		step = 'busy';
		try {
			result = await onImport(contacts);
			step = 'done';
		} catch (reason) {
			error = reason instanceof Error ? reason.message : 'Could not save the contacts.';
			step = 'phone';
		}
	}

	async function readFile(event: Event & { currentTarget: HTMLInputElement }) {
		const file = event.currentTarget.files?.[0];
		event.currentTarget.value = '';
		if (!file) return;
		error = '';
		try {
			await save(parseVCards(await file.text(), homeIso));
		} catch {
			error = "That file couldn't be read. Pick a contacts file that ends in .vcf.";
		}
	}

	async function pickFromPhone() {
		if (!picker) return;
		error = '';
		try {
			const picked = await picker.select(['name', 'email', 'tel'], { multiple: true });
			await save(picked.map(fromPicked).filter((data): data is ContactData => data !== null));
		} catch {
			// Closing the phone's list without picking anyone lands here too.
		}
	}

	function fromPicked(person: PickedContact): ContactData | null {
		const fullName = person.name?.find((name) => name.trim())?.trim() ?? '';
		if (!fullName) return null;
		const words = fullName.split(/\s+/);
		const data = emptyContactData();
		data.lastName = words.length > 1 ? words.pop()! : '';
		data.firstName = words.join(' ');
		data.checkInDays = null;
		data.meetupDays = null;
		const channels: Channel[] = [];
		for (const tel of person.tel ?? []) {
			const { iso, digits } = readPhone(tel, homeIso);
			const value = digits ? formatPhone(phoneCountry(iso), digits) : tel.trim();
			if (value) channels.push({ id: crypto.randomUUID(), type: 'phone', value });
		}
		for (const email of person.email ?? []) {
			if (email.trim())
				channels.push({ id: crypto.randomUUID(), type: 'email', value: email.trim() });
		}
		data.channels = channels;
		data.pinnedChannelId = channels[0]?.id ?? null;
		return data;
	}

	function doneLine(done: ImportResult) {
		const added = `Added ${people(done.added)}.`;
		return done.skipped ? `${added} Skipped ${people(done.skipped)} already in connect.` : added;
	}

	function people(count: number) {
		return count === 1 ? '1 person' : `${count} people`;
	}
</script>

<Modal title="Import" {onClose}>
	{#if step === 'choose'}
		<div class="options">
			<button type="button" class="option" onclick={() => (step = 'phone')}>
				<span class="icon"><ConnectIcon name="people" size={18} /></span>
				<span class="text">
					<span>Phone contacts</span>
					<span class="ec-muted small">Everyone in your phone's contacts, goals off</span>
				</span>
				<ConnectIcon name="forward" size={16} />
			</button>
		</div>
	{:else if step === 'phone' || step === 'busy'}
		<div class="phone">
			<p>
				Export your contacts as a file, then pick it here. Everyone comes in with check-ins and
				meetups off, and people already in connect are skipped.
			</p>
			<ul class="how ec-muted small">
				<li>
					<b>iPhone:</b> in Contacts, tap Lists, touch and hold All Contacts, tap Export, and save to
					Files.
				</li>
				<li><b>Android:</b> in Contacts, open Fix &amp; manage, then Export to file.</li>
				<li><b>Mac:</b> in Contacts, select all, then File › Export › Export vCard.</li>
			</ul>
			{#if error}<p class="error" role="alert">{error}</p>{/if}
			<input
				bind:this={fileInput}
				class="ec-visually-hidden"
				type="file"
				accept=".vcf,text/vcard,text/x-vcard"
				onchange={readFile}
				tabindex="-1"
				aria-hidden="true"
			/>
		</div>
	{:else if step === 'done' && result}
		<p>{doneLine(result)}</p>
	{/if}

	<svelte:fragment slot="actions">
		{#if step === 'phone' || step === 'busy'}
			<Button onclick={() => (step = 'choose')} disabled={step === 'busy'}>Back</Button>
			{#if picker}
				<Button onclick={pickFromPhone} disabled={step === 'busy'}>Pick from this phone</Button>
			{/if}
			<Button variant="primary" onclick={() => fileInput?.click()} disabled={step === 'busy'}>
				{step === 'busy' ? 'Importing…' : 'Choose contacts file'}
			</Button>
		{:else if step === 'done'}
			<Button variant="primary" onclick={onClose}>Done</Button>
		{:else}
			<Button onclick={onClose}>Cancel</Button>
		{/if}
	</svelte:fragment>
</Modal>

<style>
	.options {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.option {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		min-height: 3.5rem;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.option:hover {
		background: var(--color-hover);
	}

	.icon {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 2rem;
		height: 2rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
	}

	.text {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 2px;
	}

	.small {
		font-size: var(--font-size-sm);
	}

	.phone p {
		margin: 0 0 var(--space-3);
		line-height: 1.5;
	}

	.how {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding-left: var(--space-4);
		line-height: 1.5;
	}

	.error {
		margin-top: var(--space-3);
		color: var(--color-danger);
	}
</style>
