// Serving a mock, on both sides of the frame. On the app origin `/<id>/<path>` answers with the
// review page, which frames the same path on the mock's own origin; there the files are served,
// with the frame script appended to every HTML page. Both sides resolve the request the same way,
// so a path that is not a file of the version is the same 404 on either.

import { PUBLIC_HEADERS, notFound } from './http';
import { PAGE_CSP, homePage, language } from './pages';
import {
	type Proposal,
	type Version,
	contentType,
	findVersion,
	getFile,
	getManifest,
	isLive,
	isValidId,
	latest,
	locate,
	openProposals,
} from './mocks';
import { type Origins, origins } from './origins';
import { frameScope, getBoard, isBoardLive } from './boards';

type Resolved =
	| { kind: 'redirect'; status: 301 | 302; location: string }
	| {
			kind: 'file';
			id: string;
			// The first segment of the address: the id, or the frame of a board a guest came through.
			ref: string;
			subdomain: string;
			version: Version | Proposal;
			// Set when the files are a proposal's, served at its secret path.
			proposal: number | null;
			path: string;
			comments: boolean;
	  };

// `/<id>/<path>` is the last version, `/<id>/@<n>/<path>` version n, `/<id>/~<token>/<path>` an
// open proposal, whose token only the team gets. `@` and `~` are outside the characters a file
// path may use, so these segments never shadow a file of the mock.
// `/<board>~<frame>/<path>` is what that frame of the board shows, for whoever has only the
// board's link: its version and nothing else, so neither of the two segments above.
// On a mock's subdomain, `label` must be that mock's: another mock's id under it is not found.
async function resolve(env: Env, url: URL, label?: string): Promise<Resolved | null> {
	const [, ref = '', ...rest] = url.pathname.split('/');
	const manifest = isValidId(ref)
		? await getManifest(env.MOCKS, ref)
		: (await frameScope(env.MOCKS, ref))?.manifest;
	if (!manifest || !isLive(manifest)) return null;
	if (label !== undefined && manifest.subdomain !== label) return null;

	let version: Version | Proposal = latest(manifest);
	let proposal: number | null = null;
	let base = `/${ref}/`;
	const whole = ref === manifest.id;
	const pinned = whole && /^@([1-9]\d{0,8})$/.exec(rest[0] ?? '');
	const offered = whole && /^~([0-9A-Za-z]{22})$/.exec(rest[0] ?? '');
	if (pinned) {
		const found = findVersion(manifest, Number(pinned[1]));
		if (!found) return null;
		version = found;
		base = `/${ref}/@${found.n}/`;
		rest.shift();
	} else if (offered) {
		const found = openProposals(manifest).find((p) => p.token === offered[1]);
		if (!found) return null;
		version = found;
		proposal = found.n;
		base = `/${ref}/~${found.token}/`;
		rest.shift();
	}

	// `/<id>` without the slash would resolve the mock's relative links against `/`.
	if (rest.length === 0) return { kind: 'redirect', status: 301, location: `${base}${url.search}` };

	let path: string;
	try {
		path = rest.map(decodeURIComponent).join('/');
	} catch {
		return null;
	}
	if (path === '' && version.entry !== 'index.html') {
		return { kind: 'redirect', status: 302, location: `${base}${version.entry}${url.search}` };
	}
	if (path === '' || path.endsWith('/')) path += 'index.html';
	if (!version.files.includes(path)) return null;
	return {
		kind: 'file',
		id: manifest.id,
		ref,
		subdomain: manifest.subdomain,
		version,
		proposal,
		path,
		comments: manifest.comments ?? false,
	};
}

