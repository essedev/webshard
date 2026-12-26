// Boards: several pages of shards laid out on one plane, to look at side by side (the screens of a
// flow, the variants of a proposal, one page at two widths). A board is composed by a person or an
// agent through the API, the CLI or the MCP server, and changed afterwards by operations (move a
// frame, add a page, rename a section) from the same clients and from the browser at `/<id>/`,
// where each frame is the shard's own review page, embedded (docs/features/BOARDS.md).
//
// This module holds the layout, which belongs to the team: sections, frames, reading order. What
// people draw and write on the plane (notes, strokes, arrows) is in marks.ts, and comments on the
// board are comments with the board's id.
//
// A board lives in R2 at `_boards/<id>.json`, written through mutateJson like a manifest. Every
// change is a revision: the board keeps an index of the recent ones and each one's layout sits at
// `_board-revs/<id>/<rev>.json`, outside `_boards/` so that listing boards never reads them. Its
// id has the shape of a shard's, and its link is the only secret, as for a shard.

import { BadRequest, Conflict } from './http';
import {
	type Manifest,
	type Proposal,
	type Version,
	findProposal,
	findVersion,
	getFile,
	getManifest,
	isLive,
	isValidId,
	isValidPath,
	latest,
	locate,
	mutateJson,
	newId,
} from './mocks';

/** How much one board may hold. */
export const LIMITS = {
	frames: 24,
	sections: 12,
	notes: 40,
	title: 200,
	note: 4000,
	revisions: 200,
} as const;

/** One page of a shard on the board, at the width it renders at. */
export interface BoardFrame {
	id: string;
	shard: string;
	// A pinned version, or a proposal (seen by the team only); neither means the latest version.
	version: number | null;
	proposal: number | null;
	// A page of that version; null means its entry page.
	page: string | null;
	title: string | null;
	section: string | null;
	x: number;
	y: number;
	w: number;
	h: number;
	// Placed by hand (the composer sent x and y): a writer that rebuilds the layout sends them back,
	// so the server does not place it again. Absent on frames placed by the server.
	placed?: true;
}

/** A labelled area holding frames in a row. */
export interface BoardSection {
	id: string;
	title: string;
	note: string | null;
	x: number;
	y: number;
	w: number;
	h: number;
}

/**
 * A note a composer sent with the layout, placed by the server next to the frame it is about or
 * under the last section: it becomes a mark (marks.ts) when the board is stored.
 */
export interface PlacedNote {
	text: string;
	by: string | null;
	near: string | null;
	x: number;
	y: number;
	w: number;
}

/** One revision of the layout, as the board's index lists it. */
export interface BoardRevision {
	rev: number;
	by: string;
	at: string;
	// When a run of changes by the same person, folded into this revision, began.
	since: string;
	// What changed, as short descriptions ("move_frame f2"), for the history panel.
	ops: string[];
}

/** An arrow between two frames: a link from one page to the other, or a proposal of a version. */
export interface BoardArrow {
	from: string;
	to: string;
	kind: 'link' | 'fork';
}

/** What left a board lately; a frame comes with what `bring_back_frame` needs to undo it. */
interface Removed {
	id: string;
	by: string;
	at: string;
	frame?: BoardFrame;
	// Its place in the reading order, -1 when it had none.
	step?: number;
}

export interface Board {
	id: string;
	title: string;
	sections: BoardSection[];
	frames: BoardFrame[];
	arrows: BoardArrow[];
	// Frame ids in reading order: the board can be played as a sequence. Empty: no order.
	order: string[];
	// Bumped by every change of layout: a writer names the one it started from.
	rev: number;
	// The recent revisions, oldest first, at most LIMITS.revisions.
	history?: BoardRevision[];
	// Who removed a frame or a section lately, so an operation on it can say so.
	removed?: Removed[];
	// The answers to the latest operation requests, so a request sent again is not applied twice.
	requests?: { id: string; by: string; rev: number; results: OpResult[] }[];
	// Notes from before notes were marks: moved to marks the first time the board is read.
	notes?: (PlacedNote & { id: string })[];
	by: string;
	createdAt: string;
	updatedAt: string;
	expiresAt: string | null;
	deletedAt: string | null;
}

const boardKey = (id: string) => `_boards/${id}.json`;
const ITEM_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const GAP = 120;
const PAD = 80;
const HEAD = 110;
const SECTION_GAP = 220;
export const NOTE_W = 440;
const NOTE_GAP = 32;

// A note's height on the board, from its length, as board.css sets it (26 px text on 36 px lines,
// 24 px of padding, a 40 px footer): enough to keep the notes under a frame from overlapping.
export function noteHeight(text: string, w: number): number {
	const perLine = Math.max(8, Math.floor((w - 48) / 13));
	const lines = text
		.split('\n')
		.reduce((n, line) => n + Math.max(1, Math.ceil(line.length / perLine)), 0);
	return 48 + 40 + lines * 36;
}

export async function getBoard(bucket: R2Bucket, id: string): Promise<Board | null> {
	if (!isValidId(id)) return null;
	const obj = await bucket.get(boardKey(id));
	return obj ? ((await obj.json()) as Board) : null;
}

export function isBoardLive(b: Board, now = new Date()): boolean {
	if (b.deletedAt) return false;
	return b.expiresAt === null || new Date(b.expiresAt) > now;
}

