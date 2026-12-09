import { describe, expect, it } from 'vitest';
import { type Files, mergeFiles, mergeText } from '../src/merge';

const L = { mine: 'mine', theirs: 'theirs' };
const page = (...rows: string[]) => rows.map((r) => `${r}\n`).join('');
const enc = (s: string) => new TextEncoder().encode(s);
const files = (o: Record<string, string>): Files =>
	new Map(Object.entries(o).map(([k, v]) => [k, enc(v)]));
const text = (f: Files, path: string) => new TextDecoder().decode(f.get(path));

describe('mergeText', () => {
	const base = page('<h1>Listino</h1>', '<p>Tre piani</p>', '<div>Base</div>', '<div>Studio</div>');

	it('takes changes made on different lines from both sides', () => {
		const mine = base.replace('Listino', 'Prezzi 2027');
		const theirs = base.replace('<div>Studio</div>', '<div class="pick">Studio</div>');
		const r = mergeText(base, mine, theirs, L);
		expect(r.conflicts).toBe(0);
		expect(r.text).toBe(
			page(
				'<h1>Prezzi 2027</h1>',
				'<p>Tre piani</p>',
				'<div>Base</div>',
				'<div class="pick">Studio</div>',
			),
		);
	});

	it('takes the same change once', () => {
		const both = base.replace('Tre piani', 'Tre piani, senza vincoli');
		expect(mergeText(base, both, both, L)).toEqual({ text: both, conflicts: 0 });
	});

	it('marks different changes to the same line as a conflict', () => {
		const mine = base.replace('Listino', 'Prezzi');
		const theirs = base.replace('Listino', 'Listino 2027');
		const r = mergeText(base, mine, theirs, L);
		expect(r.conflicts).toBe(1);
		expect(r.text).toBe(
			page(
				'<<<<<<< mine',
				'<h1>Prezzi</h1>',
				'=======',
				'<h1>Listino 2027</h1>',
				'>>>>>>> theirs',
				'<p>Tre piani</p>',
				'<div>Base</div>',
				'<div>Studio</div>',
			),
		);
	});

	it('marks changes to touching lines as a conflict, as git does', () => {
		const mine = base.replace('Tre piani', 'Due piani');
		const theirs = base.replace('<div>Base</div>', '<div>Base+</div>');
		expect(mergeText(base, mine, theirs, L).conflicts).toBe(1);
	});

	it('keeps insertions and deletions on both sides', () => {
		const mine = page(
			'<h1>Listino</h1>',
			'<p>Nuovo</p>',
			'<p>Tre piani</p>',
			'<div>Base</div>',
			'<div>Studio</div>',
		);
		const theirs = page('<h1>Listino</h1>', '<p>Tre piani</p>', '<div>Base</div>');
		const r = mergeText(base, mine, theirs, L);
		expect(r.conflicts).toBe(0);
		expect(r.text).toBe(
			page('<h1>Listino</h1>', '<p>Nuovo</p>', '<p>Tre piani</p>', '<div>Base</div>'),
		);
	});

	it('keeps a last line without a newline, and ends a conflict side before its marker', () => {
		const r = mergeText('a\nb', 'a\nc', 'a\nd', L);
		expect(r.text).toBe('a\n<<<<<<< mine\nc\n=======\nd\n>>>>>>> theirs\n');
		expect(mergeText('a\nm\nb', 'x\nm\nb', 'a\nm\nb2', L).text).toBe('x\nm\nb2');
	});

	it('merges two edits of a long page quickly', () => {
		const long = page(...Array.from({ length: 5000 }, (_, i) => `<p>row ${i}</p>`));
		const mine = long.replace('<p>row 10</p>', '<p>ten</p>');
		const theirs = long.replace('<p>row 4990</p>', '<p>near the end</p>');
		const started = performance.now();
		const r = mergeText(long, mine, theirs, L);
		expect(performance.now() - started).toBeLessThan(500);
		expect(r.conflicts).toBe(0);
		expect(r.text).toContain('<p>ten</p>');
		expect(r.text).toContain('<p>near the end</p>');
	});

	it('gives up line by line on texts rewritten from top to bottom', () => {
		const old = page(...Array.from({ length: 3000 }, (_, i) => `a${i}`));
		const mine = page(...Array.from({ length: 3000 }, (_, i) => `b${i}`));
		const theirs = page(...Array.from({ length: 3000 }, (_, i) => `c${i}`));
		const r = mergeText(old, mine, theirs, L);
		expect(r.conflicts).toBe(1);
	});
});

describe('mergeFiles', () => {
	it('takes whole files changed on one side, and new files from either', async () => {
		const base = files({ 'index.html': 'a\n', 'logo.png': 'x' });
		const mine = files({ 'index.html': 'a\n', 'logo.png': 'y', 'new.css': 'p{}' });
		const theirs = files({ 'index.html': 'b\n', 'logo.png': 'x' });
		const r = await mergeFiles(base, mine, theirs, L);
		expect(r.conflicts).toEqual([]);
		expect(text(r.files, 'index.html')).toBe('b\n');
		expect(text(r.files, 'logo.png')).toBe('y');
		expect(text(r.files, 'new.css')).toBe('p{}');
	});

	it('drops a file one side removed and the other left alone', async () => {
		const r = await mergeFiles(files({ 'a.html': '1' }), files({}), files({ 'a.html': '1' }), L);
		expect(r.files.has('a.html')).toBe(false);
		expect(r.conflicts).toEqual([]);
	});

	it('is a conflict when a binary file or a removed one changed on both sides', async () => {
		const base = files({ 'logo.png': 'x', 'old.html': '1\n' });
		const mine = files({ 'logo.png': 'y' });
		const theirs = files({ 'logo.png': 'z', 'old.html': '2\n' });
		const r = await mergeFiles(base, mine, theirs, L);
		expect(r.conflicts).toEqual(['logo.png', 'old.html']);
		expect(text(r.files, 'logo.png')).toBe('y');
		expect(text(r.files, 'old.html')).toBe('2\n');
	});
});
