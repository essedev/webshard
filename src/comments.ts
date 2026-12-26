// Comments on mocks and the identities behind them, stored in D1. A comment without a parent
// opens a thread on a point of a page; replies hang off it, one level deep, and share its place.
// Three kinds of author: a member of the team (one key per device, valid on every mock), a guest
// invited to one mock with a personal link (`#r=<key>`, with the name the owner gave), and anyone
// else with the link, through a key their browser generated and a name they typed. The first two
// are verified. The server keeps only the SHA-256 of keys; a member's comments belong to the
// member, anyone else's to the key that wrote them. Team-only threads exist only for members.
// Every change after a comment is written (an edit, a deletion, a restoration, a resolution, a
// reopening) is an event of its thread in `comment_events`, so a mistake never loses anything.

import { hashKey } from './crypto';
import { BadRequest, Forbidden } from './http';
import { type Manifest, findProposal, findVersion, newId } from './mocks';
import { type Member, memberByKey } from './team';

const KEY_PATTERN = /^[0-9A-Za-z_-]{22,64}$/;
const REQUEST_PATTERN = /^[0-9A-Za-z_-]{8,64}$/;
const MAX_BODY = 4000;
const MAX_NAME = 60;
const MAX_ANCHOR_BYTES = 2048;
// A ceiling on what a link can be made to store, whatever the rate limiter lets through.
export const MAX_COMMENTS_PER_MOCK = 2000;

/** Who is calling, as far as the key in `X-Webshard-Key` tells. */
export type Identity =
	| { kind: 'none' }
	| { kind: 'browser'; keyHash: string }
	| { kind: 'reviewer'; keyHash: string; reviewer: Reviewer }
	| { kind: 'member'; keyHash: string; member: Member }
	| { kind: 'revoked' }
	// The owner reading through the API: sees everything, writes nothing here.
	| { kind: 'all' };

/** A person invited with a personal link, as stored. */
export interface Reviewer {
	id: string;
	mock_id: string;
	name: string;
	role: 'owner' | 'reviewer';
	created_at: string;
	revoked_at: string | null;
}

interface CommentRow {
	id: string;
	mock_id: string;
	version: number;
	page: string;
	anchor: string;
	body: string;
	author_key_hash: string;
	author_name: string;
	reviewer_id: string | null;
	reviewer_role: 'owner' | 'reviewer' | null;
	member_id: string | null;
	member_role: 'owner' | 'member' | null;
	team_only: number;
	parent_id: string | null;
	number: number | null;
	resolved_at: string | null;
	resolved_by: string | null;
	resolved_version: number | null;
	resolved_note: string | null;
	proposal: number | null;
	created_at: string;
	updated_at: string;
	deleted_at: string | null;
	request_id?: string | null;
}

// A deleted comment that opens a thread with live replies stays as a placeholder (`deleted`,
// no body, no author), so the replies keep the question they answer.
/** A comment as callers see it: never the key hash, only whether the caller wrote it. */
export interface CommentView {
	id: string;
	// The thread's number in its mock, stable for good: null on replies.
	number: number | null;
	parentId: string | null;
	deleted: boolean;
	version: number;
	// The proposal it was written on, or null for a thread on a version.
	proposal: number | null;
	page: string;
	anchor: unknown;
	body: string;
	author: { name: string; verified: boolean; role: 'owner' | 'member' | 'reviewer' | null };
	mine: boolean;
	// Whether the caller may resolve or reopen the thread: false on replies.
	canResolve: boolean;
	teamOnly: boolean;
	resolvedAt: string | null;
	// Who resolved the thread and, when a pushed version did it, which one and with what note.
	resolution: { by: string | null; version: number | null; note: string | null } | null;
	createdAt: string;
	updatedAt: string;
}

// A personal link's key is looked up wherever it was made: revoked, it is refused on every shard and
// board, since what it wrote stays under its hash and a board opens the comments of its shards.
/** The identity behind a key: an invited reviewer of this mock, a browser, or nobody. */
export async function identify(
	db: D1Database,
	mockId: string,
	key: string | null,
): Promise<Identity> {
	if (!key) return { kind: 'none' };
	if (!KEY_PATTERN.test(key)) throw new BadRequest('invalid key');
	const keyHash = await hashKey(key);
	const member = await memberByKey(db, key);
	if (member === 'revoked') return { kind: 'revoked' };
	if (member) return { kind: 'member', keyHash, member };
	const reviewer = await db
		.prepare(
			'SELECT id, mock_id, name, role, created_at, revoked_at FROM reviewers WHERE key_hash = ?',
		)
		.bind(keyHash)
		.first<Reviewer>();
	if (reviewer?.revoked_at) return { kind: 'revoked' };
	if (!reviewer || reviewer.mock_id !== mockId) return { kind: 'browser', keyHash };
	return { kind: 'reviewer', keyHash, reviewer };
}

