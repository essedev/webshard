// The `/_api` routes, behind a bearer: the owner's UPLOAD_TOKEN or a member's key. Members do
// everything on mocks; the owner also manages the team, and purges. Every change is
// written to the activity log with its author. Uploads are multipart: each file is a field named
// `file:<relative path>`, plus the optional `entry` (the page `/<id>/` opens, default
// `index.html`), `label` and `ttl` (seconds, or `none`) fields. A push names the version it was
// made from in `base`, and is refused when a newer one came out meanwhile, unless `force`. Under a
// mock, its comments, the guests invited to it, its proposals, and the files of each version and
// proposal for `shard pull`.

import {
	type Manifest,
	type UploadFile,
	MAX_FILES,
	MAX_TOTAL_BYTES,
	contentType,
	dropDir,
	findProposal,
	findVersion,
	getFile,
	getManifest,
	isLive,
	isValidId,
	isValidPath,
	latest,
	listManifests,
	locate,
	mutate,
	newId,
	openProposals,
	purge,
	writeVersion,
} from './mocks';
import {
	accept,
	discard,
	mergeOpen,
	propose,
	proposalView,
	since,
	refuseConflictMarkers,
	versionFiles,
} from './proposals';
import { signal } from './live';
import {
	type Board,
	applyOps,
	createBoard,
	getBoard,
	getRevision,
	isBoardLive,
	listBoards,
	mutateBoard,
	newBoard,
	publicView,
	purgeBoard,
	putRevision,
} from './boards';
import {
	createMark,
	detachFrames,
	importNotes,
	listMarks,
	markExists,
	markHistory,
	migrateNotes,
	purgeMarks,
} from './marks';
import { claimLabel, origins } from './origins';
import {
	type CommentView,
	type Identity,
	createBoardComment,
	createComment,
	createReviewer,
	deleteComment,
	listComments,
	listReviewers,
	updateComment,
	missingThreads,
	purgeComments,
	resolveThreads,
	revokeReviewer,
	threadByNumber,
} from './comments';
import { hashKey } from './crypto';
import { notifyComment } from './webhook';
import {
	BadRequest,
	Conflict,
	Forbidden,
	PUBLIC_HEADERS,
	json,
	methodNotAllowed,
	readJson,
	withErrors,
} from './http';
import {
	type Actor,
	addMember,
	createInvite,
	ensureOwnerMember,
	listActivity,
	listMembers,
	actorName,
	log,
	memberByKey,
	ownerMember,
	removeMember,
} from './team';

const MIN_TTL = 60;
const MAX_TTL = 5 * 365 * 24 * 3600;
const MAX_LABEL = 200;
const MAX_MESSAGE = 500;

export async function isAuthorized(request: Request, token: string | undefined): Promise<boolean> {
	if (!token) return false;
	const header = request.headers.get('Authorization') ?? '';
	if (!header.startsWith('Bearer ')) return false;
	// Digests have the same length, so the comparison leaks neither content nor length.
	const enc = new TextEncoder();
	const [a, b] = await Promise.all([
		crypto.subtle.digest('SHA-256', enc.encode(header.slice(7))),
		crypto.subtle.digest('SHA-256', enc.encode(token)),
	]);
	return crypto.subtle.timingSafeEqual(a, b);
}

export async function handleApi(
	request: Request,
	env: Env,
	url: URL,
	ctx: ExecutionContext,
): Promise<Response> {
	if (!env.UPLOAD_TOKEN) return json({ error: 'UPLOAD_TOKEN is not configured' }, 503);
	const actor = await authenticate(request, env);
	if (!actor) return json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
	return withErrors(() => route(request, env, url, actor, ctx));
}

/** Who a request's bearer is: the owner by UPLOAD_TOKEN, a member by a key; null for anyone else. */
export async function authenticate(request: Request, env: Env): Promise<Actor | null> {
	if (await isAuthorized(request, env.UPLOAD_TOKEN)) {
		return { kind: 'owner', member: await ownerMember(env.DB) };
	}
	const header = request.headers.get('Authorization') ?? '';
	return actorByKey(env.DB, header.startsWith('Bearer ') ? header.slice(7) : '');
}

// A member whose record says owner (the owner's own devices) counts as the owner.
/** The actor behind a member key; null for a key that is malformed, unknown or revoked. */
export async function actorByKey(db: D1Database, key: string): Promise<Actor | null> {
	if (!/^[0-9A-Za-z]{22,64}$/.test(key)) return null;
	const member = await memberByKey(db, key);
	if (!member || member === 'revoked') return null;
	return member.role === 'owner' ? { kind: 'owner', member } : { kind: 'member', member };
}

function ownerOnly(actor: Actor): void {
	if (actor.kind !== 'owner') throw new Forbidden('only the owner can do this');
}