/** Every board, most recently changed first. */
export async function listBoards(bucket: R2Bucket): Promise<Board[]> {
	const keys: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await bucket.list({ prefix: '_boards/', cursor });
		keys.push(...page.objects.map((o) => o.key));
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	const boards = await Promise.all(
		keys.map(async (k) => {
			const obj = await bucket.get(k);
			return obj ? ((await obj.json()) as Board) : null;
		}),
	);
	return boards
		.filter((b): b is Board => b !== null)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Writes a new board; its id is fresh, so no other writer can hold it. */
export async function createBoard(bucket: R2Bucket, b: Board): Promise<void> {
	await bucket.put(boardKey(b.id), JSON.stringify(b), {
		httpMetadata: { contentType: 'application/json' },
	});
}

/** A conditional change of a board, like `mutate` for manifests. */
export async function mutateBoard<T>(
	bucket: R2Bucket,
	id: string,
	change: (b: Board) => { next: Board; result: T } | Promise<{ next: Board; result: T }>,
) {
	const done = await mutateJson(bucket, boardKey(id), change);
	return done ? { board: done.doc, result: done.result } : null;
}

/** Deletes a board for good, with the layouts of its revisions. */
export async function purgeBoard(bucket: R2Bucket, id: string): Promise<void> {
	let cursor: string | undefined;
	do {
		const page = await bucket.list({ prefix: `_board-revs/${id}/`, cursor });
		if (page.objects.length > 0) await bucket.delete(page.objects.map((o) => o.key));
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	await bucket.delete(boardKey(id));
}

/** The frames of a board a reader outside the team does not get: those holding a proposal. */
export function hiddenFrames(b: Pick<Board, 'frames'>, team: boolean): Set<string> {
	return new Set(team ? [] : b.frames.filter((f) => f.proposal !== null).map((f) => f.id));
}

// A guest never gets a shard's id from a board: each frame is served at `/<board>~<frame>/`, an
// address that holds only what the frame shows and stops answering with the board, the frame or the
// shard. `~` is outside the characters of an id, so the two parts cannot be confused.
/** The address segment a guest reaches a frame at, in place of its shard's id. */
export function frameRef(boardId: string, frameId: string): string {
	return `${boardId}~${frameId}`;
}

/** What a guest reaches through a frame of a board. */
export interface FrameScope {
	ref: string;
	board: Board;
	frame: BoardFrame;
	version: Version;
	// The shard as this frame shows it: that one version, no other and no proposal.
	manifest: Manifest;
	// The versions this frame showed before, when it follows the shard: a page opened a moment before
	// a push is still on one of them, and what is being written there is accepted.
	past: Version[];
}

/**
 * The frame behind a `<board>~<frame>` segment: null when the segment is not one, or when the
 * board, the frame, its shard or its version is no longer there, or the frame holds a proposal,
 * which only the team sees and opens on the shard itself.
 */
export async function frameScope(bucket: R2Bucket, ref: string): Promise<FrameScope | null> {
	const [boardId, frameId, ...rest] = ref.split('~');
	if (frameId === undefined || rest.length > 0 || !ITEM_ID.test(frameId)) return null;
	const board = await getBoard(bucket, boardId);
	if (!board || !isBoardLive(board)) return null;
	const frame = board.frames.find((f) => f.id === frameId);
	if (!frame || frame.proposal !== null) return null;
	const m = await getManifest(bucket, frame.shard);
	if (!m || !isLive(m)) return null;
	const version = frame.version === null ? latest(m) : findVersion(m, frame.version);
	if (!version) return null;
	return {
		ref,
		board,
		frame,
		version,
		manifest: { ...m, versions: [version], proposals: [] },
		past: frame.version === null ? m.versions.filter((v) => v.n < version.n) : [],
	};
}

// What a composer sends: sections of frames in reading order, notes, and whether the board is a
// sequence. Positions are optional: the server places what has none.
interface FrameInput {
	id?: unknown;
	shard?: unknown;
	version?: unknown;
	proposal?: unknown;
	page?: unknown;
	title?: unknown;
	width?: unknown;
	height?: unknown;
	x?: unknown;
	y?: unknown;
}

/**
 * A board's layout from what a composer sent: validated against the shards it names, placed, with
 * the arrows its pages imply. Throws BadRequest on anything it cannot honor.
 */
export async function layout(
	bucket: R2Bucket,
	input: Record<string, unknown>,
	by: string,
): Promise<Layout & { notes: PlacedNote[] }> {
	known(input, ['title', 'sections', 'notes', 'order', 'rev', 'ttl'], 'board');
	const title = text(input.title, 'title', LIMITS.title) ?? 'Board';
	const rawSections = list(input.sections, 'sections');
	if (rawSections.length === 0) throw new BadRequest('a board needs at least one section');
	if (rawSections.length > LIMITS.sections) {
		throw new BadRequest(`a board holds at most ${LIMITS.sections} sections`);
	}

	const manifests = new Map<string, Manifest>();
	const frames: BoardFrame[] = [];
	const sections: BoardSection[] = [];
	const ids = new Set<string>();
	const claim = (value: unknown, fallback: string, what: string) => {
		const id = value === undefined ? fallback : value;
		if (typeof id !== 'string' || !ITEM_ID.test(id)) {
			throw new BadRequest(
				`${what} id must be lowercase letters, digits and dashes: ${String(id)}`,
			);
		}
		if (ids.has(id)) throw new BadRequest(`two items share the id ${id}`);
		ids.add(id);
		return id;
	};

	let y = 0;
	for (const [si, raw] of rawSections.entries()) {
		const s = object(raw, 'section');
		known(s, ['id', 'title', 'note', 'frames'], 'section');
		const sectionId = claim(s.id, `s${si + 1}`, 'a section');
		const items = list(s.frames, 'section frames');
		if (items.length === 0) throw new BadRequest(`section ${sectionId} has no frames`);
		let x = PAD;
		let tallest = 0;
		const placed: BoardFrame[] = [];
		for (const item of items) {
			if (frames.length + placed.length >= LIMITS.frames) {
				throw new BadRequest(`a board holds at most ${LIMITS.frames} frames`);
			}
			const f = item as FrameInput;
			if (typeof f !== 'object' || f === null) throw new BadRequest('a frame must be an object');
			known(
				f,
				['id', 'shard', 'version', 'proposal', 'page', 'title', 'width', 'height', 'x', 'y'],
				'frame',
			);
			const frame = await resolveFrame(
				bucket,
				manifests,
				f,
				claim(f.id, `f${frames.length + placed.length + 1}`, 'a frame'),
			);
			frame.section = sectionId;
			const fx = optionalNumber(f.x, 'x');
			const fy = optionalNumber(f.y, 'y');
			frame.x = fx ?? x;
			frame.y = fy ?? y + HEAD;
			if (fx !== null && fy !== null) frame.placed = true;
			x = Math.max(x, frame.x + frame.w + GAP);
			tallest = Math.max(tallest, frame.y - (y + HEAD) + frame.h);
			placed.push(frame);
		}
		const w = Math.max(...placed.map((f) => f.x + f.w)) + PAD;
		const h = HEAD + tallest + PAD;
		sections.push({
			id: sectionId,
			title: text(s.title, 'section title', LIMITS.title) ?? '',
			note: text(s.note, 'section note', LIMITS.title),
			x: 0,
			y,
			w,
			h,
		});
		frames.push(...placed);
		y += h + SECTION_GAP;
	}

	// Notes sit under the frame they are about, stacked, and their section grows to hold them; the
	// sections below move down by as much. Notes about no frame go under the last section.
	const notes: PlacedNote[] = [];
	const rawNotes = list(input.notes, 'notes');
	if (rawNotes.length > LIMITS.notes) {
		throw new BadRequest(`a board holds at most ${LIMITS.notes} notes`);
	}
	const under = new Map<string, number>();
	const free: PlacedNote[] = [];
	for (const raw of rawNotes) {
		const n = object(raw, 'note');
		// An id from a file pulled before notes were marks is let through and dropped.
		known(n, ['id', 'text', 'near', 'by'], 'note');
		const body = text(n.text, 'note text', LIMITS.note);
		if (!body) throw new BadRequest('a note needs a text');
		const near = n.near === undefined || n.near === null ? null : String(n.near);
		const anchor = near === null ? null : frames.find((f) => f.id === near);
		if (near !== null && !anchor) throw new BadRequest(`note near an unknown frame: ${near}`);
		const note: PlacedNote = {
			text: body,
			by: text(n.by, 'note author', 60) ?? by,
			near,
			x: 0,
			y: 0,
			w: NOTE_W,
		};
		if (anchor) {
			const below = under.get(anchor.id) ?? 0;
			note.x = anchor.x;
			note.y = anchor.y + anchor.h + NOTE_GAP + below;
			under.set(anchor.id, below + noteHeight(body, note.w) + NOTE_GAP);
		} else free.push(note);
		notes.push(note);
	}
	let shift = 0;
	for (const section of sections) {
		const move = (item: { y: number }) => void (item.y += shift);
		if (shift > 0) {
			section.y += shift;
			for (const f of frames) if (f.section === section.id && !f.placed) move(f);
			for (const n of notes) {
				const f = n.near && frames.find((x) => x.id === n.near);
				if (f && f.section === section.id) move(n);
			}
		}
		const held = frames.filter((f) => f.section === section.id);
		const bottom = Math.max(...held.map((f) => f.y + f.h + (under.get(f.id) ?? 0)));
		const grow = bottom + PAD - (section.y + section.h);
		if (grow > 0) {
			section.h += grow;
			shift += grow;
		}
	}
	const last = sections[sections.length - 1];
	const floor = last.y + last.h + SECTION_GAP;
	for (const [i, note] of free.entries()) {
		note.x = PAD + (i % 4) * (NOTE_W + 60);
		note.y = floor + Math.floor(i / 4) * 360;
	}

	const order = parseOrder(input.order, frames, sections);
	const arrows = [...(await linkArrows(bucket, manifests, frames)), ...forkArrows(frames)];
	return { title, sections, frames, notes, arrows, order };
}

async function resolveFrame(
	bucket: R2Bucket,
	manifests: Map<string, Manifest>,
	f: FrameInput,
	id: string,
): Promise<BoardFrame> {
	const shard = shardId(f.shard);
	let m = manifests.get(shard);
	if (!m) {
		const found = await getManifest(bucket, shard);
		if (!found || !isLive(found)) throw new BadRequest(`no live shard ${shard}`);
		manifests.set(shard, found);
		m = found;
	}
	const version = optionalNumber(f.version, 'version');
	const proposal = optionalNumber(f.proposal, 'proposal');
	if (version !== null && proposal !== null) {
		throw new BadRequest(`frame ${id}: a version or a proposal, not both`);
	}
	let snapshot: Version | Proposal = latest(m);
	if (version !== null) {
		const v = findVersion(m, version);
		if (!v) throw new BadRequest(`shard ${shard} has no version ${version}`);
		snapshot = v;
	}
	if (proposal !== null) {
		const p = findProposal(m, proposal);
		if (!p || (p.state !== 'open' && p.state !== 'conflict')) {
			throw new BadRequest(`shard ${shard} has no open proposal ${proposal}`);
		}
		snapshot = p;
	}
	let page: string | null = null;
	if (f.page !== undefined && f.page !== null) {
		if (typeof f.page !== 'string' || !isValidPath(f.page) || !snapshot.files.includes(f.page)) {
			throw new BadRequest(`frame ${id}: no page ${String(f.page)} in that shard`);
		}
		if (!/\.html?$/i.test(f.page)) throw new BadRequest(`frame ${id}: ${f.page} is not a page`);
		page = f.page;
	}
	const w = optionalNumber(f.width, 'width') ?? 1440;
	if (w < 280 || w > 2560) throw new BadRequest(`frame ${id}: width must be 280 to 2560`);
	const h = optionalNumber(f.height, 'height') ?? defaultHeight(w);
	if (h < 280 || h > 4000) throw new BadRequest(`frame ${id}: height must be 280 to 4000`);
	return {
		id,
		shard,
		version,
		proposal,
		page,
		title: text(f.title, 'frame title', LIMITS.title),
		section: null,
		x: 0,
		y: 0,
		w,
		h,
	};
}

// A phone shows a tall page, a desktop a wide one; anything else keeps a 16:10 window.
function defaultHeight(w: number): number {
	if (w <= 480) return Math.round(w * 2.16);
	if (w <= 1024) return Math.round(w * 1.33);
	return Math.round(w * 0.625);
}

// "sections" reads the frames in the order the sections list them; a list names frame ids.
function parseOrder(value: unknown, frames: BoardFrame[], sections: BoardSection[]): string[] {
	if (value === undefined || value === null || value === false) return [];
	if (value === 'sections' || value === true) {
		return sections.flatMap((s) => frames.filter((f) => f.section === s.id).map((f) => f.id));
	}
	const ids = list(value, 'order').map(String);
	for (const id of ids) {
		if (!frames.some((f) => f.id === id))
			throw new BadRequest(`order names an unknown frame: ${id}`);
	}
	if (new Set(ids).size !== ids.length) throw new BadRequest('order names a frame twice');
	return ids;
}

// A page that links to another page shown on the board, in the same snapshot of the same shard:
// the arrow the reader would follow. Read from the stored HTML when the board is saved.
async function linkArrows(
	bucket: R2Bucket,
	manifests: Map<string, Manifest>,
	frames: BoardFrame[],
): Promise<BoardArrow[]> {
	const arrows: BoardArrow[] = [];
	const snapshotOf = (f: BoardFrame) => {
		const m = manifests.get(f.shard)!;
		return f.proposal !== null
			? findProposal(m, f.proposal)!
			: f.version !== null
				? findVersion(m, f.version)!
				: latest(m);
	};
	const same = (a: BoardFrame, b: BoardFrame) =>
		a.shard === b.shard && a.version === b.version && a.proposal === b.proposal;
	for (const from of frames) {
		const others = frames.filter((f) => f !== from && same(f, from));
		if (others.length === 0) continue;
		const s = snapshotOf(from);
		const page = from.page ?? s.entry;
		const obj = await getFile(bucket, from.shard, locate(s, page), page);
		if (!obj) continue;
		const targets = pageLinks(await obj.text(), page);
		// Within a section only: a link to the same page in another section (the phone flow and its
		// desktop row) would cross the whole board, and the composer laid each row out to be read.
		for (const target of targets) {
			for (const to of others) {
				if (to.section === from.section && (to.page ?? s.entry) === target) {
					arrows.push({ from: from.id, to: to.id, kind: 'link' });
				}
			}
		}
	}
	return arrows;
}

/** The pages of the same shard a page links to, as paths from the shard's root. */
export function pageLinks(html: string, page: string): Set<string> {
	const out = new Set<string>();
	const dir = page.includes('/') ? page.slice(0, page.lastIndexOf('/') + 1) : '';
	for (const m of html.matchAll(/\bhref\s*=\s*["']([^"'#?]+)[^"']*["']/gi)) {
		const ref = m[1].trim();
		if (!ref || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('/') || ref.startsWith('//'))
			continue;
		const parts = `${dir}${ref}`.split('/');
		const resolved: string[] = [];
		for (const p of parts) {
			if (p === '..') resolved.pop();
			else if (p !== '.' && p !== '') resolved.push(p);
		}
		let path = resolved.join('/');
		if (ref.endsWith('/') || path === '') path = `${path ? `${path}/` : ''}index.html`;
		if (/\.html?$/i.test(path)) out.add(path);
	}
	return out;
}

// A proposal shown next to a frame of the version it was made from, on the same page: a fork.
function forkArrows(frames: BoardFrame[]): BoardArrow[] {
	const arrows: BoardArrow[] = [];
	for (const p of frames.filter((f) => f.proposal !== null)) {
		const base = frames.find(
			(f) => f.shard === p.shard && f.proposal === null && f.version === null && f.page === p.page,
		);
		if (base) arrows.push({ from: base.id, to: p.id, kind: 'fork' });
	}
	return arrows;
}

function shardId(value: unknown): string {
	if (typeof value !== 'string') throw new BadRequest('a frame needs its shard: an id or a link');
	// An id, or any link to the shard: its first path segment of the right shape.
	const id = /(?:^|\/)([0-9A-Za-z]{22})(?:\/|$)/.exec(value.trim())?.[1] ?? value.trim();
	if (!isValidId(id)) throw new BadRequest(`not a shard: ${value}`);
	return id;
}

// A key the server does not know is a typo ("widht") that would otherwise be dropped in silence.
function known(o: object, keys: string[], what: string): void {
	const extra = Object.keys(o).filter((k) => !keys.includes(k));
	if (extra.length > 0) throw new BadRequest(`unknown ${what} field: ${extra.join(', ')}`);
}

function list(value: unknown, what: string): unknown[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new BadRequest(`${what} must be a list`);
	return value;
}

function object(value: unknown, what: string): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new BadRequest(`a ${what} must be an object`);
	}
	return value as Record<string, unknown>;
}

function text(value: unknown, what: string, max: number): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== 'string') throw new BadRequest(`${what} must be text`);
	const t = value.trim();
	if (t.length > max) throw new BadRequest(`${what} is longer than ${max} characters`);
	return t || null;
}

