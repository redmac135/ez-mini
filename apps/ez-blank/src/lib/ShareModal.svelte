<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { Button, ChipInput, FloatingMenu, Icon, Modal, SegmentedControl } from '@ez/ui';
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
		{ value: 'private', label: 'Private', note: 'Only people you invite' },
		{ value: 'view', label: 'Public view', note: 'Anyone with the address can read' },
		{ value: 'edit', label: 'Public edit', note: 'Anyone with the address can edit' }
	] as const;
	/** The owner's dialog is an overview that opens one view per way of sharing (issue #74). */
	type View = 'overview' | 'access' | 'confirm-edit' | 'links' | 'people';
	const VIEW_TITLES: Record<View, string> = {
		overview: 'Share',
		access: 'General access',
		'confirm-edit': 'Allow public edit?',
		links: 'Unlisted links',
		people: 'Invite people'
	};
	let view = $state<View>('overview');
	let pageLinkCopied = $state(false);
	let pageLinkTimer: ReturnType<typeof setTimeout> | undefined;
	const SLUG_CHECK_DELAY_MS = 300;
	const COPIED_MS = 1500;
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
	let links = $state<PageLinkKeyRecord[]>([]);
	let newLinkRole = $state<PageShareRole>('view');
	let newLinkLabel = $state('');
	let copiedLinkId = $state<string | null>(null);
	let copiedTimer: ReturnType<typeof setTimeout> | undefined;
	let linkMenuId = $state<string>();
	let linkMenuButton: HTMLButtonElement | undefined;
	let slugTimer: ReturnType<typeof setTimeout> | undefined;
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
	let slugJustSaved = $state(false);
	let slugError = $state('');
	let slugRequest: AbortController | null = null;
	let fruitCopyBusy = $state(false);
	let checking = $derived(values.some((email) => checks.get(email) === 'checking'));
	let publicUrlReady = $derived(!!usernameSlug && !!savedSlug && slugDraft === savedSlug);
	/** An address in the field that isn't the page's yet. Public access waits for its Save. */
	let addressUnsaved = $derived(
		online &&
			!linksLoading &&
			!!slugDraft.trim() &&
			slugDraft !== savedSlug &&
			(!!usernameSlug || !linksLoaded)
	);

	onMount(() => {
		const initialFocus =
			mode === 'owner'
				? root.querySelector<HTMLElement>('.view-card')
				: root.querySelector<HTMLElement>('input, [data-initial-focus] button');
		initialFocus?.focus();
		if (mode === 'owner' && online) {
			void loadList();
			void loadLinkSettings();
		}
		return () => {
			network.abort();
			slugRequest?.abort();
			clearTimeout(slugTimer);
			clearTimeout(copiedTimer);
			clearTimeout(pageLinkTimer);
		};
	});

	/** Opens one view of the owner's dialog and puts the caret in its first field. */
	async function openView(next: 'access' | 'links' | 'people') {
		closeMenu();
		closeLinkMenu();
		view = next;
		await tick();
		const first = root.querySelector<HTMLElement>(
			next === 'people'
				? '.chip-field input'
				: next === 'access'
					? '#page-link-slug:not(:disabled), input[name="public-level"]:checked'
					: '#new-link-label:not(:disabled)'
		);
		first?.focus();
	}

	async function showOverview() {
		const previous = view;
		closeMenu();
		closeLinkMenu();
		view = 'overview';
		await tick();
		root.querySelector<HTMLElement>(`.view-card[data-view="${previous}"]`)?.focus();
	}

	/** Leaves the question about public edit, back to the levels as they are now. */
	async function closeEditConfirm() {
		view = 'access';
		await tick();
		root.querySelector<HTMLElement>('input[name="public-level"]:checked')?.focus();
	}

	function goBack() {
		void (view === 'confirm-edit' ? closeEditConfirm() : showOverview());
	}

	function levelLabel(level: PublicLevel) {
		return levels.find((option) => option.value === level)?.label ?? 'Private';
	}

	function addressNote() {
		if (usernameSlug && savedSlug) return `${usernameSlug}/${savedSlug}`;
		return "Choose this page's address";
	}

	let accessOpen = $derived(publicLevel !== 'private');
	let peopleCount = $derived(`${shares.length} ${shares.length === 1 ? 'person' : 'people'}`);
	/** The page's own address, once it has one. It opens only while the page is public. */
	let pageAddress = $derived(
		usernameSlug && savedSlug ? `${window.location.origin}/${usernameSlug}/${savedSlug}` : ''
	);

	async function copyPageLink() {
		if (!pageAddress) return;
		try {
			await navigator.clipboard.writeText(pageAddress);
			pageLinkCopied = true;
			clearTimeout(pageLinkTimer);
			pageLinkTimer = setTimeout(() => (pageLinkCopied = false), COPIED_MS);
		} catch {
			linkError = 'Could not copy the address. Try again.';
		}
	}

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
		clearTimeout(slugTimer);
		grantBusy = false;
		pendingRow = undefined;
		closeMenu();
		closeLinkMenu();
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
			if (slugDraft && slugDraft !== savedSlug) void checkSlug(slugDraft);
			else slugStatus = 'idle';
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

	/** Public edit asks first, in a view of its own; nothing changes until the owner allows it. */
	async function askPublicEdit(event: MouseEvent) {
		if (publicLevel === 'edit') return;
		event.preventDefault();
		linkNotice = '';
		linkError = '';
		view = 'confirm-edit';
		await tick();
		root.querySelector<HTMLElement>('[data-cancel-edit] button')?.focus();
	}

	async function applyLevel(level: PublicLevel) {
		if (!canRequest() || levelSaving || linksLoading) return;
		if (level !== 'private' && !publicUrlReady) {
			linkError = 'Save a page URL first.';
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
			if (view === 'confirm-edit') void closeEditConfirm();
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
		if (!canRequest() || linkBusy || linksLoading) return;
		const { signal } = network;
		linkBusy = 'create';
		linkError = '';
		linkNotice = '';
		try {
			await publish(signal);
			if (!stillCurrent(signal)) return;
			const record = await linkApi.createLink(pageId, newLinkRole, newLinkLabel.trim(), signal);
			if (!stillCurrent(signal)) return;
			links = [...links, record];
			newLinkLabel = '';
			await copyLink(record);
		} catch (error) {
			if (stillCurrent(signal)) linkError = message(error, 'Could not create the link. Try again.');
		} finally {
			if (stillCurrent(signal)) linkBusy = null;
		}
	}

	async function revokeLink(id: string) {
		if (!canRequest() || linkBusy) return;
		closeLinkMenu();
		const { signal } = network;
		linkBusy = id;
		linkError = '';
		try {
			await linkApi.revokeLink(pageId, id, signal);
			if (!stillCurrent(signal)) return;
			links = links.filter((item) => item.id !== id);
		} catch (error) {
			if (stillCurrent(signal)) linkError = message(error, 'Could not revoke the link. Try again.');
		} finally {
			if (stillCurrent(signal)) linkBusy = null;
		}
	}

	/** View and edit swap at once: the owner can only mean the other one. */
	async function toggleLinkRole(item: PageLinkKeyRecord) {
		if (!canRequest() || linkBusy) return;
		closeLinkMenu();
		const role = item.role === 'view' ? 'edit' : 'view';
		const { signal } = network;
		linkBusy = item.id;
		linkError = '';
		try {
			await linkApi.setLinkRole(pageId, item.id, role, signal);
			if (!stillCurrent(signal)) return;
			links = links.map((entry) => (entry.id === item.id ? { ...entry, role } : entry));
		} catch (error) {
			if (stillCurrent(signal)) linkError = message(error, 'Could not change access. Try again.');
		} finally {
			if (stillCurrent(signal)) linkBusy = null;
		}
	}

	function urlFor(item: PageLinkKeyRecord) {
		return composeLinkUrl(window.location.origin, item.key);
	}

	async function copyLink(item: PageLinkKeyRecord) {
		try {
			await navigator.clipboard.writeText(urlFor(item));
			copiedLinkId = item.id;
			clearTimeout(copiedTimer);
			copiedTimer = setTimeout(() => (copiedLinkId = null), COPIED_MS);
		} catch {
			linkError = 'Could not copy the link. Select it and copy by hand.';
		}
	}

	function closeLinkMenu(restoreFocus = false) {
		if (restoreFocus) linkMenuButton?.focus();
		linkMenuId = undefined;
		linkMenuButton = undefined;
	}

	async function toggleLinkMenu(id: string, button: HTMLButtonElement) {
		if (linkMenuId === id) return closeLinkMenu();
		linkMenuId = id;
		linkMenuButton = button;
		await tick();
		button.parentElement?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
	}

	/** The checks run after typing stops, so each keystroke does not cost a request. */
	function scheduleSlugCheck(value: string) {
		slugRequest?.abort();
		clearTimeout(slugTimer);
		slugStatus = 'idle';
		slugJustSaved = false;
		if (!value.trim() || value === savedSlug) return;
		slugTimer = setTimeout(() => void checkSlug(value), SLUG_CHECK_DELAY_MS);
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

	/**
	 * Published, as far as the link settings this dialog has read go. A page can reach the
	 * server while the dialog is open, before its settings were read; until then it is treated
	 * as unpublished, so Save publishes it and reads them.
	 */
	function knownPublished() {
		return isPublished() && linksLoaded;
	}

	async function saveSlug() {
		const published = knownPublished();
		if (
			!canRequest() ||
			slugSaving ||
			!slugDraft.trim() ||
			(published && (slugStatus === 'taken' || slugDraft === savedSlug))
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
			slugRequest?.abort();
			slugStatus = 'idle';
			slugJustSaved = true;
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
			const fragment = linkAccess.key ? `#${linkAccess.key}` : '';
			await navigator.clipboard.writeText(`${window.location.origin}${path}${fragment}`);
			linkNotice = 'Edit URL copied';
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
			if (linkMenuId) closeLinkMenu(true);
			else if (menuEmail) closeMenu(true);
			else if (mode === 'owner' && view !== 'overview') goBack();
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

{#snippet offlineNotice()}
	{#if !online}
		<div class="offline" role="status">
			<p>You're offline. Sharing needs a connection.</p>
			<Button size="sm" onclick={reconnect}>Retry</Button>
		</div>
	{/if}
{/snippet}

{#snippet linkMessages()}
	{#if linkError}<p class="error" role="alert">{linkError}</p>{/if}
	{#if linkNotice}<p class="status" role="status">{linkNotice}</p>{/if}
{/snippet}

<div bind:this={root}>
	<Modal
		title={mode === 'owner' ? VIEW_TITLES[view] : 'Share'}
		{onClose}
		onBack={mode === 'owner' && view !== 'overview' ? goBack : null}
		backLabel={view === 'confirm-edit' ? 'Back to General access' : 'Back to Share'}
		closeButton={mode === 'owner'}
	>
		{#if mode === 'signed-out'}
			<p>Log in to share this page.</p>
		{:else if mode === 'recipient'}
			<div class="form">
				{#if linkAccess}
					<section aria-labelledby="link-recipient-heading">
						<h3 id="link-recipient-heading">Shared link</h3>
						<p>{linkAccess.role === 'view' ? 'View access' : 'Edit access'}</p>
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
		{:else if view === 'overview'}
			<div class="form">
				{@render offlineNotice()}
				<div class="views">
					<button
						type="button"
						class="view-card"
						data-view="access"
						onclick={() => void openView('access')}
					>
						<span class="view-icon" class:on={accessOpen}><Icon name="globe" /></span>
						<span class="view-text">
							<span class="view-title">General access</span>
							<span class="view-note">{addressNote()}</span>
						</span>
						<span class="badge">{levelLabel(publicLevel)}</span>
						<Icon name="chevron-right" />
					</button>
					<button
						type="button"
						class="view-card"
						data-view="links"
						onclick={() => void openView('links')}
					>
						<span class="view-icon"><Icon name="link" /></span>
						<span class="view-text">
							<span class="view-title">Unlisted links</span>
							<span class="view-note">Private links you can turn off</span>
						</span>
						<span class="badge">{links.length} active</span>
						<Icon name="chevron-right" />
					</button>
					<button
						type="button"
						class="view-card"
						data-view="people"
						onclick={() => void openView('people')}
					>
						<span class="view-icon"><Icon name="users" /></span>
						<span class="view-text">
							<span class="view-title">Invite people</span>
							<span class="view-note">Access by email</span>
						</span>
						<span class="badge">{peopleCount}</span>
						<Icon name="chevron-right" />
					</button>
				</div>
				{#if listError}<p class="error" role="alert">{listError}</p>{/if}
				{@render linkMessages()}
			</div>
		{:else if view === 'access'}
			<div class="form">
				{@render offlineNotice()}
				<section class="link-section">
					<p class="group-label">Page address</p>
					<div class="slug-field">
						<label for="page-link-slug" class="url-label">
							<span class="url-prefix">{window.location.host}/{usernameSlug ?? '…'}/</span>
						</label>
						<div class="inline-message">
							<input
								id="page-link-slug"
								class:unsaved={addressUnsaved}
								value={slugDraft}
								maxlength="96"
								placeholder="my-page"
								disabled={!online || slugSaving || (knownPublished() && !usernameSlug)}
								oninput={(event) => {
									slugDraft = event.currentTarget.value;
									slugError = '';
									scheduleSlugCheck(slugDraft);
								}}
							/>
							<Button
								size="sm"
								variant={addressUnsaved ? 'primary' : 'ghost'}
								disabled={!online ||
									slugSaving ||
									!slugDraft.trim() ||
									(knownPublished() && (slugStatus === 'taken' || slugDraft === savedSlug))}
								onclick={() => void saveSlug()}
							>
								{slugSaving ? 'Saving…' : 'Save'}
							</Button>
						</div>
						{#if knownPublished() && !usernameSlug && !linksLoading}<p class="status">
								Set a username in Profile first.
							</p>{/if}
						{#if slugError}<p class="error" role="alert">{slugError}</p>
						{:else if slugStatus === 'taken'}<p class="error" role="alert">Address unavailable</p>
						{:else if slugStatus === 'failed'}<p class="error" role="alert">
								Could not check this address
							</p>
						{:else if slugJustSaved && slugDraft === savedSlug}<p class="saved" role="status">
								Address saved
							</p>
						{:else if slugStatus === 'checking'}<p class="status" role="status">Checking…</p>
						{:else if slugStatus === 'available'}<p class="status" role="status">Available</p>{/if}
					</div>
					<fieldset class="level-field" disabled={!online || levelSaving || linksLoading}>
						<legend class="group-label">Who can open this page</legend>
						{#if addressUnsaved}
							<p class="save-first" id="save-address-first">
								{accessOpen
									? 'Save the new address to change this.'
									: 'Save the address to make this page public.'}
							</p>
						{/if}
						{#each levels as option (option.value)}
							<label class="level-option" class:selected={publicLevel === option.value}>
								<input
									type="radio"
									name="public-level"
									value={option.value}
									checked={publicLevel === option.value}
									disabled={option.value !== 'private' && !publicUrlReady}
									aria-describedby={addressUnsaved && option.value !== 'private'
										? `level-${option.value}-note save-address-first`
										: `level-${option.value}-note`}
									onclick={option.value === 'edit'
										? (event) => void askPublicEdit(event)
										: undefined}
									onchange={() => void applyLevel(option.value)}
								/>
								<span class="level-text">
									<span class="level-name">{option.label}</span>
									<span class="level-note" id={`level-${option.value}-note`} aria-hidden="true"
										>{option.note}</span
									>
								</span>
							</label>
						{/each}
					</fieldset>
				</section>
				{@render linkMessages()}
			</div>
		{:else if view === 'confirm-edit'}
			<div class="form confirm-edit">
				{@render offlineNotice()}
				<p>
					Anyone with this address can change or erase what's on the page, even without an account.
				</p>
				<p class="confirm-address">{pageAddress.replace(/^https?:\/\//, '')}</p>
				<p>You can make the page private again at any time.</p>
				{@render linkMessages()}
			</div>
		{:else if view === 'links'}
			<div class="form">
				{@render offlineNotice()}
				<section class="link-section" aria-label="Unlisted links">
					<div class="new-link">
						<label for="new-link-label">Label</label>
						<input
							id="new-link-label"
							bind:value={newLinkLabel}
							maxlength="48"
							disabled={!online || !!linkBusy}
						/>
						<label for="new-link-role">Access</label>
						<select id="new-link-role" bind:value={newLinkRole} disabled={!online || !!linkBusy}>
							<option value="view">Can view</option>
							<option value="edit">Can edit</option>
						</select>
						<Button
							size="sm"
							disabled={!online || !!linkBusy || linksLoading || links.length >= 20}
							onclick={() => void createLink()}
						>
							{linkBusy === 'create' ? 'Creating…' : 'Create & copy link'}
						</Button>
					</div>
					<h4 class="group-label">Active links ({links.length})</h4>
					{#each links as item (item.id)}
						<div class="link-row">
							<span class="link-name">
								<svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
									{#if item.role === 'view'}
										<path d="M1 8s2.5-4.5 7-4.5S15 8 15 8s-2.5 4.5-7 4.5S1 8 1 8z" />
										<circle cx="8" cy="8" r="2" />
									{:else}
										<path d="M2 14l.8-3.2L11 2.6a1.4 1.4 0 012 2L4.8 13.2z" />
									{/if}
								</svg>
								<span class="visually-hidden"
									>{item.role === 'view' ? 'Can view' : 'Can edit'}:</span
								>
								<span class="link-label">{item.label || 'Unlabeled'}</span>
							</span>
							<div class="access-menu">
								<button
									type="button"
									class="icon-button"
									aria-label={`Options for ${item.label || 'Unlabeled'}`}
									aria-haspopup="menu"
									aria-expanded={linkMenuId === item.id}
									disabled={!online || !!linkBusy}
									onclick={(event) => void toggleLinkMenu(item.id, event.currentTarget)}
								>
									<svg class="icon filled" viewBox="0 0 16 16" aria-hidden="true">
										<circle cx="8" cy="3" r="1.3" />
										<circle cx="8" cy="8" r="1.3" />
										<circle cx="8" cy="13" r="1.3" />
									</svg>
								</button>
								{#if linkMenuId === item.id}
									<FloatingMenu
										label={`Options for ${item.label || 'Unlabeled'}`}
										onDismiss={() => closeLinkMenu()}
										dismissOnEscape={false}
									>
										<button type="button" role="menuitem" onclick={() => void toggleLinkRole(item)}
											>Change access</button
										>
										<button
											class="remove-access"
											type="button"
											role="menuitem"
											onclick={() => void revokeLink(item.id)}>Revoke</button
										>
									</FloatingMenu>
								{/if}
							</div>
						</div>
						<div class="url-field">
							<input
								aria-label={`${item.label || 'Unlabeled'} link URL`}
								readonly
								value={urlFor(item)}
								onfocus={(event) => event.currentTarget.select()}
								onclick={(event) => event.currentTarget.select()}
							/>
							<button
								type="button"
								class="icon-button"
								aria-label={`Copy URL for ${item.label || 'Unlabeled'}`}
								onclick={() => void copyLink(item)}
							>
								<svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
									{#if copiedLinkId === item.id}
										<path d="M3 8.5l3.2 3.2L13 4.8" />
									{:else}
										<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
										<path d="M10.5 5.5v-2a1 1 0 00-1-1h-6a1 1 0 00-1 1v6a1 1 0 001 1h2" />
									{/if}
								</svg>
							</button>
						</div>
					{/each}
					{#if linksLoading}<p class="status" role="status">Loading…</p>{/if}
				</section>
				{@render linkMessages()}
			</div>
		{:else}
			<div class="form">
				{@render offlineNotice()}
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
			{:else if view === 'confirm-edit'}
				<span data-cancel-edit>
					<Button disabled={levelSaving} onclick={() => void closeEditConfirm()}>Cancel</Button>
				</span>
				<Button
					variant="danger"
					disabled={!online || levelSaving}
					onclick={() => void applyLevel('edit')}
				>
					{levelSaving ? 'Allowing…' : 'Allow public edit'}
				</Button>
			{:else if view !== 'people'}
				{#if view === 'access' && accessOpen && publicUrlReady}
					<!-- Copies the address in the field above. A private page has nobody to give it to. -->
					<span class="copy-page-link">
						<Button onclick={() => void copyPageLink()}
							><Icon name="copy" />{pageLinkCopied ? 'Copied' : 'Copy address'}</Button
						>
					</span>
				{/if}
				<Button onclick={onClose}>Done</Button>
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
	}
	.views {
		display: grid;
		gap: var(--space-2);
	}
	.view-card {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.view-card:hover,
	.view-card:focus-visible {
		background-color: var(--color-hover);
	}
	.view-card > :global(svg) {
		flex: none;
		color: var(--color-muted);
	}
	.view-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 2rem;
		height: 2rem;
		flex: none;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-1);
		color: var(--color-muted);
	}
	.view-icon.on {
		border-color: var(--color-fg);
		background: var(--color-fg);
		color: var(--color-bg);
	}
	.view-text {
		display: grid;
		flex: 1;
		min-width: 0;
		gap: var(--space-1);
	}
	.view-title {
		color: var(--color-fg);
	}
	.badge {
		flex: none;
		padding: 0 var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		color: var(--color-muted);
		font-size: var(--font-size-xs);
	}
	.view-note {
		overflow: hidden;
		color: var(--color-muted);
		font-size: var(--font-size-sm);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.group-label {
		margin: 0 0 var(--space-1);
		color: var(--color-muted);
		font-size: var(--font-size-sm);
	}
	.copy-page-link :global(button) {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
	}
	.copy-page-link {
		margin-right: auto;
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
	.url-field input {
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
	/* An address still to be saved stands out, with its Save, from what waits for it. */
	.slug-field input.unsaved {
		border-color: var(--color-fg);
	}
	.url-prefix {
		color: var(--color-muted);
		font-size: var(--font-size-sm);
		overflow-wrap: anywhere;
	}
	.saved {
		margin: var(--space-1) 0;
		color: #2e9e5b;
		font-size: var(--font-size-sm);
	}
	.link-row {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) 0;
		border-top: 1px solid var(--color-border);
	}
	.link-name {
		display: flex;
		flex: 1;
		min-width: 0;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1) 0;
	}
	.link-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.icon {
		width: 1rem;
		height: 1rem;
		flex: none;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.4;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.icon.filled {
		fill: currentColor;
		stroke: none;
	}
	.icon-button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-1);
		border: 0;
		border-radius: var(--radius-2);
		background: transparent;
		color: var(--color-muted);
		cursor: pointer;
	}
	.icon-button:hover:not(:disabled) {
		background: var(--color-hover);
		color: var(--color-fg);
	}
	.icon-button:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.url-field {
		position: relative;
		margin: 0 0 var(--space-2);
	}
	.url-field input {
		padding-right: 2.25rem;
		font-size: var(--font-size-xs);
	}
	.url-field .icon-button {
		position: absolute;
		top: 50%;
		right: var(--space-1);
		transform: translateY(-50%);
	}
	.level-field {
		margin: var(--space-4) 0 var(--space-2);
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
		margin-bottom: var(--space-2);
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		cursor: pointer;
	}
	.level-option.selected {
		border-color: var(--color-fg);
		box-shadow: inset 0 0 0 1px var(--color-fg);
	}
	.level-option:has(input:disabled) {
		cursor: default;
		opacity: 0.6;
	}
	.level-text {
		display: grid;
		gap: var(--space-1);
	}
	.level-name {
		color: var(--color-fg);
	}
	.level-note {
		color: var(--color-muted);
		font-size: var(--font-size-sm);
	}
	.confirm-edit {
		padding-block: var(--space-2);
	}
	.confirm-address {
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		color: var(--color-fg);
		overflow-wrap: anywhere;
	}
	.save-first {
		padding: var(--space-1) 0 var(--space-3);
		color: var(--color-fg);
		font-size: var(--font-size-sm);
	}
	.new-link {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-1);
		margin-bottom: var(--space-3);
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-hover);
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
