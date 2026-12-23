import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { exportPages } from '../src/lib/editor/core/data-export';
import type { PageView } from '../src/lib/blank/workspace';

const page = (overrides: Partial<PageView>): PageView => ({
	id: 'one',
	title: 'My note',
	content: 'My note',
	access: 'owner',
	createdAt: '2026-01-01',
	updatedAt: '2026-01-02',
	remote: true,
	pending: false,
	draft: false,
	loading: false,
	selectionStart: 3,
	selectionEnd: 3,
	...overrides
});

test('exports only the account’s own saved pages, with page fields only', () => {
	const result = exportPages([
		page({}),
		page({ id: 'shared', access: 'edit' }),
		page({ id: 'link', access: 'view', link: { path: '/a/b', role: 'view' } }),
		page({ id: 'draft', draft: true }),
		page({ id: 'loading', loading: true, content: '' })
	]);
	assert.deepEqual(result, {
		pages: [
			{
				id: 'one',
				title: 'My note',
				content: 'My note',
				createdAt: '2026-01-01',
				updatedAt: '2026-01-02'
			}
		]
	});
	assert.doesNotMatch(JSON.stringify(result), /selection|pending|remote|access/);
});