function optionalNumber(value: unknown, what: string): number | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== 'number' || !Number.isInteger(value) || Math.abs(value) > 1_000_000) {
		throw new BadRequest(`${what} must be a whole number`);
	}
	return value;
}

/** What a board's layout is made of, without its bookkeeping. */
export type Layout = Pick<Board, 'title' | 'sections' | 'frames' | 'arrows' | 'order'>;

/** One stored revision of the layout. */
export interface RevisionSnapshot extends Layout {
	rev: number;
	by: string;
	at: string;
}

const revKey = (id: string, rev: number) => `_board-revs/${id}/${rev}.json`;

// Changes by the same person this close together are one revision: dragging a frame around for a
// minute is one step of the history, not forty.
const FOLD_MS = 10_000;
const REQUESTS_KEPT = 30;
const REMOVED_KEPT = 100;
const EMPTY_SECTION = { w: 1200, h: 600 };

/** A new board from a composer's input, with the notes it came with, placed. */
export async function newBoard(
	bucket: R2Bucket,
	input: Record<string, unknown>,
	by: string,
	expiresAt: string | null,
): Promise<{ board: Board; notes: PlacedNote[] }> {
	const now = new Date().toISOString();
	const { notes, ...placed } = await layout(bucket, input, by);
	return {
		board: {
			id: newId(),
			...placed,
			rev: 1,
			history: [{ rev: 1, by, at: now, since: now, ops: ['create'] }],
			by,
			createdAt: now,
			updatedAt: now,
			expiresAt,
			deletedAt: null,
		},
		notes,
	};
}

