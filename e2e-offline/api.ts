import type { BrowserContext, Route } from 'playwright/test';
import { accountA, FakeServer, summary } from '../apps/ez-blank/e2e/support/fake-server';

type Row = Record<string, unknown>;

/** What a test needs of an app's side of the API, signed in as one account. */
export interface Api {
	attach(context: BrowserContext): Promise<void>;
	/** Something another device wrote, as text the app shows. */
	add(text: string): void;
	/** Whether the server holds an edit with this text. */
	has(text: string): boolean;
}

const at = new Date(Date.now() - 86_400_000).toISOString();

/** Lists of records that are sent one by one and read back, as every app but Blank syncs. */
class RecordApi implements Api {
	private readonly lists = new Map<string, Row[]>();

	constructor(
		private readonly main: string,
		private readonly record: (text: string) => Row
	) {}

	add(text: string) {
		this.list(this.main).push({
			id: crypto.randomUUID(),
			user_id: accountA.userId,
			created_at: at,
			updated_at: at,
			sync_updated_at: at,
			deleted_at: null,
			...this.record(text)
		});
	}

	has(text: string) {
		return JSON.stringify(this.list(this.main)).includes(text);
	}

	private list(path: string) {
		let rows = this.lists.get(path);
		if (!rows) this.lists.set(path, (rows = []));
		return rows;
	}

	async attach(context: BrowserContext) {
		// Signed in before, so the app starts with the account instead of asking about local work.
		await context.addInitScript(
			(session) => {
				localStorage.setItem('mini-auth-session', session);
			},
			JSON.stringify(summary(accountA, true))
		);
		await context.route('http://localhost:1350/v1/**', (route) => this.answer(route));
	}

	private answer(route: Route) {
		const request = route.request();
		const path = new URL(request.url()).pathname.replace('/v1', '');
		const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
		if (path.startsWith('/auth/')) {
			const active = summary(accountA, true);
			return json({ activeSession: active, sessions: [active] });
		}
		if (path.startsWith('/places/')) return json({ places: [] });
		if (request.method() === 'POST') {
			const row: Row = { ...request.postDataJSON(), sync_updated_at: new Date().toISOString() };
			const rows = this.list(path);
			const known = rows.findIndex((entry) => entry.id === row.id);
			if (known === -1) rows.push(row);
			else rows[known] = row;
			return json(row);
		}
		if (path.startsWith('/repeat/')) return json(this.list(path));
		// `/journey/entries` answers with its `entries`, and so on.
		return json({ [path.split('/')[2]!]: this.list(path), nextCursor: null });
	}
}

/** Blank's pages are documents, which its own test server already knows. */
class BlankApi implements Api {
	private readonly server = new FakeServer();

	add(text: string) {
		this.server.register(accountA);
		this.server.addPage(accountA, crypto.randomUUID(), text);
	}

	has(text: string) {
		return [...this.server.pages.keys()].some((id) => this.server.text(id)?.includes(text));
	}

	async attach(context: BrowserContext) {
		await this.server.attach(context, [accountA]);
	}
}

export const apis: Record<string, () => Api> = {
	blank: () => new BlankApi(),
	repeat: () =>
		new RecordApi('/repeat/habits', (title) => ({
			title,
			target_count: 1,
			recurrence: { type: 'days', interval: 1 },
			replaces_habit_id: null,
			archived_at: null
		})),
	journey: () => new RecordApi('/journey/entries', (text) => ({ text })),
	connect: () =>
		new RecordApi('/connect/records', (firstName) => ({
			kind: 'contact',
			data: {
				firstName,
				lastName: '',
				channels: [],
				pinnedChannelId: null,
				checkInDays: null,
				meetupDays: null,
				birthday: null,
				city: '',
				timeZone: null,
				notes: '',
				snoozedUntil: null
			}
		})),
	distance: () =>
		new RecordApi('/distance/pages', (name) => ({
			data: { name, text: `Me -- ${name}`, positions: {} }
		}))
};
