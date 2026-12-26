<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { Icon } from '@ez/ui';
	import {
		calendarKeyDay,
		calendarYearRangeStart,
		calendarYears,
		journeyDateKey,
		journeyDayLabel,
		moveCalendarDate,
		type JourneyCalendarView
	} from './journey/navigation';

	/**
	 * A month of days to pick from, with the month and year above it to jump further. The one
	 * calendar in journey: the top bar's and the day chip's both hold it. Arrow keys move by a day
	 * or a week, Home and End within the week, Page Up and Page Down by a month, or a year with
	 * Shift. Its rows are `--day-height` tall.
	 */
	let {
		selected,
		today,
		max = '9999-12-31',
		dots,
		onSelect
	}: {
		/** `YYYY-MM-DD`, as are the other days. */
		selected: string;
		today: string;
		/** The last day that can be picked. */
		max?: string;
		/** How many dots go under a day; none leaves out their room too. */
		dots?: Map<string, number>;
		onSelect: (day: string) => void;
	} = $props();

	const monthNames = [
		'Jan',
		'Feb',
		'Mar',
		'Apr',
		'May',
		'Jun',
		'Jul',
		'Aug',
		'Sep',
		'Oct',
		'Nov',
		'Dec'
	];
	const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

	let root: HTMLElement;
	let view = $state<JourneyCalendarView>('day');
	/** The day the keyboard is on. */
	let current = $state(untrack(() => (selected > max ? max : selected)));
	let shown = $state(untrack(() => atNoon(current)));

	const year = $derived(shown.getFullYear());
	const month = $derived(shown.getMonth());
	const weeks = $derived.by(() => {
		const before = new Date(year, month, 1).getDay();
		const count = new Date(year, month + 1, 0).getDate();
		return Array.from({ length: Math.ceil((before + count) / 7) }, (_, week) =>
			Array.from({ length: 7 }, (_, weekday) => {
				const date = new Date(year, month, week * 7 + weekday - before + 1);
				return {
					key: journeyDateKey(date),
					number: date.getDate(),
					outside: date.getMonth() !== month
				};
			})
		);
	});
	/** Tab reaches one day: the keyboard's, or the 1st of a month it isn't in. */
	const tabStop = $derived(
		weeks.flat().some((day) => day.key === current) ? current : firstOf(year, month)
	);
	/** Nothing past what is on screen can be picked. */
	const atEnd = $derived(
		(view === 'day'
			? firstOf(year, month + 1)
			: firstOf(view === 'month' ? year + 1 : calendarYearRangeStart(year) + 12, 0)) > max
	);

	/** One item per dot under a day. */
	function dotsFor(day: string) {
		return Array.from({ length: dots?.get(day) ?? 0 }, (_, index) => index);
	}

	function atNoon(day: string) {
		return new Date(`${day}T12:00:00`);
	}

	function firstOf(year: number, month: number) {
		return journeyDateKey(new Date(year, month, 1));
	}

	function show(date: Date) {
		shown = journeyDateKey(date) > max ? atNoon(max) : date;
	}

	function move(amount: number) {
		if (amount > 0 && atEnd) return;
		show(moveCalendarDate(shown, view, amount));
	}

	/** Puts the keyboard on the calendar's day. */
	export function focus() {
		root.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
	}

	async function pickMonth(index: number) {
		show(new Date(year, index, 1));
		view = 'day';
		await tick();
		focus();
	}

	async function pickYear(picked: number) {
		show(new Date(picked, month, 1));
		view = 'month';
		await tick();
		root.querySelector<HTMLElement>('.months .selected')?.focus();
	}

	async function handleDayKey(event: KeyboardEvent, day: string) {
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		const next = calendarKeyDay(day, event.key, event.shiftKey);
		if (!next) return;
		event.preventDefault();
		current = next > max ? max : next;
		show(atNoon(current));
		await tick();
		root.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
	}
</script>

