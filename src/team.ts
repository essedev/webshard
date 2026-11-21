// The team: the owner (whoever holds UPLOAD_TOKEN) and the members, each with a key per device.
// A member gets keys through one-time invites: the link carries a code, used once and within a
// week, that the browser or the CLI exchanges for a key of its own, so a forwarded or leaked link
// is worth nothing once used. Everything a member or the owner changes is written to the
// activity log with their name.

import { hashKey } from './crypto';
import { BadRequest, Forbidden } from './http';
import { newId } from './mocks';

/** A person of the team, as stored. */
export interface Member {
	id: string;
	name: string;
	role: 'owner' | 'member';
	created_at: string;
	removed_at: string | null;
}

/** Who is calling the API: the owner (with their member record, once they have one) or a member. */
export type Actor = { kind: 'owner'; member: Member | null } | { kind: 'member'; member: Member };

const INVITE_DAYS = 7;
const MAX_NAME = 60;

/** The name an action is logged under. */
export function actorName(actor: Actor): string {
	return actor.member?.name ?? 'owner';
}

/** The member behind a key: null when none, 'revoked' for a revoked key or a removed member. */
export async function memberByKey(db: D1Database, key: string): Promise<Member | 'revoked' | null> {
	const row = await db
		.prepare(
			`SELECT m.*, k.revoked_at AS key_revoked_at FROM member_keys k
			 JOIN members m ON m.id = k.member_id WHERE k.key_hash = ?`,
		)
		.bind(await hashKey(key))
		.first<Member & { key_revoked_at: string | null }>();
	if (!row) return null;
	if (row.key_revoked_at || row.removed_at) return 'revoked';
	const { key_revoked_at: _, ...member } = row;
	return member;
}

/** The owner's member record, if the owner has made one by opening a mock or adding a device. */
export async function ownerMember(db: D1Database): Promise<Member | null> {
	return db
		.prepare(
			"SELECT * FROM members WHERE role = 'owner' AND removed_at IS NULL ORDER BY created_at LIMIT 1",
		)
		.first<Member>();
}

// The owner holding only the token has no name: the first time they need one (an invite for a
// device of theirs, a reply from the CLI) they get a member record named as they say.
/** The owner's member record, made now if the owner has none. */
export async function ensureOwnerMember(
	db: D1Database,
	actor: Actor,
	name: unknown,
): Promise<Member> {
	if (actor.member) return actor.member;
	if (actor.kind !== 'owner') throw new Forbidden('only the owner can do this');
	return (await ownerMember(db)) ?? addMember(db, name ?? 'owner', 'owner');
}

/** The active members, oldest first, with how many devices each has. */
export async function listMembers(db: D1Database) {
	const { results } = await db
		.prepare(
			`SELECT m.*, (SELECT COUNT(*) FROM member_keys k
			   WHERE k.member_id = m.id AND k.revoked_at IS NULL) AS devices
			 FROM members m WHERE m.removed_at IS NULL ORDER BY m.created_at`,
		)
		.all<Member & { devices: number }>();
	return results;
}

// Two active members with the same name could not be told apart in comments and in the log.
/** A new member of the team. */
export async function addMember(
	db: D1Database,
	name: unknown,
	role: 'owner' | 'member' = 'member',
): Promise<Member> {
	const clean = parseName(name);
	const taken = await db
		.prepare('SELECT 1 FROM members WHERE removed_at IS NULL AND lower(name) = lower(?)')
		.bind(clean)
		.first();
	if (taken) throw new BadRequest(`"${clean}" is already in the team`);
	const member: Member = {
		id: newId(),
		name: clean,
		role,
		created_at: new Date().toISOString(),
		removed_at: null,
	};
	await db
		.prepare('INSERT INTO members (id, name, role, created_at) VALUES (?, ?, ?, ?)')
		.bind(member.id, member.name, member.role, member.created_at)
		.run();
	return member;
}

/** The member after removing them: their keys stop working, their comments stay. */
export async function removeMember(db: D1Database, id: string): Promise<Member | null> {
	const member = await db.prepare('SELECT * FROM members WHERE id = ?').bind(id).first<Member>();
	if (!member || member.removed_at) return null;
	if (member.role === 'owner') throw new Forbidden('the owner cannot be removed');
	const now = new Date().toISOString();
	await db.batch([
		db.prepare('UPDATE members SET removed_at = ? WHERE id = ?').bind(now, id),
		db
			.prepare('UPDATE member_keys SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL')
			.bind(now, id),
		db
			.prepare('UPDATE invites SET used_at = ? WHERE member_id = ? AND used_at IS NULL')
			.bind(now, id),
	]);
	return { ...member, removed_at: now };
}