async function route(
	request: Request,
	env: Env,
	url: URL,
	actor: Actor,
	ctx: ExecutionContext,
): Promise<Response> {
	const app = origins(env).app;
	// ["_api", "mocks", id?, "comments" | "reviewers", item?]
	const parts = url.pathname.split('/').filter(Boolean);
	if (parts[1] === 'team') return routeTeam(request, env, actor, parts[2], parts[3]);
	if (parts[1] === 'boards' && parts.length <= 3)
		return routeBoards(request, env, ctx, actor, url, parts[2]);
	if (parts[1] === 'boards' && parts.length <= 6)
		return routeBoardParts(request, env, ctx, actor, parts[2], parts[3], parts[4], parts[5]);
	if (parts[1] === 'me' && parts.length === 2) {
		if (request.method === 'GET') return json({ name: actorName(actor), role: actor.kind });
		if (request.method !== 'POST') return methodNotAllowed('GET, POST');
		// The owner holding only the token has no name, and everything they do reads "owner": the
		// CLI names them at login (git's user.name, or --name). A member already has one.
		const me = await ensureOwnerMember(env.DB, actor, (await readJson(request)).name);
		return json({ name: me.name, role: actor.kind });
	}
	if (parts[1] === 'activity' && parts.length === 2) {
		if (request.method !== 'GET') return methodNotAllowed('GET');
		const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 50) || 50, 1), 500);
		return json({
			activity: await listActivity(env.DB, {
				limit,
				mockId: url.searchParams.get('mock'),
				before: url.searchParams.get('before'),
			}),
		});
	}
	// File paths make the only routes deeper than six segments: …/versions/<n>/files/<path>.
	const files = parts[5] === 'files' && (parts[3] === 'versions' || parts[3] === 'proposals');
	if (parts[1] !== 'mocks' || (parts.length > 6 && !files)) {
		return json({ error: 'not found' }, 404);
	}
	const bucket = env.MOCKS;

	if (parts.length === 2) {
		if (request.method === 'GET') {
			const all = url.searchParams.get('all') === '1';
			const now = new Date();
			const mocks = (await listManifests(bucket)).filter((m) => all || isLive(m, now));
			const open = await openThreads(env.DB);
			return json({
				mocks: mocks.map((m) => ({ ...view(m, app, now), open: open.get(m.id) ?? 0 })),
			});
		}
		if (request.method === 'POST') {
			const { files, entry, label, ttl, message, resolves } = await readUpload(request, false);
			if (resolves.length > 0) throw new BadRequest('a new shard has no threads to resolve');
			const now = new Date();
			const id = newId();
			const m: Manifest = {
				id,
				subdomain: await claimLabel(env.DB, id),
				label: label ?? '',
				versions: [
					{
						n: 1,
						entry,
						files: files.map((f) => f.path),
						createdAt: now.toISOString(),
						...(message ? { message } : {}),
						by: actorName(actor),
					},
				],
				createdAt: now.toISOString(),
				updatedAt: now.toISOString(),
				expiresAt: ttl === undefined || ttl === null ? null : expiry(now, ttl),
				deletedAt: null,
			};
			await writeVersion(bucket, m, files);
			await log(env.DB, actor, 'mock.create', m.id, { label: m.label });
			return json(view(m, app, now), 201);
		}
		return methodNotAllowed('GET, POST');
	}

	const id = parts[2];
	const current = isValidId(id) ? await getManifest(bucket, id) : null;
	if (!current) return json({ error: 'not found' }, 404);
	if (parts[3] === 'proposals') return routeProposals(request, env, ctx, actor, current, parts);
	if (parts[3] === 'versions') return versionFile(request, env, current, parts);
	if (parts.length > 3) {
		return routeReview(request, env, ctx, actor, current, parts[3], parts[4], parts[5]);
	}
	const now = new Date();

	switch (request.method) {
		case 'GET': {
			const open = await openThreads(env.DB, current.id);
			return json({ ...view(current, app, now), open: open.get(current.id) ?? 0 });
		}
		case 'PUT': {
			if (current.deletedAt) return json({ error: 'deleted' }, 410);
			// `inherit`: the files not sent stay as the latest version has them (a drop in the browser).
			const up = await readUpload(request, true);
			const pushed = await pushVersion(env, ctx, actor, current, up, now);
			if (!pushed) return json({ error: 'not found' }, 404);
			return json(view(pushed, app, now));
		}
		case 'PATCH': {
			const body = await readJson(request);
			const patch: Partial<Manifest> = {};
			if ('label' in body) patch.label = parseLabel(body.label) ?? '';
			if ('ttl' in body) {
				const ttl = parseTtl(body.ttl);
				patch.expiresAt = ttl === null || ttl === undefined ? null : expiry(now, ttl);
			}
			if (body.restore === true) patch.deletedAt = null;
			if ('comments' in body) {
				if (typeof body.comments !== 'boolean') throw new BadRequest('comments must be a boolean');
				patch.comments = body.comments;
			}
			const done = await mutate(bucket, current.id, (m) => {
				const next: Manifest = { ...m, ...patch, updatedAt: now.toISOString() };
				return { next, result: next };
			});
			if (!done) return json({ error: 'not found' }, 404);
			const next = done.manifest;
			const changed = Object.fromEntries(
				['label', 'ttl', 'restore', 'comments']
					.filter((k) => k in body)
					.map((k) => [k, k === 'ttl' ? next.expiresAt : body[k]]),
			);
			await log(env.DB, actor, 'mock.update', current.id, changed);
			signal(env, ctx, current.id);
			return json(view(next, app, now));
		}
		case 'DELETE': {
			if (url.searchParams.get('purge') === '1') {
				ownerOnly(actor);
				await purgeComments(env.DB, current.id);
				await purge(bucket, current.id);
				await log(env.DB, actor, 'mock.purge', current.id, { label: current.label });
				return new Response(null, { status: 204 });
			}
			const done = await mutate(bucket, current.id, (m) => {
				const next: Manifest = { ...m, deletedAt: m.deletedAt ?? now.toISOString() };
				return { next, result: next };
			});
			if (!done) return json({ error: 'not found' }, 404);
			const next = done.manifest;
			await log(env.DB, actor, 'mock.remove', current.id);
			return json(view(next, app, now));
		}
		default:
			return methodNotAllowed('GET, PUT, PATCH, DELETE');
	}
}

