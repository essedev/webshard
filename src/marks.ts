// Marks: what people draw and write on a board, in D1 (`board_marks`). Three kinds: a note (text on
// a colored sheet), a stroke drawn by hand, an arrow from one point to another. A mark belongs to
// whoever made it, like a comment, through the same identities (comments.ts): a member, a guest
// with a personal link, a browser with its own key and a typed name. Anyone who may comment on the
// board may mark it; a mark is changed or deleted by its author or by the team, deleted softly,
// and brought back from the history.
//
// A mark sits on the plane, or on a frame or a note (`on`), with its origin relative to it, so
// it follows when the frame or note moves. When that frame leaves the board or that note is
// deleted, the mark stays where it was on the plane, detached; board threads attached to a frame
// do the same (DECISIONS #11, docs/features/BOARDS.md).

import { type Identity, parseName, rewriteBoardAnchors, seesTeam, writer } from './comments';
import { BadRequest, Forbidden } from './http';
import {
	type Board,
	type BoardFrame,
	type PlacedNote,
	NOTE_W,
	hiddenFrames,
	mutateBoard,
} from './boards';
import { newId } from './mocks';

/** How much the marks of a board may hold. */
export const MARK_LIMITS = {
	perBoard: 600,
	// For an author outside the team: a public link that takes drawings is protected from spam.
	perGuest: 150,
	points: 2000,
	text: 4000,
	over: 1024,
} as const;

const KINDS = ['note', 'ink', 'arrow'] as const;
type Kind = (typeof KINDS)[number];

interface MarkRow {
	id: string;
	board_id: string;
	kind: Kind;
	data: string;
	x: number;
	y: number;
	on: string | null;
	author_key_hash: string;
	author_name: string;
	reviewer_id: string | null;
	member_id: string | null;
	team_only: number;
	request_id: string | null;
	created_at: string;
	updated_at: string;
	deleted_at: string | null;
	member_role?: 'owner' | 'member' | null;
}

/** One end of an arrow: a point of the plane, or of the frame or note named by `on`. */
export interface ArrowEnd {
	x: number;
	y: number;
	on: string | null;
}

/** A mark as callers see it: never the key hash, only whether the caller made it. */
export interface MarkView {
	id: string;
	kind: Kind;
	// A note: `text`, `color`, `w`. A stroke: `color`, `width`, `points` relative to the origin.
	// An arrow: `color`, `from`, `to`. Any of them: `over`, the element of the page it was drawn on.
	data: Record<string, unknown>;
	x: number;
	y: number;
	on: string | null;
	author: { name: string; verified: boolean; team: boolean };
	mine: boolean;
	// Whether the caller may move, change or delete it: its author and the team.
	canEdit: boolean;
	teamOnly: boolean;
	createdAt: string;
	updatedAt: string;
}

const SELECT = `SELECT k.*, m.role AS member_role FROM board_marks k
	LEFT JOIN members m ON m.id = k.member_id`;

function owns(row: MarkRow, identity: Identity): boolean {
	if (identity.kind === 'member') return row.member_id === identity.member.id;
	if (identity.kind === 'browser' || identity.kind === 'reviewer') {
		return row.member_id === null && row.author_key_hash === identity.keyHash;
	}
	return false;
}

function mayEdit(row: MarkRow, identity: Identity): boolean {
	return identity.kind === 'member' || owns(row, identity);
}

