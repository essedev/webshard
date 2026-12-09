import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { newId } from '../src/mocks';
import { signature } from '../src/webhook';

const BASE = 'https://webshard.esse.dev';
const AUTH = { Authorization: 'Bearer test-token' };

type Comment = {
	id: string;
	number: number | null;
	parentId: string | null;
	resolvedAt: string | null;
	resolution: { by: string | null; version: number | null; note: string | null } | null;
	author: { name: string; verified: boolean; role: string | null };
};

function upload(method: string, path: string, fields: Record<string, string>) {
	const f = new FormData();
	f.append('file:index.html', new Blob(['<h1>hi</h1>']), 'index.html');
	for (const [k, v] of Object.entries(fields)) f.append(k, v);
	return SELF.fetch(`${BASE}/_api/mocks${path}`, { method, headers: AUTH, body: f });
}

function api(method: string, path: string, body?: object) {
	return SELF.fetch(`${BASE}/_api/mocks${path}`, {
		method,
		headers: { ...AUTH, 'Content-Type': 'application/json' },
		body: body ? JSON.stringify(body) : undefined,
	});
}

async function mockWithThreads(n: number) {
	const { id } = (await (await upload('POST', '', {})).json()) as { id: string };
	await api('PATCH', `/${id}`, { comments: true });
	const key = newId();
	const threads: Comment[] = [];
	for (let i = 0; i < n; i++) {
		const res = await SELF.fetch(`${BASE}/_c/${id}/comments`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-Webshard-Key': key },
			body: JSON.stringify({
				version: 1,
				page: 'index.html',
				anchor: { selector: 'h1' },
				body: `Thread ${i + 1}`,
				name: 'Anna',
			}),
		});
		threads.push((await res.json()) as Comment);
	}
	return { id, key, threads };
}

async function list(id: string) {
	return ((await (await api('GET', `/${id}/comments`)).json()) as { comments: Comment[] }).comments;
}

describe('thread numbers', () => {
	it('count up per mock, skip replies and never move', async () => {
		const { id, key, threads } = await mockWithThreads(3);
		expect(threads.map((t) => t.number)).toEqual([1, 2, 3]);
		const reply = await SELF.fetch(`${BASE}/_c/${id}/comments`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-Webshard-Key': key },
			body: JSON.stringify({ parent: threads[0].id, body: 'Me too', name: 'Anna' }),
		});
		expect(((await reply.json()) as Comment).number).toBeNull();
		await SELF.fetch(`${BASE}/_c/${id}/comments/${threads[1].id}`, {
			method: 'DELETE',
			headers: { 'X-Webshard-Key': key },
		});
		const { threads: more } = await mockWithThreads(1);
		expect(more[0].number).toBe(1);
		const after = await SELF.fetch(`${BASE}/_c/${id}/comments`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-Webshard-Key': key },
			body: JSON.stringify({ version: 1, page: 'index.html', anchor: {}, body: 'x', name: 'A' }),
		});
		expect(((await after.json()) as Comment).number).toBe(4);
	});
});

describe('push --resolves', () => {
	it('resolves threads with the version and its message', async () => {
		const { id } = await mockWithThreads(3);
		const res = await upload('PUT', `/${id}`, {
			message: 'Bigger title, button CTA',
			resolves: '1, 3',
		});
		expect(res.status).toBe(200);
		const m = (await res.json()) as { versions: { n: number; message?: string }[] };
		expect(m.versions[1]).toMatchObject({ n: 2, message: 'Bigger title, button CTA' });
		const threads = await list(id);
		expect(threads.map((t) => [t.number, t.resolution])).toEqual([
			[1, { by: 'owner', version: 2, note: 'Bigger title, button CTA' }],
			[2, null],
			[3, { by: 'owner', version: 2, note: 'Bigger title, button CTA' }],
		]);
	});

	it('refuses an unknown number before writing the version', async () => {
		const { id } = await mockWithThreads(1);
		const res = await upload('PUT', `/${id}`, { resolves: '1,7' });
		expect(res.status).toBe(400);
		expect(((await res.json()) as { error: string }).error).toContain('7');
		const m = (await (await api('GET', `/${id}`)).json()) as { version: number };
		expect(m.version).toBe(1);
		expect((await upload('PUT', `/${id}`, { resolves: 'one' })).status).toBe(400);
		expect((await upload('POST', '', { resolves: '1' })).status).toBe(400);
	});

	it('clears how a thread was resolved when it is reopened', async () => {
		const { id, key, threads } = await mockWithThreads(1);
		await upload('PUT', `/${id}`, { resolves: '1' });
		const reopened = await SELF.fetch(`${BASE}/_c/${id}/comments/${threads[0].id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json', 'X-Webshard-Key': key },
			body: JSON.stringify({ resolved: false }),
		});
		expect(((await reopened.json()) as Comment).resolution).toBeNull();
		const again = await SELF.fetch(`${BASE}/_c/${id}/comments/${threads[0].id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json', 'X-Webshard-Key': key },
			body: JSON.stringify({ resolved: true, name: 'Anna' }),
		});
		expect(((await again.json()) as Comment).resolution).toEqual({
			by: 'Anna',
			version: null,
			note: null,
		});
		const history = await SELF.fetch(`${BASE}/_c/${id}/comments/${threads[0].id}/history`, {
			headers: { 'X-Webshard-Key': key },
		});
		const entries = (
			(await history.json()) as {
				history: { kind: string; actor: string | null; version?: number | null }[];
			}
		).history;
		expect(entries.map((e) => [e.kind, e.actor, e.version])).toEqual([
			['write', 'Anna', undefined],
			['resolve', 'owner', 2],
			['reopen', 'Anna', 2],
			['resolve', 'Anna', null],
		]);
	});
});

describe('reply by number', () => {
	it('answers a thread as the owner, verified, and 404s an unknown number', async () => {
		const { id, threads } = await mockWithThreads(2);
		const res = await api('POST', `/${id}/comments/2/replies`, {
			body: 'Left out: the brand asks for this blue',
			name: 'Simone',
		});
		expect(res.status).toBe(201);
		const reply = (await res.json()) as Comment;
		expect(reply.parentId).toBe(threads[1].id);
		expect(reply.author.verified).toBe(true);
		expect(reply.author.role).toBe('owner');
		expect((await api('POST', `/${id}/comments/9/replies`, { body: 'x' })).status).toBe(404);
		expect((await api('POST', `/${id}/comments/x/replies`, { body: 'x' })).status).toBe(404);
	});
});

describe('webhook signature', () => {
	it('is the hex HMAC-SHA256 of the body', async () => {
		// Reference value from `printf %s '{"a":1}' | openssl dgst -sha256 -hmac secret`.
		expect(await signature('secret', '{"a":1}')).toBe(
			'sha256=aa9e2e3575f5d7098b6caccd790888c36d5fdb63342a73bada2d6a51747a8494',
		);
	});
});