/** The review page for a mock's page on the app origin; any other file goes to the mock's origin. */
export async function serveReviewPage(env: Env, url: URL, o: Origins): Promise<Response> {
	const r = await resolve(env, url);
	if (!r) return serveBoardPage(env, url);
	if (r.kind === 'redirect') return redirect(r.status, r.location);
	const frameOrigin = o.content(r.subdomain);
	const target = `${frameOrigin}${url.pathname}${url.search}`;
	if (!isHtml(r.path)) return redirect(302, target);

	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>webshard</title>
<link rel="icon" type="image/svg+xml" href="/_c/favicon.svg">
<link rel="preload" href="/_c/sora.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/_c/review.css">
<script src="/_c/review.js" defer></script>
</head>
<body>
<iframe id="webshard-frame" title="shard" src="${escapeAttr(target)}"
 sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-top-navigation-by-user-activation"
 allow="fullscreen; clipboard-write"
 data-id="${r.ref}" data-comments="${r.comments ? '1' : ''}" data-origin="${escapeAttr(frameOrigin)}"></iframe>
</body>
</html>`;
	return new Response(html, {
		headers: {
			...PUBLIC_HEADERS,
			'Content-Type': 'text/html; charset=utf-8',
			'Cache-Control': 'private, no-cache',
			// The page that holds the keys runs only its own script, talks only to its own API and
			// frames only this mock's origin; nothing may frame it. The origin is spelled out:
			// a CSP wildcard covers whole labels only, so `https://*-shard.example.com` is not one.
			'Content-Security-Policy': [
				"default-src 'none'",
				"script-src 'self'",
				"style-src 'self'",
				"font-src 'self'",
				// The WebSocket of live updates, spelled out: not every browser counts it as 'self'.
				`connect-src 'self' ${o.app.replace(/^http/, 'ws')}`,
				"img-src 'self' data:",
				`frame-src ${frameOrigin}`,
				"base-uri 'none'",
				"form-action 'none'",
				// A board on this same origin embeds review pages; nothing else may frame one.
				"frame-ancestors 'self'",
			].join('; '),
		},
	});
}