function toView(row: MarkRow, identity: Identity): MarkView {
	return {
		id: row.id,
		kind: row.kind,
		data: JSON.parse(row.data) as Record<string, unknown>,
		x: row.x,
		y: row.y,
		on: row.on,
		author: {
			name: row.author_name,
			verified: row.reviewer_id !== null || row.member_id !== null,
			team: row.member_id !== null,
		},
		mine: owns(row, identity),
		canEdit: mayEdit(row, identity),
		teamOnly: row.team_only === 1,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

/**
 * The live marks of a board as `identity` sees them: team-only ones only for the team, and for
 * anyone else nothing attached, directly or through a note, to a frame they do not get.
 */
export async function listMarks(
	db: D1Database,
	board: Board,
	identity: Identity,
): Promise<MarkView[]> {
	const { results } = await db
		.prepare(
			`${SELECT} WHERE k.board_id = ? AND k.deleted_at IS NULL AND (k.team_only = 0 OR ?)
			 ORDER BY k.created_at, k.id`,
		)
		.bind(board.id, seesTeam(identity) ? 1 : 0)
		.all<MarkRow>();
	const hidden = hiddenFrames(board, seesTeam(identity));
	const frames = new Set(board.frames.map((f) => f.id));
	const rows = new Map(results.map((r) => [r.id, r]));
	const shown = (r: MarkRow, depth = 0): boolean => {
		const ons = r.kind === 'arrow' ? arrowEnds(r).map((e) => e.on) : [r.on];
		return ons.every((on) => {
			if (on === null) return true;
			if (hidden.has(on)) return false;
			if (frames.has(on)) return true;
			// Attached to a note this reader does not get, it would be drawn away from it.
			const parent = rows.get(on);
			return parent !== undefined && (depth > 2 || shown(parent, depth + 1));
		});
	};
	return results.filter((r) => shown(r)).map((r) => toView(r, identity));
}

function arrowEnds(row: Pick<MarkRow, 'data'>): ArrowEnd[] {
	const d = JSON.parse(row.data) as { from: ArrowEnd; to: ArrowEnd };
	return [d.from, d.to];
}

/** Whether a board has a live mark with this id that `identity` may see. */
export async function markExists(
	db: D1Database,
	boardId: string,
	markId: string,
	identity: Identity,
): Promise<boolean> {
	const row = await db
		.prepare(
			'SELECT 1 FROM board_marks WHERE board_id = ? AND id = ? AND deleted_at IS NULL AND (team_only = 0 OR ?)',
		)
		.bind(boardId, markId, seesTeam(identity) ? 1 : 0)
		.first();
	return row !== null;
}

/** A new mark by `identity` on `board`; the same `requestId` sent again returns it once more. */
export async function createMark(
	db: D1Database,
	board: Board,
	identity: Identity,
	input: Record<string, unknown>,
): Promise<MarkView> {
	const author = writer(identity);
	known(input, ['kind', 'data', 'x', 'y', 'on', 'teamOnly', 'name', 'requestId']);
	let requestId: string | null = null;
	if (input.requestId !== undefined) {
		if (typeof input.requestId !== 'string' || !/^[0-9A-Za-z_-]{8,64}$/.test(input.requestId)) {
			throw new BadRequest('invalid requestId');
		}
		requestId = input.requestId;
		const done = await madeBefore(db, board.id, requestId, author);
		if (done) return done;
	}
	if (!KINDS.includes(input.kind as Kind)) throw new BadRequest('kind must be note, ink or arrow');
	const kind = input.kind as Kind;
	if (input.teamOnly !== undefined && typeof input.teamOnly !== 'boolean') {
		throw new BadRequest('teamOnly must be a boolean');
	}
	const teamOnly = input.teamOnly === true;
	if (teamOnly && author.kind !== 'member')
		throw new Forbidden('only members make team-only marks');
	const attach = await attachable(db, board, author);
	const data = await parseData(kind, input.data, attach);
	const place =
		kind === 'arrow'
			? { x: 0, y: 0, on: null }
			: { x: number(input.x, 'x'), y: number(input.y, 'y'), on: await attach(input.on) };
	let name: string;
	if (author.kind === 'reviewer') name = author.reviewer.name;
	else if (author.kind === 'member') name = author.member.name;
	else name = parseName(input.name);

	const counts = await db
		.prepare(
			`SELECT COUNT(*) AS all_marks,
			 SUM(CASE WHEN author_key_hash = ? AND member_id IS NULL THEN 1 ELSE 0 END) AS theirs
			 FROM board_marks WHERE board_id = ? AND deleted_at IS NULL`,
		)
		.bind(author.keyHash, board.id)
		.first<{ all_marks: number; theirs: number | null }>();
	if ((counts?.all_marks ?? 0) >= MARK_LIMITS.perBoard) {
		throw new Forbidden(`a board holds at most ${MARK_LIMITS.perBoard} notes and drawings`);
	}
	if (author.kind !== 'member' && (counts?.theirs ?? 0) >= MARK_LIMITS.perGuest) {
		throw new Forbidden(`one person may leave at most ${MARK_LIMITS.perGuest} notes and drawings`);
	}
	const now = new Date().toISOString();
	const row: MarkRow = {
		id: newId(),
		board_id: board.id,
		kind,
		data: JSON.stringify(data),
		...place,
		author_key_hash: author.keyHash,
		author_name: name,
		reviewer_id: author.kind === 'reviewer' ? author.reviewer.id : null,
		member_id: author.kind === 'member' ? author.member.id : null,
		team_only: teamOnly ? 1 : 0,
		request_id: requestId,
		created_at: now,
		updated_at: now,
		deleted_at: null,
		member_role: author.kind === 'member' ? author.member.role : null,
	};
	const inserted = await db
		.prepare(
			`INSERT INTO board_marks (id, board_id, kind, data, x, y, "on", author_key_hash, author_name,
			 reviewer_id, member_id, team_only, request_id, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (board_id, request_id) WHERE request_id IS NOT NULL DO NOTHING
			 RETURNING id`,
		)
		.bind(
			row.id,
			row.board_id,
			row.kind,
			row.data,
			row.x,
			row.y,
			row.on,
			row.author_key_hash,
			row.author_name,
			row.reviewer_id,
			row.member_id,
			row.team_only,
			row.request_id,
			row.created_at,
			row.updated_at,
		)
		.first<{ id: string }>();
	// Nothing inserted: the same request won a race with this one.
	if (!inserted && requestId) {
		const done = await madeBefore(db, board.id, requestId, author);
		if (done) return done;
	}
	return toView(row, author);
}

async function madeBefore(
	db: D1Database,
	boardId: string,
	requestId: string,
	author: Identity,
): Promise<MarkView | null> {
	const row = await db
		.prepare(`${SELECT} WHERE k.board_id = ? AND k.request_id = ?`)
		.bind(boardId, requestId)
		.first<MarkRow>();
	if (!row) return null;
	if (!owns(row, author)) throw new BadRequest('requestId already used');
	return toView(row, author);
}

/**
 * The mark after moving it (`x`, `y`, `on`), changing what it holds (`data`: a note's text and
 * color, a stroke's or an arrow's color, an arrow's ends), or bringing it back (`deleted: false`).
 * Null when the board has no such mark for the caller.
 */
export async function updateMark(
	db: D1Database,
	board: Board,
	markId: string,
	identity: Identity,
	input: Record<string, unknown>,
): Promise<MarkView | null> {
	const author = writer(identity);
	known(input, ['data', 'x', 'y', 'on', 'deleted', 'name']);
	if ('deleted' in input && input.deleted !== false) {
		throw new BadRequest('deleted can only be set to false, to bring a mark back');
	}
	const restoring = input.deleted === false;
	const row = await getRow(db, board.id, markId, author, restoring ? 'any' : 'live');
	if (!row) return null;
	if (!mayEdit(row, author)) throw new Forbidden('not your note or drawing');
	const now = new Date().toISOString();
	const by = doer(author, input.name, row);
	const events: EventRow[] = [];
	if (restoring) {
		if (!row.deleted_at) throw new BadRequest('the mark is not deleted');
		row.deleted_at = null;
		await letGo(db, board, row);
		events.push(eventOf(row, now, 'restore', by));
	} else if (row.deleted_at) throw new BadRequest('the mark was deleted');
	const attach = await attachable(db, board, author, row.id);
	if ('data' in input) {
		const data = await parseData(row.kind, input.data, attach);
		const before = JSON.parse(row.data) as Record<string, unknown>;
		if (row.kind === 'note' && before.text !== data.text) {
			events.push(eventOf(row, now, 'edit', by, { before: before.text }));
		}
		row.data = JSON.stringify(data);
	}
	if (row.kind !== 'arrow') {
		if ('x' in input) row.x = number(input.x, 'x');
		if ('y' in input) row.y = number(input.y, 'y');
		if ('on' in input) row.on = await attach(input.on);
	}
	row.updated_at = now;
	await db.batch([
		db
			.prepare(
				'UPDATE board_marks SET data = ?, x = ?, y = ?, "on" = ?, updated_at = ?, deleted_at = ? WHERE id = ?',
			)
			.bind(row.data, row.x, row.y, row.on, row.updated_at, row.deleted_at, row.id),
		...events.map((e) => insertEvent(db, e)),
	]);
	return toView(row, author);
}

/**
 * Detaches a mark coming back from what left the board while it was deleted, a frame or a note, at
 * the place that had: attached to nothing alive, no reader would get it.
 */
async function letGo(db: D1Database, board: Board, row: MarkRow): Promise<void> {
	const { results: all } = await db
		.prepare('SELECT * FROM board_marks WHERE board_id = ?')
		.bind(board.id)
		.all<MarkRow>();
	const gone = (on: string | null) =>
		on !== null &&
		!board.frames.some((f) => f.id === on) &&
		!all.some((m) => m.id === on && m.deleted_at === null);
	// The latest removal first: the same page may have come and gone more than once.
	const removed = (board.removed ?? []).flatMap((r) => (r.frame ? [r.frame] : [])).reverse();
	const before = { ...board, frames: [...board.frames, ...removed] };
	if (row.kind === 'arrow') {
		const d = JSON.parse(row.data) as { from: ArrowEnd; to: ArrowEnd };
		for (const end of [d.from, d.to]) {
			if (gone(end.on)) Object.assign(end, originOf(end, before, all), { on: null });
		}
		row.data = JSON.stringify(d);
	} else if (gone(row.on)) Object.assign(row, originOf(row, before, all), { on: null });
}

/**
 * Soft deletes a mark, by its author or the team. What hangs on it stays where it was: marks on a
 * deleted note are detached, and the threads on it keep it as their anchor with the point they
 * showed, so they come back with it when it is restored. False when there is no such mark.
 */
export async function deleteMark(
	db: D1Database,
	board: Board,
	markId: string,
	identity: Identity,
): Promise<boolean> {
	const author = writer(identity);
	const row = await getRow(db, board.id, markId, author, 'live');
	if (!row) return false;
	if (!mayEdit(row, author)) throw new Forbidden('not your note or drawing');
	const now = new Date().toISOString();
	const all = await allLive(db, board.id);
	const pin = pinPoint(row, board, all);
	await db.batch([
		db.prepare('UPDATE board_marks SET deleted_at = ? WHERE id = ?').bind(now, row.id),
		insertEvent(db, eventOf(row, now, 'delete', doer(author, null, row))),
	]);
	if (row.kind === 'note') {
		await detach(db, board, all, new Map([[row.id, originOf(row, board, all)]]), false);
	}
	await rewriteBoardAnchors(db, board.id, [row.id], (p) => ({ ...p, x: pin.x, y: pin.y }));
	return true;
}

/**
 * Detaches what hangs on frames that left the board, at the place each frame had: marks and arrow
 * ends become points of the plane, board threads too. What was attached stays where it was seen.
 */
export async function detachFrames(
	db: D1Database,
	board: Board,
	frames: BoardFrame[],
): Promise<void> {
	if (frames.length === 0) return;
	const origins = new Map(frames.map((f) => [f.id, { x: f.x, y: f.y }]));
	await detach(db, board, await allLive(db, board.id), origins, true);
}

async function detach(
	db: D1Database,
	board: Board,
	all: MarkRow[],
	origins: Map<string, { x: number; y: number }>,
	threads: boolean,
): Promise<void> {
	const updates: D1PreparedStatement[] = [];
	for (const r of all) {
		if (r.kind === 'arrow') {
			const d = JSON.parse(r.data) as { from: ArrowEnd; to: ArrowEnd };
			let changed = false;
			for (const end of [d.from, d.to]) {
				const o = end.on !== null ? origins.get(end.on) : undefined;
				if (!o) continue;
				end.x += o.x;
				end.y += o.y;
				end.on = null;
				changed = true;
			}
			if (changed) {
				updates.push(
					db.prepare('UPDATE board_marks SET data = ? WHERE id = ?').bind(JSON.stringify(d), r.id),
				);
			}
		} else if (r.on !== null && origins.has(r.on)) {
			const o = origins.get(r.on)!;
			updates.push(
				db
					.prepare('UPDATE board_marks SET x = ?, y = ?, "on" = NULL WHERE id = ?')
					.bind(r.x + o.x, r.y + o.y, r.id),
			);
		}
	}
	if (updates.length > 0) await db.batch(updates);
	if (threads) {
		await rewriteBoardAnchors(db, board.id, [...origins.keys()], (p) => {
			const o = origins.get(p.on)!;
			return { x: p.x + o.x, y: p.y + o.y, on: null, was: 'frame' };
		});
	}
}

async function allLive(db: D1Database, boardId: string): Promise<MarkRow[]> {
	const { results } = await db
		.prepare('SELECT * FROM board_marks WHERE board_id = ? AND deleted_at IS NULL')
		.bind(boardId)
		.all<MarkRow>();
	return results;
}

/** Where a mark's origin is on the plane, following what it is attached to. */
function originOf(
	row: Pick<MarkRow, 'x' | 'y' | 'on'>,
	board: Board,
	all: MarkRow[],
	depth = 0,
): { x: number; y: number } {
	if (row.on === null || depth > 3) return { x: row.x, y: row.y };
	const f = board.frames.find((x) => x.id === row.on);
	if (f) return { x: f.x + row.x, y: f.y + row.y };
	const m = all.find((x) => x.id === row.on);
	if (!m) return { x: row.x, y: row.y };
	const o = originOf(m, board, all, depth + 1);
	return { x: o.x + row.x, y: o.y + row.y };
}

/**
 * Where the pin of a thread on a mark stands on the plane: a note's top right corner, a stroke's
 * last point, an arrow's tip. The browser draws it at the same place.
 */
function pinPoint(row: MarkRow, board: Board, all: MarkRow[]): { x: number; y: number } {
	const d = JSON.parse(row.data) as Record<string, unknown>;
	if (row.kind === 'arrow') {
		const to = d.to as ArrowEnd;
		const o = to.on ? originOf({ x: 0, y: 0, on: to.on }, board, all) : { x: 0, y: 0 };
		return { x: o.x + to.x, y: o.y + to.y };
	}
	const o = originOf(row, board, all);
	if (row.kind === 'note') return { x: o.x + Number(d.w ?? NOTE_W), y: o.y };
	const points = d.points as [number, number][];
	const [px, py] = points[points.length - 1];
	return { x: o.x + px, y: o.y + py };
}

// What a mark may be attached to: a frame the caller sees, or a live note they see (not the mark
// itself). Returns the id, or null for the plane.
async function attachable(db: D1Database, board: Board, identity: Identity, self?: string) {
	const hidden = hiddenFrames(board, seesTeam(identity));
	return async (value: unknown): Promise<string | null> => {
		if (value === undefined || value === null) return null;
		if (typeof value !== 'string') throw new BadRequest('on must be the id of a frame or a note');
		if (board.frames.some((f) => f.id === value && !hidden.has(f.id))) return value;
		if (value !== self) {
			const note = await db
				.prepare(
					`SELECT 1 FROM board_marks WHERE board_id = ? AND id = ? AND kind = 'note'
					 AND deleted_at IS NULL AND (team_only = 0 OR ?)`,
				)
				.bind(board.id, value, seesTeam(identity) ? 1 : 0)
				.first();
			if (note) return value;
		}
		throw new BadRequest(`on names nothing on this board: ${value}`);
	};
}

async function parseData(
	kind: Kind,
	value: unknown,
	attach: (on: unknown) => Promise<string | null>,
): Promise<Record<string, unknown>> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new BadRequest('data must be an object');
	}
	const d = value as Record<string, unknown>;
	const color = d.color === undefined ? 1 : d.color;
	if (color !== 1 && color !== 2 && color !== 3 && color !== 4) {
		throw new BadRequest('color must be 1, 2, 3 or 4');
	}
	const over = parseOver(d.over);
	if (kind === 'note') {
		known(d, ['text', 'color', 'w', 'over'], 'note');
		if (typeof d.text !== 'string') throw new BadRequest('a note needs a text');
		const text = d.text.trim();
		if (!text || text.length > MARK_LIMITS.text) {
			throw new BadRequest(`a note's text must be 1 to ${MARK_LIMITS.text} characters`);
		}
		const w = d.w === undefined ? NOTE_W : number(d.w, 'w');
		if (w < 200 || w > 1200) throw new BadRequest('a note is 200 to 1200 wide');
		return { text, color, w, ...over };
	}
	if (kind === 'ink') {
		known(d, ['points', 'color', 'width', 'over'], 'stroke');
		if (!Array.isArray(d.points) || d.points.length < 2) {
			throw new BadRequest('a stroke needs at least two points');
		}
		if (d.points.length > MARK_LIMITS.points) {
			throw new BadRequest(`a stroke has at most ${MARK_LIMITS.points} points`);
		}
		const points = d.points.map((p) => {
			if (!Array.isArray(p) || p.length !== 2) throw new BadRequest('a point is [x, y]');
			return [round(number(p[0], 'a point')), round(number(p[1], 'a point'))];
		});
		const width = d.width === undefined ? 4 : number(d.width, 'width');
		if (width <= 0 || width > 200) throw new BadRequest('width must be above 0 and at most 200');
		return { points, color, width: round(width), ...over };
	}
	known(d, ['from', 'to', 'color', 'over'], 'arrow');
	const end = async (e: unknown, what: string): Promise<ArrowEnd> => {
		if (!e || typeof e !== 'object' || Array.isArray(e))
			throw new BadRequest(`${what} must be a point`);
		const p = e as Record<string, unknown>;
		known(p, ['x', 'y', 'on'], what);
		return {
			x: round(number(p.x, `${what}.x`)),
			y: round(number(p.y, `${what}.y`)),
			on: await attach(p.on),
		};
	};
	return { from: await end(d.from, 'from'), to: await end(d.to, 'to'), color, ...over };
}