/** What an upload brings: the files and the fields of a push or a proposal. */
export type Upload = Awaited<ReturnType<typeof readUpload>>;

/**
 * Publishes an upload as the next version of a mock, as `PUT /_api/mocks/<id>` and the MCP server
 * do: refused when made from an older version unless forced. The manifest after it, or null when
 * the mock is gone.
 */
export async function pushVersion(
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	current: Manifest,
	up: Upload,
	now = new Date(),
): Promise<Manifest | null> {
	const bucket = env.MOCKS;
	// Checked before anything is written: a typo in --resolves must not leave a version out.
	const missing = await missingThreads(env.DB, current.id, up.resolves);
	if (missing.length > 0) {
		throw new BadRequest(`no thread numbered ${missing.join(', ')} on this shard`);
	}
	// A push made from an older version would undo the newer ones: it goes out only when
	// forced. Checked before the upload is stored and again on the manifest it lands on.
	const behind = (m: Manifest) => {
		const top = latest(m).n;
		if (up.base === null || up.base >= top || up.force) return;
		throw new Conflict(`version ${top} came out after version ${up.base}, this push's base`, {
			latest: top,
			base: up.base,
			since: since(m, up.base),
		});
	};
	behind(current);
	if (!up.force) refuseConflictMarkers(up.files);
	const stored = await versionFiles(bucket, current, up.files, up.inherit);
	let done;
	try {
		done = await mutate(bucket, current.id, (m) => {
			behind(m);
			const version = {
				n: latest(m).n + 1,
				entry: up.entry,
				files: stored.files,
				createdAt: now.toISOString(),
				...(up.message ? { message: up.message } : {}),
				dir: stored.dir,
				...(Object.keys(stored.from).length > 0 ? { from: stored.from } : {}),
				by: actorName(actor),
			};
			const next: Manifest = {
				...m,
				label: up.label ?? m.label,
				versions: [...m.versions, version],
				updatedAt: now.toISOString(),
				expiresAt:
					up.ttl === undefined ? m.expiresAt : up.ttl === null ? null : expiry(now, up.ttl),
			};
			return { next, result: version };
		});
	} catch (e) {
		await dropDir(bucket, current.id, stored.dir);
		throw e;
	}
	if (!done) return null;
	const version = done.result;
	await resolveThreads(env.DB, current.id, up.resolves, {
		by: actorName(actor),
		version: version.n,
		note: up.message ?? null,
	});
	await log(env.DB, actor, 'mock.push', current.id, {
		version: version.n,
		...(up.resolves.length > 0 ? { resolves: up.resolves } : {}),
		...(up.force && up.base !== null && up.base < version.n - 1 ? { forced: up.base } : {}),
	});
	// Open proposals move onto the new version, or are marked as in conflict with it.
	await mergeOpen(env, ctx, current.id);
	// Pages open on the mock learn there is a newer version.
	signal(env, ctx, current.id);
	return (await getManifest(bucket, current.id)) ?? done.manifest;
}

// Boards (boards.ts): list and create, read, replace the layout of, update, remove one. A layout
// comes as JSON: `title`, `sections` (each with `frames`), `notes` (at creation only: they become
// marks), `order`; a replacement may name the `rev` it started from, and is refused when the board
// changed since. Finer changes go through `/ops`.
async function routeBoards(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	url: URL,
	id: string | undefined,
): Promise<Response> {
	const app = origins(env).app;
	const bucket = env.MOCKS;
	const now = new Date();
	const boardView = (b: Board) => {
		const { history: _h, requests: _r, removed: _x, notes: _n, ...rest } = b;
		return { ...rest, url: `${app}/${b.id}/`, live: isBoardLive(b, now) };
	};
	if (id === undefined) {
		if (request.method === 'GET') {
			const all = url.searchParams.get('all') === '1';
			const boards = (await listBoards(bucket)).filter((b) => all || isBoardLive(b, now));
			return json({ boards: boards.map(boardView) });
		}
		if (request.method !== 'POST') return methodNotAllowed('GET, POST');
		return json(boardView(await composeBoard(env, actor, await readJson(request), now)), 201);
	}
	if (!isValidId(id)) return json({ error: 'not found' }, 404);
	const current = await getBoard(bucket, id);
	if (!current) return json({ error: 'not found' }, 404);
	switch (request.method) {
		case 'GET':
			return json(boardView(current));
		case 'PUT': {
			const b = await updateBoard(env, ctx, actor, id, await readJson(request));
			if (!b) return json({ error: 'not found' }, 404);
			return json(boardView(b));
		}
		case 'PATCH': {
			const body = await readJson(request);
			const done = await mutateBoard(bucket, id, (b) => {
				const next: Board = { ...b, updatedAt: now.toISOString() };
				if ('title' in body) {
					if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 200) {
						throw new BadRequest('title must be 1 to 200 characters');
					}
					next.title = body.title.trim();
				}
				if ('ttl' in body) {
					const ttl = parseTtl(body.ttl);
					next.expiresAt = ttl === null || ttl === undefined ? null : expiry(now, ttl);
				}
				if (body.restore === true) next.deletedAt = null;
				return { next, result: next };
			});
			if (!done) return json({ error: 'not found' }, 404);
			// What changed, as `mock.update` logs it, so the log can say "renamed" or "expiry".
			const changed = {
				...('title' in body ? { title: done.board.title } : {}),
				...('ttl' in body ? { ttl: done.board.expiresAt } : {}),
			};
			await log(
				env.DB,
				actor,
				body.restore === true ? 'board.restore' : 'board.edit',
				id,
				Object.keys(changed).length > 0 ? changed : null,
			);
			signalBoard(env, ctx, id, { kind: 'board' });
			return json(boardView(done.board));
		}
		case 'DELETE': {
			if (url.searchParams.get('purge') === '1') {
				ownerOnly(actor);
				// The board's own file goes last: a purge that fails halfway can be sent again.
				await purgeMarks(env.DB, id);
				await purgeComments(env.DB, id);
				await purgeBoard(bucket, id);
				await log(env.DB, actor, 'board.purge', id, { title: current.title });
				return new Response(null, { status: 204 });
			}
			const b = await removeBoard(env, ctx, actor, id, now);
			if (!b) return json({ error: 'not found' }, 404);
			return json(boardView(b));
		}
		default:
			return methodNotAllowed('GET, PUT, PATCH, DELETE');
	}
}

