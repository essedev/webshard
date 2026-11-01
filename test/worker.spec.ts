import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { getManifest, newId, putManifest } from '../src/mocks';

const BASE = 'https://mock.esse.dev';
const AUTH = { Authorization: 'Bearer test-token' };

type MockView = {
	id: string;
	url: string;
	label: string;
	files: string[];
	expiresAt: string | null;
	deletedAt: string | null;
	live: boolean;
};

function form(files: Record<string, string>, extra: Record<string, string> = {}): FormData {
	const f = new FormData();
	for (const [path, body] of Object.entries(files))
		f.append(`file:${path}`, new Blob([body]), path);
	for (const [k, v] of Object.entries(extra)) f.append(k, v);
	return f;
}

async function create(files: Record<string, string>, extra?: Record<string, string>) {
	const res = await SELF.fetch(`${BASE}/_api/mocks`, {
		method: 'POST',
		headers: AUTH,
		body: form(files, extra),
	});
	expect(res.status).toBe(201);
	return (await res.json()) as MockView;
}

describe('ids', () => {
	it('are 22 base62 characters and do not repeat', () => {
		const ids = new Set(Array.from({ length: 2000 }, newId));
		expect(ids.size).toBe(2000);
		for (const id of ids) expect(id).toMatch(/^[0-9A-Za-z]{22}$/);
	});
});

describe('auth', () => {
	it('rejects a missing or wrong token', async () => {
		const none = await SELF.fetch(`${BASE}/_api/mocks`);
		expect(none.status).toBe(401);
		const wrong = await SELF.fetch(`${BASE}/_api/mocks`, {
			headers: { Authorization: 'Bearer test-tokenX' },
		});
		expect(wrong.status).toBe(401);
		const ok = await SELF.fetch(`${BASE}/_api/mocks`, { headers: AUTH });
		expect(ok.status).toBe(200);
	});
});

