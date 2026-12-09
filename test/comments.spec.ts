import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { notFoundPage } from '../src/pages';
import { getManifest, newId } from '../src/mocks';

const BASE = 'https://webshard.esse.dev';
const AUTH = { Authorization: 'Bearer test-token' };
const ANCHOR = { selector: 'body > h1', x: 0.5, y: 0.5, text: 'hi' };

type Comment = {
	id: string;
	parentId: string | null;
	deleted: boolean;
	version: number;
	page: string;
	body: string;
	author: { name: string; verified: boolean; role: string | null };
	mine: boolean;
	resolvedAt: string | null;
};

async function createMock(files: Record<string, string> = { 'index.html': '<h1>hi</h1>' }) {
	const f = new FormData();
	for (const [path, body] of Object.entries(files))
		f.append(`file:${path}`, new Blob([body]), path);
	const res = await SELF.fetch(`${BASE}/_api/mocks`, { method: 'POST', headers: AUTH, body: f });
	return ((await res.json()) as { id: string }).id;
}

// A file of a mock on its own origin, where the frame script is appended to pages.
async function mockFile(id: string, path = '', init?: RequestInit) {
	const label = (await getManifest(env.MOCKS, id))!.subdomain;
	return SELF.fetch(`https://${label}-webshard.esse.dev/${id}/${path}`, init);
}

async function api(method: string, path: string, body?: object) {
	return SELF.fetch(`${BASE}/_api/mocks${path}`, {
		method,
		headers: { ...AUTH, 'Content-Type': 'application/json' },
		body: body ? JSON.stringify(body) : undefined,
	});
}

function call(method: string, id: string, rest: string, key?: string, body?: object) {
	const headers: Record<string, string> = { 'Content-Type': 'application/json' };
	if (key) headers['X-Webshard-Key'] = key;
	return SELF.fetch(`${BASE}/_c/${id}/comments${rest}`, {
		method,
		headers,
		body: body ? JSON.stringify(body) : undefined,
	});
}

async function withComments() {
	const id = await createMock();
	await api('PATCH', `/${id}`, { comments: true });
	return id;
}

async function post(id: string, key: string, extra: object = {}) {
	return call('POST', id, '', key, {
		version: 1,
		page: 'index.html',
		anchor: ANCHOR,
		body: 'Bigger title',
		name: 'Anna',
		...extra,
	});
}

describe('comments switch', () => {
	it('keeps the routes and the bar off until comments are turned on', async () => {
		const id = await createMock();
		const res = await call('GET', id, '');
		expect(res.status).toBe(404);
		expect(await res.text()).toBe(notFoundPage('en'));
		expect(await (await SELF.fetch(`${BASE}/${id}/`)).text()).toContain('data-comments=""');
		expect(await (await mockFile(id)).text()).toContain('data-webshard-comments=""');

		await api('PATCH', `/${id}`, { comments: true });
		expect((await call('GET', id, '')).status).toBe(200);
		expect(await (await SELF.fetch(`${BASE}/${id}/`)).text()).toContain('data-comments="1"');
		const page = await (await mockFile(id)).text();
		expect(page).toContain('<h1>hi</h1>');
		expect(page).toContain('data-webshard-comments="1"');
	});

	it('changes the ETag of pages, not of other files, when comments are turned on', async () => {
		const id = await createMock({ 'index.html': '<p>x</p>', 'a.css': 'p{}' });
		const before = (await mockFile(id)).headers.get('ETag');
		const css = (await mockFile(id, 'a.css')).headers.get('ETag');
		await api('PATCH', `/${id}`, { comments: true });
		const after = await mockFile(id);
		await after.text();
		expect(after.headers.get('ETag')).not.toBe(before);
		const cached = await mockFile(id, '', {
			headers: { 'If-None-Match': after.headers.get('ETag')! },
		});
		expect(cached.status).toBe(304);
		expect((await mockFile(id, 'a.css')).headers.get('ETag')).toBe(css);
	});

	it('serves the script and the stylesheet of the review page', async () => {
		for (const [name, type] of [
			['review.js', 'javascript'],
			['review.css', 'text/css'],
		]) {
			const res = await SELF.fetch(`${BASE}/_c/${name}`);
			expect(res.status, name).toBe(200);
			expect(res.headers.get('Content-Type')).toContain(type);
			expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
		}
	});

	it('answers the same 404 for an unknown mock and a removed one', async () => {
		const id = await withComments();
		await api('DELETE', `/${id}`);
		for (const target of [id, newId(), 'nope']) {
			const res = await call('GET', target, '');
			expect(res.status, target).toBe(404);
			expect(await res.text()).toBe(notFoundPage('en'));
		}
	});
});

