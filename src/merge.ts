// Three-way merge of a shard's files, the one implementation the Worker (proposals that fall
// behind, the MCP server) and the CLI (`shard pull` over local changes) share. Text files merge
// by lines, the way git does: a change made on one side only is taken, the same change made on
// both is taken once, and different changes to the same or touching lines are a conflict, left in
// the text between markers. Any other file merges whole: a conflict when both sides changed it.
// Pure code with no imports, so Node's type stripping runs it as it is (docs/features/PROPOSALS.md).

/** The files of one side of a merge: path to content. A missing path is a file that side lacks. */
export type Files = Map<string, Uint8Array>;

/** The names the conflict markers carry, like git's `<<<<<<< HEAD`. */
export interface Labels {
	mine: string;
	theirs: string;
}

const TEXT = /\.(html?|css|m?js|json|svg|txt|md|xml|csv)$/i;
// A bound on the work of one diff: two versions of a page an agent edited differ by far less.
const MAX_EDITS = 2000;

/** Whether a text still holds a conflict block a merge left in it, start, middle and end. */
export function hasConflictMarkers(text: string): boolean {
	return /^<{7}( .*)?\r?\n[\s\S]*?^={7}\r?\n[\s\S]*?^>{7}( .*)?$/m.test(text);
}

/** Whether a path merges by lines: the kinds of file an agent writes as text. */
export function isText(path: string): boolean {
	return TEXT.test(path);
}

/** How a merge reads one kind of file: when two are equal, the text of one, a file from a text. */
export interface Source<T> {
	same(a: T, b: T): boolean;
	text(file: T): string | Promise<string>;
	fromText(text: string): T;
}

/**
 * Merges `mine` and `theirs`, both made from `base`, with any representation of a file: bytes in
 * the CLI, R2 objects in the Worker, read only when a text merge needs them. A path missing on one
 * side and changed on the other is a conflict that keeps the changed file; a conflicting file that
 * is not text keeps `mine`.
 */
export async function mergeTree<T>(
	base: Map<string, T>,
	mine: Map<string, T>,
	theirs: Map<string, T>,
	labels: Labels,
	source: Source<T>,
): Promise<{ files: Map<string, T>; conflicts: string[] }> {
	const same = (x: T | undefined, y: T | undefined) =>
		x === undefined || y === undefined ? x === y : source.same(x, y);
	const files = new Map<string, T>();
	const conflicts: string[] = [];
	const paths = new Set([...base.keys(), ...mine.keys(), ...theirs.keys()]);
	for (const path of [...paths].sort()) {
		const b = base.get(path);
		const m = mine.get(path);
		const t = theirs.get(path);
		let out: T | undefined;
		if (same(m, t)) out = m;
		else if (same(m, b)) out = t;
		else if (same(t, b)) out = m;
		else if (m === undefined || t === undefined) {
			out = m ?? t;
			conflicts.push(path);
		} else if (isText(path)) {
			const original = b === undefined ? '' : await source.text(b);
			const merged = mergeText(original, await source.text(m), await source.text(t), labels);
			out = source.fromText(merged.text);
			if (merged.conflicts > 0) conflicts.push(path);
		} else {
			out = m;
			conflicts.push(path);
		}
		if (out !== undefined) files.set(path, out);
	}
	return { files, conflicts };
}

const BYTES: Source<Uint8Array> = {
	same: (x, y) => x.byteLength === y.byteLength && x.every((b, i) => b === y[i]),
	text: (file) => new TextDecoder().decode(file),
	fromText: (text) => new TextEncoder().encode(text),
};

/** mergeTree on files held as bytes, as the CLI reads them from disk. */
export function mergeFiles(base: Files, mine: Files, theirs: Files, labels: Labels) {
	return mergeTree(base, mine, theirs, labels, BYTES);
}

