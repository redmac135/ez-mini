import { expect, test, type BrowserContext, type Page } from 'playwright/test';

const REPEAT_URL = 'http://127.0.0.1:1352';
const JOURNEY_URL = 'http://127.0.0.1:1353';

type Completion = {
	user_id: string;
	habit_id: string;
	completed_on: string;
	count: number;
	created_at: string;
	updated_at: string;
};

/** One account on one API, shared by repeat and journey. */
async function startSharedApi(context: BrowserContext) {
	const user = {
		sessionId: 'session-a',
		userId: 'user-a',
		email: 'rows@example.com',
		username: 'rows-user',
		createdAt: 1,
		lastUsedAt: 1,
		active: true
	};
	const createdAt = '2026-12-01T00:00:00.000Z';
	const habit = {
		id: 'habit-gym',
		user_id: user.userId,
		title: 'Gym',
		target_count: 1,
		recurrence: { type: 'days', interval: 1 },
		replaces_habit_id: null,
		archived_at: null,
		deleted_at: null,
		created_at: createdAt,
		updated_at: createdAt
	};
	const completions = new Map<string, Completion>();
	const api = {
		/** When each completion reached the server. */
		received: [] as number[],
		add(count: number) {
			const now = new Date();
			const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
				.map((part) => String(part).padStart(2, '0'))
				.join('-');
			completions.set(day, {
				user_id: user.userId,
				habit_id: habit.id,
				completed_on: day,
				count,
				created_at: now.toISOString(),
				updated_at: now.toISOString()
			});
		}
	};
	await context.route('**/v1/**', async (route) => {
		const request = route.request();
		const path = new URL(request.url()).pathname;
		let json: unknown = {};
		if (path.endsWith('/auth/session') || path.endsWith('/auth/accounts')) {
			json = { activeSession: user, sessions: [user] };
		} else if (path.endsWith('/journey/entries')) {
			json = { entries: [], nextCursor: null };
		} else if (path.endsWith('/connect/records')) {
			json = { records: [], nextCursor: null };
		} else if (path.endsWith('/repeat/habits')) {
			json = request.method() === 'POST' ? request.postDataJSON() : [habit];
		} else if (path.endsWith('/repeat/completions')) {
			if (request.method() === 'POST') {
				const saved = {
					...(request.postDataJSON() as Completion),
					updated_at: new Date().toISOString()
				};
				completions.set(saved.completed_on, saved);
				api.received.push(Date.now());
				json = saved;
			} else {
				json = [...completions.values()];
			}
		}
		// A page closed meanwhile no longer takes its answer.
		await route.fulfill({ json }).catch(() => {});
	});
	return api;
}

async function openRepeat(context: BrowserContext) {
	const page = await context.newPage();
	await page.goto(REPEAT_URL);
	const habit = page.locator('.habit-row').filter({ hasText: 'Gym' });
	await expect(habit).toBeVisible();
	return { page, habit };
}

async function openJourney(context: BrowserContext) {
	const page = await context.newPage();
	await page.goto(JOURNEY_URL);
	await expect(page.locator('body')).toHaveAttribute('data-theme', /^(light|dark)$/);
	return page;
}

/** Headless pages always count as visible, so returning to one is only the event. */
const comeBackTo = (page: Page) =>
	page.evaluate(() => {
		document.dispatchEvent(new Event('visibilitychange'));
		window.dispatchEvent(new Event('focus'));
	});

const row = (page: Page, count: number) =>
	page.locator('.log-row').filter({ hasText: `Gym +${count}` });

// Intent: what you do in repeat is in journey by the time you look, without a reload.

test('a habit done in repeat shows when you come back to journey', async ({ context }) => {
	const api = await startSharedApi(context);
	const journey = await openJourney(context);
	const { habit } = await openRepeat(context);
	await habit.click();
	// Sent at once: the debounced sync would only start after three seconds.
	await expect.poll(() => api.received.length, { timeout: 2000 }).toBe(1);
	await expect(row(journey, 1)).toHaveCount(0);
	// Journey skips a reason to read within a second of its last read (SAME_MOMENT_MS). On a fast
	// machine all of the above fits in that second.
	await journey.waitForTimeout(1000);
	await comeBackTo(journey);
	await expect(row(journey, 1)).toBeVisible();
});

test('a habit done just before closing repeat is in journey when it opens', async ({ context }) => {
	const api = await startSharedApi(context);
	const { page, habit } = await openRepeat(context);
	await habit.click();
	await expect.poll(() => api.received.length, { timeout: 2000 }).toBe(1);
	await page.close();
	await expect(row(await openJourney(context), 1)).toBeVisible();
});

test('journey left open shows what another device did within half a minute', async ({
	context
}) => {
	const api = await startSharedApi(context);
	const page = await context.newPage();
	await page.clock.install();
	api.add(1);
	await page.goto(JOURNEY_URL);
	await expect(row(page, 1)).toBeVisible();
	api.add(2);
	await page.clock.fastForward(31_000);
	await expect(row(page, 2)).toBeVisible();
});
