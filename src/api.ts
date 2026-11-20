// The `/_api` routes, all behind the bearer token. Uploads are multipart: each file is a
// field named `file:<relative path>`, plus the optional `entry` (the page `/<id>/` opens,
// default `index.html`), `label` and `ttl` (seconds, or `none`) fields.

import {
	type Manifest,
	type UploadFile,
	MAX_FILES,
	MAX_TOTAL_BYTES,
	getManifest,
	isLive,
	isValidId,
	isValidPath,
	latest,
	listManifests,
	newId,
	purge,
	putManifest,
	writeVersion,
} from './mocks';
import { migrateToVersions } from './migrate';

const MIN_TTL = 60;
const MAX_TTL = 5 * 365 * 24 * 3600;
const MAX_LABEL = 200;

class BadRequest extends Error {}

export async function isAuthorized(request: Request, token: string | undefined): Promise<boolean> {
	if (!token) return false;
	const header = request.headers.get('Authorization') ?? '';
	if (!header.startsWith('Bearer ')) return false;
	// Digests have the same length, so the comparison leaks neither content nor length.
	const enc = new TextEncoder();
	const [a, b] = await Promise.all([
		crypto.subtle.digest('SHA-256', enc.encode(header.slice(7))),
		crypto.subtle.digest('SHA-256', enc.encode(token)),
	]);
	return crypto.subtle.timingSafeEqual(a, b);
}

export async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
	if (!env.UPLOAD_TOKEN) return json({ error: 'UPLOAD_TOKEN is not configured' }, 503);
	if (!(await isAuthorized(request, env.UPLOAD_TOKEN))) {
		return json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
	}
	try {
		return await route(request, env, url);
	} catch (e) {
		if (e instanceof BadRequest) return json({ error: e.message }, 400);
		throw e;
	}
}

async function route(request: Request, env: Env, url: URL): Promise<Response> {
	const parts = url.pathname.split('/').filter(Boolean); // ["_api", "mocks", id?]
	if (parts[1] === 'migrate-versions' && parts.length === 2) {
		if (request.method !== 'POST') return methodNotAllowed('POST');
		return json(await migrateToVersions(env.MOCKS));
	}
	if (parts[1] !== 'mocks' || parts.length > 3) return json({ error: 'not found' }, 404);
	const bucket = env.MOCKS;

	if (parts.length === 2) {
		if (request.method === 'GET') {
			const all = url.searchParams.get('all') === '1';
			const now = new Date();
			const mocks = (await listManifests(bucket)).filter((m) => all || isLive(m, now));
			return json({ mocks: mocks.map((m) => view(m, url, now)) });
		}
		if (request.method === 'POST') {
			const { files, entry, label, ttl } = await readUpload(request);
			const now = new Date();
			const m: Manifest = {
				id: newId(),
				label: label ?? '',
				versions: [{ n: 1, entry, files: files.map((f) => f.path), createdAt: now.toISOString() }],
				createdAt: now.toISOString(),
				updatedAt: now.toISOString(),
				expiresAt: ttl === undefined || ttl === null ? null : expiry(now, ttl),
				deletedAt: null,
			};
			await writeVersion(bucket, m, files);
			return json(view(m, url, now), 201);
		}
		return methodNotAllowed('GET, POST');
	}

	const id = parts[2];
	const current = isValidId(id) ? await getManifest(bucket, id) : null;
	if (!current) return json({ error: 'not found' }, 404);
	const now = new Date();

	switch (request.method) {
		case 'GET':
			return json(view(current, url, now));
		case 'PUT': {
			if (current.deletedAt) return json({ error: 'deleted' }, 410);
			const { files, entry, label, ttl } = await readUpload(request);
			const version = {
				n: latest(current).n + 1,
				entry,
				files: files.map((f) => f.path),
				createdAt: now.toISOString(),
			};
			const next: Manifest = {
				...current,
				label: label ?? current.label,
				versions: [...current.versions, version],
				updatedAt: now.toISOString(),
				expiresAt: ttl === undefined ? current.expiresAt : ttl === null ? null : expiry(now, ttl),
			};
			await writeVersion(bucket, next, files);
			return json(view(next, url, now));
		}
		case 'PATCH': {
			const body = await readJson(request);
			const next: Manifest = { ...current, updatedAt: now.toISOString() };
			if ('label' in body) next.label = parseLabel(body.label) ?? '';
			if ('ttl' in body) {
				const ttl = parseTtl(body.ttl);
				next.expiresAt = ttl === null || ttl === undefined ? null : expiry(now, ttl);
			}
			if (body.restore === true) next.deletedAt = null;
			await putManifest(bucket, next);
			return json(view(next, url, now));
		}
		case 'DELETE': {
			if (url.searchParams.get('purge') === '1') {
				await purge(bucket, current.id);
				return new Response(null, { status: 204 });
			}
			const next: Manifest = { ...current, deletedAt: current.deletedAt ?? now.toISOString() };
			await putManifest(bucket, next);
			return json(view(next, url, now));
		}
		default:
			return methodNotAllowed('GET, PUT, PATCH, DELETE');
	}
}