/**
 * A new board from a composer's layout (plus an optional `ttl`), stored and logged, as
 * `POST /_api/boards` and the MCP server make it. The notes it came with become the composer's.
 */
export async function composeBoard(
	env: Env,
	actor: Actor,
	body: Record<string, unknown>,
	now = new Date(),
): Promise<Board> {
	const ttl = parseTtl(body.ttl);
	const by = actorName(actor);
	const { board: b, notes } = await newBoard(env.MOCKS, body, by, ttl ? expiry(now, ttl) : null);
	await createBoard(env.MOCKS, b);
	await putRevision(env.MOCKS, b);
	const author = await memberIdentity(env.DB, actor, null);
	if (author.kind === 'member') {
		await importNotes(env.DB, b, notes, {
			name: by,
			memberId: author.member.id,
			keyHash: author.keyHash,
		});
	}
	await log(env.DB, actor, 'board.create', b.id, { title: b.title, frames: b.frames.length });
	return b;
}

/**
 * The board after its layout is replaced, as `PUT /_api/boards/<id>` and the MCP server do it:
 * refused (Conflict) when the body names a `rev` that is no longer the board's. Null when the
 * board is gone.
 */
export async function updateBoard(
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	id: string,
	body: Record<string, unknown>,
): Promise<Board | null> {
	const { rev, ...layout } = body;
	const done = await boardOps(env, ctx, actor, id, {
		ops: [{ op: 'replace_layout', layout }],
		rev,
	});
	if (!done) return null;
	const failed = done.results.find((r) => !r.ok);
	if (failed && !failed.ok) throw new BadRequest(failed.error);
	return done.board;
}

/**
 * Operations on a board's layout (`ops`, optionally the `rev` they were made on and a
 * `requestId`), applied, logged when they start a step of the history, and announced to the pages
 * open on the board. What hung on a frame that left stays where it was. Null when the board is gone.
 */
export async function boardOps(
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	id: string,
	body: Record<string, unknown>,
) {
	const rev = body.rev === undefined || body.rev === null ? null : Number(body.rev);
	if (rev !== null && !Number.isInteger(rev)) throw new BadRequest('rev must be a whole number');
	if (body.requestId !== undefined && typeof body.requestId !== 'string') {
		throw new BadRequest('invalid requestId');
	}
	const done = await applyOps(env.MOCKS, id, body.ops, actorName(actor), {
		expectedRev: rev,
		requestId: (body.requestId as string | undefined) ?? null,
	});
	if (!done) return null;
	await detachFrames(env.DB, done.board, done.removedFrames);
	if (done.newStep) {
		const ops = done.board.history?.at(-1)?.ops ?? [];
		await log(env.DB, actor, 'board.update', id, { rev: done.rev, ops: ops.slice(0, 5) });
	}
	signalBoard(env, ctx, id, { kind: 'layout', rev: done.rev });
	return done;
}

/** Tells the pages open on a board what changed, so each reads it again with its own key. */
export function signalBoard(
	env: Env,
	ctx: ExecutionContext,
	id: string,
	message: { kind: 'layout'; rev: number } | { kind: 'marks' | 'comments' | 'board' },
): void {
	signal(env, ctx, id, JSON.stringify(message));
}

