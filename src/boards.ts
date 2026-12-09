// Boards: several pages of shards laid out on one plane, to look at side by side (the screens of a
// flow, the variants of a proposal, one page at two widths). A board is composed by a person or an
// agent through the API, the CLI or the MCP server, and looked at in the browser at `/<id>/`, where
// each frame is the shard's own review page, embedded: comments, pins and proposals work inside it
// as they do on the shard's link. People do not drag things on it: the layout comes from what the
// composer declares, placed by the server (docs/features/BOARDS.md).
//
// A board lives in R2 at `_boards/<id>.json`, written through mutateJson like a manifest. Its id
// has the shape of a shard's, and its link is the only secret, as for a shard.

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
export const LIMITS = { frames: 24, sections: 12, notes: 40, title: 200, note: 1000 } as const;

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

/** A note on the board, next to the frame it is about or at the end of its section. */
export interface BoardNote {
	id: string;
	text: string;
	by: string | null;
	near: string | null;
	x: number;
	y: number;
	w: number;
}

/** An arrow between two frames: a link from one page to the other, or a proposal of a version. */
export interface BoardArrow {
	from: string;
	to: string;
	kind: 'link' | 'fork';
}

export interface Board {
	id: string;
	title: string;
	sections: BoardSection[];
	frames: BoardFrame[];
	notes: BoardNote[];
	arrows: BoardArrow[];
	// Frame ids in reading order: the board can be played as a sequence. Empty: no order.
	order: string[];
	// Bumped by every change of layout: a writer names the one it started from.
	rev: number;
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
const NOTE_W = 280;
const NOTE_GAP = 32;

// A note's height on the board, from its length: wide enough to keep notes from overlapping.
function noteHeight(text: string, w: number): number {
	const perLine = Math.max(16, Math.floor((w - 36) / 10));
	return 64 + Math.ceil(text.length / perLine) * 26;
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

/** Deletes a board for good. */
export function purgeBoard(bucket: R2Bucket, id: string): Promise<void> {
	return bucket.delete(boardKey(id));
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
): Promise<Pick<Board, 'title' | 'sections' | 'frames' | 'notes' | 'arrows' | 'order'>> {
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
	const notes: BoardNote[] = [];
	const rawNotes = list(input.notes, 'notes');
	if (rawNotes.length > LIMITS.notes) {
		throw new BadRequest(`a board holds at most ${LIMITS.notes} notes`);
	}
	const under = new Map<string, number>();
	const free: BoardNote[] = [];
	for (const [ni, raw] of rawNotes.entries()) {
		const n = object(raw, 'note');
		known(n, ['id', 'text', 'near', 'by'], 'note');
		const body = text(n.text, 'note text', LIMITS.note);
		if (!body) throw new BadRequest('a note needs a text');
		const near = n.near === undefined || n.near === null ? null : String(n.near);
		const anchor = near === null ? null : frames.find((f) => f.id === near);
		if (near !== null && !anchor) throw new BadRequest(`note near an unknown frame: ${near}`);
		const note: BoardNote = {
			id: claim(n.id, `n${ni + 1}`, 'a note'),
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
			note.w = Math.min(Math.max(anchor.w, NOTE_W), 480);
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
		note.y = floor + Math.floor(i / 4) * 280;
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

/** A new board from a composer's input. */
export async function newBoard(
	bucket: R2Bucket,
	input: Record<string, unknown>,
	by: string,
	expiresAt: string | null,
): Promise<Board> {
	const now = new Date().toISOString();
	return {
		id: newId(),
		...(await layout(bucket, input, by)),
		rev: 1,
		by,
		createdAt: now,
		updatedAt: now,
		expiresAt,
		deletedAt: null,
	};
}

/** Replaces a board's layout, only over the revision the writer started from when it names one. */
export async function replaceBoard(
	bucket: R2Bucket,
	id: string,
	input: Record<string, unknown>,
	by: string,
): Promise<Board | null> {
	const placed = await layout(bucket, input, by);
	const expected = optionalNumber(input.rev, 'rev');
	const done = await mutateBoard(bucket, id, (b) => {
		if (b.deletedAt) throw new BadRequest('the board was removed');
		if (expected !== null && expected !== b.rev) {
			throw new Conflict(`the board changed since revision ${expected}: read it again`, {
				rev: b.rev,
			});
		}
		const next: Board = { ...b, ...placed, rev: b.rev + 1, updatedAt: new Date().toISOString() };
		return { next, result: next };
	});
	return done?.board ?? null;
}

/**
 * The board as a browser gets it: each frame with the address of the review page it embeds and a
 * name a reader can show. Proposals are the team's, as on a shard's link: for anyone else the
 * frames holding one, their notes, their arrows and their steps are not there at all, and the
 * frames after them in a row move left to close the gap. A proposal accepted since shows the
 * version it became.
 */
export async function publicView(bucket: R2Bucket, b: Board, app: string, team: boolean) {
	const manifests = new Map<string, Manifest | null>();
	const hidden = new Set(team ? [] : b.frames.filter((f) => f.proposal !== null).map((f) => f.id));
	const frames = [];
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
		const show = (v: Version, pinned: boolean) => {
			page = f.page ?? v.entry;
			src = `${app}/${m!.id}/${pinned ? `@${v.n}/` : ''}${encodePath(page)}?embed=1`;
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
			// The version the link serves: a proposal in conflict is in conflict with this one.
			latest: m && isLive(m) ? latest(m).n : null,
			pinned: f.version !== null,
			src,
			state,
			// The shard's own link, to open it outside the board: only for a frame showing a version.
			link: src && f.proposal === null ? `${app}/${f.shard}/` : null,
		});
	}
	const moved = hidden.size > 0 ? closeGaps(b, frames) : new Map<string, number>();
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
		notes: b.notes
			.filter((n) => kept(n.near))
			.map((n) => (n.near && moved.has(n.near) ? { ...n, x: n.x - moved.get(n.near)! } : n)),
		arrows: b.arrows.filter((a) => kept(a.from) && kept(a.to)),
		order: b.order.filter((id) => kept(id)),
	};
}

// A frame the reader may not see leaves a hole in its row: the frames placed by the server after
// it move left by its width and the gap, and notes under them follow. Hand-placed frames stay.
function closeGaps(
	b: Board,
	frames: { id: string; x: number; section: string | null }[],
): Map<string, number> {
	const moved = new Map<string, number>();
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
			if (out && shift > 0) {
				out.x -= shift;
				moved.set(f.id, shift);
			}
		}
	}
	return moved;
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
