// The public side of comments, under `/_c/` on the app origin: the review page's script and
// stylesheet, the comments of a mock for whoever has its link, and a board with its marks and
// comments for whoever has the board's link. A mock without comments turned on, or not live,
// answers the same 404 as everything else that is not served, so these routes reveal nothing the
// link does not.

import {
	type CommentView,
	type Identity,
	createBoardComment,
	createComment,
	deleteComment,
	identify,
	listComments,
	listVersionComments,
	onVersion,
	seesTeam,
	threadHistory,
	throughFrame,
	updateComment,
} from './comments';
import { createMark, deleteMark, listMarks, markExists, migrateNotes, updateMark } from './marks';
import {
	BadRequest,
	PUBLIC_HEADERS,
	json,
	methodNotAllowed,
	notFound,
	readJson,
	withErrors,
} from './http';
import { getManifest, isLive, isValidId, latest, openProposals } from './mocks';
import { proposalView } from './proposals';
import { type Board, frameScope, getBoard, hiddenFrames, isBoardLive, publicView } from './boards';
import { joinRoom, signal } from './live';
import { origins } from './origins';
import { notifyComment } from './webhook';
import { join, log } from './team';

/** The header carrying the caller's key: a personal link key or the browser's own. */
export const KEY_HEADER = 'X-Webshard-Key';

/** Handles every request under `/_c/`. */
export async function handleReview(
	request: Request,
	env: Env,
	url: URL,
	ctx: ExecutionContext,
): Promise<Response> {
	const [, , ref = '', resource, commentId, ...extra] = url.pathname.split('/');
	if (ASSETS.includes(ref as Asset) && ref !== 'frame.js' && resource === undefined) {
		return serveAsset(request, env, ref as Asset);
	}
	if (ref === 'join' && resource === undefined) return joinTeam(request, env);
	if (
		resource === 'board' ||
		resource === 'marks' ||
		((resource === 'live' || resource === 'comments') &&
			isValidId(ref) &&
			!(await getManifest(env.MOCKS, ref)))
	) {
		return boardRoute(request, env, ctx, ref, resource, commentId, extra);
	}
	if (resource !== 'comments' && resource !== 'live') return notFound();
	// One sub-resource: `comments/<id>/history`, what happened to a thread.
	const history = extra.length === 1 && extra[0] === 'history' && commentId !== undefined;
	if ((extra.length > 0 && !history) || commentId === '') return notFound();
	// `<board>~<frame>` in place of the id: the shard as that frame shows it, for a guest who has
	// only the board's link, known by the board's keys (boards.ts, frameScope).
	const scope = isValidId(ref) ? null : await frameScope(env.MOCKS, ref);
	const manifest = isValidId(ref) ? await getManifest(env.MOCKS, ref) : scope?.manifest;
	if (!manifest || !isLive(manifest) || !manifest.comments) return notFound();
	const id = manifest.id;
	if (resource === 'live') {
		if (commentId !== undefined || request.headers.get('Upgrade') !== 'websocket')
			return notFound();
		return joinRoom(env, id, request);
	}

	return withErrors(async () => {
		const identity = await identify(env.DB, scope?.board.id ?? id, request.headers.get(KEY_HEADER));
		// A comment outside what the frame shows does not exist from here.
		const reaches = async (comment: string, past = false) =>
			!scope || onVersion(env.DB, id, comment, identity, scope.version.n, past);
		const seen = (c: CommentView) => (scope ? throughFrame(c, identity, scope.version.n) : c);
		if (request.method !== 'GET') {
			const address = request.headers.get('CF-Connecting-IP') ?? 'local';
			const { success } = await env.COMMENT_LIMITER.limit({ key: `${id}:${address}` });
			if (!success) return json({ error: 'too many writes, try again in a minute' }, 429);
		}

		if (commentId === undefined) {
			if (request.method === 'GET') {
				return json({
					me:
						identity.kind === 'member'
							? {
									name: identity.member.name,
									verified: true,
									role: identity.member.role,
									team: true,
								}
							: identity.kind === 'reviewer'
								? { name: identity.reviewer.name, verified: true, role: identity.reviewer.role }
								: identity.kind === 'revoked'
									? { revoked: true }
									: null,
					latest: latest(manifest).n,
					// The message a version was pushed with is written for the reviewers: the picker shows it.
					versions: manifest.versions.map((v) => ({
						n: v.n,
						createdAt: v.createdAt,
						message: v.message ?? null,
						by: v.by ?? null,
						fromProposal: scope ? null : (v.fromProposal ?? null),
						proposedBy: scope ? null : (v.proposedBy ?? null),
					})),
					// Proposals exist only for the team: anyone else gets none, not even a count.
					...(identity.kind === 'member'
						? {
								proposals: openProposals(manifest).map((p) =>
									proposalView(p, origins(env).app, id),
								),
							}
						: {}),
					comments: scope
						? await listVersionComments(env.DB, id, identity, scope.version.n)
						: await listComments(env.DB, id, identity),
				});
			}
			if (request.method === 'POST') {
				const body = await readJson(request);
				if (
					typeof body.parent === 'string' &&
					!(await reaches(body.parent, scope !== null && scope.past.length > 0))
				) {
					throw new BadRequest('unknown parent');
				}
				const comment = await createComment(
					env.DB,
					scope ? { ...manifest, versions: [...scope.past, scope.version] } : manifest,
					identity,
					body,
				);
				signal(env, ctx, id);
				notifyComment(
					env,
					ctx,
					{ id, label: manifest.label, url: `${origins(env).app}/${id}/` },
					comment,
				);
				return json(seen(comment), 201);
			}
			return methodNotAllowed('GET, POST');
		}

		if (!(await reaches(commentId))) return notFound();
		if (history) {
			if (request.method !== 'GET') return methodNotAllowed('GET');
			const entries = await threadHistory(env.DB, id, commentId, identity);
			if (!entries) return notFound();
			// As in the list: which version closed it, and with what words, only if it is on show.
			const kept =
				scope && !seesTeam(identity)
					? entries.map((e) =>
							e.version != null && e.version !== scope.version.n
								? { ...e, version: null, note: null }
								: e,
						)
					: entries;
			return json({ history: kept });
		}
		if (request.method === 'PATCH') {
			const comment = await updateComment(env.DB, id, commentId, identity, await readJson(request));
			if (!comment) return notFound();
			signal(env, ctx, id);
			return json(seen(comment));
		}
		if (request.method === 'DELETE') {
			if (!(await deleteComment(env.DB, id, commentId, identity))) return notFound();
			signal(env, ctx, id);
			return new Response(null, { status: 204 });
		}
		return methodNotAllowed('PATCH, DELETE');
	});
}

