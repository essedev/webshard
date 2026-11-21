// The `/_api` routes, behind a bearer: the owner's UPLOAD_TOKEN or a member's key. Members do
// everything on mocks; the owner also manages the team, purges and migrates. Every change is
// written to the activity log with its author. Uploads are multipart: each file is a field named
// `file:<relative path>`, plus the optional `entry` (the page `/<id>/` opens, default
// `index.html`), `label` and `ttl` (seconds, or `none`) fields. Under a mock, its comments and
// the guests invited to it.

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
import { signal } from './live';
import { origins } from './origins';
import {
	createReviewer,
	deleteComment,
	listComments,
	listReviewers,
	purgeComments,
	revokeReviewer,
} from './comments';
import { BadRequest, Forbidden, json, methodNotAllowed, readJson, withErrors } from './http';
import {
	type Actor,
	addMember,
	createInvite,
	listActivity,
	listMembers,
	actorName,
	log,
	memberByKey,
	ownerMember,
	removeMember,
} from './team';

const MIN_TTL = 60;
const MAX_TTL = 5 * 365 * 24 * 3600;
const MAX_LABEL = 200;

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

export async function handleApi(
	request: Request,
	env: Env,
	url: URL,
	ctx: ExecutionContext,
): Promise<Response> {
	if (!env.UPLOAD_TOKEN) return json({ error: 'UPLOAD_TOKEN is not configured' }, 503);
	const actor = await authenticate(request, env);
	if (!actor) return json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
	return withErrors(() => route(request, env, url, actor, ctx));
}

// A member whose record says owner (the owner's own devices) counts as the owner.
async function authenticate(request: Request, env: Env): Promise<Actor | null> {
	if (await isAuthorized(request, env.UPLOAD_TOKEN)) {
		return { kind: 'owner', member: await ownerMember(env.DB) };
	}
	const header = request.headers.get('Authorization') ?? '';
	const key = header.startsWith('Bearer ') ? header.slice(7) : '';
	if (!/^[0-9A-Za-z]{22,64}$/.test(key)) return null;
	const member = await memberByKey(env.DB, key);
	if (!member || member === 'revoked') return null;
	return member.role === 'owner' ? { kind: 'owner', member } : { kind: 'member', member };
}

function ownerOnly(actor: Actor): void {
	if (actor.kind !== 'owner') throw new Forbidden('only the owner can do this');
}

