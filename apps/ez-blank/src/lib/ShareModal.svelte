<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { Button, ChipInput, FloatingMenu, Modal, SegmentedControl } from '@ez/ui';
	import {
		composeLinkUrl,
		normalizeRecipient,
		type PageLinkAccess,
		type PageLinkKeyRecord,
		type PublicLevel,
		type PageShareRole,
		type PageShare,
		type PageLinkSharingApi,
		type PageSharingApi
	} from './editor/sharing';

	let {
		pageId,
		mode,
		api,
		linkApi,
		pageTitle,
		linkAccess,
		isPublished,
		publish,
		isCurrent,
		onClose,
		onLogin
	}: {
		pageId: string;
		mode: 'owner' | 'signed-out' | 'recipient';
		api: PageSharingApi;
		linkApi: PageLinkSharingApi;
		pageTitle: string;
		linkAccess: PageLinkAccess | null;
		isPublished: () => boolean;
		publish: (signal: AbortSignal) => Promise<void>;
		isCurrent: () => boolean;
		onClose: () => void;
		onLogin: () => void;
	} = $props();

	const roles = [
		{ value: 'view', label: 'Can view' },
		{ value: 'edit', label: 'Can edit' }
	] as const;
	const levels = [
		{ value: 'private', label: 'Private', hint: 'Only you and people you share with by email.' },
		{ value: 'view', label: 'Public view', hint: 'Anyone with the page URL reads it.' },
		{ value: 'edit', label: 'Public edit', hint: 'Anyone with the page URL changes it.' }
	] as const;
	type Check = 'checking' | 'found' | 'missing' | 'failed' | 'limited';
	let root: HTMLDivElement;
	let online = $state(typeof navigator === 'undefined' || navigator.onLine);
	let network = new AbortController();
	let values = $state<string[]>([]);
	const checks = new SvelteMap<string, Check>();
	const lookupRequests = new SvelteMap<string, AbortController>();
	let role = $state<PageShareRole>('view');
	let shares = $state<PageShare[]>([]);
	let loading = $state(true);
	let listError = $state('');
	let actionError = $state('');
	let grantBusy = $state(false);
	let pendingRow = $state<string>();
	let menuEmail = $state<string>();
	let menuButton: HTMLButtonElement | undefined;
	let eligible = $derived(
		values.filter((email) => {
			const check = checks.get(email);
			return check === 'found' || check === 'missing';
		})
	);
	let hasInvitations = $derived(values.some((email) => checks.get(email) === 'missing'));
	let inviting = $state(false);
	let lookupLimited = $derived(values.some((email) => checks.get(email) === 'limited'));
	let checksFailed = $derived(
		lookupLimited || values.some((email) => checks.get(email) === 'failed')
	);
	let publicLevel = $state<PublicLevel>('private');
	let levelSaving = $state(false);
	/** The level the owner picked that needs a confirmation before it is applied. */
	let confirmingPublicEdit = $state(false);
	let links = $state<PageLinkKeyRecord[]>([]);
	let newLinkRole = $state<PageShareRole>('view');
	let newLinkLabel = $state('');
	/** Links created in this dialog, with their secret. It is never read back from the server. */
	let createdKeys = $state<Record<string, string>>({});
	let linksLoading = $state(false);
	/** The link settings were read from the server; until then, saving a URL publishes first. */
	let linksLoaded = $state(false);
	let linkBusy = $state<string | null>(null);
	let linkError = $state('');
	let linkNotice = $state('');
	let slugDraft = $state('');
	let savedSlug = $state('');
	let usernameSlug = $state<string | null>(null);
	let slugStatus = $state<'idle' | 'checking' | 'available' | 'taken' | 'failed'>('idle');
	let slugSaving = $state(false);
	let slugError = $state('');
	let slugRequest: AbortController | null = null;
	let fruitCopyBusy = $state(false);
	let checking = $derived(values.some((email) => checks.get(email) === 'checking'));
	let publicUrlReady = $derived(!!usernameSlug && !!savedSlug && slugDraft === savedSlug);

	onMount(() => {
		const initialFocus =
			mode === 'owner'
				? root.querySelector<HTMLElement>('.chip-field input')
				: root.querySelector<HTMLElement>('input, [data-initial-focus] button');
		initialFocus?.focus();
		if (mode === 'owner' && online) {
			void loadList();
			void loadLinkSettings();
		}
		return () => {
			network.abort();
			slugRequest?.abort();
		};
	});

	function canRequest() {
		return mode === 'owner' && online && navigator.onLine && !network.signal.aborted && isCurrent();
	}

	function stillCurrent(signal: AbortSignal) {
		return !signal.aborted && isCurrent();
	}

	function reconnect() {
		online = navigator.onLine;
		if (!canRequest()) return;
		actionError = '';
		void loadList();
		void loadLinkSettings();
		for (const email of values) void lookUp(email);
	}

	function disconnect() {
		online = false;
		network.abort();
		network = new AbortController();
		lookupRequests.clear();
		checks.clear();
		loading = false;
		linksLoading = false;
		slugRequest?.abort();
		grantBusy = false;
		pendingRow = undefined;
		closeMenu();
	}

	function message(error: unknown, fallback: string) {
		return error instanceof Error && ['Error', 'AuthApiError'].includes(error.name)
			? error.message
			: fallback;
	}

	async function loadList() {
		if (!canRequest()) return;
		const { signal } = network;
		listError = '';
		loading = true;
		try {
			const result = isPublished() ? await api.list(pageId, signal) : { shares: [] };
			if (stillCurrent(signal)) shares = result.shares;
		} catch (error) {
			if (stillCurrent(signal)) listError = message(error, 'Could not load who has access.');
		} finally {
			if (stillCurrent(signal)) loading = false;
		}
	}

	async function loadLinkSettings() {
		if (!canRequest()) return;
		if (!isPublished()) {
			slugDraft ||= normalizeSlug(pageTitle);
			return;
		}
		const { signal } = network;
		linksLoading = true;
		linkError = '';
		try {
			const [linkResult, slugResult] = await Promise.all([
				linkApi.listLinks(pageId, signal),
				linkApi.getPageSlug(pageId, signal)
			]);
			if (!stillCurrent(signal)) return;
			publicLevel = linkResult.public ?? 'private';
			links = Array.isArray(linkResult.keys) ? linkResult.keys : [];
			savedSlug = typeof slugResult.slug === 'string' ? slugResult.slug : '';
			usernameSlug = typeof slugResult.username_slug === 'string' ? slugResult.username_slug : null;
			slugDraft = savedSlug || normalizeSlug(pageTitle);
			linksLoaded = true;
			if (slugDraft) void checkSlug(slugDraft);
		} catch (error) {
			if (stillCurrent(signal)) linkError = message(error, 'Could not load link settings.');
		} finally {
			if (stillCurrent(signal)) linksLoading = false;
		}
	}

	/** Radios keep the choice the browser just made; put them back on what the server has. */
	function syncLevelRadios() {
		for (const input of root.querySelectorAll<HTMLInputElement>('input[name="public-level"]')) {
			input.checked = input.value === publicLevel;
		}
	}

	/** Public edit asks first; the radio snaps back until the owner confirms. */
	function askPublicEdit(event: MouseEvent) {
		if (publicLevel === 'edit') return;
		event.preventDefault();
		linkNotice = '';
		linkError = '';
		confirmingPublicEdit = true;
	}

	async function applyLevel(level: PublicLevel) {
		if (!canRequest() || levelSaving || linksLoading) return;
		if (level !== 'private' && !publicUrlReady) {
			linkError = 'Save a page URL below before making this page public.';
			return;
		}
		const { signal } = network;
		levelSaving = true;
		try {
			if (level !== 'private') {
				await publish(signal);
				if (!stillCurrent(signal)) return;
			}
			const result = await linkApi.setPublicLevel(pageId, level, signal);
			if (!stillCurrent(signal)) return;
			publicLevel = result.public;
			confirmingPublicEdit = false;
			linkNotice =
				level === 'private'
					? 'This page is no longer public.'
					: level === 'view'
						? 'Anyone who knows the page URL can now view this page.'
						: 'Anyone who knows the page URL can now edit this page.';
		} catch (error) {
			if (stillCurrent(signal))
				linkError = message(error, 'Could not change who can open this page. Try again.');
		} finally {
			if (stillCurrent(signal)) {
				levelSaving = false;
				await tick();
				syncLevelRadios();
			}
		}
	}

	async function createLink() {
		if (!canRequest() || linkBusy || linksLoading || !publicUrlReady) return;
		const { signal } = network;
		linkBusy = 'create';
		linkError = '';
		linkNotice = '';
		try {
			await publish(signal);
			if (!stillCurrent(signal)) return;
			const result = await linkApi.createLink(pageId, newLinkRole, newLinkLabel.trim(), signal);
			if (!stillCurrent(signal)) return;
			const { key, username_slug, page_slug, ...record } = result;
			links = [...links, record];
			createdKeys = { ...createdKeys, [record.id]: key };
			usernameSlug = username_slug;
			savedSlug = page_slug;
			slugDraft = page_slug;
			newLinkLabel = '';
			try {
				await navigator.clipboard.writeText(urlFor(record.id));
				linkNotice = `Unlisted ${record.role} link copied. This is the only time it is shown; anyone who has it can ${record.role} this page.`;
			} catch {
				linkNotice =
					'Unlisted link created. Copy it from the field below; it is not shown again once this dialog closes.';
			}
		} catch (error) {
			if (stillCurrent(signal))
				linkError = message(error, 'Could not create the unlisted link. Try again.');
		} finally {
			if (stillCurrent(signal)) linkBusy = null;
		}
	}

	async function revokeLink(id: string) {
		if (!canRequest() || linkBusy) return;
		const { signal } = network;
		linkBusy = id;
		linkError = '';
		try {
			await linkApi.revokeLink(pageId, id, signal);
			if (!stillCurrent(signal)) return;
			links = links.filter((item) => item.id !== id);
			delete createdKeys[id];
			createdKeys = { ...createdKeys };
			linkNotice = 'Link revoked. It stops working on its next request.';
		} catch (error) {
			if (stillCurrent(signal)) linkError = message(error, 'Could not revoke the link. Try again.');
		} finally {
			if (stillCurrent(signal)) linkBusy = null;
		}
	}

	function urlFor(id: string) {
		const key = createdKeys[id];
		return key && usernameSlug && savedSlug
			? composeLinkUrl(window.location.origin, usernameSlug, savedSlug, key)
			: '';
	}

	async function checkSlug(value: string) {
		slugRequest?.abort();
		const slug = value.trim();
		if (!slug || !canRequest() || !isPublished()) {
			slugStatus = 'idle';
			return;
		}
		const request = new AbortController();
		slugRequest = request;
		slugStatus = 'checking';
		try {
			const result = await linkApi.checkPageSlug(
				pageId,
				slug,
				AbortSignal.any([network.signal, request.signal])
			);
			if (slugRequest !== request || slugDraft.trim() !== slug) return;
			slugStatus = result.available ? 'available' : 'taken';
		} catch {
			if (slugRequest === request && !request.signal.aborted) slugStatus = 'failed';
		} finally {
			if (slugRequest === request) slugRequest = null;
		}
	}

	async function saveSlug() {
		// A page can reach the server while the dialog is open, before its settings were read.
		const published = isPublished() && linksLoaded;
		if (
			!canRequest() ||
			slugSaving ||
			!slugDraft.trim() ||
			(published && slugStatus !== 'available')
		)
			return;
		const { signal } = network;
		slugSaving = true;
		slugError = '';
		try {
			if (!published) {
				const draft = slugDraft;
				await publish(signal);
				if (!stillCurrent(signal)) return;
				await loadLinkSettings();
				if (!stillCurrent(signal) || !usernameSlug) return;
				slugDraft = draft;
			}
			const result = await linkApi.setPageSlug(pageId, slugDraft, signal);
			if (!stillCurrent(signal)) return;
			savedSlug = result.slug;
			slugDraft = result.slug;
			linkNotice = `Public URL saved: ${usernameSlug ? `/${usernameSlug}/${result.slug}` : `/${result.slug}`}. Previous URLs no longer resolve; unlisted links already shared need to be created again.`;
		} catch (error) {
			if (stillCurrent(signal))
				slugError = message(error, 'That page link is unavailable. Choose another.');
		} finally {
			if (stillCurrent(signal)) slugSaving = false;
		}
	}

	function normalizeSlug(value: string) {
		return value
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-|-$/g, '')
			.slice(0, 64);
	}

	async function copyRecipientLink() {
		if (!linkAccess || fruitCopyBusy) return;
		fruitCopyBusy = true;
		try {
			const rawPath = linkAccess.path.startsWith('/') ? linkAccess.path : `/${linkAccess.path}`;
			const path = rawPath.split('?')[0] ?? rawPath;
			const fragment = linkAccess.key ? `#k=${linkAccess.key}` : '';
			await navigator.clipboard.writeText(`${window.location.origin}${path}${fragment}`);
			linkNotice = 'Edit URL copied. Anyone who has it can edit this page and pass it on.';
		} catch {
			linkError = 'Could not copy the link. Try again.';
		} finally {
			fruitCopyBusy = false;
		}
	}

	async function lookUp(email: string) {
		if (!canRequest() || lookupRequests.has(email)) return;
		const request = new AbortController();
		lookupRequests.set(email, request);
		const signal = AbortSignal.any([network.signal, request.signal]);
		checks.set(email, 'checking');
		try {
			const result = await api.lookup(email, signal);
			if (typeof result?.exists !== 'boolean') throw new Error('Invalid account lookup response.');
			if (stillCurrent(signal)) checks.set(email, result.exists ? 'found' : 'missing');
		} catch (error) {
			if (stillCurrent(signal)) {
				const limited =
					error && typeof error === 'object' && 'status' in error && error.status === 429;
				checks.set(email, limited ? 'limited' : 'failed');
			}
		} finally {
			if (lookupRequests.get(email) === request) lookupRequests.delete(email);
		}
	}

	function addRecipients(emails: string[]) {
		const added = emails.filter((email) => !values.includes(email));
		values = [...values, ...added];
		for (const email of added) void lookUp(email);
	}

	function removeRecipient(email: string) {
		lookupRequests.get(email)?.abort();
		lookupRequests.delete(email);
		values = values.filter((value) => value !== email);
		checks.delete(email);
	}

	function updateShare(share: PageShare) {
		const index = shares.findIndex(({ email }) => email === share.email);
		shares = index < 0 ? [...shares, share] : shares.map((row, i) => (i === index ? share : row));
	}

	async function grantAccess() {
		if (
			!canRequest() ||
			!eligible.length ||
			grantBusy ||
			checking ||
			loading ||
			listError ||
			pendingRow
		)
			return;
		closeMenu();
		grantBusy = true;
		inviting = hasInvitations;
		actionError = '';
		const { signal } = network;
		const recipients = [...eligible];
		const access = role;
		try {
			const wasPublished = isPublished();
			await publish(signal);
			if (!wasPublished && stillCurrent(signal)) void loadLinkSettings();
			for (const email of recipients) {
				if (!stillCurrent(signal) || !canRequest()) return;
				try {
					const { share } =
						checks.get(email) === 'missing'
							? await api.invite(pageId, email, access, signal)
							: await api.grant(pageId, email, access, signal);
					if (!stillCurrent(signal)) return;
					updateShare(share);
					removeRecipient(email);
				} catch (error) {
					if (!stillCurrent(signal)) return;
					if (error && typeof error === 'object' && 'status' in error && error.status === 422) {
						checks.set(email, 'missing');
						actionError = `${email}: No ez account. Select Invite to send an email invitation.`;
					} else {
						actionError = `${email}: ${message(error, 'Could not grant access. Try again.')}`;
						break;
					}
				}
			}
		} catch (error) {
			if (stillCurrent(signal))
				actionError = message(error, 'Could not share this page. Try again.');
		} finally {
			if (stillCurrent(signal)) grantBusy = false;
		}
	}

	async function changeAccess(email: string, access: PageShareRole | null) {
		if (!canRequest() || grantBusy || pendingRow) return;
		const button = menuButton;
		closeMenu();
		const { signal } = network;
		pendingRow = email;
		actionError = '';
		try {
			if (access) {
				const { share } = await api.grant(pageId, email, access, signal);
				if (stillCurrent(signal)) updateShare(share);
			} else {
				await api.remove(pageId, email, signal);
				if (stillCurrent(signal)) shares = shares.filter((share) => share.email !== email);
			}
		} catch (error) {
			if (stillCurrent(signal)) actionError = message(error, 'Could not update access. Try again.');
		} finally {
			if (stillCurrent(signal)) {
				pendingRow = undefined;
				await tick();
				if (stillCurrent(signal) && document.activeElement === document.body) {
					(button?.isConnected ? button : root.querySelector('input'))?.focus();
				}
			}
		}
	}

	function closeMenu(restoreFocus = false) {
		if (restoreFocus) menuButton?.focus();
		menuEmail = undefined;
		menuButton = undefined;
	}

	async function toggleMenu(share: PageShare, button: HTMLButtonElement) {
		if (menuEmail === share.email) return closeMenu();
		menuEmail = share.email;
		menuButton = button;
		await tick();
		if (menuButton !== button) return;
		const menu = button.parentElement?.querySelector('[role="menu"]');
		menu?.scrollIntoView({ block: 'nearest' });
		menu?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.defaultPrevented) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			if (menuEmail) closeMenu(true);
			else onClose();
			return;
		}
		const menu = (event.target as HTMLElement).closest('[role="menu"]');
		if (menu && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
			event.preventDefault();
			const items = [...menu.querySelectorAll<HTMLButtonElement>('button')];
			const index = items.indexOf(document.activeElement as HTMLButtonElement);
			const step = event.key === 'ArrowUp' ? -1 : 1;
			const next =
				event.key === 'Home'
					? 0
					: event.key === 'End'
						? items.length - 1
						: (index + step + items.length) % items.length;
			items[next]?.focus();
			return;
		}
		if (event.key !== 'Tab') return;
		const focusable = Array.from(
			root.querySelectorAll<HTMLElement>(
				'[role="dialog"] :is(button, input):not(:disabled):not([tabindex="-1"])'
			)
		).filter((element) => element.getClientRects().length);
		const index = focusable.indexOf(document.activeElement as HTMLElement);
		if (index === -1 || (event.shiftKey ? index === 0 : index === focusable.length - 1)) {
			event.preventDefault();
			focusable[event.shiftKey ? focusable.length - 1 : 0]?.focus();
		}
	}