// Live comments, plus deleted thread openers that still have live replies.
const VISIBLE = `(c.deleted_at IS NULL OR (c.parent_id IS NULL AND EXISTS (
	SELECT 1 FROM comments x WHERE x.parent_id = c.id AND x.deleted_at IS NULL)))`;

const SELECT = `SELECT c.*, r.role AS reviewer_role, m.role AS member_role FROM comments c
	LEFT JOIN reviewers r ON r.id = c.reviewer_id LEFT JOIN members m ON m.id = c.member_id`;

/** Whether `identity` sees team-only threads. */
export function seesTeam(identity: Identity): boolean {
	return identity.kind === 'member' || identity.kind === 'all';
}

/** Whether `identity` wrote a comment: a member through any of their keys, others by the key. */
function owns(row: CommentRow, identity: Identity): boolean {
	if (identity.kind === 'member') return row.member_id === identity.member.id;
	if (identity.kind === 'browser' || identity.kind === 'reviewer') {
		return row.member_id === null && row.author_key_hash === identity.keyHash;
	}
	return false;
}

/** Whether `identity` acts for the team on a mock: a member, or the owner's own personal link. */
function isStaff(identity: Identity): boolean {
	return (
		identity.kind === 'member' ||
		identity.kind === 'all' ||
		(identity.kind === 'reviewer' && identity.reviewer.role === 'owner')
	);
}

// A plain link lets anyone type any name, so resolving someone else's thread takes a verified
// one: a member, the owner, a guest with a personal link. Whoever opened a thread closes it.
/** Whether `identity` may resolve or reopen the thread `root` opens. */
function mayResolve(root: CommentRow, identity: Identity): boolean {
	return (
		identity.kind === 'member' ||
		identity.kind === 'reviewer' ||
		identity.kind === 'all' ||
		owns(root, identity)
	);
}

/** Whether `identity` sees what a comment said before an edit or a deletion: its author, the team. */
function seesPrivate(row: CommentRow, identity: Identity): boolean {
	return isStaff(identity) || owns(row, identity);
}

/** The visible comments of a mock, oldest first, as `identity` sees them. */
export async function listComments(
	db: D1Database,
	mockId: string,
	identity: Identity,
): Promise<CommentView[]> {
	return (await visibleRows(db, mockId, identity)).map((row) => toView(row, identity));
}

async function visibleRows(
	db: D1Database,
	mockId: string,
	identity: Identity,
): Promise<CommentRow[]> {
	const { results } = await db
		.prepare(
			`${SELECT} WHERE c.mock_id = ? AND ${VISIBLE} AND (c.team_only = 0 OR ?)
			 ORDER BY c.created_at, c.id`,
		)
		.bind(mockId, seesTeam(identity) ? 1 : 0)
		.all<CommentRow>();
	return results;
}

// Through a frame of a board a reader sees the discussion of the version on show, not the shard's
// whole past, plus the threads they opened themselves on earlier versions: a new version must not
// make a guest's own question, and the answer to it, disappear.
/** The comments of one version as `identity` sees them, with the threads they opened on others. */
export async function listVersionComments(
	db: D1Database,
	mockId: string,
	identity: Identity,
	version: number,
): Promise<CommentView[]> {
	const all = await visibleRows(db, mockId, identity);
	const roots = new Set(
		all
			.filter((c) => c.parent_id === null && c.proposal === null)
			.filter((c) => c.version === version || owns(c, identity))
			.map((c) => c.id),
	);
	return all
		.filter((c) => roots.has(c.parent_id ?? c.id))
		.map((c) => throughFrame(toView(c, identity), identity, version));
}

/**
 * A comment as a frame of a board gives it: to whoever is not on the team, the version that
 * resolved it and its note only when that is the version on show.
 */
export function throughFrame(c: CommentView, identity: Identity, version: number): CommentView {
	if (seesTeam(identity) || !c.resolution || c.resolution.version === version) return c;
	return { ...c, resolution: { by: c.resolution.by, version: null, note: null } };
}

// `past` also takes the threads of earlier versions: a frame that follows the shard may be on screen
// with the previous version when a new one is pushed, and an answer being written there must arrive.
/** Whether a comment, deleted or not, is one of those `listVersionComments` is about. */
export async function onVersion(
	db: D1Database,
	mockId: string,
	commentId: string,
	identity: Identity,
	version: number,
	past = false,
): Promise<boolean> {
	const root = await db
		.prepare(
			`SELECT root.* FROM comments c JOIN comments root ON root.id = COALESCE(c.parent_id, c.id)
			 WHERE c.mock_id = ? AND c.id = ?`,
		)
		.bind(mockId, commentId)
		.first<CommentRow>();
	return (
		root !== null &&
		root.proposal === null &&
		(root.version === version || (past && root.version < version) || owns(root, identity))
	);
}

