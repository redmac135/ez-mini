import { journeyDateKey } from './navigation';

/**
 * Rows on the timeline that come from the other apps: a habit done in repeat ("Gym +1"), and
 * check-ins, meetups and new people from connect. They are read from the API, never written.
 */
export type LifeLogKind = 'habit' | 'checkin' | 'meetup' | 'person';

export type LifeLogItem = {
	id: string;
	kind: LifeLogKind;
	/** Local day, `YYYY-MM-DD`. */
	date: string;
	/** Sort time within the day (ISO). */
	at: string;
	title: string;
	detail: string;
	/** For habits: the habit id, so each habit can be hidden on its own. */
	sourceId: string | null;
};

export type RemoteHabit = {
	id: string;
	title: string;
	archived_at: string | null;
	deleted_at: string | null;
	target_count?: number;
};

export type RemoteCompletion = {
	habit_id: string;
	completed_on: string;
	count: number;
	created_at: string;
	updated_at: string;
};

export type RemoteConnectRecord = {
	id: string;
	kind: 'contact' | 'interaction';
	data: Record<string, unknown>;
	created_at: string;
	deleted_at: string | null;
};

export type LifeLogSnapshot = {
	habits: RemoteHabit[];
	completions: RemoteCompletion[];
	records: RemoteConnectRecord[];
	fetchedAt: string;
};

export type TimelineSources = {
	meetups: boolean;
	checkins: boolean;
	people: boolean;
	/** Habit ids hidden from the timeline. */
	hiddenHabits: string[];
};

export const DEFAULT_TIMELINE_SOURCES: TimelineSources = {
	meetups: true,
	checkins: true,
	people: true,
	hiddenHabits: []
};

const CHANNEL_LABELS: Record<string, string> = {
	whatsapp: 'WhatsApp',
	instagram: 'Instagram',
	discord: 'Discord',
	imessage: 'iMessage',
	telegram: 'Telegram',
	phone: 'phone',
	email: 'email',
	call: 'a call',
	'video call': 'a video call',
	'in person': 'in person'
};

export function buildLifeLog(
	snapshot: Pick<LifeLogSnapshot, 'habits' | 'completions' | 'records'>,
	sources: TimelineSources = DEFAULT_TIMELINE_SOURCES
): LifeLogItem[] {
	const items: LifeLogItem[] = [];
	const habits = new Map(
		snapshot.habits.filter((habit) => !habit.deleted_at).map((habit) => [habit.id, habit])
	);
	const hidden = new Set(sources.hiddenHabits);
	for (const completion of snapshot.completions) {
		const habit = habits.get(completion.habit_id);
		if (!habit || completion.count <= 0 || hidden.has(habit.id)) continue;
		if (!/^\d{4}-\d{2}-\d{2}$/.test(completion.completed_on)) continue;
		items.push({
			id: `habit:${habit.id}:${completion.completed_on}`,
			kind: 'habit',
			date: completion.completed_on,
			at: timeOnDay(completion.completed_on, completion.updated_at),
			title: `${habit.title} +${completion.count}`,
			detail: '',
			sourceId: habit.id
		});
	}

	const contacts = new Map<string, string>();
	for (const record of snapshot.records) {
		if (record.kind !== 'contact' || record.deleted_at) continue;
		contacts.set(record.id, contactName(record.data));
	}
	for (const record of snapshot.records) {
		if (record.deleted_at) continue;
		if (record.kind === 'contact') {
			if (!sources.people) continue;
			const howWeMet = text(record.data.howWeMet);
			items.push({
				id: `person:${record.id}`,
				kind: 'person',
				date: journeyDateKey(new Date(record.created_at)),
				at: record.created_at,
				title: 'New person',
				detail: [contacts.get(record.id), howWeMet].filter(Boolean).join(' · '),
				sourceId: record.id
			});
			continue;
		}
		const data = record.data;
		if (data.status !== 'confirmed') continue;
		const type = data.type;
		if (type === 'meetup' ? !sources.meetups : type === 'checkin' ? !sources.checkins : true)
			continue;
		const date = text(data.date);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
		const names = (Array.isArray(data.contactIds) ? data.contactIds : [])
			.map((id) => contacts.get(String(id)))
			.filter((name): name is string => Boolean(name));
		const people = joinNames(names);
		const note = text(data.note);
		if (type === 'meetup') {
			items.push({
				id: `meetup:${record.id}`,
				kind: 'meetup',
				date,
				at: timeOnDay(date, record.created_at),
				title: people ? `Met ${people}` : 'Meetup',
				detail: [text(data.place), note].filter(Boolean).join(' · '),
				sourceId: record.id
			});
		} else {
			const channel = text(data.channel);
			items.push({
				id: `checkin:${record.id}`,
				kind: 'checkin',
				date,
				at: timeOnDay(date, record.created_at),
				title: people ? `Checked in with ${people}` : 'Check-in',
				detail: [channel ? `on ${CHANNEL_LABELS[channel] ?? channel}` : '', note]
					.filter(Boolean)
					.join(' · '),
				sourceId: record.id
			});
		}
	}
	return items.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

/** The habits a person can show or hide, by name. */
export function habitChoices(habits: RemoteHabit[]) {
	return habits
		.filter((habit) => !habit.deleted_at && !habit.archived_at)
		.map((habit) => ({ id: habit.id, title: habit.title }))
		.sort((a, b) => a.title.localeCompare(b.title));
}

/** Uses the record's own time when it falls on its day, else midday, so a row sorts into its day. */
function timeOnDay(date: string, iso: string) {
	const stamp = new Date(iso);
	if (!Number.isNaN(stamp.getTime()) && journeyDateKey(stamp) === date) return stamp.toISOString();
	return new Date(`${date}T12:00:00`).toISOString();
}

function contactName(data: Record<string, unknown>) {
	return [text(data.firstName), text(data.lastName)].filter(Boolean).join(' ') || 'Someone';
}

function joinNames(names: string[]) {
	if (names.length <= 1) return names[0] ?? '';
	if (names.length === 2) return `${names[0]} and ${names[1]}`;
	return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function text(value: unknown) {
	return typeof value === 'string' ? value.trim() : '';
}