// A board at `/<id>/` when the id is not a shard's: the page holds no data, board.js reads it
// from `/_c/<id>/board` with the browser's key, and frames the review pages of this same origin.
async function serveBoardPage(env: Env, url: URL): Promise<Response> {
	const [, id = '', ...rest] = url.pathname.split('/');
	if (!isValidId(id)) return notFound();
	const board = await getBoard(env.MOCKS, id);
	if (!board || !isBoardLive(board)) return notFound();
	if (rest.length === 0) {
		return new Response(null, { status: 301, headers: { ...PUBLIC_HEADERS, Location: `/${id}/` } });
	}
	if (rest.join('/') !== '') return notFound();
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>webshard</title>
<link rel="icon" type="image/svg+xml" href="/_c/favicon.svg">
<link rel="preload" href="/_c/sora.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/_c/board.css">
<script src="/_c/board.js" defer></script>
</head>
<body>
<main id="board" data-id="${id}"></main>
</body>
</html>`;
	return new Response(html, {
		headers: {
			...PUBLIC_HEADERS,
			'Content-Type': 'text/html; charset=utf-8',
			'Cache-Control': 'private, no-cache',
			'Content-Security-Policy': [
				"default-src 'none'",
				"script-src 'self'",
				"style-src 'self'",
				"font-src 'self'",
				`connect-src 'self' ${origins(env).app.replace(/^http/, 'ws')}`,
				"img-src 'self' data:",
				// Its frames are review pages of this origin, which frame the shards themselves.
				"frame-src 'self'",
				"base-uri 'none'",
				"form-action 'none'",
				"frame-ancestors 'none'",
			].join('; '),
		},
	});
}

// The frame script goes at the end of every HTML page: the file in R2 stays as uploaded.
// Content after `</html>` still ends up in the body, so pages without a `<body>` tag get it too.
// The ETag differs from the file's, so a copy cached before the script existed is not current.
/** A file of a mock on its own origin, the one whose label matches the id in the path. */
export async function serveMockFile(
	request: Request,
	env: Env,
	url: URL,
	o: Origins,
	label: string,
): Promise<Response> {
	const r = await resolve(env, url, label);
	if (!r) return notFound();
	if (r.kind === 'redirect') return redirect(r.status, r.location);

	const headers = new Headers(PUBLIC_HEADERS);
	// Only the review page may frame a mock: another site cannot dress it up as its own.
	headers.set('Content-Security-Policy', `frame-ancestors ${o.app}`);
	// Revalidated on every load: a mock is re-uploaded while it is being reviewed.
	headers.set('Cache-Control', 'private, no-cache');

	if (!isHtml(r.path)) {
		const obj = await getFile(env.MOCKS, r.id, locate(r.version, r.path), r.path, request.headers);
		if (!obj) return notFound();
		obj.writeHttpMetadata(headers);
		headers.set('ETag', obj.httpEtag);
		if (!('body' in obj)) return new Response(null, { status: 304, headers });
		return new Response(request.method === 'HEAD' ? null : obj.body, { headers });
	}

	const obj = await getFile(env.MOCKS, r.id, locate(r.version, r.path), r.path);
	if (!obj) return notFound();
	obj.writeHttpMetadata(headers);
	// The script carries whether comments are on and what it shows: neither may get a 304 from
	// a copy that said otherwise.
	// The appended script names the version or proposal on show: a page unchanged between two
	// versions has the same bytes, so the ETag must carry the version too, or the browser keeps
	// the copy that says the older one.
	const shown =
		r.proposal === null ? `v${r.version.n}` : `p${r.proposal}r${(r.version as Proposal).rev}`;
	const etag = `"${obj.etag}-f${r.comments ? 1 : 0}-${shown}"`;
	headers.set('ETag', etag);
	if (request.headers.get('If-None-Match') === etag || request.method === 'HEAD') {
		await obj.body.cancel();
		return new Response(null, { status: request.method === 'HEAD' ? 200 : 304, headers });
	}
	const script =
		`<script src="/_webshard/frame.js" defer data-webshard-id="${r.ref}" ` +
		`data-webshard-version="${r.proposal === null ? r.version.n : (r.version as Proposal).base}" ` +
		`data-webshard-proposal="${r.proposal ?? ''}" data-webshard-page="${escapeAttr(r.path)}" ` +
		`data-webshard-comments="${r.comments ? '1' : ''}" data-webshard-app="${escapeAttr(o.app)}"></script>`;
	return new HTMLRewriter()
		.onDocument({ end: (end) => void end.append(script, { html: true }) })
		.transform(new Response(obj.body, { headers }));
}

/** The root of the app origin: the home page, in the reader's language. */
export function serveHomePage(request: Request): Response {
	return new Response(homePage(language(request)), {
		headers: {
			...PUBLIC_HEADERS,
			'Content-Type': 'text/html; charset=utf-8',
			'Content-Security-Policy': PAGE_CSP,
			'Cache-Control': 'private, no-cache',
			Vary: 'Accept-Language',
		},
	});
}

// The page holds no data: everything it shows comes from /_api with the member key the browser
// got from an invite, so without one it has nothing to show but how to get in.
/** The management page at `/_app/`. */
export function serveAppPage(): Response {
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>webshard</title>
<link rel="icon" type="image/svg+xml" href="/_c/favicon.svg">
<link rel="preload" href="/_c/sora.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/_c/app.css">
<script src="/_c/app.js" defer></script>
</head>
<body>
<main id="app"></main>
</body>
</html>`;
	return new Response(html, {
		headers: {
			...PUBLIC_HEADERS,
			'Content-Type': 'text/html; charset=utf-8',
			'Cache-Control': 'private, no-cache',
			'Content-Security-Policy': [
				"default-src 'none'",
				"script-src 'self'",
				"style-src 'self'",
				"font-src 'self'",
				"connect-src 'self'",
				"img-src 'self' data:",
				"base-uri 'none'",
				"form-action 'none'",
				"frame-ancestors 'none'",
			].join('; '),
		},
	});
}

function isHtml(path: string): boolean {
	return contentType(path).startsWith('text/html');
}

function redirect(status: 301 | 302, location: string): Response {
	return new Response(null, { status, headers: { ...PUBLIC_HEADERS, Location: location } });
}

function escapeAttr(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
