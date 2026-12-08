// Comments on mocks and the identities behind them, stored in D1. A comment without a parent
// opens a thread on a point of a page; replies hang off it, one level deep, and share its place.
// Three kinds of author: a member of the team (one key per device, valid on every mock), a guest
// invited to one mock with a personal link (`#r=<key>`, with the name the owner gave), and anyone
// else with the link, through a key their browser generated and a name they typed. The first two
// are verified. The server keeps only the SHA-256 of keys; a member's comments belong to the
// member, anyone else's to the key that wrote them. Team-only threads exist only for members.

import { hashKey } from './crypto';
import { BadRequest, Forbidden } from './http';
import { type Manifest, findVersion, newId } from './mocks';
import { type Member, memberByKey } from './team';

const KEY_PATTERN = /^[0-9A-Za-z_-]{22,64}$/;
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
	created_at: string;
	updated_at: string;
	deleted_at: string | null;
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
	page: string;
	anchor: unknown;
	body: string;
	author: { name: string; verified: boolean; role: 'owner' | 'member' | 'reviewer' | null };
	mine: boolean;
	teamOnly: boolean;
	resolvedAt: string | null;
	// Who resolved the thread and, when a pushed version did it, which one and with what note.
	resolution: { by: string | null; version: number | null; note: string | null } | null;
	createdAt: string;
	updatedAt: string;
}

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
			'SELECT id, mock_id, name, role, created_at, revoked_at FROM reviewers WHERE mock_id = ? AND key_hash = ?',
		)
		.bind(mockId, keyHash)
		.first<Reviewer>();
	if (!reviewer) return { kind: 'browser', keyHash };
	if (reviewer.revoked_at) return { kind: 'revoked' };
	return { kind: 'reviewer', keyHash, reviewer };
}

// Live comments, plus deleted thread openers that still have live replies.
const VISIBLE = `(c.deleted_at IS NULL OR (c.parent_id IS NULL AND EXISTS (
	SELECT 1 FROM comments x WHERE x.parent_id = c.id AND x.deleted_at IS NULL)))`;

const SELECT = `SELECT c.*, r.role AS reviewer_role, m.role AS member_role FROM comments c
	LEFT JOIN reviewers r ON r.id = c.reviewer_id LEFT JOIN members m ON m.id = c.member_id`;

