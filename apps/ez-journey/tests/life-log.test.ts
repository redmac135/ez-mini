import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLifeLog, habitChoices, DEFAULT_TIMELINE_SOURCES } from '../src/lib/journey/life-log';

// Intent: everything done in repeat and connect shows on the journey timeline as its own row,
// "Gym +1" for a habit, check-ins, meetups and new people, and each kind (or habit) can be hidden.

const habits = [
	{ id: 'h-gym', title: 'Gym', archived_at: null, deleted_at: null },
	{ id: 'h-old', title: 'Old', archived_at: null, deleted_at: '2026-12-01T00:00:00Z' }
];
const completions = [
	{
		habit_id: 'h-gym',
		completed_on: '2026-12-21',
		count: 1,
		created_at: '2026-12-21T12:40:00Z',
		updated_at: '2026-12-21T12:40:00Z'
	},
	{
		habit_id: 'h-gym',
		completed_on: '2026-12-20',
		count: 0,
		created_at: '2026-12-20T12:00:00Z',
		updated_at: '2026-12-20T12:00:00Z'
	},
	{
		habit_id: 'h-old',
		completed_on: '2026-12-21',
		count: 1,
		created_at: '2026-12-21T12:00:00Z',
		updated_at: '2026-12-21T12:00:00Z'
	}
];
const contact = (id: string, firstName: string, lastName: string, created: string, extra = {}) => ({
	id,
	kind: 'contact' as const,
	data: { firstName, lastName, ...extra },
	created_at: created,
	deleted_at: null
});
const interaction = (id: string, data: Record<string, unknown>) => ({
	id,
	kind: 'interaction' as const,
	data: { status: 'confirmed', source: 'manual', ...data },
	created_at: '2026-12-20T16:00:00Z',
	deleted_at: null
});
const records = [
	contact('c-maya', 'Maya', 'Okafor', '2026-10-01T10:00:00Z'),
	contact('c-dan', 'Daniel', 'Kim', '2026-12-20T16:00:00Z', { howWeMet: 'Brunch with Priya' }),
	interaction('i-meet', {
		type: 'meetup',
		contactIds: ['c-dan', 'c-maya'],
		date: '2026-12-20',
		place: 'Café Tati',
		note: ''
	}),
	interaction('i-check', {
		type: 'checkin',
		contactIds: ['c-maya'],
		date: '2026-12-21',
		channel: 'whatsapp',
		note: 'Lisbon plans'
	}),
	interaction('i-pending', {
		type: 'checkin',
		contactIds: ['c-maya'],
		date: '2026-12-21',
		status: 'pending'
	})
];

test('each kind becomes its own row', () => {
	const items = buildLifeLog({ habits, completions, records });
	const byId = new Map(items.map((item) => [item.id, item]));
	assert.equal(byId.get('habit:h-gym:2026-12-21')?.title, 'Gym +1');
	assert.equal(byId.get('meetup:i-meet')?.title, 'Met Daniel Kim and Maya Okafor');
	assert.equal(byId.get('meetup:i-meet')?.detail, 'Café Tati');
	assert.equal(byId.get('checkin:i-check')?.title, 'Checked in with Maya Okafor');
	assert.equal(byId.get('checkin:i-check')?.detail, 'on WhatsApp · Lisbon plans');
	assert.equal(byId.get('person:c-dan')?.title, 'Daniel Kim');
	assert.equal(byId.get('person:c-dan')?.detail, 'Brunch with Priya');
	assert.equal(byId.get('person:c-dan')?.date, '2026-12-20');
});

test('zero counts, deleted habits and unconfirmed chats are left out', () => {
	const ids = buildLifeLog({ habits, completions, records }).map((item) => item.id);
	assert.ok(!ids.includes('habit:h-gym:2026-12-20'));
	assert.ok(!ids.some((id) => id.startsWith('habit:h-old')));
	assert.ok(!ids.includes('checkin:i-pending'));
});

test('a row sorts into its own day even when it was logged later', () => {
	const late = interaction('i-late', {
		type: 'meetup',
		contactIds: ['c-maya'],
		date: '2026-12-10'
	});
	const [item] = buildLifeLog({ habits: [], completions: [], records: [records[0], late] }).filter(
		(row) => row.kind === 'meetup'
	);
	assert.equal(item.date, '2026-12-10');
	assert.ok(item.at.startsWith('2026-12-10'));
});

test('sources hide whole kinds or single habits', () => {
	const items = buildLifeLog(
		{ habits, completions, records },
		{ ...DEFAULT_TIMELINE_SOURCES, people: false, hiddenHabits: ['h-gym'] }
	);
	assert.ok(!items.some((item) => item.kind === 'person' || item.kind === 'habit'));
	assert.ok(items.some((item) => item.kind === 'meetup'));
});

test('habit choices skip deleted and archived habits', () => {
	assert.deepEqual(habitChoices(habits), [{ id: 'h-gym', title: 'Gym' }]);
});