describe('serving', () => {
	it('serves index.html and assets with the privacy headers', async () => {
		const m = await create(
			{ 'index.html': '<h1>hi</h1>', 'img/a.svg': '<svg/>' },
			{ label: 'demo' },
		);
		expect(m.url).toBe(`${BASE}/${m.id}/`);
		expect(m.label).toBe('demo');

		const page = await SELF.fetch(m.url);
		expect(page.status).toBe(200);
		expect(await page.text()).toBe('<h1>hi</h1>');
		expect(page.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
		expect(page.headers.get('X-Robots-Tag')).toContain('noindex');
		expect(page.headers.get('Referrer-Policy')).toBe('no-referrer');
		expect(page.headers.get('Cache-Control')).toBe('private, no-cache');

		const asset = await SELF.fetch(`${m.url}img/a.svg`);
		expect(asset.headers.get('Content-Type')).toBe('image/svg+xml');
	});

	it('redirects the id without slash so relative links resolve', async () => {
		const m = await create({ 'index.html': 'x' });
		const res = await SELF.fetch(`${BASE}/${m.id}`, { redirect: 'manual' });
		expect(res.status).toBe(301);
		expect(res.headers.get('Location')).toBe(`/${m.id}/`);
	});

	it('answers 304 to a matching If-None-Match', async () => {
		const m = await create({ 'index.html': 'x' });
		const first = await SELF.fetch(m.url);
		await first.text();
		const again = await SELF.fetch(m.url, {
			headers: { 'If-None-Match': first.headers.get('ETag')! },
		});
		expect(again.status).toBe(304);
	});

	it('gives the same 404 to unknown ids, unknown files, the root and traversal', async () => {
		const m = await create({ 'index.html': 'x' });
		for (const path of [
			'/',
			`/${newId()}/`,
			`/${m.id}/nope.html`,
			'/_meta/x',
			`/${m.id}/%2E%2E/x`,
		]) {
			const res = await SELF.fetch(`${BASE}${path}`);
			expect(res.status, path).toBe(404);
			expect(await res.text()).toBe('Not found');
			expect(res.headers.get('X-Robots-Tag')).toContain('noindex');
		}
	});

	it('opens the entry page when it is not index.html', async () => {
		const m = await create(
			{ 'concepts/a.html': '<img src="../shots/x.png">', 'shots/x.png': 'png' },
			{ entry: 'concepts/a.html' },
		);
		expect(m.url).toBe(`${BASE}/${m.id}/`);
		const res = await SELF.fetch(m.url, { redirect: 'manual' });
		expect(res.status).toBe(302);
		expect(res.headers.get('Location')).toBe(`/${m.id}/concepts/a.html`);
		expect((await SELF.fetch(`${m.url}shots/x.png`)).status).toBe(200);
	});

	it('blocks every crawler in robots.txt', async () => {
		const res = await SELF.fetch(`${BASE}/robots.txt`);
		expect(await res.text()).toContain('Disallow: /');
	});

	it('stops serving an expired mock', async () => {
		const m = await create({ 'index.html': 'x' });
		const manifest = (await getManifest(env.MOCKS, m.id))!;
		await putManifest(env.MOCKS, {
			...manifest,
			expiresAt: new Date(Date.now() - 1000).toISOString(),
		});
		expect((await SELF.fetch(m.url)).status).toBe(404);
	});
});

describe('upload validation', () => {
	const cases: [string, FormData][] = [
		['no index.html', form({ 'a.html': 'x' })],
		['traversal', form({ 'index.html': 'x', '../x.html': 'x' })],
		['absolute path', form({ 'index.html': 'x', '/etc/x': 'x' })],
		['bad ttl', form({ 'index.html': 'x' }, { ttl: '10' })],
		['no files', form({})],
		['an entry that is not uploaded', form({ 'index.html': 'x' }, { entry: 'b.html' })],
		['an entry that is not HTML', form({ 'index.html': 'x', 'a.css': 'x' }, { entry: 'a.css' })],
	];
	for (const [name, body] of cases) {
		it(`rejects ${name}`, async () => {
			const res = await SELF.fetch(`${BASE}/_api/mocks`, { method: 'POST', headers: AUTH, body });
			expect(res.status).toBe(400);
		});
	}
});

describe('lifecycle', () => {
	it('replaces the files under the same link and drops the stale ones', async () => {
		const m = await create({ 'index.html': 'v1', 'old.css': 'a{}' });
		const res = await SELF.fetch(`${BASE}/_api/mocks/${m.id}`, {
			method: 'PUT',
			headers: AUTH,
			body: form({ 'index.html': 'v2' }),
		});
		expect(res.status).toBe(200);
		expect(await (await SELF.fetch(m.url)).text()).toBe('v2');
		expect((await SELF.fetch(`${m.url}old.css`)).status).toBe(404);
		expect(await env.MOCKS.head(`m/${m.id}/old.css`)).toBeNull();
	});

	it('sets, keeps and clears the expiry', async () => {
		const m = await create({ 'index.html': 'x' }, { ttl: '3600' });
		expect(m.expiresAt).not.toBeNull();
		const put = await SELF.fetch(`${BASE}/_api/mocks/${m.id}`, {
			method: 'PUT',
			headers: AUTH,
			body: form({ 'index.html': 'y' }),
		});
		expect(((await put.json()) as MockView).expiresAt).toBe(m.expiresAt);
		const patch = await SELF.fetch(`${BASE}/_api/mocks/${m.id}`, {
			method: 'PATCH',
			headers: AUTH,
			body: JSON.stringify({ ttl: null }),
		});
		expect(((await patch.json()) as MockView).expiresAt).toBeNull();
	});

	it('soft deletes, hides from the default list, restores', async () => {
		const m = await create({ 'index.html': 'x' });
		const del = await SELF.fetch(`${BASE}/_api/mocks/${m.id}`, { method: 'DELETE', headers: AUTH });
		expect(((await del.json()) as MockView).deletedAt).not.toBeNull();
		expect((await SELF.fetch(m.url)).status).toBe(404);
		expect(await env.MOCKS.head(`m/${m.id}/index.html`)).not.toBeNull();

		const ids = async (q: string) =>
			(
				(await (await SELF.fetch(`${BASE}/_api/mocks${q}`, { headers: AUTH })).json()) as {
					mocks: MockView[];
				}
			).mocks.map((x) => x.id);
		expect(await ids('')).not.toContain(m.id);
		expect(await ids('?all=1')).toContain(m.id);

		const put = await SELF.fetch(`${BASE}/_api/mocks/${m.id}`, {
			method: 'PUT',
			headers: AUTH,
			body: form({ 'index.html': 'y' }),
		});
		expect(put.status).toBe(410);

		await SELF.fetch(`${BASE}/_api/mocks/${m.id}`, {
			method: 'PATCH',
			headers: AUTH,
			body: JSON.stringify({ restore: true }),
		});
		expect((await SELF.fetch(m.url)).status).toBe(200);
	});

	it('purges files and manifest', async () => {
		const m = await create({ 'index.html': 'x', 'a.css': 'a{}' });
		const res = await SELF.fetch(`${BASE}/_api/mocks/${m.id}?purge=1`, {
			method: 'DELETE',
			headers: AUTH,
		});
		expect(res.status).toBe(204);
		expect(await env.MOCKS.head(`m/${m.id}/a.css`)).toBeNull();
		expect(await getManifest(env.MOCKS, m.id)).toBeNull();
		const again = await SELF.fetch(`${BASE}/_api/mocks/${m.id}`, { headers: AUTH });
		expect(again.status).toBe(404);
	});
});
