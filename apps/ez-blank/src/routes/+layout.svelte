<script lang="ts">
	import '@ez/design/tokens.css';
	import '@ez/design/roboto-mono.css';
	import robotoMonoLatin from '@ez/design/fonts/roboto-mono-latin.woff2?url';
	import { NATIVE } from '$lib/native';
	import { onMount } from 'svelte';
	import { APP_UPDATED_NOTICE_EVENT, queueAppUpdatedNotice } from '$lib/pwa-update-notice';

	let { children } = $props();

	onMount(() => {
		if (NATIVE || !navigator.serviceWorker?.controller) {
			return;
		}

		function handleControllerChange() {
			try {
				queueAppUpdatedNotice();
				window.dispatchEvent(new CustomEvent(APP_UPDATED_NOTICE_EVENT));
			} catch (error) {
				void error;
			}
		}

		navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);

		return () => {
			navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
		};
	});
</script>

<svelte:head>
	<title>blank</title>
	<!-- Asked for with the page itself, so text is first drawn in its own font. -->
	<link rel="preload" href={robotoMonoLatin} as="font" type="font/woff2" crossorigin="anonymous" />
</svelte:head>

{@render children()}
