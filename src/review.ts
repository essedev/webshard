// The public side of comments, under `/_c/` on the app origin: the review page's script and
// stylesheet, and the comments of a mock for whoever has its link. A mock without comments turned on, or not live, answers the same 404 as
// everything else that is not served, so these routes reveal nothing the link does not.

import {
	createComment,
	deleteComment,
	identify,
	listComments,
	threadHistory,
	updateComment,
} from './comments';
import { PUBLIC_HEADERS, json, methodNotAllowed, notFound, readJson, withErrors } from './http';
import { getManifest, isLive, isValidId, latest, openProposals } from './mocks';
import { proposalView } from './proposals';
import { getBoard, isBoardLive, publicView } from './boards';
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
	const [, , id = '', resource, commentId, ...extra] = url.pathname.split('/');
	if (ASSETS.includes(id as Asset) && id !== 'frame.js' && resource === undefined) {
		return serveAsset(request, env, id as Asset);
	}
	if (id === 'join' && resource === undefined) return joinTeam(request, env);
	if (resource === 'board' || (resource === 'live' && !(await getManifest(env.MOCKS, id)))) {
		return boardRoute(request, env, id, resource, commentId);
	}
	if (resource !== 'comments' && resource !== 'live') return notFound();
	// One sub-resource: `comments/<id>/history`, what happened to a thread.
	const history = extra.length === 1 && extra[0] === 'history' && commentId !== undefined;
	if ((extra.length > 0 && !history) || commentId === '') return notFound();
	if (!isValidId(id)) return notFound();
	const manifest = await getManifest(env.MOCKS, id);
	if (!manifest || !isLive(manifest) || !manifest.comments) return notFound();
	if (resource === 'live') {
		if (commentId !== undefined || request.headers.get('Upgrade') !== 'websocket')
			return notFound();
		return joinRoom(env, id, request);
	}

	return withErrors(async () => {
		const identity = await identify(env.DB, id, request.headers.get(KEY_HEADER));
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
						fromProposal: v.fromProposal ?? null,
						proposedBy: v.proposedBy ?? null,
					})),
					// Proposals exist only for the team: anyone else gets none, not even a count.
					...(identity.kind === 'member'
						? {
								proposals: openProposals(manifest).map((p) =>
									proposalView(p, origins(env).app, id),
								),
							}
						: {}),
					comments: await listComments(env.DB, id, identity),
				});
			}
			if (request.method === 'POST') {
				const comment = await createComment(env.DB, manifest, identity, await readJson(request));
				signal(env, ctx, id);
				notifyComment(
					env,
					ctx,
					{ id, label: manifest.label, url: `${origins(env).app}/${id}/` },
					comment,
				);
				return json(comment, 201);
			}
			return methodNotAllowed('GET, POST');
		}

		if (history) {
			if (request.method !== 'GET') return methodNotAllowed('GET');
			const entries = await threadHistory(env.DB, id, commentId, identity);
			return entries ? json({ history: entries }) : notFound();
		}
		if (request.method === 'PATCH') {
			const comment = await updateComment(env.DB, id, commentId, identity, await readJson(request));
			if (!comment) return notFound();
			signal(env, ctx, id);
			return json(comment);
		}
		if (request.method === 'DELETE') {
			if (!(await deleteComment(env.DB, id, commentId, identity))) return notFound();
			signal(env, ctx, id);
			return new Response(null, { status: 204 });
		}
		return methodNotAllowed('PATCH, DELETE');
	});
}

// A board for whoever has its link: its layout with the address of each frame, and its live
// room. A member's key shows the proposals it holds; anyone else gets their frames empty.
async function boardRoute(
	request: Request,
	env: Env,
	id: string,
	resource: string,
	extra: string | undefined,
): Promise<Response> {
	if (extra !== undefined || !isValidId(id)) return notFound();
	const board = await getBoard(env.MOCKS, id);
	if (!board || !isBoardLive(board)) return notFound();
	if (resource === 'live') {
		if (request.headers.get('Upgrade') !== 'websocket') return notFound();
		return joinRoom(env, id, request);
	}
	if (request.method !== 'GET') return methodNotAllowed('GET');
	return withErrors(async () => {
		const identity = await identify(env.DB, id, request.headers.get(KEY_HEADER));
		const team = identity.kind === 'member';
		return json({
			...(await publicView(env.MOCKS, board, origins(env).app, team)),
			me: team ? { name: identity.member.name, team: true } : null,
		});
	});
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