<div class="date-picker" bind:this={root}>
	<header>
		<div class="labels" aria-live="polite">
			<button type="button" onclick={() => (view = 'month')}>{monthNames[month]}</button><button
				type="button"
				onclick={() => (view = 'year')}>{year}</button
			>
		</div>
		<div class="arrows">
			<button type="button" aria-label="Previous" onclick={() => move(-1)}
				><Icon name="chevron-left" /></button
			><button type="button" aria-label="Next" aria-disabled={atEnd} onclick={() => move(1)}
				><Icon name="chevron-right" /></button
			>
		</div>
	</header>
	{#if view === 'day'}
		<table role="grid" aria-label={`${monthNames[month]} ${year}`}>
			<thead>
				<tr>
					{#each weekdays as weekday (weekday)}<th scope="col" abbr={weekday}>{weekday[0]}</th
						>{/each}
				</tr>
			</thead>
			<tbody>
				{#each weeks as week (week[0].key)}
					<tr>
						{#each week as day (day.key)}
							<td role="gridcell" aria-selected={day.key === selected}>
								<button
									type="button"
									class="day"
									class:outside={day.outside}
									class:selected={day.key === selected}
									class:today={day.key === today}
									data-date={day.key}
									aria-label={journeyDayLabel(day.key)}
									aria-current={day.key === today ? 'date' : undefined}
									tabindex={day.key === tabStop ? 0 : -1}
									disabled={day.key > max}
									onclick={() => onSelect(day.key)}
									onkeydown={(event) => void handleDayKey(event, day.key)}
									>{day.number}{#if dots}<span class="dots" aria-hidden="true"
											>{#each dotsFor(day.key) as dot (dot)}<i></i>{/each}</span
										>{/if}</button
								>
							</td>
						{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	{:else if view === 'month'}
		<div class="months">
			{#each monthNames as name, index (name)}<button
					type="button"
					class:selected={index === month}
					disabled={firstOf(year, index) > max}
					onclick={() => void pickMonth(index)}>{name}</button
				>{/each}
		</div>
	{:else}
		<div class="months">
			{#each calendarYears(year) as option (option)}<button
					type="button"
					class:selected={option === year}
					disabled={firstOf(option, 0) > max}
					onclick={() => void pickYear(option)}>{option}</button
				>{/each}
		</div>
	{/if}
</div>

<style>
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: var(--space-3);
	}

	/* Naming the div makes these outrank the shared menu's own button style. */
	div.date-picker button {
		padding: 0;
		border: 0;
		border-radius: var(--radius-1);
		background: none;
		color: inherit;
		font: inherit;
		text-align: center;
		cursor: pointer;
	}

	div.date-picker button:hover {
		background: color-mix(in srgb, var(--color-fg) 8%, transparent);
	}

	/* Over the day beside it. */
	div.date-picker button:focus-visible {
		position: relative;
		outline: 2px solid var(--color-fg);
		outline-offset: 1px;
	}

	.labels,
	.arrows {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.date-picker .labels button {
		padding: 0.35rem;
	}

	.date-picker .arrows button {
		display: grid;
		place-items: center;
		width: 2rem;
		height: 2rem;
	}

	.arrows :global(svg) {
		width: 1rem;
		height: 1rem;
	}

	table {
		width: 100%;
		border-collapse: collapse;
		table-layout: fixed;
	}

	th {
		padding: 0.4rem;
		color: var(--color-muted);
		font-size: var(--font-size-xs);
		font-weight: var(--font-weight-normal);
	}

	td {
		padding: 0;
	}

	.date-picker .day {
		display: block;
		width: 100%;
		height: var(--day-height);
	}

	.date-picker .day.outside:enabled {
		color: var(--color-subtle);
	}

	.date-picker .day.today:not(:focus-visible) {
		outline: 1px solid var(--color-fg);
	}

	.date-picker .day.selected {
		background: var(--color-fg);
		color: var(--color-bg);
	}

	/* Always there, so a day's number sits at the same height with or without dots. */
	.dots {
		display: flex;
		justify-content: center;
		gap: 2px;
		height: 4px;
		margin-top: 2px;
	}

	.dots i {
		width: 4px;
		height: 4px;
		border-radius: 50%;
		background: currentColor;
	}

	.months {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: var(--space-2);
	}

	.date-picker .months button {
		height: 2.6rem;
	}

	.date-picker .months .selected {
		background: color-mix(in srgb, var(--color-fg) 12%, transparent);
	}

	/* Too late to pick, or nothing further on. */
	div.date-picker button:disabled,
	div.date-picker button[aria-disabled='true'] {
		background: none;
		color: var(--color-fg);
		opacity: 0.25;
		cursor: default;
	}
</style>
