import assert from 'node:assert/strict';
import test from 'node:test';
import { APPS, checkLive } from './check-live.mjs';

const PAGE = '<script>import("/_app/immutable/entry/start.Ab-1_c.js")</script>';

/** Production as it should be, with `broken` answers in place of the usual ones. */
function production(broken = {}) {
	const calls = [];
	const fetcher = async (input) => {
		const url = String(input);
		calls.push(url);
		for (const [part, answer] of Object.entries(broken)) {
			if (url.includes(part)) {
				if (answer instanceof Error) throw answer;
				return typeof answer === 'function'
					? answer()
					: new Response(answer[1], { status: answer[0] });
			}
		}
		if (url.endsWith('/version')) return Response.json({});
		if (url.includes('/links/resolve')) {
			return Response.json({ error: 'The requested item was not found.' }, { status: 404 });
		}
		return new Response(url.endsWith('.js') ? 'export {}' : PAGE);
	};
	const check = () => checkLive({ fetcher, attempts: 2, waitMs: 0, log() {} });
	return { calls, check };
}

test('a healthy production passes, every app and the database included', async () => {
	const { calls, check } = production();
	assert.deepEqual(await check(), []);
	assert.equal(calls.length, APPS.length * 2 + 2);
});

test('each kind of outage is named', async () => {
	const cases = [
		[{ 'https://journey': [500, ''] }, /^journey: the page answered 500$/],
		[{ 'https://blank': [200, '<h1>Hello</h1>'] }, /^blank: the page does not name/],
		[{ 'https://repeat.ethanzhao.ca/_app': [200, PAGE] }, /^repeat: its script answered 200$/],
		[{ '/version': new Error('no connection') }, /^API: no connection$/],
		[{ '/links/resolve': [502, '{}'] }, /^API: a lookup in the database answered 502$/],
		// The Worker's own 404 doesn't prove that the database answered.
		[{ '/links/resolve': [404, '{"error":"Not found"}'] }, /^API: a lookup in the database/]
	];
	for (const [broken, expected] of cases) {
		const problems = await production(broken).check();
		assert.equal(problems.length, 1);
		assert.match(problems[0], expected);
	}
});

test('a failure that passes, as during a release, raises nothing', async () => {
	let first = true;
	const lookup = () => {
		const status = first ? 503 : 404;
		first = false;
		return Response.json({ error: 'The requested item was not found.' }, { status });
	};
	assert.deepEqual(await production({ '/links/resolve': lookup }).check(), []);
	assert.equal(first, false);
});