// A reply takes version, page and anchor from the comment it answers, so every message of a
// thread sits on the same point and the export can group them without looking up the parent.
// A `requestId` makes the write safe to repeat: the review page sends the same one again after
// an answer that never came back, and gets the comment already written by that key.
/** A new comment by `identity`: on a page of a version, or a reply when `parent` is given. */
export async function createComment(
	db: D1Database,
	manifest: Manifest,
	identity: Identity,
	input: Record<string, unknown>,
): Promise<CommentView> {
	const author = writer(identity);
	const requestId = parseRequestId(input.requestId);
	if (requestId) {
		const done = await sentBefore(db, manifest.id, requestId, author);
		if (done) return done;
	}
	let place: Place;
	if (input.parent !== undefined) {
		if (typeof input.parent !== 'string') throw new BadRequest('parent must be a comment id');
		const parent = await getRow(db, manifest.id, input.parent, identity, 'visible');
		if (!parent) throw new BadRequest('unknown parent');
		if (parent.parent_id !== null) throw new BadRequest('replies go to the first comment');
		place = { ...parent, parent: parent.id, teamOnly: parent.team_only === 1 };
	} else {
		if (input.teamOnly !== undefined && typeof input.teamOnly !== 'boolean') {
			throw new BadRequest('teamOnly must be a boolean');
		}
		const teamOnly = input.teamOnly === true;
		if (teamOnly && author.kind !== 'member') {
			throw new Forbidden('only members write team-only comments');
		}
		// A proposal exists only for the team, and so do the threads written on it.
		let snapshot: { files: string[] };
		let version: number;
		let proposal: number | null = null;
		if (input.proposal !== undefined && input.proposal !== null) {
			if (author.kind !== 'member') throw new Forbidden('only members comment on proposals');
			const p = findProposal(manifest, Number(input.proposal));
			if (!p || (p.state !== 'open' && p.state !== 'conflict')) {
				throw new BadRequest('unknown proposal');
			}
			snapshot = p;
			version = p.base;
			proposal = p.n;
		} else {
			const v = findVersion(manifest, Number(input.version));
			if (!v) throw new BadRequest('unknown version');
			snapshot = v;
			version = v.n;
		}
		const page = input.page;
		if (typeof page !== 'string' || !snapshot.files.includes(page) || !/\.html?$/i.test(page)) {
			throw new BadRequest('unknown page');
		}
		place = {
			version,
			proposal,
			page,
			anchor: parseAnchor(input.anchor),
			parent: null,
			teamOnly: teamOnly || proposal !== null,
		};
	}
	return insertComment(db, manifest.id, author, place, input, requestId);
}

/**
 * A new thread on a board by `identity`, or a reply when `parent` is given. A thread's anchor is
 * `{ board: { x, y, on } }`: a point of the plane, or of the frame or mark named by `on`, which
 * `checkOn` accepts or refuses for this caller. Board threads have no version and no page.
 */
export async function createBoardComment(
	db: D1Database,
	boardId: string,
	identity: Identity,
	input: Record<string, unknown>,
	checkOn: (on: string) => Promise<boolean>,
): Promise<CommentView> {
	const author = writer(identity);
	const requestId = parseRequestId(input.requestId);
	if (requestId) {
		const done = await sentBefore(db, boardId, requestId, author);
		if (done) return done;
	}
	let place: Place;
	if (input.parent !== undefined) {
		if (typeof input.parent !== 'string') throw new BadRequest('parent must be a comment id');
		const parent = await getRow(db, boardId, input.parent, identity, 'visible');
		if (!parent) throw new BadRequest('unknown parent');
		if (parent.parent_id !== null) throw new BadRequest('replies go to the first comment');
		place = { ...parent, parent: parent.id, teamOnly: parent.team_only === 1 };
	} else {
		if (input.teamOnly !== undefined && typeof input.teamOnly !== 'boolean') {
			throw new BadRequest('teamOnly must be a boolean');
		}
		const teamOnly = input.teamOnly === true;
		if (teamOnly && author.kind !== 'member') {
			throw new Forbidden('only members write team-only comments');
		}
		const anchor = parseAnchor(input.anchor);
		const point = (JSON.parse(anchor) as { board?: { x?: unknown; y?: unknown; on?: unknown } })
			.board;
		if (!point || typeof point !== 'object')
			throw new BadRequest('a board comment needs anchor.board');
		if (typeof point.x !== 'number' || typeof point.y !== 'number') {
			throw new BadRequest('anchor.board needs x and y');
		}
		if (point.on !== undefined && point.on !== null) {
			if (typeof point.on !== 'string' || !(await checkOn(point.on))) {
				throw new BadRequest('anchor.board.on names nothing on this board');
			}
		}
		place = { version: 0, proposal: null, page: '', anchor, parent: null, teamOnly };
	}
	return insertComment(db, boardId, author, place, input, requestId);
}

