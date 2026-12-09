// Who may call `/mcp`, on the app origin. Two ways in, both ending at a member of the team:
// - a bearer that `/_api` takes, the owner's UPLOAD_TOKEN or a member key, which Claude Code
//   sends in a header;
// - an OAuth access token, for claude.ai, Claude Desktop and mobile, whose connectors cannot
//   carry a key. The consent page at `/authorize` reads the member key the browser already holds
//   from the management page, and the grant keeps that key, encrypted with a key the token wraps.
// Each request turns the key back into the member, so removing them or revoking that browser's
// key stops the token at once. The provider's records live in OAUTH_KV.

import {
	AuthorizationError,
	CimdFetchError,
	OAuthAuthorizationServer,
	OAuthResourceServer,
	insufficientScope,
} from '@cloudflare/workers-oauth-provider';
import { actorByKey, authenticate } from './api';
import { PUBLIC_HEADERS, json, methodNotAllowed, readJson, BadRequest } from './http';
import { serveMcp } from './mcp';
import { origins } from './origins';
import type { Actor } from './team';

// The one scope: a token acts as its member in everything the MCP tools do.
const SCOPE = 'shards';

const PATHS = new Set([
	'/mcp',
	'/authorize',
	'/oauth/token',
	'/oauth/register',
	'/.well-known/oauth-authorization-server',
	'/.well-known/oauth-protected-resource',
	'/.well-known/oauth-protected-resource/mcp',
]);

/** Whether a path of the app origin belongs to the MCP server or its OAuth endpoints. */
export function isOAuthPath(pathname: string): boolean {
	return PATHS.has(pathname);
}

interface GrantProps {
	key: string;
}

interface Servers {
	auth: OAuthAuthorizationServer<Env>;
	resource: OAuthResourceServer<Env, { actor: Actor }>;
}

// Built once per isolate and APP_ORIGIN: the provider checks its options at construction.
const built = new Map<string, Servers>();

function servers(env: Env): Servers {
	const app = origins(env).app;
	const cached = built.get(app);
	if (cached) return cached;
	const resource = `${app}/mcp`;
	const auth = new OAuthAuthorizationServer<Env>({
		issuer: app,
		resources: [resource],
		scopesSupported: [SCOPE],
		// A client names itself by the URL of its metadata document (claude.ai does), or registers
		// (RFC 7591) when it cannot.
		clientIdMetadataDocumentEnabled: true,
		clientRegistrationEndpoint: '/oauth/register',
		// A connector in use keeps working; one left idle for a month signs in again.
		refreshTokenIdleTTL: 30 * 24 * 3600,
	});
	const server = new OAuthResourceServer<Env, { actor: Actor }>({
		resourceMetadata: {
			resource,
			authorization_servers: [app],
			resource_name: 'webshard',
		},
		requiredScopes: [SCOPE],
		validateToken: (env, request) => async (resource, token) => {
			// A key or the owner's token, exactly as `/_api` takes them. Neither has the colons of
			// the provider's tokens, so the two kinds never meet.
			const direct = await authenticate(request, env);
			if (direct) return { props: { actor: direct }, audience: resource, scope: [SCOPE] };
			const granted = await auth.validateToken<GrantProps>(resource, token, env);
			if (!granted) return null;
			const actor = await actorByKey(env.DB, granted.props.key);
			if (!actor) return null;
			return { ...granted, props: { actor } };
		},
		handler: {
			fetch(request, env, ctx) {
				if (!ctx.auth.scope.includes(SCOPE)) return insufficientScope(ctx.auth, [SCOPE]);
				return serveMcp(request, env, ctx, ctx.props.actor);
			},
		},
	});
	const made = { auth, resource: server };
	built.set(app, made);
	return made;
}

/** Answers `/mcp`, the consent page and the OAuth endpoints of the provider. */
export async function handleOAuth(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	url: URL,
): Promise<Response> {
	const { auth, resource } = servers(env);
	if (url.pathname === '/authorize') {
		if (request.method === 'GET') return consentPage(request, env, auth);
		if (request.method === 'POST') return decide(request, env, auth);
		return methodNotAllowed('GET, POST');
	}
	if (url.pathname === '/mcp' || url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
		return resource.fetch(request, env, ctx);
	}
	return auth.fetch(request, env, ctx);
}