describe('browser identity', () => {
	it('lets a browser key write, edit and delete its own comments only', async () => {
		const id = await withComments();
		const anna = newId();
		const bruno = newId();
		const res = await post(id, anna);
		expect(res.status).toBe(201);
		const c = (await res.json()) as Comment;
		expect(c.author).toEqual({ name: 'Anna', verified: false, role: null });
		expect(c.mine).toBe(true);

		const list = (await (await call('GET', id, '', bruno)).json()) as {
			comments: Comment[];
			latest: number;
			me: unknown;
		};
		expect(list.latest).toBe(1);
		expect(list.me).toBeNull();
		expect(list.comments.map((x) => [x.id, x.mine])).toEqual([[c.id, false]]);

		expect((await call('PATCH', id, `/${c.id}`, bruno, { body: 'no' })).status).toBe(403);
		expect((await call('DELETE', id, `/${c.id}`, bruno)).status).toBe(403);
		const edited = await call('PATCH', id, `/${c.id}`, anna, { body: 'Much bigger' });
		expect(((await edited.json()) as Comment).body).toBe('Much bigger');

		expect((await call('PATCH', id, `/${c.id}`, bruno, { resolved: true })).status).toBe(403);
		const resolved = await call('PATCH', id, `/${c.id}`, anna, { resolved: true });
		expect(((await resolved.json()) as Comment).resolvedAt).not.toBeNull();

		expect((await call('DELETE', id, `/${c.id}`, anna)).status).toBe(204);
		const after = (await (await call('GET', id, '')).json()) as { comments: Comment[] };
		expect(after.comments).toEqual([]);
		const row = await env.DB.prepare('SELECT deleted_at FROM comments WHERE id = ?')
			.bind(c.id)
			.first<{ deleted_at: string | null }>();
		expect(row?.deleted_at).not.toBeNull();
	});

	it('rejects writes without a key and invalid input', async () => {
		const id = await withComments();
		const key = newId();
		expect((await call('POST', id, '', undefined, { body: 'x' })).status).toBe(403);
		const bad: [string, object][] = [
			['unknown version', { version: 2 }],
			['unknown page', { page: 'nope.html' }],
			['empty body', { body: '   ' }],
			['missing name', { name: '' }],
			['anchor not an object', { anchor: 'x' }],
			['anchor too large', { anchor: { text: 'x'.repeat(3000) } }],
		];
		for (const [name, extra] of bad) {
			expect((await post(id, key, extra)).status, name).toBe(400);
		}
		expect((await post(id, 'short')).status).toBe(400);
	});

	it('keeps the version a comment was written on', async () => {
		const id = await withComments();
		const f = new FormData();
		f.append('file:index.html', new Blob(['<h1>v2</h1>']), 'index.html');
		await SELF.fetch(`${BASE}/_api/mocks/${id}`, { method: 'PUT', headers: AUTH, body: f });
		await post(id, newId(), { version: 1 });
		await post(id, newId(), { version: 2 });
		const list = (await (await call('GET', id, '')).json()) as {
			comments: Comment[];
			latest: number;
		};
		expect(list.latest).toBe(2);
		expect(list.comments.map((c) => c.version)).toEqual([1, 2]);
		const pinned = await (await mockFile(id, '@1/')).text();
		expect(pinned).toContain('data-webshard-version="1"');
	});
});