/** The outcome of one operation: applied, or refused on its own with the reason. */
export type OpResult =
	{ ok: true } | { ok: false; error: string; code: 'gone' | 'limit' | 'invalid'; by?: string };

/** What a batch of operations did. */
export interface OpsOutcome {
	board: Board;
	rev: number;
	results: OpResult[];
	// The frames this batch took off the board, as they were: what was attached to them stays
	// where it was on the plane (marks.ts detaches it).
	removedFrames: BoardFrame[];
	// Whether the batch started a step of the history, rather than folding into the last one or
	// changing nothing: what the activity log records.
	newStep: boolean;
}

// A refusal of one operation, caught per operation; anything else fails the whole batch.
class OpError extends Error {
	constructor(
		message: string,
		readonly code: 'gone' | 'limit' | 'invalid',
		readonly by?: string,
	) {
		super(message);
	}
}

const OPS = [
	'move_frame',
	'resize_frame',
	'add_frame',
	'set_frame',
	'remove_frame',
	'bring_back_frame',
	'add_section',
	'move_section',
	'rename_section',
	'remove_section',
	'set_order',
	'set_title',
	'replace_layout',
	'restore',
] as const;
type OpName = (typeof OPS)[number];

/**
 * Applies operations on the layout in order, over whatever revision is the latest: an operation on
 * a frame or section that is gone fails alone, saying who removed it, and the others apply. One
 * new revision for the batch, folded into the previous one when the same person made it moments
 * ago. `expectedRev` refuses the whole batch when the board moved past it; `requestId` makes the
 * batch safe to send again. Null when the board does not exist.
 */