// The parts of a board: its operations, its history and restoring a revision, its marks, its
// comments and its guests, as the team reaches them through the API (the browser of a member, the
// CLI, the MCP server). Guests reach marks and comments under `/_c/`.
async function routeBoardParts(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	id: string,
	part: string,
	item: string | undefined,
	sub: string | undefined,
): Promise<Response> {
	if (!isValidId(id)) return json({ error: 'not found' }, 404);
	const board = await getBoard(env.MOCKS, id);
	if (!board) return json({ error: 'not found' }, 404);
	const app = origins(env).app;
	if (part === 'ops' && item === undefined) {
		if (request.method !== 'POST') return methodNotAllowed('POST');
		const done = await boardOps(env, ctx, actor, id, await readJson(request));
		if (!done) return json({ error: 'not found' }, 404);
		return json({ rev: done.rev, results: done.results });
	}
	if (part === 'revs' && sub === undefined) {
		if (request.method !== 'GET') return methodNotAllowed('GET');
		if (item === undefined) {
			const identity = await memberIdentity(env.DB, actor, null);
			return json({
				rev: board.rev,
				revisions: [...(board.history ?? [])].reverse(),
				marks: await markHistory(env.DB, id, identity),
			});
		}
		if (!/^[1-9]\d{0,8}$/.test(item)) return json({ error: 'not found' }, 404);
		const snap = await getRevision(env.MOCKS, id, Number(item));
		if (!snap) return json({ error: `revision ${item} is not kept` }, 404);
		return json({
			...snap,
			view: await publicView(env.MOCKS, { ...board, ...snap }, app, true),
		});
	}
	if (part === 'restore' && item === undefined) {
		if (request.method !== 'POST') return methodNotAllowed('POST');
		const body = await readJson(request);
		const done = await boardOps(env, ctx, actor, id, {
			ops: [{ op: 'restore', rev: body.rev }],
			requestId: body.requestId,
		});
		if (!done) return json({ error: 'not found' }, 404);
		return json({ rev: done.rev });
	}
	if (part === 'marks' && item === undefined && sub === undefined) {
		const identity = await memberIdentity(env.DB, actor, null);
		await migrateNotes(env.DB, env.MOCKS, board);
		if (request.method === 'GET') return json({ marks: await listMarks(env.DB, board, identity) });
		if (request.method !== 'POST') return methodNotAllowed('GET, POST');
		if (!isBoardLive(board)) return json({ error: 'the board was removed or has expired' }, 410);
		const mark = await createMark(env.DB, board, identity, await readJson(request));
		signalBoard(env, ctx, id, { kind: 'marks' });
		return json(mark, 201);
	}
	if (part === 'reviewers' && sub === undefined) {
		return routeReviewers(request, env, actor, id, board.deletedAt !== null, item);
	}
	if (part === 'comments') {
		const identity = await memberIdentity(env.DB, actor, null);
		if (item === undefined) {
			if (request.method === 'GET') {
				return json({ comments: await listComments(env.DB, id, { kind: 'all' }) });
			}
			if (request.method !== 'POST') return methodNotAllowed('GET, POST');
			if (!isBoardLive(board)) return json({ error: 'the board was removed or has expired' }, 410);
			const comment = await createBoardComment(
				env.DB,
				id,
				identity,
				await readJson(request),
				async (on) =>
					board.frames.some((f) => f.id === on) || (await markExists(env.DB, id, on, identity)),
			);
			announceBoardComment(env, ctx, board, comment);
			return json(comment, 201);
		}
		if (sub === 'replies') {
			if (request.method !== 'POST') return methodNotAllowed('POST');
			if (!/^[1-9]\d{0,8}$/.test(item)) return json({ error: 'not found' }, 404);
			const thread = await threadByNumber(env.DB, id, Number(item));
			if (!thread) return json({ error: `no thread numbered ${item}` }, 404);
			const body = await readJson(request);
			const comment = await createBoardComment(
				env.DB,
				id,
				await memberIdentity(env.DB, actor, body.name),
				{ parent: thread, body: body.body },
				async () => false,
			);
			await log(env.DB, actor, 'comment.reply', id, { thread: Number(item) });
			announceBoardComment(env, ctx, board, comment);
			return json(comment, 201);
		}
		if (sub !== undefined) return json({ error: 'not found' }, 404);
		if (request.method === 'PATCH') {
			// A thread by its number (the CLI, the MCP server) or a comment by its id.
			const target = /^[1-9]\d{0,8}$/.test(item)
				? await threadByNumber(env.DB, id, Number(item))
				: item;
			if (!target) return json({ error: 'not found' }, 404);
			const comment = await updateComment(env.DB, id, target, identity, await readJson(request));
			if (!comment) return json({ error: 'not found' }, 404);
			signalBoard(env, ctx, id, { kind: 'comments' });
			return json(comment);
		}
		if (request.method === 'DELETE') {
			if (!(await deleteComment(env.DB, id, item, { owner: actorName(actor) }))) {
				return json({ error: 'not found' }, 404);
			}
			await log(env.DB, actor, 'comment.delete', id, { comment: item });
			signalBoard(env, ctx, id, { kind: 'comments' });
			return new Response(null, { status: 204 });
		}
		return methodNotAllowed('PATCH, DELETE');
	}
	return json({ error: 'not found' }, 404);
}

/** Signals and announces a new comment on a board, as the review page does for a shard's. */
export function announceBoardComment(
	env: Env,
	ctx: ExecutionContext,
	board: Board,
	comment: CommentView,
): void {
	signalBoard(env, ctx, board.id, { kind: 'comments' });
	notifyComment(
		env,
		ctx,
		{ id: board.id, label: board.title, url: `${origins(env).app}/${board.id}/` },
		comment,
	);
}

