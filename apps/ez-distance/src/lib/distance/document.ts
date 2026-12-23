/**
 * A page is one plain text. Each line does one thing, top to bottom, and a later line wins:
 *
 *   Maya, Ben, Jo          people
 *   Maya --- Ben           a tie: one to four dashes for know, friends, close, best friends
 *   Maya -- Ben, Jo        Maya to each of them
 *   Maya - Ben ---- Jo     a chain
 *   Maya x Ben             tension
 *   #Band: Jo, Zoe*        a group; * marks a leader
 *   rm Maya                removes a person (rm Maya -- Ben a tie, rm #Band a group)
 *   // anything            a note
 *
 * Edits made on the map rewrite only the lines they touch, so the text stays yours.
 */
import { CLOSENESS_MARK, type Closeness, type Group, type Network } from './types.ts';

export type Pair = { a: string; b: string; k: Closeness };

export type Line =
	| { op: 'blank' }
	| { op: 'note' }
	| { op: 'people'; names: string[] }
	| { op: 'ties'; pairs: Pair[] }
	| { op: 'untie'; pairs: Pair[] }
	| { op: 'remove'; names: string[] }
	| { op: 'ungroup'; name: string }
	| { op: 'group'; name: string; members: string[]; leaders: string[] }
	| { op: 'error'; message: string };

export interface Issue {
	/** 1-based. */
	line: number;
	message: string;
}

export const MAX_TEXT_LENGTH = 16_000;

const SEPARATOR = /\s+(-{1,4}|x)\s+/;
const BAD_DASHES = /(^|\s)-{5,}(\s|$)/;

export function cleanName(name: string) {
	return name.trim().replace(/\s+/g, ' ');
}

export function personId(name: string) {
	return cleanName(name).toLowerCase();
}

function groupId(name: string) {
	return `#${cleanName(name).toLowerCase()}`;
}

function list(text: string) {
	return text.split(',').map(cleanName).filter(Boolean);
}

