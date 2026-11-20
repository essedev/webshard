// Responses shared by the public routes, the comments routes and the API.

/** Thrown on bad input anywhere in the Worker: the message goes back as a JSON 400. */
export class BadRequest extends Error {}

/** Thrown when the caller's identity may not make a write: a JSON 403. */
export class Forbidden extends Error {}

// On every public response: the link is the only secret, so it must not travel in a Referer
// to the fonts or CDNs a mock loads, and search engines must not keep it.
/** The headers every public response carries. */
export const PUBLIC_HEADERS = {
	'X-Robots-Tag': 'noindex, nofollow, noarchive',
	'Referrer-Policy': 'no-referrer',
	'X-Content-Type-Options': 'nosniff',
};

/** The one 404 for everything that is not served, identical in every case. */
export function notFound(): Response {
	return new Response('Not found', {
		status: 404,
		headers: {
			...PUBLIC_HEADERS,
			'Content-Type': 'text/plain; charset=utf-8',
			'Cache-Control': 'no-store',
		},
	});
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

/** BadRequest and Forbidden as JSON errors; anything else propagates to the Workers logs. */
export async function withErrors(handler: () => Promise<Response>): Promise<Response> {
	try {
		return await handler();
	} catch (e) {
		if (e instanceof BadRequest) return json({ error: e.message }, 400);
		if (e instanceof Forbidden) return json({ error: e.message }, 403);
		throw e;
	}
}
