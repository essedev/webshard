// Responses shared by the public routes, the comments routes and the API.

import { type Lang, PAGE_CSP, notFoundPage } from './pages';

/** Thrown on bad input anywhere in the Worker: the message goes back as a JSON 400. */
export class BadRequest extends Error {}

/** Thrown when the caller's identity may not make a write: a JSON 403. */
export class Forbidden extends Error {}

/** Thrown when a write would undo someone else's: a JSON 409 with what the caller needs to catch up. */
export class Conflict extends Error {
	detail: Record<string, unknown>;
	constructor(message: string, detail: Record<string, unknown> = {}) {
		super(message);
		this.detail = detail;
	}
}

// On every public response: the link is the only secret, so it must not travel in a Referer
// to the fonts or CDNs a mock loads, and search engines must not keep it.
/** The headers every public response carries. */
export const PUBLIC_HEADERS = {
	'X-Robots-Tag': 'noindex, nofollow, noarchive',
	'Referrer-Policy': 'no-referrer',
	'X-Content-Type-Options': 'nosniff',
};

// Every 404 is made here and marked, so the Worker's entry point can give it in the reader's
// language (index.ts): one place decides the language, and every reason for a 404 still gets the
// same body for the same request.
const notFounds = new WeakSet<Response>();

/** The one 404 for everything that is not served, identical in every case. */
export function notFound(lang: Lang = 'en'): Response {
	const res = new Response(notFoundPage(lang), {
		status: 404,
		headers: {
			...PUBLIC_HEADERS,
			'Content-Type': 'text/html; charset=utf-8',
			'Content-Security-Policy': PAGE_CSP,
			'Cache-Control': 'no-store',
		},
	});
	notFounds.add(res);
	return res;
}

/** Whether a response is the 404 of notFound(). */
export function isNotFound(res: Response): boolean {
	return notFounds.has(res);
}

/** A JSON response that no cache keeps. */
export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

/** A 405 that lists the methods the route accepts. */
export function methodNotAllowed(allow: string): Response {
	return json({ error: 'method not allowed' }, 405, { Allow: allow });
}

/** The JSON object in a request body, or a BadRequest. */
export async function readJson(request: Request): Promise<Record<string, unknown>> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		throw new BadRequest('invalid JSON body');
	}
	if (body && typeof body === 'object' && !Array.isArray(body)) {
		return body as Record<string, unknown>;
	}
	throw new BadRequest('expected a JSON object');
}

/** BadRequest, Forbidden and Conflict as JSON errors; anything else propagates to the Workers logs. */
export async function withErrors(handler: () => Promise<Response>): Promise<Response> {
	try {
		return await handler();
	} catch (e) {
		if (e instanceof BadRequest) return json({ error: e.message }, 400);
		if (e instanceof Forbidden) return json({ error: e.message }, 403);
		if (e instanceof Conflict) return json({ error: e.message, ...e.detail }, 409);
		throw e;
	}
}