export async function applyOps(
	bucket: R2Bucket,
	id: string,
	rawOps: unknown,
	by: string,
	opts: { expectedRev?: number | null; requestId?: string | null } = {},
): Promise<OpsOutcome | null> {
	const ops = list(rawOps, 'ops').map((raw) => {
		const op = object(raw, 'operation');
		if (!OPS.includes(op.op as OpName)) throw new BadRequest(`unknown operation: ${String(op.op)}`);
		return op as Record<string, unknown> & { op: OpName };
	});
	if (ops.length === 0) throw new BadRequest('no operations');
	if (ops.length > 200) throw new BadRequest('at most 200 operations at once');
	const requestId = opts.requestId ?? null;
	if (requestId !== null && !/^[0-9A-Za-z_-]{8,64}$/.test(requestId)) {
		throw new BadRequest('invalid requestId');
	}
	// The layouts a restore brings back, read once outside the write that may be retried.
	const snapshots = new Map<number, RevisionSnapshot>();
	for (const op of ops.filter((o) => o.op === 'restore')) {
		const rev = optionalNumber(op.rev, 'rev');
		if (rev === null) throw new BadRequest('restore needs the rev to bring back');
		const snap = await getRevision(bucket, id, rev);
		if (!snap) throw new BadRequest(`revision ${rev} is not kept`);
		snapshots.set(rev, snap);
	}
	const manifests = new Map<string, Manifest>();
	let superseded: number | null = null;
	let dropped: number[] = [];
	const done = await mutateBoard(bucket, id, async (current) => {
		if (current.deletedAt) throw new Conflict('the board was removed');
		const seen = requestId ? current.requests?.find((r) => r.id === requestId) : undefined;
		if (seen) {
			if (seen.by !== by) throw new BadRequest('requestId already used');
			return {
				next: current,
				result: { rev: seen.rev, results: seen.results, removedFrames: [], same: true },
			};
		}
		if (opts.expectedRev != null && opts.expectedRev !== current.rev) {
			throw new Conflict(`the board changed since revision ${opts.expectedRev}: read it again`, {
				rev: current.rev,
			});
		}
		const b: Board = structuredClone(current);
		const now = new Date().toISOString();
		const removed = [...(b.removed ?? [])];
		const results: OpResult[] = [];
		let relink = false;
		const touched = new Set<string>();
		for (const op of ops) {
			try {
				relink =
					(await applyOne(bucket, manifests, b, op, by, now, removed, touched, snapshots)) ||
					relink;
				results.push({ ok: true });
			} catch (e) {
				if (!(e instanceof OpError)) throw e;
				results.push({ ok: false, error: e.message, code: e.code, ...(e.by ? { by: e.by } : {}) });
			}
		}
		const applied = results.some((r) => r.ok);
		if (!applied) {
			return {
				next: current,
				result: { rev: current.rev, results, removedFrames: [], same: true },
			};
		}
		for (const sid of touched) fitSection(b, sid);
		if (relink) {
			// Arrows come from the pages of live shards; a frame whose shard is gone draws none.
			for (const f of b.frames) {
				if (manifests.has(f.shard)) continue;
				const m = await getManifest(bucket, f.shard);
				if (m && isLive(m)) manifests.set(f.shard, m);
			}
			const linkable = b.frames.filter((f) => {
				const m = manifests.get(f.shard);
				if (!m) return false;
				if (f.proposal !== null) return findProposal(m, f.proposal) !== null;
				return f.version === null || findVersion(m, f.version) !== null;
			});
			b.arrows = [...(await linkArrows(bucket, manifests, linkable)), ...forkArrows(b.frames)];
		}
		b.rev = current.rev + 1;
		b.updatedAt = now;
		b.removed = removed.slice(-REMOVED_KEPT);
		// The history: this batch, folded into the last revision when it is the same person's and
		// recent, except across a restore or a whole new layout, which stay steps of their own.
		const history = [...(b.history ?? [])];
		const summary = ops.filter((_, i) => results[i].ok).map(describe);
		const last = history[history.length - 1];
		const whole = ops.some((o) => o.op === 'restore' || o.op === 'replace_layout');
		superseded = null;
		if (
			last &&
			!whole &&
			last.by === by &&
			last.rev === current.rev &&
			!last.ops.some(
				(o) => o.startsWith('restore') || o.startsWith('replace_layout') || o === 'create',
			) &&
			Date.parse(now) - Date.parse(last.at) < FOLD_MS
		) {
			history.pop();
			superseded = last.rev;
			history.push({
				rev: b.rev,
				by,
				at: now,
				since: last.since,
				ops: [...new Set([...last.ops, ...summary])].slice(0, 20),
			});
		} else history.push({ rev: b.rev, by, at: now, since: now, ops: summary.slice(0, 20) });
		dropped = history.slice(0, Math.max(0, history.length - LIMITS.revisions)).map((h) => h.rev);
		b.history = history.slice(-LIMITS.revisions);
		if (requestId) {
			b.requests = [...(b.requests ?? []), { id: requestId, by, rev: b.rev, results }].slice(
				-REQUESTS_KEPT,
			);
		}
		const left = new Set(b.frames.map((f) => f.id));
		const removedFrames = current.frames.filter((f) => !left.has(f.id));
		return { next: b, result: { rev: b.rev, results, removedFrames, same: false } };
	});
	if (!done) return null;
	const { result, board } = done;
	if (!result.same) {
		await putRevision(bucket, board);
		const stale = [...dropped, ...(superseded !== null ? [superseded] : [])];
		if (stale.length > 0) await bucket.delete(stale.map((rev) => revKey(id, rev)));
	}
	return {
		board,
		rev: result.rev,
		results: result.results,
		removedFrames: result.removedFrames,
		newStep: !result.same && superseded === null,
	};
}