/** The merge of one text: the result, and how many conflict blocks it holds. */
export function mergeText(
	base: string,
	mine: string,
	theirs: string,
	labels: Labels,
): { text: string; conflicts: number } {
	if (mine === theirs || theirs === base) return { text: mine, conflicts: 0 };
	if (mine === base) return { text: theirs, conflicts: 0 };
	const o = lines(base);
	const a = lines(mine);
	const b = lines(theirs);
	const hunks = [
		...diff(o, a).map((h) => ({ ...h, side: 0 as const })),
		...diff(o, b).map((h) => ({ ...h, side: 1 as const })),
	].sort((x, y) => x.oStart - y.oStart || x.oEnd - y.oEnd);

	const out: string[] = [];
	let conflicts = 0;
	let at = 0;
	// Each side's shift between base positions and its own, before the group being merged.
	const shift = [0, 0];
	for (let i = 0; i < hunks.length;) {
		// A group: hunks whose base ranges overlap or touch, which must be merged together.
		let lo = hunks[i].oStart;
		let hi = hunks[i].oEnd;
		let j = i + 1;
		while (j < hunks.length && hunks[j].oStart <= hi) {
			hi = Math.max(hi, hunks[j].oEnd);
			j++;
		}
		const group = hunks.slice(i, j);
		out.push(...o.slice(at, lo));
		const delta = [0, 0];
		for (const h of group) delta[h.side] += h.sEnd - h.sStart - (h.oEnd - h.oStart);
		const sideText = (side: 0 | 1) => {
			const src = side === 0 ? a : b;
			return src.slice(lo + shift[side], hi + shift[side] + delta[side]);
		};
		const sides = new Set(group.map((h) => h.side));
		if (sides.size === 1) out.push(...sideText(group[0].side));
		else {
			const ours = sideText(0);
			const others = sideText(1);
			if (ours.join('') === others.join('')) out.push(...ours);
			else {
				conflicts++;
				out.push(`<<<<<<< ${labels.mine}\n`, ...ended(ours), '=======\n');
				out.push(...ended(others), `>>>>>>> ${labels.theirs}\n`);
			}
		}
		shift[0] += delta[0];
		shift[1] += delta[1];
		at = hi;
		i = j;
	}
	out.push(...o.slice(at));
	return { text: out.join(''), conflicts };
}

/** A changed region: base lines `[oStart, oEnd)` became the side's lines `[sStart, sEnd)`. */
interface Hunk {
	oStart: number;
	oEnd: number;
	sStart: number;
	sEnd: number;
}

// Myers' O(ND) diff on lines, compared as numbers: fast when the two texts differ by little,
// which is the case of two edits of the same page. Returns the changed regions in order.
function diff(o: string[], s: string[]): Hunk[] {
	const ids = new Map<string, number>();
	const id = (line: string) => {
		let n = ids.get(line);
		if (n === undefined) ids.set(line, (n = ids.size));
		return n;
	};
	const x = o.map(id);
	const y = s.map(id);
	const n = x.length;
	const m = y.length;
	const max = n + m;
	const offset = max + 1;
	const v = new Int32Array(2 * max + 3);
	// Each round keeps only the diagonals it can reach, so memory grows with D², not D·(N+M).
	const trace: Int32Array[] = [];
	let found = false;
	for (let d = 0; d <= max && !found; d++) {
		// Past this many edits the two texts have little in common: one change for the whole.
		if (d > MAX_EDITS) return [{ oStart: 0, oEnd: n, sStart: 0, sEnd: m }];
		trace.push(v.slice(offset - d - 1, offset + d + 2));
		for (let k = -d; k <= d; k += 2) {
			let i =
				k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
					? v[offset + k + 1]
					: v[offset + k - 1] + 1;
			let j = i - k;
			while (i < n && j < m && x[i] === y[j]) {
				i++;
				j++;
			}
			v[offset + k] = i;
			if (i >= n && j >= m) {
				found = true;
				break;
			}
		}
	}
	// Walk back through the saved frontiers: each step is a deletion, an insertion or a match.
	const steps: ('=' | '-' | '+')[] = [];
	let i = n;
	let j = m;
	for (let d = trace.length - 1; d >= 0 && (i > 0 || j > 0); d--) {
		// Diagonal k of round d sits at k + d + 1 in its slice.
		const t = (k: number) => trace[d][k + d + 1];
		const k = i - j;
		const down = k === -d || (k !== d && t(k - 1) < t(k + 1));
		const prevK = down ? k + 1 : k - 1;
		const prevI = t(prevK);
		const prevJ = prevI - prevK;
		while (i > prevI && j > prevJ) {
			steps.push('=');
			i--;
			j--;
		}
		if (d > 0) steps.push(down ? '+' : '-');
		i = prevI;
		j = prevJ;
	}
	steps.reverse();
	const hunks: Hunk[] = [];
	let oi = 0;
	let si = 0;
	let open: Hunk | null = null;
	for (const step of steps) {
		if (step === '=') {
			if (open) hunks.push(open);
			open = null;
			oi++;
			si++;
			continue;
		}
		open ??= { oStart: oi, oEnd: oi, sStart: si, sEnd: si };
		if (step === '-') open.oEnd = ++oi;
		else open.sEnd = ++si;
	}
	if (open) hunks.push(open);
	return hunks;
}

// Lines keep their ending, so the merge gives back exactly the bytes it was given.
function lines(text: string): string[] {
	return text === '' ? [] : text.split(/(?<=\n)/);
}

// A side of a conflict that does not end with a newline would glue the next marker to its last line.
function ended(part: string[]): string[] {
	if (part.length === 0 || part[part.length - 1].endsWith('\n')) return part;
	return [...part.slice(0, -1), `${part[part.length - 1]}\n`];
}