// The page holds no data of the team: authorize.js reads the browser's member key and asks
// `/_api/me` whose it is. What the server puts in it describes the client asking, and comes from
// that client's own registration, so all of it is escaped.
async function consentPage(
	request: Request,
	env: Env,
	auth: OAuthAuthorizationServer<Env>,
): Promise<Response> {
	const oauth = auth.getOAuthApi(env);
	let attrs: Record<string, string>;
	let headers = new Headers();
	try {
		const authRequest = await oauth.parseAuthRequest(request);
		const details = await oauth.describeConsent(authRequest);
		const consent = await oauth.beginConsent(authRequest);
		headers = consent.headers;
		attrs = {
			handle: consent.handle,
			client: details.clientName,
			verified: details.clientDomain ?? '',
			redirect: details.redirectHost,
			loopback: details.redirectIsLoopback ? '1' : '',
		};
	} catch (e) {
		// A redirect back is safe only to a client and redirect URI the provider validated.
		if (e instanceof AuthorizationError && e.redirectTo) {
			return new Response(null, { status: 302, headers: { Location: e.redirectTo } });
		}
		if (!(e instanceof AuthorizationError) && !(e instanceof CimdFetchError)) throw e;
		attrs = { error: e instanceof AuthorizationError ? e.description : 'client' };
	}
	const data = Object.entries(attrs)
		.map(([k, v]) => ` data-${k}="${escape(v)}"`)
		.join('');
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>webshard</title>
<link rel="icon" type="image/svg+xml" href="/_c/favicon.svg">
<link rel="preload" href="/_c/sora.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/_c/authorize.css">
<script src="/_c/authorize.js" defer></script>
</head>
<body>
<main id="authorize"${data}></main>
</body>
</html>`;
	for (const [k, v] of Object.entries(PUBLIC_HEADERS)) headers.set(k, v);
	headers.set('Content-Type', 'text/html; charset=utf-8');
	headers.set('Cache-Control', 'no-store');
	// The page that sees the member key runs only its own script and talks only to its origin,
	// like `/_app/`; the provider's own header already forbids framing it.
	headers.set(
		'Content-Security-Policy',
		[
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
	);
	return new Response(html, { status: 'error' in attrs ? 400 : 200, headers });
}

// The decision comes as JSON from the page's script, so another site cannot post it without a
// preflight; the handle works once, in the browser the page was opened in, and approving takes
// the member key, which only a page of this origin can read.
async function decide(
	request: Request,
	env: Env,
	auth: OAuthAuthorizationServer<Env>,
): Promise<Response> {
	if (!(request.headers.get('Content-Type') ?? '').startsWith('application/json')) {
		return json({ error: 'expected application/json' }, 415);
	}
	const oauth = auth.getOAuthApi(env);
	let body: Record<string, unknown>;
	try {
		body = await readJson(request);
	} catch (e) {
		if (e instanceof BadRequest) return json({ error: e.message }, 400);
		throw e;
	}
	const handle = typeof body.handle === 'string' ? body.handle : '';
	try {
		if (body.decision === 'deny') {
			const denied = await oauth.denyConsent(request, handle);
			return answer({ redirectTo: denied.redirectTo }, denied.headers);
		}
		if (body.decision !== 'approve')
			return json({ error: 'decision must be approve or deny' }, 400);
		const key = typeof body.key === 'string' ? body.key : '';
		const actor = await actorByKey(env.DB, key);
		if (!actor?.member) return json({ error: 'key' }, 403);
		const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE] });
		const { redirectTo } = await oauth.completeAuthorization({
			request: approved.request,
			userId: actor.member.id,
			metadata: { name: actor.member.name },
			scope: approved.request.scope,
			props: { key } satisfies GrantProps,
		});
		return answer({ redirectTo }, approved.headers);
	} catch (e) {
		if (e instanceof AuthorizationError) return json({ error: 'expired' }, 400);
		throw e;
	}
}

function answer(body: unknown, headers: Headers): Response {
	const out = new Headers(headers);
	out.delete('Location');
	out.set('Content-Type', 'application/json');
	out.set('Cache-Control', 'no-store');
	return new Response(JSON.stringify(body), { headers: out });
}

function escape(value: string): string {
	return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