type Place = {
	version: number;
	proposal: number | null;
	page: string;
	anchor: string;
	parent: string | null;
	teamOnly: boolean;
};

function parseRequestId(value: unknown): string | null {
	if (value === undefined) return null;
	if (typeof value !== 'string' || !REQUEST_PATTERN.test(value)) {
		throw new BadRequest('invalid requestId');
	}
	return value;
}

// A thread takes the next number of its mock (or board) in the same statement that inserts it.
async function insertComment(
	db: D1Database,
	mockId: string,
	author: ReturnType<typeof writer>,
	place: Place,
	input: Record<string, unknown>,
	requestId: string | null,
): Promise<CommentView> {
	const body = parseBody(input.body);
	let name: string;
	if (author.kind === 'reviewer') name = author.reviewer.name;
	else if (author.kind === 'member') name = author.member.name;
	else name = parseName(input.name);

	const count = await db
		.prepare('SELECT COUNT(*) AS n FROM comments WHERE mock_id = ?')
		.bind(mockId)
		.first<{ n: number }>();
	if ((count?.n ?? 0) >= MAX_COMMENTS_PER_MOCK) throw new Forbidden('too many comments');

	const now = new Date().toISOString();
	const row: CommentRow = {
		id: newId(),
		mock_id: mockId,
		version: place.version,
		page: place.page,
		anchor: place.anchor,
		body,
		author_key_hash: author.keyHash,
		author_name: name,
		reviewer_id: author.kind === 'reviewer' ? author.reviewer.id : null,
		reviewer_role: author.kind === 'reviewer' ? author.reviewer.role : null,
		member_id: author.kind === 'member' ? author.member.id : null,
		member_role: author.kind === 'member' ? author.member.role : null,
		team_only: place.teamOnly ? 1 : 0,
		parent_id: place.parent,
		number: null,
		resolved_at: null,
		resolved_by: null,
		resolved_version: null,
		resolved_note: null,
		proposal: place.proposal,
		created_at: now,
		updated_at: now,
		deleted_at: null,
	};
	// A thread takes the next number of its mock in the same statement that inserts it: D1 runs
	// one statement at a time, so two threads cannot get the same number.
	const inserted = await db
		.prepare(
			`INSERT INTO comments (id, mock_id, version, page, anchor, body, author_key_hash,
			 author_name, reviewer_id, member_id, team_only, parent_id, created_at, updated_at, number,
			 request_id, proposal)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
			   CASE WHEN ?12 IS NULL THEN
			     (SELECT COALESCE(MAX(number), 0) + 1 FROM comments WHERE mock_id = ?2) END, ?15, ?16)
			 ON CONFLICT (mock_id, request_id) WHERE request_id IS NOT NULL DO NOTHING
			 RETURNING number`,
		)
		.bind(
			row.id,
			row.mock_id,
			row.version,
			row.page,
			row.anchor,
			row.body,
			row.author_key_hash,
			row.author_name,
			row.reviewer_id,
			row.member_id,
			row.team_only,
			row.parent_id,
			row.created_at,
			row.updated_at,
			requestId,
			row.proposal,
		)
		.first<{ number: number | null }>();
	// Nothing inserted: the same request won a race with this one.
	if (!inserted && requestId) {
		const done = await sentBefore(db, mockId, requestId, author);
		if (done) return done;
	}
	row.number = inserted?.number ?? null;
	return toView(row, author);
}

// The text belongs to whoever wrote it, and so does a deletion; bringing a comment back is for its
// author and the team. Each change is an event of the thread, written in the same batch as the
// change itself, so what an edit replaces or a reopening undoes stays readable.
/** The comment `author` already wrote with this request id, if any. */
async function sentBefore(
	db: D1Database,
	mockId: string,
	requestId: string,
	author: Identity,
): Promise<CommentView | null> {
	const row = await db
		.prepare(`${SELECT} WHERE c.mock_id = ? AND c.request_id = ?`)
		.bind(mockId, requestId)
		.first<CommentRow>();
	if (!row) return null;
	if (!owns(row, author)) throw new BadRequest('requestId already used');
	return toView(row, author);
}