function badName(name: string) {
	if (/[#:]/.test(name)) return `“${name}” can't hold # or :.`;
	if (/\*/.test(name)) return `Only group lines take * for a leader.`;
	return null;
}

export function parseLine(raw: string): Line {
	const line = raw.trim();
	if (!line) return { op: 'blank' };
	if (line.startsWith('//')) return { op: 'note' };
	if (BAD_DASHES.test(line)) return { op: 'error', message: 'Use one to four dashes.' };
	if (line.startsWith('#')) {
		const match = /^#\s*([^:]+?)\s*:\s*(.*)$/.exec(line);
		if (!match) return { op: 'error', message: 'A group needs a colon: #Band: Jo, Zoe' };
		const entries = list(match[2]!);
		const members = entries.map((entry) => cleanName(entry.replace(/\*+$/, '')));
		const bad = members.map(badName).find(Boolean);
		if (bad) return { op: 'error', message: bad };
		return {
			op: 'group',
			name: cleanName(match[1]!),
			members,
			leaders: entries
				.filter((entry) => entry.endsWith('*'))
				.map((entry) => cleanName(entry.replace(/\*+$/, '')))
		};
	}
	const rm = /^rm\s+(.*)$/i.exec(line);
	if (rm) {
		const rest = rm[1]!.trim();
		if (rest.startsWith('#')) return { op: 'ungroup', name: cleanName(rest.slice(1)) };
		const inner = parseLine(rest);
		if (inner.op === 'ties') return { op: 'untie', pairs: inner.pairs };
		if (inner.op === 'people') return { op: 'remove', names: inner.names };
		return inner.op === 'error' ? inner : { op: 'error', message: 'rm takes names or a tie.' };
	}
	const parts = line.split(SEPARATOR);
	if (parts.length >= 3) {
		const pairs: Pair[] = [];
		let left = list(parts[0]!);
		for (let i = 1; i + 1 < parts.length; i += 2) {
			const mark = parts[i]!;
			const right = list(parts[i + 1]!);
			const a = left.at(-1);
			if (!a || !right.length) return { op: 'error', message: 'A tie needs a name on each side.' };
			if (left.length > 1 && i === 1) {
				return { op: 'error', message: 'Put one name before the dashes: Maya -- Ben, Jo' };
			}
			const k = (mark === 'x' ? -1 : mark.length) as Closeness;
			for (const b of right) {
				if (personId(a) === personId(b))
					return { op: 'error', message: `${a} can't tie to themselves.` };
				pairs.push({ a, b, k });
			}
			left = right;
		}
		const bad = pairs
			.flatMap((pair) => [pair.a, pair.b])
			.map(badName)
			.find(Boolean);
		if (bad) return { op: 'error', message: bad };
		return { op: 'ties', pairs };
	}
	const names = list(line);
	const bad = names.map(badName).find(Boolean);
	if (bad) return { op: 'error', message: bad };
	return { op: 'people', names };
}

/** Runs the text top to bottom into a network, with a note for every line it couldn't read. */
export function readText(text: string): { net: Network; issues: Issue[] } {
	const people = new Map<string, string>(); // id -> name as first written
	const ties = new Map<string, { a: string; b: string; k: Closeness }>();
	const groups = new Map<string, Group>();
	const issues: Issue[] = [];
	const ensure = (name: string) => {
		const id = personId(name);
		if (!people.has(id)) people.set(id, cleanName(name));
		return id;
	};
	const tieKey = (a: string, b: string) => (a < b ? `${a}\n${b}` : `${b}\n${a}`);
	const lines = text.split('\n');
	lines.forEach((raw, index) => {
		const line = parseLine(raw);
		switch (line.op) {
			case 'error':
				issues.push({ line: index + 1, message: line.message });
				break;
			case 'people':
				line.names.forEach(ensure);
				break;
			case 'ties':
				for (const pair of line.pairs) {
					const a = ensure(pair.a);
					const b = ensure(pair.b);
					const key = tieKey(a, b);
					ties.delete(key); // re-insert so the newest line also comes last
					ties.set(key, { a, b, k: pair.k });
				}
				break;
			case 'untie':
				for (const pair of line.pairs) ties.delete(tieKey(personId(pair.a), personId(pair.b)));
				break;
			case 'remove':
				for (const name of line.names) {
					const id = personId(name);
					if (!people.has(id)) {
						issues.push({ line: index + 1, message: `No one called ${cleanName(name)} yet.` });
						continue;
					}
					people.delete(id);
					for (const [key, tie] of ties) if (tie.a === id || tie.b === id) ties.delete(key);
					for (const group of groups.values()) {
						group.members = group.members.filter((member) => member !== id);
						group.leaders = group.leaders.filter((leader) => leader !== id);
					}
				}
				break;
			case 'ungroup':
				if (!groups.delete(groupId(line.name))) {
					issues.push({ line: index + 1, message: `No group called ${line.name} yet.` });
				}
				break;
			case 'group': {
				const id = groupId(line.name);
				const group = groups.get(id) ?? { id, name: line.name, members: [], leaders: [] };
				for (const name of line.members) {
					const member = ensure(name);
					if (!group.members.includes(member)) group.members.push(member);
				}
				for (const name of line.leaders) {
					const leader = personId(name);
					if (!group.leaders.includes(leader)) group.leaders.push(leader);
				}
				groups.set(id, group);
				break;
			}
		}
	});
	return {
		net: {
			people: [...people].map(([id, name]) => ({ id, name })),
			ties: [...ties.values()],
			groups: [...groups.values()]
		},
		issues
	};
}

// ---- writing lines back -------------------------------------------------------------

function writePairs(pairs: Pair[], prefix = '') {
	const out: string[] = [];
	let current: { a: string; k: Closeness; bs: string[] } | null = null;
	for (const pair of pairs) {
		if (current && personId(current.a) === personId(pair.a) && current.k === pair.k) {
			current.bs.push(pair.b);
			continue;
		}
		if (current)
			out.push(`${prefix}${current.a} ${CLOSENESS_MARK[current.k]} ${current.bs.join(', ')}`);
		current = { a: pair.a, k: pair.k, bs: [pair.b] };
	}
	if (current)
		out.push(`${prefix}${current.a} ${CLOSENESS_MARK[current.k]} ${current.bs.join(', ')}`);
	return out;
}

/** The text for one line, or several when a line had to be split. Empty means drop it. */
function writeLine(line: Line): string[] {
	switch (line.op) {
		case 'people':
			return line.names.length ? [line.names.join(', ')] : [];
		case 'ties':
			return writePairs(line.pairs);
		case 'untie':
			return writePairs(line.pairs, 'rm ');
		case 'remove':
			return line.names.length ? [`rm ${line.names.join(', ')}`] : [];
		case 'ungroup':
			return [`rm #${line.name}`];
		case 'group': {
			const leaders = new Set(line.leaders.map(personId));
			const members = line.members.map((name) => (leaders.has(personId(name)) ? `${name}*` : name));
			return [`#${line.name}: ${members.join(', ')}`];
		}
		default:
			return [];
	}
}

/**
 * Rewrites only the lines that `change` returns a new value for. Returning null drops the line,
 * undefined leaves it exactly as typed.
 */
function rewrite(text: string, change: (line: Line, index: number) => Line | null | undefined) {
	const out: string[] = [];
	text.split('\n').forEach((raw, index) => {
		const next = change(parseLine(raw), index);
		if (next === undefined) out.push(raw);
		else if (next !== null) out.push(...writeLine(next));
	});
	return out.join('\n');
}

function samePair(pair: Pair, a: string, b: string) {
	const x = personId(pair.a);
	const y = personId(pair.b);
	return (x === a && y === b) || (x === b && y === a);
}

function appendLine(text: string, line: string) {
	const trimmed = text.replace(/\s+$/, '');
	return trimmed ? `${trimmed}\n${line}\n` : `${line}\n`;
}

/** Sets how close two people are (0 removes the tie), touching as few lines as it can. */
export function setTie(text: string, aName: string, bName: string, k: Closeness | 0) {
	const a = personId(aName);
	const b = personId(bName);
	const lines = text.split('\n').map(parseLine);
	const singles = lines.flatMap((line, index) =>
		line.op === 'ties' && line.pairs.length === 1 && samePair(line.pairs[0]!, a, b) ? [index] : []
	);
	const keep = k !== 0 ? singles.at(-1) : undefined;
	const next = rewrite(text, (line, index) => {
		if (index === keep && line.op === 'ties') {
			return { op: 'ties', pairs: [{ ...line.pairs[0]!, k: k as Closeness }] };
		}
		if (line.op !== 'ties' && line.op !== 'untie') return undefined;
		if (!line.pairs.some((pair) => samePair(pair, a, b))) return undefined;
		const pairs = line.pairs.filter((pair) => !samePair(pair, a, b));
		return pairs.length ? { ...line, pairs } : null;
	});
	if (k === 0 || keep !== undefined) return next;
	return appendLine(next, `${cleanName(aName)} ${CLOSENESS_MARK[k]} ${cleanName(bName)}`);
}

/** Takes a person out of every line that names them. */
export function removePerson(text: string, name: string) {
	const id = personId(name);
	const other = (n: string) => personId(n) !== id;
	return rewrite(text, (line) => {
		switch (line.op) {
			case 'people':
			case 'remove':
				return line.names.every(other) ? undefined : { ...line, names: line.names.filter(other) };
			case 'ties':
			case 'untie': {
				if (line.pairs.every((pair) => other(pair.a) && other(pair.b))) return undefined;
				const pairs = line.pairs.filter((pair) => other(pair.a) && other(pair.b));
				return pairs.length ? { ...line, pairs } : null;
			}
			case 'group':
				return line.members.every(other)
					? undefined
					: { ...line, members: line.members.filter(other), leaders: line.leaders.filter(other) };
			default:
				return undefined;
		}
	});
}

/** Renames a person on every line that names them. */
export function renamePerson(text: string, from: string, to: string) {
	const id = personId(from);
	const name = cleanName(to);
	if (!name || badName(name)) return text;
	const swap = (n: string) => (personId(n) === id ? name : n);
	return rewrite(text, (line) => {
		switch (line.op) {
			case 'people':
			case 'remove':
				return line.names.some((n) => personId(n) === id)
					? { ...line, names: line.names.map(swap) }
					: undefined;
			case 'ties':
			case 'untie':
				return line.pairs.some((p) => personId(p.a) === id || personId(p.b) === id)
					? { ...line, pairs: line.pairs.map((p) => ({ ...p, a: swap(p.a), b: swap(p.b) })) }
					: undefined;
			case 'group':
				return line.members.some((n) => personId(n) === id)
					? { ...line, members: line.members.map(swap), leaders: line.leaders.map(swap) }
					: undefined;
			default:
				return undefined;
		}
	});
}

/**
 * The network written out fresh: notes at the top kept, then people, ties by person, groups.
 * Reading it back gives the same network.
 */
export function tidyText(text: string) {
	const { net } = readText(text);
	const notes: string[] = [];
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		if (line.startsWith('//')) notes.push(line);
		else if (line) break;
	}
	const name = new Map(net.people.map((person) => [person.id, person.name]));
	const tied = new Set(net.ties.flatMap((tie) => [tie.a, tie.b]));
	const grouped = new Set(net.groups.flatMap((group) => group.members));
	const loners = net.people.filter((person) => !tied.has(person.id) && !grouped.has(person.id));
	const out = [...notes];
	if (notes.length) out.push('');
	if (loners.length) out.push(loners.map((person) => person.name).join(', '), '');
	const ties = net.ties
		.map((tie) => ({ a: name.get(tie.a)!, b: name.get(tie.b)!, k: tie.k }))
		.map((pair) => (pair.a.localeCompare(pair.b) <= 0 ? pair : { a: pair.b, b: pair.a, k: pair.k }))
		.sort((x, y) => x.a.localeCompare(y.a) || y.k - x.k || x.b.localeCompare(y.b));
	out.push(...writePairs(ties));
	if (net.groups.length) out.push('');
	for (const group of net.groups) {
		out.push(
			...writeLine({
				op: 'group',
				name: group.name,
				members: group.members.map((id) => name.get(id)!),
				leaders: group.leaders.map((id) => name.get(id)!)
			})
		);
	}
	return `${out.join('\n').trim()}\n`;
}

/** The note that older versions put at the top of every page. New pages start with STARTER_TEXT instead. */
export const OLD_HELP_NOTE = `// One line each. Dashes show how close two people are:
// - know   -- friends   --- close   ---- best friends   x tension
// #Group: Name, Name*   (* is a leader)    rm Name   removes`;

/** A page's text without the old note at its top, if it still has it word for word. */
export function withoutOldHelpNote(text: string) {
	return text.startsWith(OLD_HELP_NOTE)
		? text.slice(OLD_HELP_NOTE.length).replace(/^\n+/, '')
		: text;
}

/** What a new page starts with: a few lines that show every kind of line by example. */
export const STARTER_TEXT = `Me
Me - Acquaintance
Me -- Friend
Me --- Close Friend
Me ---- Best Friend

Dad ---- Mom
Me ---- Dad
Me ---- Mom

#Family: Me, Dad, Mom
#Working: Friend, Acquaintance

Me x Enemy
`;

export const EXAMPLE_TEXT = `Maya ---- Ben
Maya --- Priya
Ben -- Priya, Leo
Jo ---- Zoe
Zoe --- Nina
Aiden -- Jo
Leo -- Aiden
Nina x Ben
Lucy

#Robotics: Maya, Ben, Priya*, Leo
#Band: Jo, Zoe*, Nina, Aiden
`;