async function route(
	request: Request,
	env: Env,
	url: URL,
	actor: Actor,
	ctx: ExecutionContext,
): Promise<Response> {
	const app = origins(env).app;
	// ["_api", "mocks", id?, "comments" | "reviewers", item?]
	const parts = url.pathname.split('/').filter(Boolean);
	if (parts[1] === 'migrate-versions' && parts.length === 2) {
		ownerOnly(actor);
		if (request.method !== 'POST') return methodNotAllowed('POST');
		return json(await migrateToVersions(env.MOCKS));
	}
	if (parts[1] === 'team') return routeTeam(request, env, actor, parts[2], parts[3]);
	if (parts[1] === 'me' && parts.length === 2) {
		if (request.method !== 'GET') return methodNotAllowed('GET');
		return json({ name: actorName(actor), role: actor.kind });
	}
	if (parts[1] === 'activity' && parts.length === 2) {
		if (request.method !== 'GET') return methodNotAllowed('GET');
		const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 50) || 50, 1), 500);
		return json({
			activity: await listActivity(env.DB, {
				limit,
				mockId: url.searchParams.get('mock'),
				before: url.searchParams.get('before'),
			}),
		});
	}
	if (parts[1] !== 'mocks' || parts.length > 5) return json({ error: 'not found' }, 404);
	const bucket = env.MOCKS;

	if (parts.length === 2) {
		if (request.method === 'GET') {
			const all = url.searchParams.get('all') === '1';
			const now = new Date();
			const mocks = (await listManifests(bucket)).filter((m) => all || isLive(m, now));
			const open = await openThreads(env.DB);
			return json({
				mocks: mocks.map((m) => ({ ...view(m, app, now), open: open.get(m.id) ?? 0 })),
			});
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
			await log(env.DB, actor, 'mock.create', m.id, { label: m.label });
			return json(view(m, app, now), 201);
		}
		return methodNotAllowed('GET, POST');
	}

	const id = parts[2];
	const current = isValidId(id) ? await getManifest(bucket, id) : null;
	if (!current) return json({ error: 'not found' }, 404);
	if (parts.length > 3) {
		return routeReview(request, env, ctx, actor, current, parts[3], parts[4]);
	}
	const now = new Date();

	switch (request.method) {
		case 'GET': {
			const open = await openThreads(env.DB, current.id);
			return json({ ...view(current, app, now), open: open.get(current.id) ?? 0 });
		}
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
			await log(env.DB, actor, 'mock.push', current.id, { version: version.n });
			// Pages open on the mock learn there is a newer version.
			signal(env, ctx, current.id);
			return json(view(next, app, now));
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
			if ('comments' in body) {
				if (typeof body.comments !== 'boolean') throw new BadRequest('comments must be a boolean');
				next.comments = body.comments;
			}
			await putManifest(bucket, next);
			const changed = Object.fromEntries(
				['label', 'ttl', 'restore', 'comments']
					.filter((k) => k in body)
					.map((k) => [k, k === 'ttl' ? next.expiresAt : body[k]]),
			);
			await log(env.DB, actor, 'mock.update', current.id, changed);
			signal(env, ctx, current.id);
			return json(view(next, app, now));
		}
		case 'DELETE': {
			if (url.searchParams.get('purge') === '1') {
				ownerOnly(actor);
				await purge(bucket, current.id);
				await purgeComments(env.DB, current.id);
				await log(env.DB, actor, 'mock.purge', current.id, { label: current.label });
				return new Response(null, { status: 204 });
			}
			const next: Manifest = { ...current, deletedAt: current.deletedAt ?? now.toISOString() };
			await putManifest(bucket, next);
			await log(env.DB, actor, 'mock.remove', current.id);
			return json(view(next, app, now));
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

// Comments are read in full by the owner (the CLI prints them for the agent that applies the
// feedback) and deleted as moderation; a reviewer gets a personal link, and inviting someone
// turns comments on, since that is what the link is for.
async function routeReview(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	m: Manifest,
	resource: string,
	item: string | undefined,
): Promise<Response> {
	if (resource === 'comments') {
		if (item === undefined) {
			if (request.method !== 'GET') return methodNotAllowed('GET');
			return json({
				comments: await listComments(env.DB, m.id, { kind: 'all' }),
				versions: m.versions.map((v) => ({ n: v.n, createdAt: v.createdAt })),
			});
		}
		if (request.method !== 'DELETE') return methodNotAllowed('DELETE');
		if (!(await deleteComment(env.DB, m.id, item, 'owner'))) {
			return json({ error: 'not found' }, 404);
		}
		await log(env.DB, actor, 'comment.delete', m.id, { comment: item });
		signal(env, ctx, m.id);
		return new Response(null, { status: 204 });
	}
	if (resource === 'reviewers') {
		if (item === undefined) {
			if (request.method === 'GET') return json({ reviewers: await listReviewers(env.DB, m.id) });
			if (request.method !== 'POST') return methodNotAllowed('GET, POST');
			if (m.deletedAt) return json({ error: 'deleted' }, 410);
			const { reviewer, key } = await createReviewer(env.DB, m.id, await readJson(request));
			if (!m.comments) await putManifest(env.MOCKS, { ...m, comments: true });
			await log(env.DB, actor, 'guest.invite', m.id, { name: reviewer.name });
			return json({ ...reviewer, url: `${origins(env).app}/${m.id}/#r=${key}` }, 201);
		}
		if (request.method !== 'DELETE') return methodNotAllowed('DELETE');
		const reviewer = await revokeReviewer(env.DB, m.id, item);
		if (!reviewer) return json({ error: 'not found' }, 404);
		await log(env.DB, actor, 'guest.revoke', m.id, { name: reviewer.name });
		return json(reviewer);
	}
	return json({ error: 'not found' }, 404);
}

// The team: anyone on it reads the list; the owner adds, removes and invites. `me` is the caller:
// a member asks for an invite for another device of their own, and the owner, the first time,
// gets the member record that gives them a name in the browser.
async function routeTeam(
	request: Request,
	env: Env,
	actor: Actor,
	item: string | undefined,
	sub: string | undefined,
): Promise<Response> {
	const app = origins(env).app;
	const inviteUrl = (code: string) => `${app}/_app/#i=${code}`;
	if (item === undefined) {
		if (request.method === 'GET') return json({ members: await listMembers(env.DB) });
		if (request.method !== 'POST') return methodNotAllowed('GET, POST');
		ownerOnly(actor);
		const member = await addMember(env.DB, (await readJson(request)).name);
		const invite = await createInvite(env.DB, member.id);
		await log(env.DB, actor, 'team.add', null, { name: member.name });
		return json({ member, ...invite, url: inviteUrl(invite.code) }, 201);
	}
	if (sub === 'invites') {
		if (request.method !== 'POST') return methodNotAllowed('POST');
		let memberId = item;
		if (item === 'me') {
			let me = actor.member;
			if (!me) {
				ownerOnly(actor);
				const body = await readJson(request);
				me = await addMember(env.DB, body.name ?? 'owner', 'owner');
			}
			memberId = me.id;
		} else ownerOnly(actor);
		const target = (await listMembers(env.DB)).find((x) => x.id === memberId);
		if (!target) return json({ error: 'not found' }, 404);
		const invite = await createInvite(env.DB, target.id);
		await log(env.DB, actor, 'team.invite', null, { name: target.name });
		return json({ ...invite, url: inviteUrl(invite.code) }, 201);
	}
	if (sub !== undefined) return json({ error: 'not found' }, 404);
	if (request.method !== 'DELETE') return methodNotAllowed('DELETE');
	ownerOnly(actor);
	const removed = await removeMember(env.DB, item);
	if (!removed) return json({ error: 'not found' }, 404);
	await log(env.DB, actor, 'team.remove', null, { name: removed.name });
	return json(removed);
}

// Threads still open, per mock: what the owner looks at first in the list. Team-only ones count:
// only the team reads the API.
async function openThreads(db: D1Database, mockId?: string): Promise<Map<string, number>> {
	const { results } = await db
		.prepare(
			`SELECT mock_id, COUNT(*) AS n FROM comments WHERE parent_id IS NULL
			 AND resolved_at IS NULL AND deleted_at IS NULL ${mockId ? 'AND mock_id = ?' : ''}
			 GROUP BY mock_id`,
		)
		.bind(...(mockId ? [mockId] : []))
		.all<{ mock_id: string; n: number }>();
	return new Map(results.map((r) => [r.mock_id, r.n]));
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
function view(m: Manifest, app: string, now: Date) {
	const { n, entry, files } = latest(m);
	return {
		...m,
		version: n,
		comments: m.comments ?? false,
		entry,
		files,
		url: `${app}/${m.id}/`,
		live: isLive(m, now),
	};
}
