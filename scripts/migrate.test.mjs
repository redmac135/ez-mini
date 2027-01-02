import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DATABASE_MIGRATION } from '../packages/version/src/index.ts';
import {
	PHASE_REQUIRED_AFTER,
	ROOT,
	parseMigrationPhase,
	parseMigrations,
	planMigrations,
	readTagMigrationVersions,
	readWorkingMigrations
} from './migrate.mjs';

const realEntries = await readWorkingMigrations();
const realParsed = parseMigrations(realEntries);
const v010Versions = readTagMigrationVersions('v0.1.0');
const v020Versions = readTagMigrationVersions('v0.2.0');
const v020Migrations = realParsed.migrations.filter((entry) =>
	v020Versions.includes(entry.version)
);

test('real repository migrations parse cleanly and plan v0.2.0 expand/contract order from v0.1.0', () => {
	assert.deepEqual(realParsed.errors, []);

	const plan = planMigrations({
		migrations: v020Migrations,
		releasedVersions: v010Versions,
		lastReleaseTag: 'v0.1.0'
	});

	assert.equal(plan.ok, true);
	assert.equal(plan.source, 'release-diff');
	assert.deepEqual(
		plan.expand.map((entry) => entry.version),
		['20261210000000', '20261211000000', '20261214000000', '20261216000000']
	);
	assert.deepEqual(
		plan.contract.map((entry) => entry.version),
		['20261214000001', '20261215000000']
	);

	const sinceV020 = planMigrations({
		migrations: realParsed.migrations,
		releasedVersions: v020Versions,
		lastReleaseTag: 'v0.2.0'
	});
	assert.equal(sinceV020.ok, true);
	assert.deepEqual(
		sinceV020.expand.map((entry) => entry.name),
		[
			'20261217000000_blank_default_usernames',
			'20261218000000_blank_page_doc_row',
			'20261220000000_blank_username_reservations',
			'20261221000000_connect_records',
			'20261222000000_journey_entry_place',
			'20261223000000_journey_entry_place_id',
			'20261224000000_distance_pages',
			'20261225000000_blank_folders',
			'20261226000000_blank_page_docs_batch',
			'20261227000000_journey_entry_time_set',
			'20261228000000_blank_page_access',
			DATABASE_MIGRATION
		]
	);
	assert.deepEqual(sinceV020.contract, []);
});

test('real v0.2.0 out-of-order ledger plans contract 20261214000001 then 20261215000000 despite newer applied 20261216000000', () => {
	// Ledger holds all v0.1.0 migrations (ending at 20261209000000) plus v0.2.0's four expand migrations.
	const ledgerAfterExpand = [
		...v010Versions,
		'20261210000000',
		'20261211000000',
		'20261214000000',
		'20261216000000'
	];

	const plan = planMigrations({
		migrations: v020Migrations,
		releasedVersions: v010Versions,
		ledgerVersions: ledgerAfterExpand,
		lastReleaseTag: 'v0.1.0'
	});

	assert.equal(plan.ok, true);
	assert.equal(plan.source, 'ledger');
	assert.deepEqual(plan.expand, []);
	assert.deepEqual(
		plan.contract.map((entry) => entry.version),
		['20261214000001', '20261215000000']
	);

	// Once contract migrations are also in the ledger, nothing remains.
	const afterContract = planMigrations({
		migrations: v020Migrations,
		releasedVersions: v010Versions,
		ledgerVersions: [...ledgerAfterExpand, '20261214000001', '20261215000000'],
		lastReleaseTag: 'v0.1.0'
	});
	assert.equal(afterContract.ok, true);
	assert.deepEqual(afterContract.expand, []);
	assert.deepEqual(afterContract.contract, []);
});

test('ledger is treated as a set so a hand-applied migration is skipped without skipping siblings', () => {
	const plan = planMigrations({
		migrations: v020Migrations,
		releasedVersions: v010Versions,
		ledgerVersions: [...v010Versions, '20261214000000'],
		lastReleaseTag: 'v0.1.0'
	});

	assert.equal(plan.ok, true);
	assert.deepEqual(
		plan.expand.map((entry) => entry.version),
		['20261210000000', '20261211000000', '20261216000000']
	);
	assert.deepEqual(
		plan.contract.map((entry) => entry.version),
		['20261214000001', '20261215000000']
	);
});

test('planner refuses a ledger version with no matching migration file', () => {
	const plan = planMigrations({
		migrations: realParsed.migrations,
		releasedVersions: v020Versions,
		ledgerVersions: [...v020Versions, '20261299000000'],
		lastReleaseTag: 'v0.2.0'
	});

	assert.equal(plan.ok, false);
	assert.match(plan.errors.join('\n'), /20261299000000.*no matching file/);
});

