// The public side of comments, under `/_c/` on the app origin: the review page's script and
// stylesheet, and the comments of a mock for whoever has its link. A mock without comments turned on, or not live, answers the same 404 as
// everything else that is not served, so these routes reveal nothing the link does not.

import { createComment, deleteComment, identify, listComments, updateComment } from './comments';
import { PUBLIC_HEADERS, json, methodNotAllowed, notFound, readJson, withErrors } from './http';
import { getManifest, isLive, isValidId, latest } from './mocks';

/** The header carrying the caller's key: a personal link key or the browser's own. */
export const KEY_HEADER = 'X-Mockbox-Key';

/** Handles every request under `/_c/`. */
export async function handleReview(request: Request, env: Env, url: URL): Promise<Response> {
	const [, , id = '', resource, commentId, ...extra] = url.pathname.split('/');
	if ((id === 'review.js' || id === 'review.css') && resource === undefined) {
		return serveAsset(request, env, id);
	}
	if (resource !== 'comments' || extra.length > 0 || commentId === '') return notFound();
	if (!isValidId(id)) return notFound();
	const manifest = await getManifest(env.MOCKS, id);
	if (!manifest || !isLive(manifest) || !manifest.comments) return notFound();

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
						identity.kind === 'reviewer'
							? { name: identity.reviewer.name, verified: true, role: identity.reviewer.role }
							: identity.kind === 'revoked'
								? { revoked: true }
								: null,
					latest: latest(manifest).n,
					versions: manifest.versions.map((v) => ({ n: v.n, createdAt: v.createdAt })),
					comments: await listComments(env.DB, id, identity),
				});
			}
			if (request.method === 'POST') {
				const comment = await createComment(env.DB, manifest, identity, await readJson(request));
				return json(comment, 201);
			}
			return methodNotAllowed('GET, POST');
		}

		if (request.method === 'PATCH') {
			const comment = await updateComment(env.DB, id, commentId, identity, await readJson(request));
			return comment ? json(comment) : notFound();
		}
		if (request.method === 'DELETE') {
			return (await deleteComment(env.DB, id, commentId, identity))
				? new Response(null, { status: 204 })
				: notFound();
		}
		return methodNotAllowed('PATCH, DELETE');
	});
}

/** One of the files in `assets/`, with the public headers and revalidated on every load. */
export async function serveAsset(
	request: Request,
	env: Env,
	name: 'review.js' | 'review.css' | 'frame.js',
): Promise<Response> {
	if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET, HEAD');
	const asset = await env.ASSETS.fetch(new Request(`https://assets.local/${name}`, request));
	if (!asset.ok && asset.status !== 304) return notFound();
	const headers = new Headers(asset.headers);
	for (const [k, v] of Object.entries(PUBLIC_HEADERS)) headers.set(k, v);
	headers.set('Cache-Control', 'private, no-cache');
	return new Response(asset.body, { status: asset.status, headers });
}
