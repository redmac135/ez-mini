/**
 * How often to check in or meet up. Contacts store a number of days; the editor shows that as
 * a preset ("3 months"), as "Other: every N weeks, months or years", or as Off.
 */

export type CadenceUnit = 'weeks' | 'months' | 'years';
export type Cadence = { count: number; unit: CadenceUnit };

export const CADENCE_UNITS: CadenceUnit[] = ['weeks', 'months', 'years'];

/** Months keep the day counts the presets have always used, so 3 months stays 90 days. */
const MONTH_DAYS: Record<number, number> = { 1: 30, 3: 90, 6: 182 };

export function cadenceDays({ count, unit }: Cadence) {
	const n = Math.max(1, Math.round(count));
	if (unit === 'weeks') return n * 7;
	if (unit === 'years') return n * 365;
	return MONTH_DAYS[n] ?? Math.round(n * 30.4375);
}

/** The plainest way to say a number of days: years, then months, then weeks, else days in weeks. */
export function cadenceOf(days: number): Cadence {
	if (days % 365 === 0) return { count: days / 365, unit: 'years' };
	const months = Math.max(1, Math.round(days / 30.4375));
	if (cadenceDays({ count: months, unit: 'months' }) === days)
		return { count: months, unit: 'months' };
	return { count: Math.max(1, Math.round(days / 7)), unit: 'weeks' };
}

/** "every 6 weeks", "monthly", "every 2 years". */
export function describeCadence(days: number) {
	const { count, unit } = cadenceOf(days);
	if (count === 1) return unit === 'weeks' ? 'weekly' : unit === 'months' ? 'monthly' : 'yearly';
	return `every ${count} ${unit}`;
}
