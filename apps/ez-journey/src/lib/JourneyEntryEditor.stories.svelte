<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import JourneyEntryEditor from './JourneyEntryEditor.svelte';
	import type { JourneyEntry } from './journey';

	const { Story } = defineMeta({
		title: 'Apps/Journey/Entry Editor',
		component: JourneyEntryEditor,
		parameters: { layout: 'fullscreen' }
	});

	const entry: JourneyEntry = {
		id: 'walk',
		text: 'Took a quiet walk after lunch and noticed the first leaves turning gold.\n\nI want to remember how calm that felt.',
		createdAt: '2026-10-14T12:35:00.000Z',
		updatedAt: '2026-10-15T01:20:00.000Z'
	};
	const sourceBounds = { top: 260, left: 300, width: 600, height: 170 };
	const editorState = {
		text: entry.text,
		selectionStart: entry.text.length,
		selectionEnd: entry.text.length
	};
</script>

<Story
	name="Expanding a timeline entry"
	args={{
		entry,
		sourceBounds,
		editorState,
		day: '2026-10-14',
		today: '2026-10-15',
		place: { name: 'Trinity Bellwoods Park', placeId: null }
	}}
/>

<Story
	name="A new entry, placed where you are"
	args={{
		entry: null,
		sourceBounds,
		editorState: { text: '', selectionStart: 0, selectionEnd: 0 },
		day: '2026-10-15',
		today: '2026-10-15',
		place: { name: 'Toronto', placeId: null },
		placeAuto: true
	}}
/>

<Story
	name="A new entry, your location not found"
	args={{
		entry: null,
		sourceBounds,
		editorState: { text: '', selectionStart: 0, selectionEnd: 0 },
		day: '2026-10-15',
		today: '2026-10-15',
		locateStatus: 'unavailable'
	}}
/>