</script>

<svelte:window ononline={reconnect} onoffline={disconnect} onkeydown={handleKeydown} />

<div bind:this={root}>
	<Modal title="Share" {onClose}>
		{#if mode === 'signed-out'}
			<p>Log in to share this page.</p>
		{:else if mode === 'recipient'}
			<div class="form">
				{#if linkAccess}
					<section aria-labelledby="link-recipient-heading">
						<h3 id="link-recipient-heading">Shared link</h3>
						<p>
							This link provides {linkAccess.role === 'view' ? 'view-only access' : 'edit access'}.
							{#if linkAccess.role === 'edit'}Anyone with it can edit and pass it on.{/if}
						</p>
						{#if linkAccess.role === 'edit'}
							<Button size="sm" disabled={fruitCopyBusy} onclick={() => void copyRecipientLink()}>
								{fruitCopyBusy ? 'Copying…' : 'Copy edit link'}
							</Button>
						{/if}
					</section>
				{:else}
					<p>Only the owner can manage account sharing for this page.</p>
				{/if}
				{#if linkError}<p class="error" role="alert">{linkError}</p>{/if}
				{#if linkNotice}<p class="status" role="status">{linkNotice}</p>{/if}
			</div>
		{:else}
			<div class="form">
				{#if !online}
					<div class="offline" role="status">
						<p>You're offline. Sharing needs a connection.</p>
						<Button size="sm" onclick={reconnect}>Retry</Button>
					</div>
				{/if}
				<section aria-labelledby="share-links-heading" class="link-section">
					<h3 id="share-links-heading">Share by link</h3>
					<p>
						Public pages open for anyone who knows the page URL, which is not secret. Unlisted links
						add a secret to the URL, so only people you gave one to can open the page.
					</p>
					{#if linksLoading}<p role="status">Loading links…</p>{/if}
					{#if !isPublished()}<p class="status">
							Saving a page URL first saves this page to your account.
						</p>{:else if !usernameSlug && !linksLoading}<p class="status">
							Set a username in Profile before enabling a public page URL.
						</p>{/if}
					<div class="slug-field">
						<label for="page-link-slug">Page URL</label>
						<div class="inline-message">
							<input
								id="page-link-slug"
								value={slugDraft}
								maxlength="96"
								placeholder="my-page"
								disabled={!online || slugSaving || (isPublished() && !usernameSlug)}
								oninput={(event) => {
									slugDraft = event.currentTarget.value;
									slugError = '';
									void checkSlug(slugDraft);
								}}
							/>
							<Button
								size="sm"
								disabled={!online ||
									slugSaving ||
									!slugDraft.trim() ||
									(isPublished() && (slugStatus !== 'available' || slugDraft === savedSlug))}
								onclick={() => void saveSlug()}
							>
								{slugSaving ? 'Saving…' : 'Save URL'}
							</Button>
						</div>
						{#if slugStatus === 'checking'}<p class="status" role="status">
								Checking availability…
							</p>{/if}
						{#if slugStatus === 'available'}<p class="status" role="status">Available</p>{/if}
						{#if slugStatus === 'taken'}<p class="error" role="alert">
								That page URL is already in use for your username.
							</p>{/if}
						{#if slugStatus === 'failed'}<p class="error" role="alert">
								Could not check this page URL. Retry when online.
							</p>{/if}
						{#if slugError}<p class="error" role="alert">{slugError}</p>{/if}
					</div>
					<fieldset class="level-field" disabled={!online || levelSaving || linksLoading}>
						<legend>Who can open this page by its URL</legend>
						{#each levels as option (option.value)}
							<label class="level-option">
								<input
									type="radio"
									name="public-level"
									value={option.value}
									checked={publicLevel === option.value}
									disabled={option.value !== 'private' && !publicUrlReady}
									onclick={option.value === 'edit' ? askPublicEdit : undefined}
									onchange={() => void applyLevel(option.value)}
								/>
								<span><strong>{option.label}</strong> {option.hint}</span>
							</label>
						{/each}
					</fieldset>
					{#if confirmingPublicEdit}
						<div class="confirm" role="alertdialog" aria-labelledby="confirm-public-edit">
							<p id="confirm-public-edit">
								Anyone who knows or guesses this page's URL will be able to change it. For editing
								by only the people you choose, use an unlisted edit link instead.
							</p>
							<div class="confirm-actions">
								<Button size="sm" variant="danger" onclick={() => void applyLevel('edit')}>
									Allow public editing
								</Button>
								<Button
									size="sm"
									onclick={() => {
										confirmingPublicEdit = false;
									}}>Cancel</Button
								>
							</div>
						</div>
					{/if}
					<h4>Unlisted links</h4>
					<div class="new-link">
						<label for="new-link-label">Label</label>
						<input
							id="new-link-label"
							bind:value={newLinkLabel}
							maxlength="48"
							placeholder="For example, Design review"
							disabled={!online || !publicUrlReady || !!linkBusy}
						/>
						<label for="new-link-role">Access</label>
						<select
							id="new-link-role"
							bind:value={newLinkRole}
							disabled={!online || !publicUrlReady || !!linkBusy}
						>
							<option value="view">Can view</option>
							<option value="edit">Can edit</option>
						</select>
						<Button
							size="sm"
							disabled={!online ||
								!publicUrlReady ||
								!!linkBusy ||
								linksLoading ||
								links.length >= 20}
							onclick={() => void createLink()}
						>
							{linkBusy === 'create' ? 'Creating…' : 'Create & copy link'}
						</Button>
					</div>
					{#if links.length >= 20}<p class="status">
							A page can have 20 unlisted links. Revoke one to add another.
						</p>{/if}
					{#each links as item (item.id)}
						<div class="link-row">
							<span>
								<strong>{item.label || 'Unlabeled link'}</strong>
								· {item.role === 'view' ? 'Can view' : 'Can edit'}
							</span>
							<div>
								<Button
									size="sm"
									variant="danger"
									disabled={!online || !!linkBusy}
									onclick={() => void revokeLink(item.id)}
								>
									{linkBusy === item.id ? 'Revoking…' : 'Revoke'}<span class="visually-hidden">
										{item.label || 'unlabeled'} link</span
									>
								</Button>
							</div>
						</div>
						{#if createdKeys[item.id]}<input
								class="generated-link"
								aria-label={`${item.label || 'Unlabeled'} link URL`}
								readonly
								value={urlFor(item.id)}
							/>{:else}<p class="status secret-note">
								The secret is shown only when the link is created. To share it again, revoke it and
								create a new one.
							</p>{/if}
					{/each}
					{#if linkError}<p class="error" role="alert">{linkError}</p>{/if}
					{#if linkNotice}<p class="status" role="status">{linkNotice}</p>{/if}
				</section>
				<div>
					<ChipInput
						{values}
						validate={normalizeRecipient}
						oncommit={addRecipients}
						onremove={removeRecipient}
						chipHint={(email) => (checks.get(email) === 'missing' ? 'No ez account' : undefined)}
						label="Email"
						placeholder="Add an email"
						invalidMessage="Enter a valid email address."
						disabled={grantBusy}
					/>
					{#if checking}<p class="status" role="status">Checking accounts…</p>{/if}
					{#if checksFailed}
						<div class="inline-message">
							<p class="error" role="alert">
								{lookupLimited
									? 'Too many account checks. Wait a moment and try again.'
									: 'Could not check some accounts.'}
							</p>
							<Button
								size="sm"
								disabled={grantBusy}
								onclick={() => {
									for (const email of values) {
										const status = checks.get(email);
										if (status === 'failed' || status === 'limited') void lookUp(email);
									}
								}}>Retry</Button
							>
						</div>
					{/if}
					{#if actionError}<p class="error status" role="alert">{actionError}</p>{/if}
				</div>
				<SegmentedControl
					options={roles}
					bind:value={role}
					ariaLabel="Access level"
					disabled={grantBusy}
				/>
				<section aria-labelledby="share-people-heading">
					<h3 id="share-people-heading">People with access</h3>
					{#if !online}
						<p role="status">Unavailable offline</p>
					{:else if loading}
						<p role="status">Loading…</p>
					{:else if listError}
						<div class="inline-message">
							<p class="error" role="alert">{listError}</p>
							<Button size="sm" onclick={loadList}>Retry</Button>
						</div>
					{:else}
						<ul>
							<li><span>You</span><span>Owner</span></li>
							{#each shares as share (share.email)}
								<li>
									<div class="recipient">
										<span class="recipient-email" title={share.email}>{share.email}</span>
										{#if share.pending}<span class="invite-status">Invited</span>{/if}
									</div>
									<div class="access-menu">
										<button
											class="access-chip"
											type="button"
											aria-label={`${share.role === 'view' ? 'Can view' : 'Can edit'}: ${share.email}`}
											aria-haspopup="menu"
											aria-expanded={menuEmail === share.email}
											disabled={grantBusy || !!pendingRow}
											onclick={(event) => void toggleMenu(share, event.currentTarget)}
											>{pendingRow === share.email
												? 'Saving…'
												: share.role === 'view'
													? 'Can view ▾'
													: 'Can edit ▾'}</button
										>
										{#if menuEmail === share.email}
											<FloatingMenu
												label={`Access for ${share.email}`}
												onDismiss={() => closeMenu()}
												dismissOnEscape={false}
											>
												{#each roles as option (option.value)}
													<button
														type="button"
														role="menuitemradio"
														aria-checked={share.role === option.value}
														onclick={() =>
															share.role === option.value
																? closeMenu(true)
																: void changeAccess(share.email, option.value)}
														>{option.label}{share.role === option.value ? ' ✓' : ''}</button
													>
												{/each}
												<hr />
												<button
													class="remove-access"
													type="button"
													role="menuitem"
													onclick={() => void changeAccess(share.email, null)}>Remove access</button
												>
											</FloatingMenu>
										{/if}
									</div>
								</li>
							{/each}
						</ul>
					{/if}
				</section>
			</div>
		{/if}
		<svelte:fragment slot="actions">
			{#if mode === 'signed-out'}
				<Button onclick={onClose}>Cancel</Button>
				<span data-initial-focus><Button variant="primary" onclick={onLogin}>Login</Button></span>
			{:else if mode === 'recipient'}
				<span data-initial-focus><Button onclick={onClose}>Done</Button></span>
			{:else}
				<Button onclick={onClose}>Done</Button>
				<Button
					variant="primary"
					disabled={!online ||
						!eligible.length ||
						checking ||
						loading ||
						!!listError ||
						grantBusy ||
						!!pendingRow}
					onclick={grantAccess}
				>
					{grantBusy ? (inviting ? 'Inviting…' : 'Sharing…') : hasInvitations ? 'Invite' : 'Share'}
				</Button>
			{/if}
		</svelte:fragment>
	</Modal>
</div>

<style>
	.form {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-3);
	}
	.link-section {
		padding-bottom: var(--space-2);
		border-bottom: 1px solid var(--color-border);
	}
	.link-section > p,
	.slug-field > p {
		margin: var(--space-1) 0;
	}
	.slug-field label {
		display: block;
		margin: var(--space-2) 0 var(--space-1);
		font-size: var(--font-size-sm);
	}
	.slug-field input,
	.generated-link {
		min-width: 0;
		width: 100%;
		box-sizing: border-box;
		padding: var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
	}
	.generated-link {
		margin: 0 0 var(--space-2);
		font-size: var(--font-size-xs);
	}
	.link-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: var(--space-2) 0;
		border-top: 1px solid var(--color-border);
	}
	.level-field {
		margin: var(--space-2) 0;
		padding: 0;
		border: 0;
	}
	.level-field legend {
		margin-bottom: var(--space-1);
		font-size: var(--font-size-sm);
	}
	.level-option {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		padding: var(--space-1) 0;
	}
	.confirm {
		margin: var(--space-2) 0;
		padding: var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
	}
	.confirm-actions {
		display: flex;
		gap: var(--space-2);
	}
	.new-link {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-1);
		margin-bottom: var(--space-2);
	}
	.new-link input,
	.new-link select {
		min-width: 0;
		box-sizing: border-box;
		padding: var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
	}
	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	h4 {
		margin: var(--space-3) 0 var(--space-1);
		font-size: var(--font-size-sm);
	}
	.link-row > div {
		display: flex;
		gap: var(--space-1);
		flex-wrap: wrap;
		justify-content: flex-end;
	}
	.status {
		color: var(--color-muted);
		font-size: var(--font-size-sm);
	}
	.offline,
	.inline-message {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}
	.offline {
		padding: var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
	}
	.error {
		color: var(--color-danger);
		overflow-wrap: anywhere;
	}
	.form p.status {
		margin-top: var(--space-1);
	}
	h3 {
		margin: 0 0 var(--space-2);
		color: var(--color-fg);
		font-size: var(--font-size-sm);
		font-weight: var(--font-weight-normal);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) 0;
		border-top: 1px solid var(--color-border);
	}
	.recipient {
		min-width: 0;
	}
	.invite-status {
		font-size: var(--font-size-xs);
		color: var(--color-muted);
	}
	.recipient-email {
		display: block;
		color: var(--color-fg);
		text-overflow: ellipsis;
		overflow: hidden;
		white-space: nowrap;
	}
	.access-menu {
		position: relative;
		flex: none;
	}
	.access-chip {
		padding: var(--space-1) var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: var(--font-size-sm);
		cursor: pointer;
	}
	.access-chip:hover {
		background: var(--color-hover);
	}
	.access-chip:disabled {
		opacity: 0.55;
		cursor: default;
	}
	hr {
		margin: var(--space-1) 0;
		border: 0;
		border-top: 1px solid var(--color-border);
	}
	.access-menu :global(button.remove-access) {
		color: var(--color-danger);
	}
</style>