describe('personal links', () => {
	it('invites a reviewer whose comments carry the verified name', async () => {
		const id = await createMock();
		const res = await api('POST', `/${id}/reviewers`, { name: 'Mario' });
		expect(res.status).toBe(201);
		const invite = (await res.json()) as { id: string; url: string };
		const key = invite.url.split('#r=')[1];
		expect(invite.url).toBe(`${BASE}/${id}/#r=${key}`);

		// Inviting turns comments on.
		const list = (await (await call('GET', id, '', key)).json()) as { me: unknown };
		expect(list.me).toEqual({ name: 'Mario', verified: true, role: 'reviewer' });

		const c = (await (await post(id, key, { name: 'Someone else' })).json()) as Comment;
		expect(c.author).toEqual({ name: 'Mario', verified: true, role: 'reviewer' });

		expect((await api('POST', `/${id}/reviewers`, { name: 'mario' })).status).toBe(400);

		const revoked = await api('DELETE', `/${id}/reviewers/${invite.id}`);
		expect(((await revoked.json()) as { revoked_at: string | null }).revoked_at).not.toBeNull();
		expect((await post(id, key)).status).toBe(403);
		const after = (await (await call('GET', id, '', key)).json()) as { me: unknown };
		expect(after.me).toEqual({ revoked: true });

		expect((await api('POST', `/${id}/reviewers`, { name: 'Mario' })).status).toBe(201);
	});

	it('lets the owner list and delete any comment, and purge everything', async () => {
		const id = await withComments();
		const c = (await (await post(id, newId())).json()) as Comment;
		await api('POST', `/${id}/reviewers`, { name: 'Owner', role: 'owner' });
		const listed = (await (await api('GET', `/${id}/comments`)).json()) as {
			comments: Comment[];
		};
		expect(listed.comments.map((x) => x.id)).toEqual([c.id]);
		expect((await api('DELETE', `/${id}/comments/${c.id}`)).status).toBe(204);

		await post(id, newId());
		expect((await api('DELETE', `/${id}?purge=1`)).status).toBe(204);
		const left = await env.DB.prepare(
			`SELECT (SELECT COUNT(*) FROM comments WHERE mock_id = ?1)
			 + (SELECT COUNT(*) FROM reviewers WHERE mock_id = ?1)
			 + (SELECT COUNT(*) FROM comment_events WHERE mock_id = ?1) AS n`,
		)
			.bind(id)
			.first<{ n: number }>();
		expect(left?.n).toBe(0);
	});
});