// The element of a page a mark was drawn on, as frame.js names it: what the agent reads ("on the
// Family card"). Stored as it comes, within a size.
function parseOver(value: unknown): { over?: unknown } {
	if (value === undefined || value === null) return {};
	if (typeof value !== 'object' || Array.isArray(value))
		throw new BadRequest('over must be an object');
	if (new TextEncoder().encode(JSON.stringify(value)).byteLength > MARK_LIMITS.over) {
		throw new BadRequest('over is too large');
	}
	return { over: value };
}

function number(value: unknown, what: string): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1_000_000) {
		throw new BadRequest(`${what} must be a number`);
	}
	return value;
}

function round(n: number): number {
	return Math.round(n * 10) / 10;
}

function known(o: object, keys: string[], what = 'mark'): void {
	const extra = Object.keys(o).filter((k) => !keys.includes(k));
	if (extra.length > 0) throw new BadRequest(`unknown ${what} field: ${extra.join(', ')}`);
}

async function getRow(
	db: D1Database,
	boardId: string,
	markId: string,
	identity: Identity,
	which: 'live' | 'any',
): Promise<MarkRow | null> {
	return db
		.prepare(
			`${SELECT} WHERE k.board_id = ? AND k.id = ? AND (k.team_only = 0 OR ?)
			 ${which === 'live' ? 'AND k.deleted_at IS NULL' : ''}`,
		)
		.bind(boardId, markId, seesTeam(identity) ? 1 : 0)
		.first<MarkRow>();
}

