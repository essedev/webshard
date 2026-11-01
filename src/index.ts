// mockbox: serves HTML mocks at `/<id>/`, where the id is 128 random bits, and manages them
// through the token-protected `/_api`. Anything that is not a live mock gets the same 404, so
// from outside an unknown id, a deleted mock and an expired one look alike.

import { handleApi } from './api';
import { getFile, getManifest, isLive, isValidId } from './mocks';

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

async function serveMock(request: Request, env: Env, url: URL): Promise<Response> {
	const [, id = '', ...rest] = url.pathname.split('/');
	if (!isValidId(id)) return notFound();
	const manifest = await getManifest(env.MOCKS, id);
	if (!manifest || !isLive(manifest)) return notFound();

	// `/<id>` without the slash would resolve the mock's relative links against `/`.
	if (rest.length === 0) {
		return new Response(null, {
			status: 301,
			headers: { ...PUBLIC_HEADERS, Location: `/${id}/${url.search}` },
		});
	}

	let path: string;
	try {
		path = rest.map(decodeURIComponent).join('/');
	} catch {
		return notFound();
	}
	if (path === '' && manifest.entry !== 'index.html') {
		return new Response(null, {
			status: 302,
			headers: { ...PUBLIC_HEADERS, Location: `/${id}/${manifest.entry}${url.search}` },
		});
	}
	if (path === '' || path.endsWith('/')) path += 'index.html';
	if (!manifest.files.includes(path)) return notFound();

	const obj = await getFile(env.MOCKS, id, path, request.headers);
	if (!obj) return notFound();

	const headers = new Headers(PUBLIC_HEADERS);
	obj.writeHttpMetadata(headers);
	headers.set('ETag', obj.httpEtag);
	// Revalidated on every load: a mock is re-uploaded while it is being reviewed.
	headers.set('Cache-Control', 'private, no-cache');
	if (!('body' in obj)) return new Response(null, { status: 304, headers });
	return new Response(request.method === 'HEAD' ? null : obj.body, { headers });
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