/** The comment after changing its text, its thread's resolved state, or bringing it back. */
export async function updateComment(
	db: D1Database,
	mockId: string,
	commentId: string,
	identity: Identity,
	input: Record<string, unknown>,
): Promise<CommentView | null> {
	const author = writer(identity);
	if ('deleted' in input && input.deleted !== false) {
		throw new BadRequest('deleted can only be set to false, to bring a comment back');
	}
	const restoring = input.deleted === false;
	const row = await getRow(db, mockId, commentId, author, restoring ? 'any' : 'visible');
	if (!row) return null;
	const now = new Date().toISOString();
	const by = actorOf(author, input.name, row);
	const events: EventRow[] = [];
	if (restoring) {
		if (!row.deleted_at) throw new BadRequest('the comment is not deleted');
		if (!owns(row, author) && !isStaff(author)) throw new Forbidden('not your comment');
		row.deleted_at = null;
		events.push(eventOf(row, now, 'restore', by));
	}
	if ('body' in input) {
		if (row.deleted_at) throw new BadRequest('the comment was deleted');
		if (!owns(row, author)) throw new Forbidden('not your comment');
		const body = parseBody(input.body);
		if (body !== row.body) {
			events.push(eventOf(row, now, 'edit', by, { before: row.body }));
			row.body = body;
			row.updated_at = now;
		}
	}
	if ('resolved' in input) {
		if (typeof input.resolved !== 'boolean') throw new BadRequest('resolved must be a boolean');
		if (row.parent_id) throw new BadRequest('only the first comment of a thread is resolved');
		if (!mayResolve(row, author)) {
			throw new Forbidden('a thread is resolved by whoever opened it or by a verified name');
		}
		if (input.resolved && !row.resolved_at) {
			row.resolved_at = now;
			row.resolved_by = by.name;
			events.push(eventOf(row, now, 'resolve', by));
		} else if (!input.resolved && row.resolved_at) {
			events.push(
				eventOf(row, now, 'reopen', by, {
					by: row.resolved_by,
					version: row.resolved_version,
					note: row.resolved_note,
				}),
			);
			row.resolved_at = null;
			row.resolved_by = null;
			row.resolved_version = null;
			row.resolved_note = null;
		}
	}
	await db.batch([
		db
			.prepare(
				`UPDATE comments SET body = ?, resolved_at = ?, resolved_by = ?, resolved_version = ?,
				 resolved_note = ?, updated_at = ?, deleted_at = ? WHERE id = ?`,
			)
			.bind(
				row.body,
				row.resolved_at,
				row.resolved_by,
				row.resolved_version,
				row.resolved_note,
				row.updated_at,
				row.deleted_at,
				row.id,
			),
		...events.map((e) => insertEvent(db, e)),
	]);
	return toView(row, author);
}

/**
 * Soft deletes a live comment, by its author or by the owner through the API (`owner` is then the
 * name it goes under); false when there is no such comment.
 */
export async function deleteComment(
	db: D1Database,
	mockId: string,
	commentId: string,
	identity: Identity | { owner: string },
): Promise<boolean> {
	const owner = 'owner' in identity;
	const row = await getRow(db, mockId, commentId, owner ? { kind: 'all' } : identity);
	if (!row) return false;
	let by: Doer;
	if (owner) by = { name: identity.owner, verified: true };
	else {
		const author = writer(identity);
		if (!owns(row, author)) throw new Forbidden('not your comment');
		by = actorOf(author, null, row);
	}
	const now = new Date().toISOString();
	await db.batch([
		db.prepare('UPDATE comments SET deleted_at = ? WHERE id = ?').bind(now, row.id),
		insertEvent(db, eventOf(row, now, 'delete', by, { text: row.body })),
	]);
	return true;
}

/** One moment in the life of a thread, as the caller may see it. */
export interface HistoryEntry {
	at: string;
	// `write` is a comment being written: the thread's first, or a reply.
	kind: 'write' | 'edit' | 'delete' | 'restore' | 'resolve' | 'reopen';
	commentId: string;
	reply: boolean;
	// Null when the caller may not know who wrote a deleted comment.
	actor: string | null;
	verified: boolean;
	// The text an edit replaced or a deletion hid: only for its author and the team.
	text?: string;
	// The resolution, or for a reopening the one it undid.
	version?: number | null;
	note?: string | null;
	// On the last deletion of a comment still deleted, when the caller may bring it back.
	restorable?: boolean;
}

