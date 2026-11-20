// mockbox: serves HTML mocks at `/<id>/`, where the id is 128 random bits, and manages them
// through the token-protected `/_api`; comments live under `/_c/`. Anything that is not a live
// mock gets the same 404, so from outside an unknown id, a deleted mock and an expired one look
// alike.

import { handleApi } from './api';
import { PUBLIC_HEADERS, notFound } from './http';
import { contentType, findVersion, getFile, getManifest, isLive, isValidId, latest } from './mocks';
import { handleReview } from './review';

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === '/_api' || url.pathname.startsWith('/_api/')) {
			return handleApi(request, env, url);
		}
		if (url.pathname.startsWith('/_c/')) return handleReview(request, env, url);
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return new Response('Method not allowed', {
				status: 405,
				headers: { ...PUBLIC_HEADERS, Allow: 'GET, HEAD' },
			});
		}
		if (url.pathname === '/robots.txt') {
			return new Response('User-agent: *\nDisallow: /\n', {
				headers: { ...PUBLIC_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
			});
		}
		return serveMock(request, env, url);
	},
} satisfies ExportedHandler<Env>;

// `/<id>/<path>` serves the last version, `/<id>/@<n>/<path>` version n. `@` is outside the
// characters a file path may use, so a version segment never shadows a file of the mock.
async function serveMock(request: Request, env: Env, url: URL): Promise<Response> {
	const [, id = '', ...rest] = url.pathname.split('/');
	if (!isValidId(id)) return notFound();
	const manifest = await getManifest(env.MOCKS, id);
	if (!manifest || !isLive(manifest)) return notFound();

	let version = latest(manifest);
	let base = `/${id}/`;
	const pinned = /^@([1-9]\d{0,8})$/.exec(rest[0] ?? '');
	if (pinned) {
		const found = findVersion(manifest, Number(pinned[1]));
		if (!found) return notFound();
		version = found;
		base = `/${id}/@${found.n}/`;
		rest.shift();
	}

	// `/<id>` without the slash would resolve the mock's relative links against `/`.
	if (rest.length === 0) return redirect(301, `${base}${url.search}`);

	let path: string;
	try {
		path = rest.map(decodeURIComponent).join('/');
	} catch {
		return notFound();
	}
	if (path === '' && version.entry !== 'index.html') {
		return redirect(302, `${base}${version.entry}${url.search}`);
	}
	if (path === '' || path.endsWith('/')) path += 'index.html';
	if (!version.files.includes(path)) return notFound();

	if (manifest.comments && contentType(path).startsWith('text/html')) {
		return serveWithOverlay(request, env, id, version.n, path);
	}

	const obj = await getFile(env.MOCKS, id, version.n, path, request.headers);
	if (!obj) return notFound();

	const headers = new Headers(PUBLIC_HEADERS);
	obj.writeHttpMetadata(headers);
	headers.set('ETag', obj.httpEtag);
	// Revalidated on every load: a mock is re-uploaded while it is being reviewed.
	headers.set('Cache-Control', 'private, no-cache');
	if (!('body' in obj)) return new Response(null, { status: 304, headers });
	return new Response(request.method === 'HEAD' ? null : obj.body, { headers });
}

function redirect(status: 301 | 302, location: string): Response {
	return new Response(null, { status, headers: { ...PUBLIC_HEADERS, Location: location } });
}

// A page of a mock with comments on gets the overlay script at the end of the document: the file
// in R2 stays as it was uploaded. Content after `</html>` still ends up in the body, so pages
// without a `<body>` tag get it too. The ETag differs from the file's, so a page cached before
// comments were turned on is not answered with a 304.
async function serveWithOverlay(
	request: Request,
	env: Env,
	id: string,
	n: number,
	path: string,
): Promise<Response> {
	const obj = await getFile(env.MOCKS, id, n, path);
	if (!obj) return notFound();
	const etag = `"${obj.etag}-c"`;
	const headers = new Headers(PUBLIC_HEADERS);
	obj.writeHttpMetadata(headers);
	headers.set('ETag', etag);
	headers.set('Cache-Control', 'private, no-cache');
	if (request.headers.get('If-None-Match') === etag || request.method === 'HEAD') {
		await obj.body.cancel();
		return new Response(null, { status: request.method === 'HEAD' ? 200 : 304, headers });
	}
	const script =
		`<script src="/_c/overlay.js" defer data-mockbox-id="${id}" ` +
		`data-mockbox-version="${n}" data-mockbox-page="${escapeAttr(path)}"></script>`;
	const page = new Response(obj.body, { headers });
	return new HTMLRewriter()
		.onDocument({ end: (end) => void end.append(script, { html: true }) })
		.transform(page);
}

function escapeAttr(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
