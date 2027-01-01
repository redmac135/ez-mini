<script lang="ts">
	import { MAX_TEXT_LENGTH, type Issue } from '../distance/document.ts';

	let {
		text,
		issues,
		summary,
		onInput,
		onCopy,
		onTidy
	}: {
		text: string;
		issues: Issue[];
		/** People, ties and groups, in a few words. */
		summary: string;
		onInput: (text: string) => void;
		onCopy: () => void;
		onTidy: () => void;
	} = $props();

	let area: HTMLTextAreaElement | undefined = $state();

	/** Puts the cursor at the start of a line, so a note about it can be fixed straight away. */
	function goTo(line: number) {
		if (!area) return;
		const at =
			text
				.split('\n')
				.slice(0, line - 1)
				.join('\n').length + (line > 1 ? 1 : 0);
		area.focus();
		area.setSelectionRange(at, at);
	}
</script>

<section class="pane" aria-label="Text">
	<label class="visually-hidden" for="page-text">Who is close to whom</label>
	<textarea
		id="page-text"
		bind:this={area}
		value={text}
		maxlength={MAX_TEXT_LENGTH}
		spellcheck="false"
		autocomplete="off"
		autocapitalize="words"
		wrap="off"
		oninput={(event) => onInput(event.currentTarget.value)}
	></textarea>
	{#if issues.length}
		<ul class="issues" aria-label="Lines to fix">
			{#each issues.slice(0, 4) as issue (issue.line)}
				<li>
					<button type="button" class="dt-text-button" onclick={() => goTo(issue.line)}>
						Line {issue.line}: {issue.message}
					</button>
				</li>
			{/each}
			{#if issues.length > 4}<li class="dt-muted">and {issues.length - 4} more</li>{/if}
		</ul>
	{/if}
	<footer>
		<span class="dt-muted">{summary}</span>
		<span class="actions">
			<button type="button" class="dt-text-button" onclick={onTidy}>Tidy</button>
			<button type="button" class="dt-text-button" onclick={onCopy}>Copy</button>
		</span>
	</footer>
</section>

<style>
	.pane {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		box-sizing: border-box;
	}

	textarea {
		flex: 1;
		min-height: 0;
		box-sizing: border-box;
		width: 100%;
		margin: 0;
		padding: var(--space-4);
		border: 0;
		background: transparent;
		color: var(--color-fg);
		/* How close two people are is a count of dashes, which monospace keeps apart. */
		font-family: var(--font-family-mono);
		font-size: var(--font-size-lg);
		line-height: 1.7;
		resize: none;
		tab-size: 2;
	}

	textarea:focus {
		outline: none;
	}

	.issues {
		margin: 0;
		padding: var(--space-1) var(--space-3);
		border-top: 1px solid var(--color-border);
		list-style: none;
		font-size: var(--font-size-sm);
	}

	.issues .dt-text-button {
		color: var(--color-warning);
		text-align: left;
	}

	footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-2) var(--space-1) var(--space-4);
		border-top: 1px solid var(--color-border);
		font-size: var(--font-size-sm);
	}

	.actions {
		display: flex;
		gap: var(--space-1);
	}

	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
	}
</style>