/** Stores the layout of the board's current revision, for the history. */
export async function putRevision(bucket: R2Bucket, b: Board): Promise<void> {
	const last = b.history?.[b.history.length - 1];
	const snap: RevisionSnapshot = {
		rev: b.rev,
		by: last?.by ?? b.by,
		at: last?.at ?? b.updatedAt,
		title: b.title,
		sections: b.sections,
		frames: b.frames,
		arrows: b.arrows,
		order: b.order,
	};
	await bucket.put(revKey(b.id, b.rev), JSON.stringify(snap), {
		httpMetadata: { contentType: 'application/json' },
	});
}

/** The layout of one revision, when it is still kept. */
export async function getRevision(
	bucket: R2Bucket,
	id: string,
	rev: number,
): Promise<RevisionSnapshot | null> {
	const obj = await bucket.get(revKey(id, rev));
	return obj ? ((await obj.json()) as RevisionSnapshot) : null;
}

function describe(op: Record<string, unknown> & { op: OpName }): string {
	if (op.op === 'restore') return `restore ${String(op.rev)}`;
	const target = typeof op.id === 'string' ? ` ${op.id}` : '';
	return `${op.op}${target}`;
}

// Applies one operation to the board in place; true when the arrows between pages may have changed.
async function applyOne(
	bucket: R2Bucket,
	manifests: Map<string, Manifest>,
	b: Board,
	op: Record<string, unknown> & { op: OpName },
	by: string,
	now: string,
	removed: Removed[],
	touched: Set<string>,
	snapshots: Map<number, RevisionSnapshot>,
): Promise<boolean> {
	const gone = (what: string, itemId: unknown) => {
		const who = removed.findLast((r) => r.id === itemId)?.by;
		return new OpError(
			`no ${what} ${String(itemId)}${who ? `: ${who} removed it` : ''}`,
			'gone',
			who,
		);
	};
	const frameOf = (fid: unknown) => {
		const f = b.frames.find((x) => x.id === fid);
		if (!f) throw gone('frame', fid);
		return f;
	};
	const sectionOf = (sid: unknown) => {
		const s = b.sections.find((x) => x.id === sid);
		if (!s) throw gone('section', sid);
		return s;
	};
	const coord = (value: unknown, what: string) => {
		if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1_000_000) {
			throw new BadRequest(`${what} must be a number`);
		}
		return Math.round(value);
	};
	// A frame moved or resized by hand fixes every frame of its section where it stands: the server
	// no longer lays that row out, so nothing moves under the hands of whoever arranges it.
	const freeze = (sid: string | null) => {
		if (sid === null) return;
		for (const f of b.frames) if (f.section === sid) f.placed = true;
		touched.add(sid);
	};
	const takenId = (value: unknown, prefix: string) => {
		const used = new Set([...b.frames.map((f) => f.id), ...b.sections.map((s) => s.id)]);
		if (value === undefined || value === null) {
			let n = 1;
			while (used.has(`${prefix}${n}`)) n++;
			return `${prefix}${n}`;
		}
		if (typeof value !== 'string' || !ITEM_ID.test(value)) {
			throw new BadRequest(`ids are lowercase letters, digits and dashes: ${String(value)}`);
		}
		if (used.has(value)) throw new OpError(`the id ${value} is taken`, 'invalid');
		return value;
	};
	const sectionArg = (value: unknown) => {
		if (value === undefined || value === null) return null;
		return sectionOf(value).id;
	};

	switch (op.op) {
		case 'move_frame': {
			known(op, ['op', 'id', 'x', 'y', 'section'], 'move_frame');
			const f = frameOf(op.id);
			f.x = coord(op.x, 'x');
			f.y = coord(op.y, 'y');
			const before = f.section;
			freeze(before);
			let relink = false;
			if ('section' in op) {
				const after = sectionArg(op.section);
				if (after !== before) {
					f.section = after;
					freeze(after);
					relink = true;
				}
			}
			f.placed = true;
			return relink;
		}
		case 'resize_frame': {
			known(op, ['op', 'id', 'w', 'h'], 'resize_frame');
			const f = frameOf(op.id);
			const w = coord(op.w, 'w');
			const h = coord(op.h, 'h');
			if (w < 280 || w > 2560) throw new BadRequest('width must be 280 to 2560');
			if (h < 280 || h > 4000) throw new BadRequest('height must be 280 to 4000');
			f.w = w;
			f.h = h;
			freeze(f.section);
			return false;
		}
		case 'add_frame': {
			known(
				op,
				[
					'op',
					'id',
					'shard',
					'version',
					'proposal',
					'page',
					'title',
					'width',
					'height',
					'x',
					'y',
					'section',
				],
				'add_frame',
			);
			if (b.frames.length >= LIMITS.frames) {
				throw new OpError(`a board holds at most ${LIMITS.frames} frames`, 'limit');
			}
			const fid = takenId(op.id, 'f');
			const frame = await resolveFrame(bucket, manifests, op as FrameInput, fid);
			frame.section = sectionArg(op.section);
			const x = optionalNumber(op.x, 'x');
			const y = optionalNumber(op.y, 'y');
			if (x !== null && y !== null) {
				frame.x = x;
				frame.y = y;
				frame.placed = true;
			} else if (frame.section !== null) {
				// At the end of its section's row.
				const s = b.sections.find((x) => x.id === frame.section)!;
				const row = b.frames.filter((f) => f.section === s.id);
				frame.x = row.length ? Math.max(...row.map((f) => f.x + f.w)) + GAP : s.x + PAD;
				frame.y = row.length ? Math.min(...row.map((f) => f.y)) : s.y + HEAD;
				frame.placed = true;
			} else {
				// Under everything there is.
				const bottom = Math.max(
					0,
					...b.sections.map((s) => s.y + s.h),
					...b.frames.map((f) => f.y + f.h),
				);
				frame.x = PAD;
				frame.y = bottom + SECTION_GAP;
				frame.placed = true;
			}
			b.frames.push(frame);
			if (frame.section) touched.add(frame.section);
			return true;
		}
		case 'set_frame': {
			known(op, ['op', 'id', 'version', 'proposal', 'page', 'title'], 'set_frame');
			const f = frameOf(op.id);
			// A name alone leaves the source as it is, also when it could not be added today: a shard
			// removed since, a proposal already decided.
			if (!('version' in op || 'proposal' in op || 'page' in op)) {
				f.title = text(op.title, 'frame title', LIMITS.title);
				return false;
			}
			const next = await resolveFrame(
				bucket,
				manifests,
				{
					shard: f.shard,
					version: 'version' in op ? op.version : f.version,
					proposal: 'proposal' in op ? op.proposal : f.proposal,
					page: 'page' in op ? op.page : f.page,
					title: 'title' in op ? op.title : f.title,
					width: f.w,
					height: f.h,
				},
				f.id,
			);
			Object.assign(f, {
				version: next.version,
				proposal: next.proposal,
				page: next.page,
				title: next.title,
			});
			return true;
		}
		case 'remove_frame': {
			known(op, ['op', 'id'], 'remove_frame');
			const f = frameOf(op.id);
			removed.push({ id: f.id, by, at: now, frame: { ...f }, step: b.order.indexOf(f.id) });
			b.frames = b.frames.filter((x) => x !== f);
			b.order = b.order.filter((x) => x !== f.id);
			if (f.section) touched.add(f.section);
			return true;
		}
		case 'bring_back_frame': {
			// The way back from remove_frame: the frame as it was, whatever became of its shard, in its
			// section if that is still there and at its place in the reading order.
			known(op, ['op', 'id'], 'bring_back_frame');
			const was = removed.findLast((r) => r.id === op.id && r.frame);
			if (!was?.frame) throw new OpError(`no removed frame ${String(op.id)} to bring back`, 'gone');
			if (b.frames.length >= LIMITS.frames) {
				throw new OpError(`a board holds at most ${LIMITS.frames} frames`, 'limit');
			}
			const f: BoardFrame = { ...was.frame, id: takenId(op.id, 'f') };
			if (f.section !== null && !b.sections.some((s) => s.id === f.section)) {
				f.section = null;
				f.placed = true;
			}
			b.frames.push(f);
			if (was.step !== undefined && was.step >= 0) b.order.splice(was.step, 0, f.id);
			if (f.section) touched.add(f.section);
			return true;
		}
		case 'add_section': {
			known(op, ['op', 'id', 'title', 'note', 'x', 'y'], 'add_section');
			if (b.sections.length >= LIMITS.sections) {
				throw new OpError(`a board holds at most ${LIMITS.sections} sections`, 'limit');
			}
			const bottom = Math.max(0, ...b.sections.map((s) => s.y + s.h + SECTION_GAP));
			b.sections.push({
				id: takenId(op.id, 's'),
				title: text(op.title, 'section title', LIMITS.title) ?? '',
				note: text(op.note, 'section note', LIMITS.title),
				x: op.x === undefined ? 0 : coord(op.x, 'x'),
				y: op.y === undefined ? bottom : coord(op.y, 'y'),
				...EMPTY_SECTION,
			});
			return false;
		}
		case 'move_section': {
			known(op, ['op', 'id', 'x', 'y'], 'move_section');
			const s = sectionOf(op.id);
			const dx = coord(op.x, 'x') - s.x;
			const dy = coord(op.y, 'y') - s.y;
			s.x += dx;
			s.y += dy;
			for (const f of b.frames) {
				if (f.section !== s.id) continue;
				f.x += dx;
				f.y += dy;
			}
			return false;
		}
		case 'rename_section': {
			known(op, ['op', 'id', 'title', 'note'], 'rename_section');
			const s = sectionOf(op.id);
			if ('title' in op) s.title = text(op.title, 'section title', LIMITS.title) ?? '';
			if ('note' in op) s.note = text(op.note, 'section note', LIMITS.title);
			return false;
		}
		case 'remove_section': {
			// Its frames stay on the plane, outside any section: removing them too is a remove_frame each.
			known(op, ['op', 'id'], 'remove_section');
			const s = sectionOf(op.id);
			b.sections = b.sections.filter((x) => x !== s);
			for (const f of b.frames) {
				if (f.section !== s.id) continue;
				f.section = null;
				f.placed = true;
			}
			touched.delete(s.id);
			removed.push({ id: s.id, by, at: now });
			return true;
		}
		case 'set_order': {
			known(op, ['op', 'order'], 'set_order');
			// A frame someone removed meanwhile is no longer part of an order made with it.
			const left = Array.isArray(op.order)
				? op.order.filter(
						(x) => b.frames.some((f) => f.id === x) || !removed.some((r) => r.id === x),
					)
				: op.order;
			b.order = parseOrder(left, b.frames, b.sections);
			return false;
		}
		case 'set_title': {
			known(op, ['op', 'title'], 'set_title');
			const title = text(op.title, 'title', LIMITS.title);
			if (!title) throw new BadRequest('title must be 1 to 200 characters');
			b.title = title;
			return false;
		}
		case 'replace_layout': {
			known(op, ['op', 'layout'], 'replace_layout');
			const input = object(op.layout, 'layout');
			if (list(input.notes, 'notes').length > 0) {
				throw new BadRequest(
					'notes are annotations now, kept apart from the layout: add them as notes of the board',
				);
			}
			const { notes: _, ...placed } = await layout(bucket, input, by);
			Object.assign(b, placed);
			touched.clear();
			return false;
		}
		case 'restore': {
			known(op, ['op', 'rev'], 'restore');
			const snap = snapshots.get(Number(op.rev))!;
			Object.assign(b, {
				title: snap.title,
				sections: structuredClone(snap.sections),
				frames: structuredClone(snap.frames),
				arrows: structuredClone(snap.arrows),
				order: [...snap.order],
			});
			touched.clear();
			return false;
		}
	}
}