test('planner refuses an unapplied file older than newest applied that this release did not add', () => {
	// Drop 20261208000000 (which was already released in v0.1.0) while 20261209000000+ are applied.
	const driftedLedger = v010Versions
		.filter((version) => version !== '20261208000000')
		.concat(['20261210000000', '20261211000000', '20261214000000', '20261216000000']);

	const plan = planMigrations({
		migrations: realParsed.migrations,
		releasedVersions: v010Versions,
		ledgerVersions: driftedLedger,
		lastReleaseTag: 'v0.1.0'
	});

	assert.equal(plan.ok, false);
	assert.match(
		plan.errors.join('\n'),
		/20261208000000_blank_page_invitations\.sql.*older than the newest applied version \(20261216000000\)/
	);
});

test('migrations after 20261216000000 require an explicit expand or contract header and order by timestamp per phase', () => {
	assert.equal(PHASE_REQUIRED_AFTER, '20261216000000');

	assert.equal(
		parseMigrationPhase('20261217000000', '-- ez-phase: expand\nselect 1;').phase,
		'expand'
	);
	assert.equal(
		parseMigrationPhase('20261217000000', '-- ez-phase: contract\r\nselect 1;').phase,
		'contract'
	);
	assert.match(parseMigrationPhase('20261217000000', 'select 1;').error, /must start with/);
	assert.match(
		parseMigrationPhase('20261217000000', '-- ez-phase: retire\nselect 1;').error,
		/unknown or malformed/
	);
	assert.match(
		parseMigrationPhase('20261217000000', '-- ez-phase: expand extra\nselect 1;').error,
		/unknown or malformed/
	);

	const nextReleaseEntries = [
		...realEntries,
		{ file: '20990101000000_add_col.sql', sql: '-- ez-phase: expand\nselect 1;\n' },
		{ file: '20990102000000_drop_old.sql', sql: '-- ez-phase: contract\nselect 1;\n' },
		{ file: '20990103000000_add_index.sql', sql: '-- ez-phase: expand\nselect 1;\n' },
		{ file: '20990104000000_drop_legacy.sql', sql: '-- ez-phase: contract\nselect 1;\n' }
	];
	const parsed = parseMigrations(nextReleaseEntries);
	assert.deepEqual(parsed.errors, []);

	const plan = planMigrations({
		migrations: parsed.migrations,
		releasedVersions: v020Versions,
		ledgerVersions: [
			...realParsed.migrations.map((entry) => entry.version),
			'20990101000000',
			'20990103000000'
		],
		lastReleaseTag: 'v0.2.0'
	});
	assert.equal(plan.ok, true);
	assert.deepEqual(plan.expand, []);
	assert.deepEqual(
		plan.contract.map((entry) => entry.version),
		['20990102000000', '20990104000000']
	);
});

test('CLI node scripts/migrate.mjs plan outputs JSON for the real v0.2.0 case and exits non-zero on ledger drift', () => {
	const ledgerArg = [
		...v010Versions,
		'20261210000000',
		'20261211000000',
		'20261214000000',
		'20261216000000'
	].join(',');
	const stdout = execFileSync(
		process.execPath,
		['scripts/migrate.mjs', 'plan', '--since-tag', 'v0.1.0', '--ledger', ledgerArg, '--json'],
		{ cwd: ROOT, encoding: 'utf8' }
	);
	const output = JSON.parse(stdout);
	assert.equal(output.source, 'ledger');
	assert.equal(output.lastReleaseTag, 'v0.1.0');
	assert.deepEqual(
		output.expand.map((entry) => entry.name),
		[
			'20261217000000_blank_default_usernames',
			'20261218000000_blank_page_doc_row',
			'20261220000000_blank_username_reservations',
			'20261221000000_connect_records',
			'20261222000000_journey_entry_place',
			'20261223000000_journey_entry_place_id',
			'20261224000000_distance_pages',
			'20261225000000_blank_folders',
			'20261226000000_blank_page_docs_batch',
			'20261227000000_journey_entry_time_set',
			'20261228000000_blank_page_access',
			DATABASE_MIGRATION
		]
	);
	assert.deepEqual(
		output.contract.map((entry) => entry.file),
		['20261214000001_blank_retire_text_sync.sql', '20261215000000_blank_link_levels_and_keys.sql']
	);

	assert.throws(
		() =>
			execFileSync(
				process.execPath,
				['scripts/migrate.mjs', 'plan', '--since-tag', 'v0.2.0', '--ledger', '20261299000000'],
				{ cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }
			),
		(error) => error.status === 1 && /20261299000000/.test(error.stderr)
	);
});