describe('replies', () => {
	async function thread() {
		const id = await withComments();
		const anna = newId();
		const bruno = newId();
		const root = (await (await post(id, anna)).json()) as Comment;
		const reply = async (key: string, body: object) =>
			call('POST', id, '', key, { body: 'Agreed', name: 'Bruno', ...body });
		return { id, anna, bruno, root, reply };
	}

	it('puts a reply on the point of the comment it answers', async () => {
		const { id, bruno, root, reply } = await thread();
		const res = await reply(bruno, { parent: root.id, version: 9, page: 'x.html' });
		expect(res.status).toBe(201);
		const r = (await res.json()) as Comment & { anchor: unknown };
		expect(r).toMatchObject({ parentId: root.id, version: 1, page: 'index.html', anchor: ANCHOR });
		const list = (await (await call('GET', id, '')).json()) as { comments: Comment[] };
		expect(list.comments.map((c) => [c.id, c.parentId])).toEqual([
			[root.id, null],
			[r.id, root.id],
		]);
	});

	it('keeps threads one level deep and resolves them on the first comment', async () => {
		const { id, anna, bruno, root, reply } = await thread();
		const r = (await (await reply(bruno, { parent: root.id })).json()) as Comment;
		expect((await reply(bruno, { parent: r.id })).status).toBe(400);
		expect((await reply(bruno, { parent: newId() })).status).toBe(400);
		expect((await call('PATCH', id, `/${r.id}`, bruno, { resolved: true })).status).toBe(400);
		expect((await call('PATCH', id, `/${root.id}`, anna, { resolved: true })).status).toBe(200);
	});

	it('leaves a placeholder for a deleted first comment while replies are live', async () => {
		const { id, anna, bruno, root, reply } = await thread();
		const r = (await (await reply(bruno, { parent: root.id })).json()) as Comment;
		expect((await call('DELETE', id, `/${root.id}`, anna)).status).toBe(204);

		const list = (await (await call('GET', id, '', anna)).json()) as { comments: Comment[] };
		expect(list.comments[0]).toMatchObject({
			id: root.id,
			deleted: true,
			body: '',
			mine: false,
			author: { name: '' },
		});
		expect((await call('PATCH', id, `/${root.id}`, anna, { body: 'back' })).status).toBe(400);
		expect((await call('PATCH', id, `/${root.id}`, anna, { resolved: true })).status).toBe(200);
		expect((await reply(anna, { parent: root.id })).status).toBe(201);

		const later = (await (await call('GET', id, '')).json()) as { comments: Comment[] };
		for (const c of later.comments.filter((c) => c.parentId)) {
			const key = c.id === r.id ? bruno : anna;
			expect((await call('DELETE', id, `/${c.id}`, key)).status).toBe(204);
		}
		const empty = (await (await call('GET', id, '')).json()) as { comments: Comment[] };
		expect(empty.comments).toEqual([]);
	});
});

