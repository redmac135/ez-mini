import assert from 'node:assert/strict';
import test from 'node:test';
import {
	EXAMPLE_TEXT,
	OLD_HELP_NOTE,
	STARTER_TEXT,
	parseLine,
	readText,
	removePerson,
	renamePerson,
	setTie,
	tidyText,
	withoutOldHelpNote
} from '../src/lib/distance/document.ts';
import { createPage } from '../src/lib/distance/records.ts';
import { CLASS_TEXT } from './fixtures.ts';

test('reads each kind of line', () => {
	assert.deepEqual(parseLine('Maya, Ben ,Jo'), { op: 'people', names: ['Maya', 'Ben', 'Jo'] });
	assert.deepEqual(parseLine('Maya --- Ben'), {
		op: 'ties',
		pairs: [{ a: 'Maya', b: 'Ben', k: 3 }]
	});
	assert.deepEqual(parseLine('Maya -- Ben, Jo').op === 'ties' && parseLine('Maya -- Ben, Jo'), {
		op: 'ties',
		pairs: [
			{ a: 'Maya', b: 'Ben', k: 2 },
			{ a: 'Maya', b: 'Jo', k: 2 }
		]
	});
	assert.deepEqual(parseLine('Maya - Ben ---- Jo'), {
		op: 'ties',
		pairs: [
			{ a: 'Maya', b: 'Ben', k: 1 },
			{ a: 'Ben', b: 'Jo', k: 4 }
		]
	});
	assert.deepEqual(parseLine('Diego x Theo'), {
		op: 'ties',
		pairs: [{ a: 'Diego', b: 'Theo', k: -1 }]
	});
	assert.deepEqual(parseLine('#Robotics: Maya, Priya*, Ben'), {
		op: 'group',
		name: 'Robotics',
		members: ['Maya', 'Priya', 'Ben'],
		leaders: ['Priya']
	});
	assert.equal(parseLine('rm Maya -- Ben').op, 'untie');
	assert.equal(parseLine('rm Maya').op, 'remove');
	assert.equal(parseLine('rm #Band').op, 'ungroup');
	assert.equal(parseLine('// a note').op, 'note');
	assert.equal(parseLine('   ').op, 'blank');
});

test('points at lines it cannot read', () => {
	const { issues } = readText('Maya ----- Ben\n#Band Jo\nMaya -- Maya\nrm Nobody\nMaya, Ben -- Jo');
	assert.deepEqual(
		issues.map((issue) => issue.line),
		[1, 2, 3, 4, 5]
	);
});

test('a later line wins, names match whatever their case', () => {
	const { net } = readText('Maya -- Ben\nben ---- MAYA\nrm #Band\n#Band: maya\n');
	assert.deepEqual(
		net.people.map((p) => p.name),
		['Maya', 'Ben']
	);
	assert.deepEqual(net.ties, [{ a: 'ben', b: 'maya', k: 4 }]);
	assert.equal(net.groups[0]!.members[0], 'maya');
});

test('rm takes a person out of everything', () => {
	const { net } = readText('Maya -- Ben\n#Band: Maya*, Ben\nrm Maya');
	assert.deepEqual(
		net.people.map((p) => p.id),
		['ben']
	);
	assert.equal(net.ties.length, 0);
	assert.deepEqual(net.groups[0], { id: '#band', name: 'Band', members: ['ben'], leaders: [] });
});

test('setting a tie edits its own line and nothing else', () => {
	const text = '// my class\nMaya -- Ben\n\nJo --- Zoe\n';
	assert.equal(setTie(text, 'ben', 'maya', 4), '// my class\nMaya ---- Ben\n\nJo --- Zoe\n');
	assert.equal(setTie(text, 'Maya', 'Ben', 0), '// my class\n\nJo --- Zoe\n');
	assert.equal(
		setTie(text, 'Maya', 'Jo', 1),
		'// my class\nMaya -- Ben\n\nJo --- Zoe\nMaya - Jo\n'
	);
});

test('setting a tie inside a longer line splits it cleanly', () => {
	assert.equal(
		setTie('Maya -- Ben, Jo, Sam\n', 'Maya', 'Jo', 3),
		'Maya -- Ben, Sam\nMaya --- Jo\n'
	);
	assert.equal(setTie('Maya - Ben ---- Jo\n', 'Ben', 'Jo', 0), 'Maya - Ben\n');
	const net = readText(setTie(CLASS_TEXT, 'Mia', 'Owen', 4)).net;
	assert.equal(net.ties.find((t) => t.a === 'mia' && t.b === 'owen')?.k, 4);
	assert.equal(net.ties.find((t) => t.a === 'mia' && t.b === 'grace')?.k, 2);
});

test('removing and renaming a person', () => {
	const text = 'Maya, Lucy\nMaya -- Ben, Jo\n#Band: Maya*, Jo\n';
	assert.equal(removePerson(text, 'maya'), 'Lucy\n#Band: Jo\n');
	assert.equal(
		renamePerson(text, 'Maya', 'Maya Chen'),
		'Maya Chen, Lucy\nMaya Chen -- Ben, Jo\n#Band: Maya Chen*, Jo\n'
	);
});

test('tidy text reads back to the same network', () => {
	for (const text of [CLASS_TEXT, EXAMPLE_TEXT]) {
		const before = readText(text).net;
		const tidy = tidyText(text);
		const after = readText(tidy).net;
		assert.deepEqual(
			new Set(after.people.map((p) => p.id)),
			new Set(before.people.map((p) => p.id))
		);
		const ties = (net: typeof before) =>
			new Set(net.ties.map((t) => [t.a, t.b].sort().join('|') + t.k));
		assert.deepEqual(ties(after), ties(before));
		assert.deepEqual(after.groups, before.groups);
		assert.equal(tidyText(tidy), tidy);
	}
});

test('the old note at the top of a page comes off, and nothing else does', () => {
	const old = `${OLD_HELP_NOTE}\n\nMaya --- Ben\n`;
	assert.equal(withoutOldHelpNote(old), 'Maya --- Ben\n');
	assert.equal(withoutOldHelpNote('// my own note\nMaya --- Ben'), '// my own note\nMaya --- Ben');
	assert.equal(EXAMPLE_TEXT.startsWith('//'), false);
});

test('a new page starts with lines that show every kind of line and read cleanly', () => {
	const { net, issues } = readText(STARTER_TEXT);
	assert.deepEqual(issues, []);
	assert.deepEqual([...new Set(net.ties.map((t) => t.k))].sort(), [-1, 1, 2, 3, 4]);
	assert.deepEqual(
		net.groups.map((g) => g.name),
		['Family', 'Working']
	);
	assert.equal(createPage(null, { name: 'New' }).data.text, STARTER_TEXT);
});