// Writing is read from the comments themselves, everything after from the events. A deleted
// comment keeps its author and text from whoever could not see them before: only that it was
// deleted shows.
/** The history of the thread `threadId` opens, oldest first; null when the caller has no such thread. */
export async function threadHistory(
	db: D1Database,
	mockId: string,
	threadId: string,
	identity: Identity,
): Promise<HistoryEntry[] | null> {
	const root = await getRow(db, mockId, threadId, identity, 'any');
	if (!root || root.parent_id) return null;
	const [comments, events] = await Promise.all([
		db
			.prepare(`${SELECT} WHERE c.mock_id = ? AND (c.id = ? OR c.parent_id = ?)`)
			.bind(mockId, threadId, threadId)
			.all<CommentRow>(),
		db
			.prepare('SELECT * FROM comment_events WHERE mock_id = ? AND thread_id = ? ORDER BY at, id')
			.bind(mockId, threadId)
			.all<EventRow>(),
	]);
	const rows = new Map(comments.results.map((r) => [r.id, r]));
	const hidden = (r: CommentRow) => r.deleted_at !== null && !seesPrivate(r, identity);
	const entries: HistoryEntry[] = [];
	for (const r of comments.results) {
		if (hidden(r)) continue;
		entries.push({
			at: r.created_at,
			kind: 'write',
			commentId: r.id,
			reply: r.parent_id !== null,
			actor: r.author_name,
			verified: r.reviewer_id !== null || r.member_id !== null,
		});
	}
	for (const e of events.results) {
		const r = rows.get(e.comment_id);
		if (!r || (hidden(r) && e.kind !== 'delete')) continue;
		const detail = e.detail ? (JSON.parse(e.detail) as Record<string, unknown>) : {};
		const entry: HistoryEntry = {
			at: e.at,
			kind: e.kind,
			commentId: e.comment_id,
			reply: r.parent_id !== null,
			actor: hidden(r) ? null : e.actor,
			verified: e.verified === 1,
		};
		if ((e.kind === 'edit' || e.kind === 'delete') && seesPrivate(r, identity)) {
			entry.text = String((e.kind === 'edit' ? detail.before : detail.text) ?? '');
		}
		if (e.kind === 'resolve' || e.kind === 'reopen') {
			entry.version = (detail.version as number | null | undefined) ?? null;
			entry.note = (detail.note as string | null | undefined) ?? null;
		}
		entries.push(entry);
	}
	entries.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
	const canRestore =
		identity.kind !== 'none' && identity.kind !== 'revoked' && identity.kind !== 'all';
	for (const r of comments.results) {
		if (!r.deleted_at || !canRestore || !(owns(r, identity) || isStaff(identity))) continue;
		const last = entries.findLast((x) => x.commentId === r.id && x.kind === 'delete');
		if (last) last.restorable = true;
	}
	return entries;
}

/** The reviewers of a mock, revoked ones included, oldest first. */
export async function listReviewers(db: D1Database, mockId: string): Promise<Reviewer[]> {
	const { results } = await db
		.prepare(
			'SELECT id, mock_id, name, role, created_at, revoked_at FROM reviewers WHERE mock_id = ? ORDER BY created_at',
		)
		.bind(mockId)
		.all<Reviewer>();
	return results;
}

// Two active reviewers with the same name could not be told apart in the comments; owners are
// exempt, since the owner opens the mock from more than one machine under the same name.
/** A new reviewer and the key of their personal link, returned only here. */
export async function createReviewer(
	db: D1Database,
	mockId: string,
	input: Record<string, unknown>,
): Promise<{ reviewer: Reviewer; key: string }> {
	const name = parseName(input.name);
	const role = input.role === undefined ? 'reviewer' : input.role;
	if (role !== 'owner' && role !== 'reviewer') throw new BadRequest('invalid role');
	if (role === 'reviewer') {
		const taken = await db
			.prepare(
				`SELECT 1 FROM reviewers WHERE mock_id = ? AND role = 'reviewer'
				 AND revoked_at IS NULL AND lower(name) = lower(?)`,
			)
			.bind(mockId, name)
			.first();
		if (taken)
			throw new BadRequest(
				`"${name}" already has a personal link to this shard: revoke it first to make a new one`,
			);
	}
	const key = newId();
	const reviewer: Reviewer = {
		id: newId(),
		mock_id: mockId,
		name,
		role,
		created_at: new Date().toISOString(),
		revoked_at: null,
	};
	await db
		.prepare(
			'INSERT INTO reviewers (id, mock_id, name, role, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
		)
		.bind(reviewer.id, mockId, name, role, await hashKey(key), reviewer.created_at)
		.run();
	return { reviewer, key };
}

/** The reviewer after revoking their link; null when the mock has no such reviewer. */
export async function revokeReviewer(
	db: D1Database,
	mockId: string,
	reviewerId: string,
): Promise<Reviewer | null> {
	const now = new Date().toISOString();
	await db
		.prepare(
			'UPDATE reviewers SET revoked_at = ? WHERE mock_id = ? AND id = ? AND revoked_at IS NULL',
		)
		.bind(now, mockId, reviewerId)
		.run();
	return db
		.prepare(
			'SELECT id, mock_id, name, role, created_at, revoked_at FROM reviewers WHERE mock_id = ? AND id = ?',
		)
		.bind(mockId, reviewerId)
		.first<Reviewer>();
}

// A guest of a board also writes on the shards in its frames: their comments there stay, so the
// row they are verified by stays too, revoked, and only the others are deleted.
/** Deletes every comment and reviewer of a mock: the database side of a purge. */
export async function purgeComments(db: D1Database, mockId: string): Promise<void> {
	await db.batch([
		db.prepare('DELETE FROM comments WHERE mock_id = ?').bind(mockId),
		db.prepare('DELETE FROM comment_events WHERE mock_id = ?').bind(mockId),
		db
			.prepare(
				`DELETE FROM reviewers WHERE mock_id = ?
				 AND id NOT IN (SELECT reviewer_id FROM comments WHERE reviewer_id IS NOT NULL)`,
			)
			.bind(mockId),
		db
			.prepare('UPDATE reviewers SET revoked_at = COALESCE(revoked_at, ?) WHERE mock_id = ?')
			.bind(new Date().toISOString(), mockId),
		db.prepare('DELETE FROM labels WHERE mock_id = ?').bind(mockId),
	]);
}