/** The board after it is removed (kept, restorable), or null when it is gone. */
export async function removeBoard(
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	id: string,
	now = new Date(),
): Promise<Board | null> {
	const done = await mutateBoard(env.MOCKS, id, (b) => {
		const next: Board = { ...b, deletedAt: b.deletedAt ?? now.toISOString() };
		return { next, result: next };
	});
	if (!done) return null;
	await log(env.DB, actor, 'board.remove', id);
	signalBoard(env, ctx, id, { kind: 'board' });
	return done.board;
}

// The proposals of a mock: list and create, read and update one, accept or discard it, and read
// its files. Creating and updating take an upload like a push, with `base`, `message`,
// `resolves` and `inherit`.
async function routeProposals(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	m: Manifest,
	parts: string[],
): Promise<Response> {
	const app = origins(env).app;
	const [, , , , item, action, ...rest] = parts;
	if (item === undefined) {
		if (request.method === 'GET') {
			return json({ proposals: (m.proposals ?? []).map((p) => proposalView(p, app, m.id)) });
		}
		if (request.method !== 'POST') return methodNotAllowed('GET, POST');
		const up = await readUpload(request, true);
		const p = await propose(env, ctx, actor, m.id, {
			files: up.files,
			entry: up.entry,
			base: up.base,
			message: up.message ?? null,
			resolves: up.resolves,
			inherit: up.inherit,
		});
		return json(proposalView(p, app, m.id), 201);
	}
	if (!/^[1-9]\d{0,8}$/.test(item)) return json({ error: 'not found' }, 404);
	const n = Number(item);
	const p = findProposal(m, n);
	if (!p) return json({ error: `no proposal ${n}` }, 404);
	if (action === undefined) {
		if (request.method === 'GET') return json(proposalView(p, app, m.id));
		if (request.method !== 'PUT') return methodNotAllowed('GET, PUT');
		const up = await readUpload(request, true);
		const next = await propose(
			env,
			ctx,
			actor,
			m.id,
			{
				files: up.files,
				entry: up.entry,
				base: up.base,
				message: up.message ?? null,
				resolves: up.resolvesGiven ? up.resolves : null,
				inherit: up.inherit,
			},
			n,
		);
		return json(proposalView(next, app, m.id));
	}
	if (action === 'files') {
		if (request.method !== 'GET') return methodNotAllowed('GET');
		return snapshotFile(env, m.id, p, rest);
	}
	if (rest.length > 0) return json({ error: 'not found' }, 404);
	if (action === 'accept') {
		if (request.method !== 'POST') return methodNotAllowed('POST');
		const { version, proposal } = await accept(env, ctx, actor, m.id, n);
		return json({ version, proposal: proposalView(proposal, app, m.id) });
	}
	if (action === 'discard') {
		if (request.method !== 'POST') return methodNotAllowed('POST');
		const body = await readJson(request);
		if (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') {
			throw new BadRequest('reason must be text');
		}
		const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, MAX_MESSAGE) : '';
		const decided = await discard(env, ctx, actor, m.id, n, reason || null);
		return json(proposalView(decided, app, m.id));
	}
	return json({ error: 'not found' }, 404);
}

// `…/versions/<n>/files/<path>`: one file of a version, for `shard pull` and the MCP server.
async function versionFile(request: Request, env: Env, m: Manifest, parts: string[]) {
	const [, , , , item, action, ...rest] = parts;
	if (action !== 'files' || !item || !/^[1-9]\d{0,8}$/.test(item)) {
		return json({ error: 'not found' }, 404);
	}
	if (request.method !== 'GET') return methodNotAllowed('GET');
	const v = findVersion(m, Number(item));
	if (!v) return json({ error: `no version ${item}` }, 404);
	return snapshotFile(env, m.id, v, rest);
}

async function snapshotFile(
	env: Env,
	id: string,
	s: Parameters<typeof locate>[0],
	segments: string[],
): Promise<Response> {
	let path: string;
	try {
		path = segments.map(decodeURIComponent).join('/');
	} catch {
		return json({ error: 'not found' }, 404);
	}
	if (!s.files.includes(path)) return json({ error: `no file ${path}` }, 404);
	const obj = await getFile(env.MOCKS, id, locate(s, path), path);
	if (!obj) return json({ error: `no file ${path}` }, 404);
	return new Response(obj.body, {
		headers: {
			...PUBLIC_HEADERS,
			'Content-Type': contentType(path),
			'Cache-Control': 'no-store',
		},
	});
}

