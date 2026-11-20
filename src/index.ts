// mockbox: serves HTML mocks at `/<id>/`, where the id is 128 random bits, and manages them
// through the token-protected `/_api`. Anything that is not a live mock gets the same 404, so
// from outside an unknown id, a deleted mock and an expired one look alike.

import { handleApi } from './api';
import { findVersion, getFile, getManifest, isLive, isValidId, latest } from './mocks';

// On every public response: the link is the only secret, so it must not travel in a Referer
// to the fonts or CDNs a mock loads, and search engines must not keep it.
const PUBLIC_HEADERS = {
	'X-Robots-Tag': 'noindex, nofollow, noarchive',
	'Referrer-Policy': 'no-referrer',
	'X-Content-Type-Options': 'nosniff',
};

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === '/_api' || url.pathname.startsWith('/_api/')) {
			return handleApi(request, env, url);
		}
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

function notFound(): Response {
	return new Response('Not found', {
		status: 404,
		headers: {
			...PUBLIC_HEADERS,
			'Content-Type': 'text/plain; charset=utf-8',
			'Cache-Control': 'no-store',
		},
	});
}