/** Who did something to a mark, as recorded. */
type Doer = { name: string | null; verified: boolean };

function doer(identity: Identity, given: unknown, row: MarkRow): Doer {
	if (identity.kind === 'member') return { name: identity.member.name, verified: true };
	if (identity.kind === 'reviewer') return { name: identity.reviewer.name, verified: true };
	if (typeof given === 'string' && given.trim()) {
		return { name: given.trim().slice(0, 60), verified: false };
	}
	return { name: owns(row, identity) ? row.author_name : null, verified: false };
}

interface EventRow {
	id: string;
	board_id: string;
	mark_id: string;
	at: string;
	kind: 'edit' | 'delete' | 'restore';
	actor: string | null;
	verified: number;
	detail: string | null;
}

function eventOf(
	row: MarkRow,
	at: string,
	kind: EventRow['kind'],
	by: Doer,
	detail: Record<string, unknown> | null = null,
): EventRow {
	return {
		id: newId(),
		board_id: row.board_id,
		mark_id: row.id,
		at,
		kind,
		actor: by.name,
		verified: by.verified ? 1 : 0,
		detail: detail ? JSON.stringify(detail) : null,
	};
}

function insertEvent(db: D1Database, e: EventRow): D1PreparedStatement {
	return db
		.prepare(
			`INSERT INTO board_mark_events (id, board_id, mark_id, at, kind, actor, verified, detail)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(e.id, e.board_id, e.mark_id, e.at, e.kind, e.actor, e.verified, e.detail);
}

/** One moment in the life of the marks of a board, for the history panel. */
export interface MarkEvent {
	at: string;
	kind: 'create' | 'edit' | 'delete' | 'restore';
	markId: string;
	markKind: Kind;
	actor: string | null;
	// For a note: its text now, or the text an edit replaced.
	text?: string;
	// On the last deletion of a mark still deleted, when the caller may bring it back.
	restorable?: boolean;
}

/** What happened to the marks of a board, newest first, at most `limit` moments, for the team. */
export async function markHistory(
	db: D1Database,
	boardId: string,
	identity: Identity,
	limit = 200,
): Promise<MarkEvent[]> {
	const [marks, events] = await Promise.all([
		db
			.prepare(`${SELECT} WHERE k.board_id = ? AND (k.team_only = 0 OR ?)`)
			.bind(boardId, seesTeam(identity) ? 1 : 0)
			.all<MarkRow>(),
		db
			.prepare('SELECT * FROM board_mark_events WHERE board_id = ? ORDER BY at DESC, id LIMIT ?')
			.bind(boardId, limit)
			.all<EventRow>(),
	]);
	const rows = new Map(marks.results.map((r) => [r.id, r]));
	const out: MarkEvent[] = [];
	const textOf = (r: MarkRow) =>
		r.kind === 'note' ? String((JSON.parse(r.data) as { text: string }).text) : undefined;
	for (const r of marks.results) {
		out.push({
			at: r.created_at,
			kind: 'create',
			markId: r.id,
			markKind: r.kind,
			actor: r.author_name,
			...(r.kind === 'note' ? { text: textOf(r) } : {}),
		});
	}
	for (const e of events.results) {
		const r = rows.get(e.mark_id);
		if (!r) continue;
		const detail = e.detail ? (JSON.parse(e.detail) as Record<string, unknown>) : {};
		out.push({
			at: e.at,
			kind: e.kind,
			markId: e.mark_id,
			markKind: r.kind,
			actor: e.actor,
			...(e.kind === 'edit' ? { text: String(detail.before ?? '') } : {}),
			...(e.kind === 'delete' && r.kind === 'note' ? { text: textOf(r) } : {}),
		});
	}
	out.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
	const kept = out.slice(0, limit);
	for (const r of marks.results) {
		if (!r.deleted_at || !mayEdit(r, identity)) continue;
		const last = kept.find((x) => x.markId === r.id && x.kind === 'delete');
		if (last) last.restorable = true;
	}
	return kept;
}

/**
 * Notes a composer sent with a layout, stored as marks by the composer: next to their frame,
 * attached to it, or free on the plane. Also how notes kept in a layout from before become marks,
 * under ids of their own so that doing it twice writes them once.
 */
export async function importNotes(
	db: D1Database,
	board: Board,
	notes: (PlacedNote & { id?: string })[],
	author: { name: string; memberId: string | null; keyHash: string },
): Promise<void> {
	if (notes.length === 0) return;
	const now = new Date();
	await db.batch(
		notes.map((n, i) => {
			const f = n.near ? board.frames.find((x) => x.id === n.near) : undefined;
			// One millisecond apart, so the notes keep the order they were sent in.
			const at = new Date(now.getTime() + i).toISOString();
			return db
				.prepare(
					`INSERT OR IGNORE INTO board_marks (id, board_id, kind, data, x, y, "on", author_key_hash,
					 author_name, member_id, created_at, updated_at)
					 VALUES (?, ?, 'note', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.bind(
					n.id ? `${board.id}-${n.id}` : newId(),
					board.id,
					JSON.stringify({ text: n.text, color: 1, w: n.w }),
					f ? n.x - f.x : n.x,
					f ? n.y - f.y : n.y,
					f ? f.id : null,
					author.keyHash,
					(n.by ?? author.name).slice(0, 60),
					author.memberId,
					at,
					at,
				);
		}),
	);
}

/**
 * Moves the notes a board kept in its layout, from before notes were marks, to marks by the
 * board's composer, then drops them from the layout. A board without such notes is left alone.
 */
export async function migrateNotes(db: D1Database, bucket: R2Bucket, board: Board): Promise<void> {
	if (!board.notes || board.notes.length === 0) return;
	await importNotes(db, board, board.notes, {
		name: board.by,
		memberId: null,
		keyHash: 'layout',
	});
	await mutateBoard(bucket, board.id, (b) => {
		const { notes: _, ...next } = b;
		return { next, result: null };
	});
	board.notes = undefined;
}

/** Deletes every mark of a board and its events: the database side of a purge. */
export async function purgeMarks(db: D1Database, boardId: string): Promise<void> {
	await db.batch([
		db.prepare('DELETE FROM board_marks WHERE board_id = ?').bind(boardId),
		db.prepare('DELETE FROM board_mark_events WHERE board_id = ?').bind(boardId),
	]);
}