// A section's box follows its frames, with the margins the server lays rows out with; an empty one
// keeps its box.
function fitSection(b: Board, sid: string): void {
	const s = b.sections.find((x) => x.id === sid);
	if (!s) return;
	const held = b.frames.filter((f) => f.section === sid);
	if (held.length === 0) return;
	const left = Math.min(...held.map((f) => f.x)) - PAD;
	const top = Math.min(...held.map((f) => f.y)) - HEAD;
	s.x = left;
	s.y = top;
	s.w = Math.max(...held.map((f) => f.x + f.w)) + PAD - left;
	s.h = Math.max(...held.map((f) => f.y + f.h)) + PAD - top;
}

/**
 * The board as a browser gets it: each frame with the address of the review page it embeds and a
 * name a reader can show. Proposals are the team's, as on a shard's link: for anyone else the
 * frames holding one, their arrows and their steps are not there at all (`hiddenFrames` says which,
 * so that what is attached to them goes too), and the frames after them in a row move left to
 * close the gap. A proposal accepted since shows the version it became.
 */
export async function publicView(bucket: R2Bucket, b: Board, app: string, team: boolean) {
	const manifests = new Map<string, Manifest | null>();
	const hidden = hiddenFrames(b, team);
	const frames = [];
	// The first frame of each version shown, by shard: what `same` names.
	const firsts = new Map<string, string>();
	for (const f of b.frames) {
		if (hidden.has(f.id)) continue;
		if (!manifests.has(f.shard)) manifests.set(f.shard, await getManifest(bucket, f.shard));
		const m = manifests.get(f.shard);
		let src: string | null = null;
		let version: number | null = null;
		let page: string | null = f.page;
		let state: 'ok' | 'gone' | 'accepted' | 'discarded' = 'ok';
		let proposal: { n: number; by: string; message: string | null; conflict: boolean } | null =
			null;
		// The shard's own link for the team, the frame's address for anyone else.
		let link: string | null = null;
		const show = (v: Version, pinned: boolean) => {
			page = f.page ?? v.entry;
			const base = team
				? `${app}/${m!.id}/${pinned ? `@${v.n}/` : ''}`
				: `${app}/${frameRef(b.id, f.id)}/`;
			src = `${base}${encodePath(page)}?embed=1`;
			link = team ? `${app}/${m!.id}/` : `${base}${encodePath(page)}`;
			version = v.n;
		};
		if (!m || !isLive(m)) state = 'gone';
		else if (f.proposal !== null) {
			const p = findProposal(m, f.proposal);
			if (!p) state = 'gone';
			else {
				proposal = { n: p.n, by: p.by, message: p.message, conflict: p.state === 'conflict' };
				if (p.state === 'open' || p.state === 'conflict') {
					page = f.page ?? p.entry;
					src = `${app}/${m.id}/~${p.token}/${encodePath(page)}?embed=1`;
					version = p.base;
				} else if (p.state === 'accepted' && p.acceptedAs) {
					state = 'accepted';
					const v = findVersion(m, p.acceptedAs);
					if (v) show(v, true);
				} else state = 'discarded';
			}
		} else {
			const v = f.version !== null ? findVersion(m, f.version) : latest(m);
			if (!v) state = 'gone';
			else show(v, f.version !== null);
		}
		const name = m ? shardName(m) : null;
		const shows = `${f.shard}@${version}`;
		if (!firsts.has(shows)) firsts.set(shows, f.id);
		frames.push({
			id: f.id,
			// The composer's title, or the shard's name with the page when it is not the entry.
			title:
				f.title ?? (name ? withPage(name, page, m && isLive(m) ? latest(m).entry : null) : null),
			name,
			page,
			section: f.section,
			x: f.x,
			y: f.y,
			w: f.w,
			h: f.h,
			proposal,
			version,
			// The version the shard's link serves: a proposal in conflict is in conflict with this one.
			// Newer versions than the one shown are not a guest's to know.
			latest: team ? (m && isLive(m) ? latest(m).n : null) : version,
			pinned: f.version !== null,
			src,
			state,
			// To open the page outside the board: only for a frame showing a version.
			link: f.proposal === null ? link : null,
			// The first frame showing the same version of the same shard: a guest's addresses differ
			// frame by frame, and a link followed in one is looked for in the others by this.
			same: firsts.get(shows)!,
		});
	}
	if (hidden.size > 0) closeGaps(b, frames);
	const kept = (id: string | null) => id === null || !hidden.has(id);
	// How far right each section's frames still reach once hidden ones are gone.
	const rights = new Map<string | null, number>();
	for (const f of frames) rights.set(f.section, Math.max(rights.get(f.section) ?? 0, f.x + f.w));
	return {
		id: b.id,
		title: b.title,
		rev: b.rev,
		by: b.by,
		updatedAt: b.updatedAt,
		// Who made the latest change, for the label on what moved under someone else's eyes.
		lastBy: b.history?.[b.history.length - 1]?.by ?? b.by,
		// A row that lost frames is narrower: its section shrinks to what it still holds.
		sections:
			hidden.size === 0
				? b.sections
				: b.sections.map((section) => {
						const right = rights.get(section.id);
						if (right === undefined) return section;
						return { ...section, w: Math.min(section.w, right - section.x + PAD) };
					}),
		frames,
		arrows: b.arrows.filter((a) => kept(a.from) && kept(a.to)),
		order: b.order.filter((id) => kept(id)),
	};
}

