<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect } from 'storybook/test';
	import Editor from './Editor.svelte';
	const { Story } = defineMeta({ title: 'Editor/Editor', component: Editor });
	const initialState = {
		text: '# A quiet writing space\n\nStart typing, make a list, or add `inline code`.',
		selectionStart: 0,
		selectionEnd: 0
	};

	const LONG_PASTE_LINES = 100_000;

	/** Puts the caret at the end of the editor's last line. */
	function caretAtEnd(editor: HTMLElement) {
		const last = editor.lastElementChild ?? editor;
		const walker = document.createTreeWalker(last, NodeFilter.SHOW_TEXT);
		let node: Node | null = null;
		for (let next = walker.nextNode(); next; next = walker.nextNode()) node = next;
		const selection = window.getSelection()!;
		if (node) selection.collapse(node, (node as Text).length);
		else selection.collapse(last, last.childNodes.length);
	}

	const nextFrame = () =>
		new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

	/**
	 * Pastes a 100,000-line block and types after it, timing the editor's own work for each and
	 * the time to the next drawn frame. The numbers go to the test log as a notice.
	 */
	async function timeLongPaste(canvasElement: HTMLElement) {
		const editor = canvasElement.querySelector<HTMLElement>('[role="textbox"]')!;
		editor.focus();
		caretAtEnd(editor);
		const lines = Array.from(
			{ length: LONG_PASTE_LINES },
			(_, index) => `${index + 1}. line ${index} with **some** words`
		).join('\n');
		const data = new DataTransfer();
		data.setData('text/plain', `\n${lines}`);
		let started = performance.now();
		editor.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
		);
		const paste = performance.now() - started;
		await nextFrame();
		const pasteFrame = performance.now() - started;

		const keys = 20;
		let typing = 0;
		let typingFrame = 0;
		for (let index = 0; index < keys; index += 1) {
			caretAtEnd(editor);
			started = performance.now();
			editor.dispatchEvent(
				new InputEvent('beforeinput', {
					inputType: 'insertText',
					data: 'y',
					bubbles: true,
					cancelable: true
				})
			);
			typing += performance.now() - started;
			await nextFrame();
			typingFrame += performance.now() - started;
		}
		const count = editor.querySelectorAll('.line').length;
		console.log(
			`::notice title=Editor timing::${LONG_PASTE_LINES.toLocaleString('en')}-line paste ` +
				`${paste.toFixed(0)} ms (${pasteFrame.toFixed(0)} ms to the next frame); a keystroke after it ` +
				`${(typing / keys).toFixed(1)} ms (${(typingFrame / keys).toFixed(1)} ms to the next frame); ` +
				`${count} lines drawn`
		);
		return { count, text: editor.lastElementChild?.textContent ?? '' };
	}
</script>

<Story name="Editor with formatted content" args={{ initialState }}>
	{#snippet template(args)}<div class="editor-frame"><Editor {...args} /></div>{/snippet}
</Story>

<Story
	name="Pasting a 100,000-line block"
	args={{ initialState }}
	play={async ({ canvasElement }) => {
		const result = await timeLongPaste(canvasElement);
		await expect(result.count).toBe(3 + LONG_PASTE_LINES);
		await expect(result.text.endsWith('words' + 'y'.repeat(20))).toBe(true);
	}}
>
	{#snippet template(args)}<div class="editor-frame"><Editor {...args} /></div>{/snippet}
</Story>

<style>
	.editor-frame {
		width: min(48rem, 90vw);
		min-height: 28rem;
		border: 1px solid var(--color-border);
		color: var(--color-fg);
		font-family: var(--font-family-mono);
	}
</style>