describe('who resolves, and the history of a thread', () => {
	type Entry = {
		kind: string;
		commentId: string;
		reply: boolean;
		actor: string | null;
		verified: boolean;
		text?: string;
		version?: number | null;
		note?: string | null;
		restorable?: boolean;
	};

	async function history(id: string, thread: string, key?: string) {
		const res = await call('GET', id, `/${thread}/history`, key);
		expect(res.status).toBe(200);
		return ((await res.json()) as { history: Entry[] }).history;
	}

	it('lets the author or a verified name resolve a thread, never another plain link', async () => {
		const id = await withComments();
		const anna = newId();
		const bruno = newId();
		const root = (await (await post(id, anna)).json()) as Comment & { canResolve: boolean };
		expect(root.canResolve).toBe(true);
		const seen = (await (await call('GET', id, '', bruno)).json()) as {
			comments: (Comment & { canResolve: boolean })[];
		};
		expect(seen.comments[0].canResolve).toBe(false);
		expect((await call('PATCH', id, `/${root.id}`, bruno, { resolved: true })).status).toBe(403);

		const invite = (await (await api('POST', `/${id}/reviewers`, { name: 'Mario' })).json()) as {
			url: string;
		};
		const mario = invite.url.split('#r=')[1];
		const done = await call('PATCH', id, `/${root.id}`, mario, { resolved: true });
		expect(((await done.json()) as Comment & { resolution: { by: string } }).resolution.by).toBe(
			'Mario',
		);
		expect((await call('PATCH', id, `/${root.id}`, bruno, { resolved: false })).status).toBe(403);
	});

	it('keeps what an edit replaced and what a reopening undid', async () => {
		const id = await withComments();
		const anna = newId();
		const bruno = newId();
		const root = (await (await post(id, anna)).json()) as Comment;
		await call('PATCH', id, `/${root.id}`, anna, { body: 'Much bigger title' });
		await call('PATCH', id, `/${root.id}`, anna, { resolved: true, name: 'Anna' });
		await call('PATCH', id, `/${root.id}`, anna, { resolved: false, name: 'Anna' });

		const own = await history(id, root.id, anna);
		expect(own.map((e) => [e.kind, e.actor])).toEqual([
			['write', 'Anna'],
			['edit', 'Anna'],
			['resolve', 'Anna'],
			['reopen', 'Anna'],
		]);
		expect(own[1].text).toBe('Bigger title');

		const other = await history(id, root.id, bruno);
		expect(other.map((e) => e.kind)).toEqual(['write', 'edit', 'resolve', 'reopen']);
		expect(other[1].text).toBeUndefined();
		expect((await call('GET', id, `/${newId()}/history`, anna)).status).toBe(404);
	});

	it('hides a deleted comment from others and lets its author bring it back', async () => {
		const id = await withComments();
		const anna = newId();
		const bruno = newId();
		const root = (await (await post(id, anna)).json()) as Comment;
		const reply = (await (
			await call('POST', id, '', bruno, { parent: root.id, body: 'Agreed', name: 'Bruno' })
		).json()) as Comment;
		expect((await call('DELETE', id, `/${reply.id}`, bruno)).status).toBe(204);

		const seen = await history(id, root.id, anna);
		expect(seen.map((e) => [e.kind, e.actor])).toEqual([
			['write', 'Anna'],
			['delete', null],
		]);
		expect(seen[1].text).toBeUndefined();
		expect(seen[1].restorable).toBeUndefined();
		expect((await call('PATCH', id, `/${reply.id}`, anna, { deleted: false })).status).toBe(403);

		const own = await history(id, root.id, bruno);
		expect(own.map((e) => [e.kind, e.actor, e.text, e.restorable])).toEqual([
			['write', 'Anna', undefined, undefined],
			['write', 'Bruno', undefined, undefined],
			['delete', 'Bruno', 'Agreed', true],
		]);
		const back = await call('PATCH', id, `/${reply.id}`, bruno, { deleted: false });
		expect(back.status).toBe(200);
		const list = (await (await call('GET', id, '', anna)).json()) as { comments: Comment[] };
		expect(list.comments.map((c) => c.body)).toEqual(['Bigger title', 'Agreed']);
		expect((await history(id, root.id, anna)).map((e) => e.kind)).toEqual([
			'write',
			'write',
			'delete',
			'restore',
		]);
		expect((await call('PATCH', id, `/${reply.id}`, bruno, { deleted: true })).status).toBe(400);
	});

	it('lets the owner bring back a comment the owner deleted through the API', async () => {
		const id = await withComments();
		const anna = newId();
		const root = (await (await post(id, anna)).json()) as Comment;
		expect((await api('DELETE', `/${id}/comments/${root.id}`)).status).toBe(204);
		const invite = (await (
			await api('POST', `/${id}/reviewers`, { name: 'Owner', role: 'owner' })
		).json()) as { url: string };
		const owner = invite.url.split('#r=')[1];
		const seen = await history(id, root.id, owner);
		expect(seen.map((e) => [e.kind, e.actor, e.text, e.restorable])).toEqual([
			['write', 'Anna', undefined, undefined],
			['delete', 'owner', 'Bigger title', true],
		]);
		expect((await call('PATCH', id, `/${root.id}`, owner, { deleted: false })).status).toBe(200);
	});
});

describe('sending again', () => {
	it('writes a comment once for a request id, however many times it is sent', async () => {
		const id = await withComments();
		const anna = newId();
		const first = await post(id, anna, { requestId: 'req-123456' });
		expect(first.status).toBe(201);
		const again = await post(id, anna, { requestId: 'req-123456' });
		const a = (await first.json()) as Comment;
		const b = (await again.json()) as Comment;
		expect(b.id).toBe(a.id);
		const list = (await (await call('GET', id, '', anna)).json()) as { comments: Comment[] };
		expect(list.comments).toHaveLength(1);

		expect((await post(id, newId(), { requestId: 'req-123456' })).status).toBe(400);
		expect((await post(id, anna, { requestId: 'x' })).status).toBe(400);
		expect((await post(id, anna, { requestId: 'req-654321' })).status).toBe(201);
	});
});