// With `inherit`, the files sent are only those that changed: the entry page may be one of the
// base version's, checked once the two are put together.
/** The files and fields of a multipart upload, validated: what a push or a proposal is made of. */
export async function readUpload(request: Request, inherit: boolean) {
	const type = request.headers.get('Content-Type') ?? '';
	if (!type.startsWith('multipart/form-data')) throw new BadRequest('expected multipart/form-data');
	const form = await request.formData();
	const files: UploadFile[] = [];
	let total = 0;
	for (const [name, value] of form.entries()) {
		if (!name.startsWith('file:')) continue;
		const path = name.slice(5);
		if (!isValidPath(path)) throw new BadRequest(`invalid path: ${path}`);
		if (typeof value === 'string') throw new BadRequest(`not a file: ${path}`);
		if (files.some((f) => f.path === path)) throw new BadRequest(`duplicate path: ${path}`);
		const body = await value.arrayBuffer();
		total += body.byteLength;
		files.push({ path, body });
	}
	const inherits = inherit && form.get('inherit') === '1';
	if (files.length === 0 && !inherits) throw new BadRequest('no files');
	if (files.length > MAX_FILES) throw new BadRequest(`more than ${MAX_FILES} files`);
	if (total > MAX_TOTAL_BYTES) throw new BadRequest(`more than ${MAX_TOTAL_BYTES} bytes`);
	const entry = form.get('entry') ?? 'index.html';
	if (
		typeof entry !== 'string' ||
		!/\.html?$/i.test(entry) ||
		(!inherits && !files.some((f) => f.path === entry))
	) {
		throw new BadRequest(`entry page is missing: ${String(entry)}`);
	}
	const baseField = form.get('base');
	let base: number | null = null;
	if (baseField !== null && baseField !== '') {
		if (typeof baseField !== 'string' || !/^[1-9]\d{0,8}$/.test(baseField)) {
			throw new BadRequest('base must be a version number');
		}
		base = Number(baseField);
	}
	const ttlField = form.get('ttl');
	const message = form.get('message');
	if (message !== null && (typeof message !== 'string' || message.length > MAX_MESSAGE)) {
		throw new BadRequest(`message must be text of at most ${MAX_MESSAGE} characters`);
	}
	return {
		files,
		entry,
		base,
		force: form.get('force') === '1',
		inherit: inherits,
		message: message ? message.trim() : undefined,
		// Absent and empty differ on a proposal's update: absent keeps the threads it answers.
		resolvesGiven: form.get('resolves') !== null,
		resolves: parseNumbers(form.get('resolves')),
		label: parseLabel(form.get('label') ?? undefined),
		ttl: ttlField === null ? undefined : parseTtl(ttlField === 'none' ? null : Number(ttlField)),
	};
}

// Comments are read in full by the owner (the CLI prints them for the agent that applies the
// feedback) and deleted as moderation; a reviewer gets a personal link, and inviting someone
// turns comments on, since that is what the link is for.
async function routeReview(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	m: Manifest,
	resource: string,
	item: string | undefined,
	sub: string | undefined,
): Promise<Response> {
	if (resource === 'comments' && sub === 'replies') {
		if (request.method !== 'POST') return methodNotAllowed('POST');
		return replyByNumber(request, env, ctx, actor, m, item ?? '');
	}
	if (sub !== undefined) return json({ error: 'not found' }, 404);
	if (resource === 'comments') {
		if (item === undefined) {
			if (request.method !== 'GET') return methodNotAllowed('GET');
			return json({
				comments: await listComments(env.DB, m.id, { kind: 'all' }),
				versions: m.versions.map((v) => ({ n: v.n, createdAt: v.createdAt })),
			});
		}
		if (request.method !== 'DELETE') return methodNotAllowed('DELETE');
		if (!(await deleteComment(env.DB, m.id, item, { owner: actorName(actor) }))) {
			return json({ error: 'not found' }, 404);
		}
		await log(env.DB, actor, 'comment.delete', m.id, { comment: item });
		signal(env, ctx, m.id);
		return new Response(null, { status: 204 });
	}
	if (resource === 'reviewers') {
		const res = await routeReviewers(request, env, actor, m.id, m.deletedAt !== null, item);
		if (res.status === 201 && !m.comments) {
			await mutate(env.MOCKS, m.id, (x) => ({ next: { ...x, comments: true }, result: null }));
		}
		return res;
	}
	return json({ error: 'not found' }, 404);
}

// The guests of a shard or a board: each gets a personal link that carries a key, and revoking
// it stops the key. A board's guest is known by name on the board and in every frame of it.
async function routeReviewers(
	request: Request,
	env: Env,
	actor: Actor,
	id: string,
	removed: boolean,
	item: string | undefined,
): Promise<Response> {
	if (item === undefined) {
		if (request.method === 'GET') return json({ reviewers: await listReviewers(env.DB, id) });
		if (request.method !== 'POST') return methodNotAllowed('GET, POST');
		if (removed) return json({ error: 'deleted' }, 410);
		const { reviewer, key } = await createReviewer(env.DB, id, await readJson(request));
		await log(env.DB, actor, 'guest.invite', id, { name: reviewer.name });
		return json({ ...reviewer, url: `${origins(env).app}/${id}/#r=${key}` }, 201);
	}
	if (request.method !== 'DELETE') return methodNotAllowed('DELETE');
	const reviewer = await revokeReviewer(env.DB, id, item);
	if (!reviewer) return json({ error: 'not found' }, 404);
	await log(env.DB, actor, 'guest.revoke', id, { name: reviewer.name });
	return json(reviewer);
}

// The CLI answers a thread by its number, as the person behind the token or the key: the agent
// that applies the feedback says why a comment was left out instead of leaving it unanswered.
async function replyByNumber(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	m: Manifest,
	number: string,
): Promise<Response> {
	if (!/^[1-9]\d{0,8}$/.test(number)) return json({ error: 'not found' }, 404);
	const thread = await threadByNumber(env.DB, m.id, Number(number));
	if (!thread) return json({ error: `no thread numbered ${number}` }, 404);
	const body = await readJson(request);
	return json(await replyToThread(env, ctx, actor, m, Number(number), thread, body), 201);
}