/** Whether `identity` sees team-only threads. */
function seesTeam(identity: Identity): boolean {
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

/** The visible comments of a mock, oldest first, as `identity` sees them. */
export async function listComments(
	db: D1Database,
	mockId: string,
	identity: Identity,
): Promise<CommentView[]> {
	const { results } = await db
		.prepare(
			`${SELECT} WHERE c.mock_id = ? AND ${VISIBLE} AND (c.team_only = 0 OR ?)
			 ORDER BY c.created_at, c.id`,
		)
		.bind(mockId, seesTeam(identity) ? 1 : 0)
		.all<CommentRow>();
	return results.map((row) => toView(row, identity));
}

// A reply takes version, page and anchor from the comment it answers, so every message of a
// thread sits on the same point and the export can group them without looking up the parent.
/** A new comment by `identity`: on a page of a version, or a reply when `parent` is given. */
export async function createComment(
	db: D1Database,
	manifest: Manifest,
	identity: Identity,
	input: Record<string, unknown>,
): Promise<CommentView> {
	const author = writer(identity);
	let place: {
		version: number;
		page: string;
		anchor: string;
		parent: string | null;
		teamOnly: boolean;
	};
	if (input.parent !== undefined) {
		if (typeof input.parent !== 'string') throw new BadRequest('parent must be a comment id');
		const parent = await getRow(db, manifest.id, input.parent, identity, true);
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
		const version = findVersion(manifest, Number(input.version));
		if (!version) throw new BadRequest('unknown version');
		const page = input.page;
		if (typeof page !== 'string' || !version.files.includes(page) || !/\.html?$/i.test(page)) {
			throw new BadRequest('unknown page');
		}
		place = {
			version: version.n,
			page,
			anchor: parseAnchor(input.anchor),
			parent: null,
			teamOnly,
		};
	}
	const body = parseBody(input.body);
	let name: string;
	if (author.kind === 'reviewer') name = author.reviewer.name;
	else if (author.kind === 'member') name = author.member.name;
	else name = parseName(input.name);

	const count = await db
		.prepare('SELECT COUNT(*) AS n FROM comments WHERE mock_id = ?')
		.bind(manifest.id)
		.first<{ n: number }>();
	if ((count?.n ?? 0) >= MAX_COMMENTS_PER_MOCK) throw new Forbidden('too many comments');

	const now = new Date().toISOString();
	const row: CommentRow = {
		id: newId(),
		mock_id: manifest.id,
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
		created_at: now,
		updated_at: now,
		deleted_at: null,
	};
	// A thread takes the next number of its mock in the same statement that inserts it: D1 runs
	// one statement at a time, so two threads cannot get the same number.
	const inserted = await db
		.prepare(
			`INSERT INTO comments (id, mock_id, version, page, anchor, body, author_key_hash,
			 author_name, reviewer_id, member_id, team_only, parent_id, created_at, updated_at, number)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
			   CASE WHEN ?12 IS NULL THEN
			     (SELECT COALESCE(MAX(number), 0) + 1 FROM comments WHERE mock_id = ?2) END)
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
		)
		.first<{ number: number | null }>();
	row.number = inserted?.number ?? null;
	return toView(row, author);
}

// The text belongs to whoever wrote it; marking a thread resolved, or open again, is open to
// anyone taking part in the review, and only on the comment that opens it.
/** The comment after changing its text (author only) or its thread's resolved state (anyone). */
export async function updateComment(
	db: D1Database,
	mockId: string,
	commentId: string,
	identity: Identity,
	input: Record<string, unknown>,
): Promise<CommentView | null> {
	const author = writer(identity);
	const row = await getRow(db, mockId, commentId, author, true);
	if (!row) return null;
	const now = new Date().toISOString();
	if ('body' in input) {
		if (row.deleted_at) throw new BadRequest('the comment was deleted');
		if (!owns(row, author)) throw new Forbidden('not your comment');
		row.body = parseBody(input.body);
		row.updated_at = now;
	}
	if ('resolved' in input) {
		if (typeof input.resolved !== 'boolean') throw new BadRequest('resolved must be a boolean');
		if (row.parent_id) throw new BadRequest('only the first comment of a thread is resolved');
		if (input.resolved && !row.resolved_at) {
			row.resolved_at = now;
			row.resolved_by = nameOf(author, input.name);
		} else if (!input.resolved) {
			row.resolved_at = null;
			row.resolved_by = null;
			row.resolved_version = null;
			row.resolved_note = null;
		}
	}
	await db
		.prepare(
			`UPDATE comments SET body = ?, resolved_at = ?, resolved_by = ?, resolved_version = ?,
			 resolved_note = ?, updated_at = ? WHERE id = ?`,
		)
		.bind(
			row.body,
			row.resolved_at,
			row.resolved_by,
			row.resolved_version,
			row.resolved_note,
			row.updated_at,
			row.id,
		)
		.run();
	return toView(row, author);
}

/** Soft deletes a comment of `identity`; false when there is no such live comment. */
export async function deleteComment(
	db: D1Database,
	mockId: string,
	commentId: string,
	identity: Identity | 'owner',
): Promise<boolean> {
	const row = await getRow(
		db,
		mockId,
		commentId,
		identity === 'owner' ? { kind: 'all' } : identity,
	);
	if (!row) return false;
	if (identity !== 'owner' && !owns(row, writer(identity))) throw new Forbidden('not your comment');
	await db
		.prepare('UPDATE comments SET deleted_at = ? WHERE id = ?')
		.bind(new Date().toISOString(), row.id)
		.run();
	return true;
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
		if (taken) throw new BadRequest(`"${name}" is already invited to this mock`);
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

/** Deletes every comment and reviewer of a mock: the database side of a purge. */
export async function purgeComments(db: D1Database, mockId: string): Promise<void> {
	await db.batch([
		db.prepare('DELETE FROM comments WHERE mock_id = ?').bind(mockId),
		db.prepare('DELETE FROM reviewers WHERE mock_id = ?').bind(mockId),
		db.prepare('DELETE FROM labels WHERE mock_id = ?').bind(mockId),
	]);
}

// The name a resolution is recorded under: the verified one, or the one a browser user gave.
function nameOf(identity: Identity, given: unknown): string | null {
	if (identity.kind === 'member') return identity.member.name;
	if (identity.kind === 'reviewer') return identity.reviewer.name;
	return typeof given === 'string' && given.trim() ? given.trim().slice(0, MAX_NAME) : null;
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

/** Resolves the threads with these numbers as done in a pushed version, with its note. */
export async function resolveInVersion(
	db: D1Database,
	mockId: string,
	numbers: number[],
	resolution: { by: string; version: number; note: string | null },
): Promise<void> {
	if (numbers.length === 0) return;
	const now = new Date().toISOString();
	await db
		.prepare(
			`UPDATE comments SET resolved_at = ?, resolved_by = ?, resolved_version = ?,
			 resolved_note = ? WHERE mock_id = ? AND parent_id IS NULL
			 AND number IN (${numbers.map(() => '?').join(', ')})`,
		)
		.bind(now, resolution.by, resolution.version, resolution.note, mockId, ...numbers)
		.run();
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

function writer(identity: Identity) {
	if (identity.kind === 'none' || identity.kind === 'all') {
		throw new Forbidden('a key is needed to write');
	}
	if (identity.kind === 'revoked') throw new Forbidden('this key was revoked');
	return identity;
}

// `visible` also finds a deleted thread opener that still has live replies. A team-only comment
// does not exist for whoever is not on the team.
async function getRow(
	db: D1Database,
	mockId: string,
	commentId: string,
	identity: Identity,
	visible = false,
) {
	return db
		.prepare(
			`${SELECT} WHERE c.mock_id = ? AND c.id = ? AND (c.team_only = 0 OR ?)
			 AND ${visible ? VISIBLE : 'c.deleted_at IS NULL'}`,
		)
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
		teamOnly: row.team_only === 1,
		number: row.number,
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

function parseName(value: unknown): string {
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