// A board for whoever has its link: its layout with the address of each frame, its marks, its
// comments and how many threads are open on each frame's page, and its live room. A member's key
// shows the proposals it holds and team-only marks and threads; anyone else gets none of them, nor
// anything attached to a frame holding a proposal. Marks and comments are written here by anyone
// with the link, through the same keys as a shard's comments.
async function boardRoute(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	id: string,
	resource: string,
	item: string | undefined,
	extra: string[],
): Promise<Response> {
	if (!isValidId(id)) return notFound();
	const board = await getBoard(env.MOCKS, id);
	if (!board || !isBoardLive(board)) return notFound();
	if (resource === 'live') {
		if (item !== undefined || request.headers.get('Upgrade') !== 'websocket') return notFound();
		return joinRoom(env, id, request);
	}
	const history = extra.length === 1 && extra[0] === 'history' && resource === 'comments';
	if ((extra.length > 0 && !history) || item === '') return notFound();
	if (resource === 'board' && item !== undefined) return notFound();
	return withErrors(async () => {
		const identity = await identify(env.DB, id, request.headers.get(KEY_HEADER));
		const team = identity.kind === 'member';
		if (request.method !== 'GET' && !team) {
			const address = request.headers.get('CF-Connecting-IP') ?? 'local';
			const { success } = await env.COMMENT_LIMITER.limit({ key: `${id}:${address}` });
			if (!success) return json({ error: 'too many writes, try again in a minute' }, 429);
		}
		await migrateNotes(env.DB, env.MOCKS, board);
		const say = (kind: 'marks' | 'comments') => signal(env, ctx, id, JSON.stringify({ kind }));

		if (resource === 'board') {
			if (request.method !== 'GET') return methodNotAllowed('GET');
			const view = await publicView(env.MOCKS, board, origins(env).app, team);
			return json({
				...view,
				me: team
					? { name: identity.member.name, team: true }
					: identity.kind === 'revoked'
						? { revoked: true }
						: null,
				marks: await listMarks(env.DB, board, identity),
				comments: await boardComments(env.DB, board, identity),
				threads: await openThreads(env.DB, board, view.frames, team),
			});
		}

		if (resource === 'marks') {
			if (item === undefined) {
				if (request.method === 'GET')
					return json({ marks: await listMarks(env.DB, board, identity) });
				if (request.method !== 'POST') return methodNotAllowed('GET, POST');
				const mark = await createMark(env.DB, board, identity, await readJson(request));
				say('marks');
				return json(mark, 201);
			}
			if (request.method === 'PATCH') {
				const mark = await updateMark(env.DB, board, item, identity, await readJson(request));
				if (!mark) return notFound();
				say('marks');
				return json(mark);
			}
			if (request.method === 'DELETE') {
				if (!(await deleteMark(env.DB, board, item, identity))) return notFound();
				say('marks');
				return new Response(null, { status: 204 });
			}
			return methodNotAllowed('PATCH, DELETE');
		}

		// Comments on the board itself.
		if (item === undefined) {
			if (request.method === 'GET') {
				return json({ comments: await boardComments(env.DB, board, identity) });
			}
			if (request.method !== 'POST') return methodNotAllowed('GET, POST');
			const hidden = hiddenFrames(board, team);
			const comment = await createBoardComment(
				env.DB,
				id,
				identity,
				await readJson(request),
				async (on) =>
					board.frames.some((f) => f.id === on && !hidden.has(f.id)) ||
					(await markExists(env.DB, id, on, identity)),
			);
			say('comments');
			notifyComment(
				env,
				ctx,
				{ id, label: board.title, url: `${origins(env).app}/${id}/` },
				comment,
			);
			return json(comment, 201);
		}
		if (history) {
			if (request.method !== 'GET') return methodNotAllowed('GET');
			const entries = await threadHistory(env.DB, id, item, identity);
			return entries ? json({ history: entries }) : notFound();
		}
		if (request.method === 'PATCH') {
			const comment = await updateComment(env.DB, id, item, identity, await readJson(request));
			if (!comment) return notFound();
			say('comments');
			return json(comment);
		}
		if (request.method === 'DELETE') {
			if (!(await deleteComment(env.DB, id, item, identity))) return notFound();
			say('comments');
			return new Response(null, { status: 204 });
		}
		return methodNotAllowed('PATCH, DELETE');
	});
}