/** A one-time invite for a member: the code is returned here only. */
export async function createInvite(db: D1Database, memberId: string) {
	const code = newId();
	const now = new Date();
	const expiresAt = new Date(now.getTime() + INVITE_DAYS * 86400_000).toISOString();
	await db
		.prepare(
			'INSERT INTO invites (id, member_id, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
		)
		.bind(newId(), memberId, await hashKey(code), now.toISOString(), expiresAt)
		.run();
	return { code, expiresAt };
}

// The invite is marked used in the same statement that checks it, so two devices racing with the
// same code cannot both get a key. `replace` is the key the device held before, revoked here so a
// browser that joins again does not leave keys behind.
/** Exchanges an invite code for a new key of the member it was made for. */
export async function join(
	db: D1Database,
	input: Record<string, unknown>,
): Promise<{ key: string; member: Member }> {
	const { code, device, replace } = input;
	if (typeof code !== 'string' || !/^[0-9A-Za-z]{22}$/.test(code)) {
		throw new BadRequest('invalid invite');
	}
	if (device !== 'browser' && device !== 'cli') throw new BadRequest('invalid device');
	const now = new Date().toISOString();
	const used = await db
		.prepare(
			`UPDATE invites SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?
			 RETURNING member_id`,
		)
		.bind(now, await hashKey(code), now)
		.first<{ member_id: string }>();
	if (!used) throw new Forbidden('this invite was already used or has expired');
	const member = await db
		.prepare('SELECT * FROM members WHERE id = ? AND removed_at IS NULL')
		.bind(used.member_id)
		.first<Member>();
	if (!member) throw new Forbidden('this invite was already used or has expired');

	const key = newId() + newId();
	const statements = [
		db
			.prepare(
				'INSERT INTO member_keys (id, member_id, key_hash, device, created_at) VALUES (?, ?, ?, ?, ?)',
			)
			.bind(newId(), member.id, await hashKey(key), device, now),
	];
	if (typeof replace === 'string' && replace.length <= 64) {
		statements.push(
			db
				.prepare(
					'UPDATE member_keys SET revoked_at = ? WHERE key_hash = ? AND member_id = ? AND revoked_at IS NULL',
				)
				.bind(now, await hashKey(replace), member.id),
		);
	}
	await db.batch(statements);
	return { key, member };
}

/** Writes one entry to the activity log. */
export async function log(
	db: D1Database,
	actor: Actor,
	action: string,
	mockId: string | null,
	detail: Record<string, unknown> | null = null,
): Promise<void> {
	await db
		.prepare(
			'INSERT INTO activity (id, at, actor, member_id, action, mock_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?)',
		)
		.bind(
			newId(),
			new Date().toISOString(),
			actorName(actor),
			actor.member?.id ?? null,
			action,
			mockId,
			detail ? JSON.stringify(detail) : null,
		)
		.run();
}

/** The activity log, newest first, optionally for one mock and before a time. */
export async function listActivity(
	db: D1Database,
	opts: { limit: number; mockId?: string | null; before?: string | null },
) {
	const where = ['1 = 1'];
	const args: unknown[] = [];
	if (opts.mockId) {
		where.push('mock_id = ?');
		args.push(opts.mockId);
	}
	if (opts.before) {
		where.push('at < ?');
		args.push(opts.before);
	}
	const { results } = await db
		.prepare(
			`SELECT at, actor, action, mock_id, detail FROM activity WHERE ${where.join(' AND ')}
			 ORDER BY at DESC, id DESC LIMIT ?`,
		)
		.bind(...args, opts.limit)
		.all<{
			at: string;
			actor: string;
			action: string;
			mock_id: string | null;
			detail: string | null;
		}>();
	return results.map((r) => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null }));
}

function parseName(value: unknown): string {
	if (typeof value !== 'string') throw new BadRequest('name must be text');
	const name = value.trim().replace(/\s+/g, ' ');
	if (name.length === 0 || name.length > MAX_NAME) {
		throw new BadRequest(`name must be 1 to ${MAX_NAME} characters`);
	}
	return name;
}