/** A reply to thread `number` (whose id is `thread`) as the actor, logged and announced. */
export async function replyToThread(
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	m: Manifest,
	number: number,
	thread: string,
	body: Record<string, unknown>,
): Promise<CommentView> {
	const comment = await createComment(env.DB, m, await memberIdentity(env.DB, actor, body.name), {
		parent: thread,
		body: body.body,
	});
	await log(env.DB, actor, 'comment.reply', m.id, { thread: number });
	signal(env, ctx, m.id);
	notifyComment(
		env,
		ctx,
		{ id: m.id, label: m.label, url: `${origins(env).app}/${m.id}/` },
		comment,
	);
	return comment;
}

// The owner holding only the token gets a member record named `name` the first time.
/** The comments identity of an actor of the API: the member they are, verified. */
export async function memberIdentity(
	db: D1Database,
	actor: Actor,
	name: unknown,
): Promise<Identity> {
	const member = await ensureOwnerMember(db, actor, name);
	return { kind: 'member', keyHash: await hashKey(`member:${member.id}`), member };
}

// The team: anyone on it reads the list; the owner adds, removes and invites. `me` is the caller:
// a member asks for an invite for another device of their own, and the owner, the first time,
// gets the member record that gives them a name in the browser.
async function routeTeam(
	request: Request,
	env: Env,
	actor: Actor,
	item: string | undefined,
	sub: string | undefined,
): Promise<Response> {
	const app = origins(env).app;
	const inviteUrl = (code: string) => `${app}/_app/#i=${code}`;
	if (item === undefined) {
		if (request.method === 'GET') return json({ members: await listMembers(env.DB) });
		if (request.method !== 'POST') return methodNotAllowed('GET, POST');
		ownerOnly(actor);
		const member = await addMember(env.DB, (await readJson(request)).name);
		const invite = await createInvite(env.DB, member.id);
		await log(env.DB, actor, 'team.add', null, { name: member.name });
		return json({ member, ...invite, url: inviteUrl(invite.code) }, 201);
	}
	if (sub === 'invites') {
		if (request.method !== 'POST') return methodNotAllowed('POST');
		let memberId = item;
		if (item === 'me') {
			const me =
				actor.member ?? (await ensureOwnerMember(env.DB, actor, (await readJson(request)).name));
			memberId = me.id;
		} else ownerOnly(actor);
		const target = (await listMembers(env.DB)).find((x) => x.id === memberId);
		if (!target) return json({ error: 'not found' }, 404);
		const invite = await createInvite(env.DB, target.id);
		await log(env.DB, actor, 'team.invite', null, { name: target.name });
		return json({ ...invite, url: inviteUrl(invite.code) }, 201);
	}
	if (sub !== undefined) return json({ error: 'not found' }, 404);
	if (request.method !== 'DELETE') return methodNotAllowed('DELETE');
	ownerOnly(actor);
	const removed = await removeMember(env.DB, item);
	if (!removed) return json({ error: 'not found' }, 404);
	await log(env.DB, actor, 'team.remove', null, { name: removed.name });
	return json(removed);
}

// Team-only ones count: only the team reads the API.
/** Threads still open, per mock: what the owner looks at first in the list. */
export async function openThreads(db: D1Database, mockId?: string): Promise<Map<string, number>> {
	const { results } = await db
		.prepare(
			`SELECT mock_id, COUNT(*) AS n FROM comments WHERE parent_id IS NULL
			 AND resolved_at IS NULL AND deleted_at IS NULL ${mockId ? 'AND mock_id = ?' : ''}
			 GROUP BY mock_id`,
		)
		.bind(...(mockId ? [mockId] : []))
		.all<{ mock_id: string; n: number }>();
	return new Map(results.map((r) => [r.mock_id, r.n]));
}

// `resolves` is a list of thread numbers, "1,2, 3".
function parseNumbers(value: unknown): number[] {
	if (value === null || value === undefined || value === '') return [];
	if (typeof value !== 'string' || !/^\s*\d+(\s*,\s*\d+)*\s*$/.test(value)) {
		throw new BadRequest('resolves must be thread numbers separated by commas');
	}
	return [...new Set(value.split(',').map((n) => Number(n.trim())))];
}

function parseLabel(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'string' || value.length > MAX_LABEL) throw new BadRequest('invalid label');
	return value;
}

// `null` clears the expiry, a number of seconds sets it from now.
function parseTtl(value: unknown): number | null | undefined {
	if (value === undefined) return undefined;
	if (value === null) return null;
	if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_TTL || value > MAX_TTL) {
		throw new BadRequest(`ttl must be whole seconds between ${MIN_TTL} and ${MAX_TTL}, or none`);
	}
	return value;
}

function expiry(now: Date, ttl: number): string {
	return new Date(now.getTime() + ttl * 1000).toISOString();
}

// `entry` and `files` are those of the version `/<id>/` serves.
/** The mock as the CLI sees it. */
export function view(m: Manifest, app: string, now: Date) {
	const { n, entry, files } = latest(m);
	return {
		...m,
		proposals: (m.proposals ?? []).map((p) => proposalView(p, app, m.id)),
		openProposals: openProposals(m).length,
		version: n,
		comments: m.comments ?? false,
		entry,
		files,
		url: `${app}/${m.id}/`,
		live: isLive(m, now),
	};
}