// The board's threads as `identity` sees them: for anyone outside the team, none attached to a
// frame they do not get.
async function boardComments(db: D1Database, board: Board, identity: Identity) {
	const all = await listComments(db, board.id, identity);
	const hidden = hiddenFrames(board, identity.kind === 'member');
	if (hidden.size === 0) return all;
	const dropped = new Set(
		all
			.filter((c) => {
				const on = (c.anchor as { board?: { on?: string } } | null)?.board?.on;
				return c.parentId === null && on !== undefined && hidden.has(on);
			})
			.map((c) => c.id),
	);
	return all.filter((c) => !dropped.has(c.id) && !(c.parentId && dropped.has(c.parentId)));
}

// How many threads are open on the page each frame shows, in the version or proposal it shows:
// what the head of the frame counts. Team-only threads count for the team only.
async function openThreads(
	db: D1Database,
	board: Board,
	frames: {
		id: string;
		page: string | null;
		version: number | null;
		proposal: { n: number } | null;
		src: string | null;
	}[],
	team: boolean,
): Promise<Record<string, number>> {
	const shards = new Map<string, typeof frames>();
	for (const f of frames) {
		const shard = board.frames.find((x) => x.id === f.id)?.shard;
		if (!shard || !f.src || !f.page) continue;
		shards.set(shard, [...(shards.get(shard) ?? []), f]);
	}
	const out: Record<string, number> = {};
	for (const [shard, held] of shards) {
		const { results } = await db
			.prepare(
				`SELECT version, proposal, page, COUNT(*) AS n FROM comments
				 WHERE mock_id = ? AND parent_id IS NULL AND deleted_at IS NULL AND resolved_at IS NULL
				 AND (team_only = 0 OR ?) GROUP BY version, proposal, page`,
			)
			.bind(shard, team ? 1 : 0)
			.all<{ version: number; proposal: number | null; page: string; n: number }>();
		for (const f of held) {
			const row = results.find((r) =>
				f.proposal
					? r.proposal === f.proposal.n && r.page === f.page
					: r.proposal === null && r.version === f.version && r.page === f.page,
			);
			out[f.id] = row?.n ?? 0;
		}
	}
	return out;
}

// A one-time invite becomes a key for the device that opens it: the review page or the
// management page in a browser, `shard login` in the CLI. Rate limited like comment writes, per
// address, so codes cannot be tried in bulk.
async function joinTeam(request: Request, env: Env): Promise<Response> {
	if (request.method !== 'POST') return methodNotAllowed('POST');
	return withErrors(async () => {
		const address = request.headers.get('CF-Connecting-IP') ?? 'local';
		const { success } = await env.COMMENT_LIMITER.limit({ key: `join:${address}` });
		if (!success) return json({ error: 'too many attempts, try again in a minute' }, 429);
		const body = await readJson(request);
		const { key, member } = await join(env.DB, body);
		const actor =
			member.role === 'owner'
				? { kind: 'owner' as const, member }
				: { kind: 'member' as const, member };
		await log(env.DB, actor, 'team.join', null, { device: body.device });
		return json({ key, member: { name: member.name, role: member.role } }, 201);
	});
}

// The brand's font (Sora, SIL OFL 1.1, license in assets/sora-OFL.txt) and mark come from here too:
// the pages' CSP allows only their own origin.
const ASSETS = [
	'review.js',
	'review.css',
	'app.js',
	'app.css',
	'board.js',
	'board.css',
	'authorize.js',
	'authorize.css',
	'frame.js',
	'sora.woff2',
	'favicon.svg',
] as const;
type Asset = (typeof ASSETS)[number];

/** One of the files in `assets/`, with the public headers and revalidated on every load. */
export async function serveAsset(request: Request, env: Env, name: Asset): Promise<Response> {
	if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET, HEAD');
	const asset = await env.ASSETS.fetch(new Request(`https://assets.local/${name}`, request));
	if (!asset.ok && asset.status !== 304) return notFound();
	const headers = new Headers(asset.headers);
	for (const [k, v] of Object.entries(PUBLIC_HEADERS)) headers.set(k, v);
	headers.set('Cache-Control', 'private, no-cache');
	return new Response(asset.body, { status: asset.status, headers });
}