// A frame the reader may not see leaves a hole in its row: the frames placed by the server after
// it move left by its width and the gap. Hand-placed frames stay.
function closeGaps(b: Board, frames: { id: string; x: number; section: string | null }[]): void {
	const shown = new Set(frames.map((f) => f.id));
	for (const section of b.sections) {
		const row = b.frames
			.filter((f) => f.section === section.id && !f.placed)
			.sort((x, y) => x.x - y.x);
		let shift = 0;
		for (const f of row) {
			if (!shown.has(f.id)) {
				shift += f.w + GAP;
				continue;
			}
			const out = frames.find((x) => x.id === f.id);
			if (out && shift > 0) out.x -= shift;
		}
	}
}

/**
 * A shard's name for people: the last part of its label without the extension, or the folder
 * above an index page. Older labels are local paths naming the publisher's folders: only that
 * last part may reach a guest. The CLI and the management page apply the same rule.
 */
export function shardName(m: Manifest): string | null {
	const parts = m.label.trim().split(/[\\/]/).filter(Boolean);
	let last = parts.pop();
	if (!last) return null;
	if (/^index\.html?$/i.test(last) && parts.length > 0) last = parts.pop()!;
	return last.replace(/\.html?$/i, '') || null;
}

function withPage(name: string, page: string | null, entry: string | null): string {
	if (!page || page === entry) return name;
	const base = (page.split('/').pop() ?? page).replace(/\.html?$/i, '');
	return base === 'index' ? name : `${name} · ${base}`;
}

function encodePath(path: string): string {
	return path.split('/').map(encodeURIComponent).join('/');
}