async function readUpload(request: Request) {
	const type = request.headers.get('Content-Type') ?? '';
	if (!type.startsWith('multipart/form-data')) throw new BadRequest('expected multipart/form-data');
	const form = await request.formData();
	const files: UploadFile[] = [];
	let total = 0;
	for (const [name, value] of form.entries()) {
		if (!name.startsWith('file:')) continue;
		const path = name.slice(5);
		if (!isValidPath(path)) throw new BadRequest(`invalid path: ${path}`);
		if (typeof value === 'string') throw new BadRequest(`not a file: ${path}`);
		if (files.some((f) => f.path === path)) throw new BadRequest(`duplicate path: ${path}`);
		const body = await value.arrayBuffer();
		total += body.byteLength;
		files.push({ path, body });
	}
	if (files.length === 0) throw new BadRequest('no files');
	if (files.length > MAX_FILES) throw new BadRequest(`more than ${MAX_FILES} files`);
	if (total > MAX_TOTAL_BYTES) throw new BadRequest(`more than ${MAX_TOTAL_BYTES} bytes`);
	const entry = form.get('entry') ?? 'index.html';
	if (
		typeof entry !== 'string' ||
		!/\.html?$/i.test(entry) ||
		!files.some((f) => f.path === entry)
	) {
		throw new BadRequest(`entry page is missing: ${String(entry)}`);
	}
	const ttlField = form.get('ttl');
	return {
		files,
		entry,
		label: parseLabel(form.get('label') ?? undefined),
		ttl: ttlField === null ? undefined : parseTtl(ttlField === 'none' ? null : Number(ttlField)),
	};
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
	try {
		const body = await request.json();
		if (body && typeof body === 'object' && !Array.isArray(body))
			return body as Record<string, unknown>;
	} catch {
		throw new BadRequest('invalid JSON body');
	}
	throw new BadRequest('expected a JSON object');
}

function parseLabel(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'string' || value.length > MAX_LABEL) throw new BadRequest('invalid label');
	return value;
}

// `null` clears the expiry, a number of seconds sets it from now.
function parseTtl(value: unknown): number | null | undefined {
	if (value === undefined) return undefined;
	if (value === null) return null;
	if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_TTL || value > MAX_TTL) {
		throw new BadRequest(`ttl must be whole seconds between ${MIN_TTL} and ${MAX_TTL}, or none`);
	}
	return value;
}

function expiry(now: Date, ttl: number): string {
	return new Date(now.getTime() + ttl * 1000).toISOString();
}

// The mock as the CLI sees it: `entry` and `files` are those of the version `/<id>/` serves.
function view(m: Manifest, url: URL, now: Date) {
	const { n, entry, files } = latest(m);
	return {
		...m,
		version: n,
		entry,
		files,
		url: `${url.origin}/${m.id}/`,
		live: isLive(m, now),
	};
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function methodNotAllowed(allow: string): Response {
	return json({ error: 'method not allowed' }, 405, { Allow: allow });
}
