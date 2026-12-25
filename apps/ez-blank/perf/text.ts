const LINES = [
	(n: number) => `The quick brown fox jumps over the lazy dog and keeps on ${n}`,
	(n: number) => `## Part ${n}`,
	(n: number) => `- a list item with **bold** words in it ${n}`,
	() => '',
	(n: number) => `Another paragraph with \`code\` and *some* more of it, long enough that it wraps onto a second row in the editor's column ${n}`
];
export const pageText = (count: number) => Array.from({ length: count }, (_, n) => LINES[n % 5]!(n)).join('\n');
