// webshard: serves HTML mocks at `/<id>/`, where the id is 128 random bits, and manages them
// through the token-protected `/_api`; comments live under `/_c/`. On the app origin a mock opens
// in the review page, which frames it from a subdomain of its own (see origins.ts). Anything that
// is not a live mock gets the same 404, so from outside an unknown id, a deleted mock and an
// expired one look alike.

import { handleApi } from './api';
import { PUBLIC_HEADERS, notFound } from './http';
import { origins } from './origins';

export { MockRoom } from './live';
import { handleReview, serveAsset } from './review';
import { serveAppPage, serveMockFile, serveReviewPage } from './serve';

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		const o = origins(env);
		if (isLegacy(env, url.origin)) return redirectToApp(request, url, o.app);
		const label = o.labelOf(url.host);
		const onApp = url.origin === o.app;
		if (!label && !onApp) return notFound();

		if (onApp && (url.pathname === '/_api' || url.pathname.startsWith('/_api/'))) {
			return handleApi(request, env, url, ctx);
		}
		if (onApp && url.pathname.startsWith('/_c/')) return handleReview(request, env, url, ctx);
		if (onApp && (url.pathname === '/_app' || url.pathname.startsWith('/_app/'))) {
			if (request.method !== 'GET' && request.method !== 'HEAD') return notFound();
			if (url.pathname === '/_app') {
				return new Response(null, {
					status: 301,
					headers: { ...PUBLIC_HEADERS, Location: '/_app/' },
				});
			}
			return url.pathname === '/_app/' ? serveAppPage() : notFound();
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
		if (label) {
			if (url.pathname === '/_webshard/frame.js') return serveAsset(request, env, 'frame.js');
			return serveMockFile(request, env, url, o, label);
		}
		return serveReviewPage(env, url, o);
	},
} satisfies ExportedHandler<Env>;

function isLegacy(env: Env, origin: string): boolean {
	return env.LEGACY_ORIGINS.split(',').some((o) => o.trim() === origin);
}

// The browser carries the fragment over a redirect without a fragment of its own, so a personal
// link (`#r=`) or an invite (`#i=`) arrives whole. 308 keeps the method and body of an API call;
// the CLI still has to log in again, since clients drop Authorization on a redirect to another
// host.
function redirectToApp(request: Request, url: URL, app: string): Response {
	const status = request.method === 'GET' || request.method === 'HEAD' ? 301 : 308;
	return new Response(null, {
		status,
		headers: { ...PUBLIC_HEADERS, Location: `${app}${url.pathname}${url.search}` },
	});
}