/** Who did something to a comment: the name it is recorded under, and whether it is verified. */
type Doer = { name: string | null; verified: boolean };

// The verified name when there is one; otherwise the name the browser user gave, or for a change
// to their own comment the name they wrote it under.
function actorOf(identity: Identity, given: unknown, row: CommentRow): Doer {
	if (identity.kind === 'member') return { name: identity.member.name, verified: true };
	if (identity.kind === 'reviewer') return { name: identity.reviewer.name, verified: true };
	if (typeof given === 'string' && given.trim()) {
		return { name: given.trim().slice(0, MAX_NAME), verified: false };
	}
	return { name: owns(row, identity) ? row.author_name : null, verified: false };
}

interface EventRow {
	id: string;
	mock_id: string;
	thread_id: string;
	comment_id: string;
	at: string;
	kind: 'edit' | 'delete' | 'restore' | 'resolve' | 'reopen';
	actor: string | null;
	verified: number;
	detail: string | null;
}

function eventOf(
	row: CommentRow,
	at: string,
	kind: EventRow['kind'],
	by: Doer,
	detail: Record<string, unknown> | null = null,
): EventRow {
	return {
		id: newId(),
		mock_id: row.mock_id,
		thread_id: row.parent_id ?? row.id,
		comment_id: row.id,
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
			`INSERT INTO comment_events (id, mock_id, thread_id, comment_id, at, kind, actor, verified, detail)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(e.id, e.mock_id, e.thread_id, e.comment_id, e.at, e.kind, e.actor, e.verified, e.detail);
}

/**
 * Rewrites the anchors of the board threads attached to any of `ons` (frames or marks that went
 * away), each through `rewrite`, which gets the `board` part of the anchor and returns the new one.
 */
export async function rewriteBoardAnchors(
	db: D1Database,
	boardId: string,
	ons: string[],
	rewrite: (point: { x: number; y: number; on: string }) => Record<string, unknown>,
): Promise<void> {
	if (ons.length === 0) return;
	const { results } = await db
		.prepare(
			`SELECT id, anchor FROM comments WHERE mock_id = ? AND parent_id IS NULL
			 AND json_extract(anchor, '$.board.on') IN (${ons.map(() => '?').join(', ')})`,
		)
		.bind(boardId, ...ons)
		.all<{ id: string; anchor: string }>();
	if (results.length === 0) return;
	await db.batch(
		results.map((r) => {
			const anchor = JSON.parse(r.anchor) as { board: { x: number; y: number; on: string } };
			const next = JSON.stringify({ ...anchor, board: rewrite(anchor.board) });
			// Replies carry their thread's anchor too.
			return db
				.prepare('UPDATE comments SET anchor = ? WHERE mock_id = ? AND (id = ? OR parent_id = ?)')
				.bind(next, boardId, r.id, r.id);
		}),
	);
}

/** The thread numbers among `numbers` that the mock does not have, open or resolved. */
export async function missingThreads(
	db: D1Database,
	mockId: string,
	numbers: number[],
): Promise<number[]> {
	if (numbers.length === 0) return [];
	const { results } = await db
		.prepare(
			`SELECT number FROM comments WHERE mock_id = ? AND parent_id IS NULL
			 AND number IN (${numbers.map(() => '?').join(', ')})`,
		)
		.bind(mockId, ...numbers)
		.all<{ number: number }>();
	const found = new Set(results.map((r) => r.number));
	return numbers.filter((n) => !found.has(n));
}

/** Moves the comments written on a proposal to the version it was accepted as. */
export async function moveProposalThreads(
	db: D1Database,
	mockId: string,
	proposal: number,
	version: number,
): Promise<void> {
	await db
		.prepare('UPDATE comments SET proposal = NULL, version = ? WHERE mock_id = ? AND proposal = ?')
		.bind(version, mockId, proposal)
		.run();
}

/** The thread numbers among `numbers` that were written on proposal `proposal`. */
export async function proposalThreads(
	db: D1Database,
	mockId: string,
	proposal: number,
	numbers: number[],
): Promise<number[]> {
	if (numbers.length === 0) return [];
	const { results } = await db
		.prepare(
			`SELECT number FROM comments WHERE mock_id = ? AND parent_id IS NULL AND proposal = ?
			 AND number IN (${numbers.map(() => '?').join(', ')})`,
		)
		.bind(mockId, proposal, ...numbers)
		.all<{ number: number }>();
	return results.map((r) => r.number);
}

/**
 * Resolves the threads with these numbers, with a note: done in a version (a push, an accepted
 * proposal), or with no version when an update of a proposal answers threads written on it.
 */
export async function resolveThreads(
	db: D1Database,
	mockId: string,
	numbers: number[],
	resolution: { by: string; version: number | null; note: string | null },
): Promise<void> {
	if (numbers.length === 0) return;
	const now = new Date().toISOString();
	const { results } = await db
		.prepare(
			`${SELECT} WHERE c.mock_id = ? AND c.parent_id IS NULL
			 AND c.number IN (${numbers.map(() => '?').join(', ')})`,
		)
		.bind(mockId, ...numbers)
		.all<CommentRow>();
	if (results.length === 0) return;
	const by = { name: resolution.by, verified: true };
	await db.batch([
		db
			.prepare(
				`UPDATE comments SET resolved_at = ?, resolved_by = ?, resolved_version = ?,
				 resolved_note = ? WHERE mock_id = ? AND parent_id IS NULL
				 AND number IN (${numbers.map(() => '?').join(', ')})`,
			)
			.bind(now, resolution.by, resolution.version, resolution.note, mockId, ...numbers),
		...results.map((row) =>
			insertEvent(
				db,
				eventOf(row, now, 'resolve', by, { version: resolution.version, note: resolution.note }),
			),
		),
	]);
}

/** The id of the thread with this number, whoever may see it; null when the mock has none. */
export async function threadByNumber(
	db: D1Database,
	mockId: string,
	number: number,
): Promise<string | null> {
	const row = await db
		.prepare(
			`SELECT c.id FROM comments c WHERE c.mock_id = ? AND c.parent_id IS NULL AND c.number = ?
			 AND ${VISIBLE}`,
		)
		.bind(mockId, number)
		.first<{ id: string }>();
	return row?.id ?? null;
}

/** The identity as an author: refused when it holds no key or a revoked one. */
export function writer(identity: Identity) {
	if (identity.kind === 'none' || identity.kind === 'all') {
		throw new Forbidden('a key is needed to write');
	}
	if (identity.kind === 'revoked') throw new Forbidden('this key was revoked');
	return identity;
}

// `live` finds a comment that is not deleted, `visible` also a deleted thread opener that still
// has live replies, `any` a deleted comment too. A team-only comment does not exist for whoever
// is not on the team.
async function getRow(
	db: D1Database,
	mockId: string,
	commentId: string,
	identity: Identity,
	which: 'live' | 'visible' | 'any' = 'live',
) {
	const state = { live: 'c.deleted_at IS NULL', visible: VISIBLE, any: '1' }[which];
	return db
		.prepare(`${SELECT} WHERE c.mock_id = ? AND c.id = ? AND (c.team_only = 0 OR ?) AND ${state}`)
		.bind(mockId, commentId, seesTeam(identity) ? 1 : 0)
		.first<CommentRow>();
}

function toView(row: CommentRow, identity: Identity): CommentView {
	const deleted = row.deleted_at !== null;
	return {
		id: row.id,
		parentId: row.parent_id,
		deleted,
		version: row.version,
		page: row.page,
		anchor: JSON.parse(row.anchor),
		body: deleted ? '' : row.body,
		author: deleted
			? { name: '', verified: false, role: null }
			: {
					name: row.author_name,
					verified: row.reviewer_id !== null || row.member_id !== null,
					role: row.member_role ?? row.reviewer_role,
				},
		mine: !deleted && owns(row, identity),
		canResolve:
			row.parent_id === null &&
			identity.kind !== 'none' &&
			identity.kind !== 'revoked' &&
			mayResolve(row, identity),
		teamOnly: row.team_only === 1,
		number: row.number,
		proposal: row.proposal ?? null,
		resolution: row.resolved_at
			? { by: row.resolved_by, version: row.resolved_version, note: row.resolved_note }
			: null,
		resolvedAt: row.resolved_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function parseBody(value: unknown): string {
	if (typeof value !== 'string') throw new BadRequest('body must be text');
	const body = value.trim();
	if (body.length === 0 || body.length > MAX_BODY) {
		throw new BadRequest(`body must be 1 to ${MAX_BODY} characters`);
	}
	return body;
}

/** A name a browser user typed, trimmed: 1 to 60 characters. */
export function parseName(value: unknown): string {
	if (typeof value !== 'string') throw new BadRequest('name must be text');
	const name = value.trim().replace(/\s+/g, ' ');
	if (name.length === 0 || name.length > MAX_NAME) {
		throw new BadRequest(`name must be 1 to ${MAX_NAME} characters`);
	}
	return name;
}

// The anchor is the overlay's business and the server stores it as it comes, within a size:
// a JSON object, so a bad client cannot store something the overlay cannot read back.
function parseAnchor(value: unknown): string {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new BadRequest('anchor must be an object');
	}
	const text = JSON.stringify(value);
	if (new TextEncoder().encode(text).byteLength > MAX_ANCHOR_BYTES) {
		throw new BadRequest('anchor is too large');
	}
	return text;
}
