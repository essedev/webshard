import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { getManifest, newId, putManifest } from '../src/mocks';
import { claimLabel, origins } from '../src/origins';

const BASE = 'https://mock.esse.dev';
const AUTH = { Authorization: 'Bearer test-token' };

type MockView = {
	id: string;
	url: string;
	label: string;
	version: number;
	versions: { n: number; entry: string; files: string[] }[];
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

// A file of a mock on its own origin, where the files are served.
// The origin of a mock: its subdomain label is in the manifest.
async function origin(id: string) {
	return `https://${(await getManifest(env.MOCKS, id))!.subdomain}-webshard.esse.dev`;
}

async function file(m: { id: string }, path = '', init?: RequestInit) {
	return SELF.fetch(`${await origin(m.id)}/${m.id}/${path}`, init);
}

// The text of a page without the frame script the Worker appends to it.
async function page(res: Response) {
	return (await res.text()).replace(/<script src="\/_webshard\/frame\.js"[^>]*><\/script>$/, '');
}

async function update(id: string, files: Record<string, string>, extra?: Record<string, string>) {
	const res = await SELF.fetch(`${BASE}/_api/mocks/${id}`, {
		method: 'PUT',
		headers: AUTH,
		body: form(files, extra),
	});
	expect(res.status).toBe(200);
	return (await res.json()) as MockView;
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

		const res = await file(m);
		expect(res.status).toBe(200);
		expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
		expect(res.headers.get('X-Robots-Tag')).toContain('noindex');
		expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
		expect(res.headers.get('Cache-Control')).toBe('private, no-cache');
		expect(res.headers.get('Content-Security-Policy')).toBe(`frame-ancestors ${BASE}`);
		expect(await page(res)).toBe('<h1>hi</h1>');

		const asset = await file(m, `img/a.svg`);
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
		const first = await file(m);
		await first.text();
		const again = await file(m, '', {
			headers: { 'If-None-Match': first.headers.get('ETag')! },
		});
		expect(again.status).toBe(304);
	});

	it('gives the same 404 to unknown ids, unknown files, the root and traversal', async () => {
		const m = await create({ 'index.html': 'x' });
		const own = await origin(m.id);
		const other = await origin((await create({ 'index.html': 'y' })).id);
		for (const url of [
			`${BASE}/`,
			`${BASE}/${newId()}/`,
			`${BASE}/${m.id}/nope.html`,
			`${BASE}/_meta/x`,
			`${BASE}/${m.id}/%2E%2E/x`,
			`${own}/${m.id}/nope.html`,
			`${other}/${m.id}/`,
			`${own}/_c/review.js`,
			`https://abc-webshard.esse.dev/${m.id}/`,
			`https://elsewhere.dev/${m.id}/`,
		]) {
			const res = await SELF.fetch(url);
			expect(res.status, url).toBe(404);
			expect(await res.text()).toBe('Not found');
			expect(res.headers.get('X-Robots-Tag')).toContain('noindex');
		}
	});

	it('opens a page in the review page, which frames it from the mock origin', async () => {
		const m = await create({ 'index.html': '<h1>hi</h1>', 'a.css': 'h1{}' });
		const label = (await getManifest(env.MOCKS, m.id))!.subdomain;
		expect(label).toMatch(/^[a-z2-7]{8}$/);
		const res = await SELF.fetch(`${m.url}?x=1`);
		const html = await res.text();
		expect(html).toContain(`src="https://${label}-webshard.esse.dev/${m.id}/?x=1"`);
		expect(html).toContain('sandbox="allow-scripts allow-same-origin');
		expect(html).not.toContain('<h1>hi</h1>');
		const csp = res.headers.get('Content-Security-Policy')!;
		expect(csp).toContain("script-src 'self'");
		expect(csp).toContain(`frame-src https://${label}-webshard.esse.dev`);
		expect(csp).toContain("frame-ancestors 'none'");

		const asset = await SELF.fetch(`${m.url}a.css`, { redirect: 'manual' });
		expect(asset.status).toBe(302);
		expect(asset.headers.get('Location')).toBe(`https://${label}-webshard.esse.dev/${m.id}/a.css`);
	});

	it('appends the frame script to the pages of the mock and serves it', async () => {
		const m = await create({ 'index.html': '<p>x</p>' });
		const html = await (await file(m)).text();
		expect(html).toContain(
			`<script src="/_webshard/frame.js" defer data-webshard-id="${m.id}" data-webshard-version="1" data-webshard-page="index.html" data-webshard-comments="" data-webshard-app="${BASE}"></script>`,
		);
		const script = await SELF.fetch(`${await origin(m.id)}/_webshard/frame.js`);
		expect(script.status).toBe(200);
		expect(script.headers.get('Content-Type')).toContain('javascript');
	});

	it('opens the entry page when it is not index.html', async () => {
		const m = await create(
			{ 'concepts/a.html': '<img src="../shots/x.png">', 'shots/x.png': 'png' },
			{ entry: 'concepts/a.html' },
		);
		expect(m.url).toBe(`${BASE}/${m.id}/`);
		const res = await file(m, '', { redirect: 'manual' });
		expect(res.status).toBe(302);
		expect(res.headers.get('Location')).toBe(`/${m.id}/concepts/a.html`);
		expect((await file(m, `shots/x.png`)).status).toBe(200);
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
		expect((await file(m)).status).toBe(404);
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
	it('adds a version on every push and serves the last one under the same link', async () => {
		const m = await create({ 'index.html': 'v1', 'old.css': 'a{}' });
		expect(m.version).toBe(1);
		const next = await update(m.id, { 'index.html': 'v2' });
		expect(next.version).toBe(2);
		expect(next.files).toEqual(['index.html']);
		expect(next.versions.map((v) => v.n)).toEqual([1, 2]);
		expect(await page(await file(m))).toBe('v2');
		expect((await file(m, `old.css`)).status).toBe(404);
	});

	it('keeps every version reachable under @n', async () => {
		const m = await create({ 'index.html': 'v1', 'old.css': 'a{}' });
		await update(m.id, { 'index.html': 'v2' });
		expect(await page(await file(m, `@1/`))).toBe('v1');
		expect(await page(await file(m, `@1/old.css`))).toBe('a{}');
		expect(await page(await file(m, `@2/`))).toBe('v2');
		const bare = await file(m, `@1`, { redirect: 'manual' });
		expect(bare.status).toBe(301);
		expect(bare.headers.get('Location')).toBe(`/${m.id}/@1/`);
		for (const path of ['@3/', '@0/', '@01/', '@x/', '@-1/']) {
			const res = await file(m, `${path}`);
			expect(res.status, path).toBe(404);
			expect(await res.text()).toBe('Not found');
		}
	});

	it('redirects a pinned version to its own entry page', async () => {
		const m = await create({ 'index.html': 'v1' });
		await update(m.id, { 'a/b.html': 'v2' }, { entry: 'a/b.html' });
		const res = await file(m, `@2/`, { redirect: 'manual' });
		expect(res.headers.get('Location')).toBe(`/${m.id}/@2/a/b.html`);
		expect(await page(await file(m, `@1/`))).toBe('v1');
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
		expect((await file(m)).status).toBe(404);
		expect(await env.MOCKS.head(`m/${m.id}/1/index.html`)).not.toBeNull();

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
		expect((await file(m)).status).toBe(200);
	});

	it('purges the files of every version and the manifest', async () => {
		const m = await create({ 'index.html': 'x', 'a.css': 'a{}' });
		await update(m.id, { 'index.html': 'y' });
		const res = await SELF.fetch(`${BASE}/_api/mocks/${m.id}?purge=1`, {
			method: 'DELETE',
			headers: AUTH,
		});
		expect(res.status).toBe(204);
		expect((await env.MOCKS.list({ prefix: `m/${m.id}/` })).objects).toEqual([]);
		expect(await getManifest(env.MOCKS, m.id)).toBeNull();
		const again = await SELF.fetch(`${BASE}/_api/mocks/${m.id}`, { headers: AUTH });
		expect(again.status).toBe(404);
	});
});

describe('migration to versions', () => {
	it('moves a legacy mock to version 1 and leaves migrated ones alone', async () => {
		const id = newId();
		const legacy = {
			id,
			label: 'old',
			entry: 'index.html',
			files: ['index.html', 'img/a.svg'],
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-02T00:00:00.000Z',
			expiresAt: null,
			deletedAt: null,
		};
		await env.MOCKS.put(`_meta/${id}.json`, JSON.stringify(legacy));
		await env.MOCKS.put(`m/${id}/index.html`, 'old', {
			httpMetadata: { contentType: 'text/html; charset=utf-8' },
		});
		await env.MOCKS.put(`m/${id}/img/a.svg`, '<svg/>');

		const migrate = () =>
			SELF.fetch(`${BASE}/_api/migrate-versions`, { method: 'POST', headers: AUTH });
		const report = (await (await migrate()).json()) as { migrated: string[] };
		expect(report.migrated).toContain(id);

		const m = (await getManifest(env.MOCKS, id))!;
		expect(m.versions).toEqual([
			{ n: 1, entry: 'index.html', files: legacy.files, createdAt: legacy.updatedAt },
		]);
		expect(m.subdomain).toMatch(/^[a-z2-7]{8}$/);
		expect('files' in m).toBe(false);
		const res = await file({ id });
		expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
		expect(await page(res)).toBe('old');
		expect(await env.MOCKS.head(`m/${id}/index.html`)).toBeNull();

		const again = (await (await migrate()).json()) as { migrated: string[] };
		expect(again.migrated).not.toContain(id);
	});

	it('skips a legacy mock whose top-level folder would collide with a version', async () => {
		const id = newId();
		await env.MOCKS.put(
			`_meta/${id}.json`,
			JSON.stringify({ id, entry: 'index.html', files: ['index.html', '1/x.png'] }),
		);
		const res = await SELF.fetch(`${BASE}/_api/migrate-versions`, {
			method: 'POST',
			headers: AUTH,
		});
		const report = (await res.json()) as { skipped: { id: string }[] };
		expect(report.skipped.map((s) => s.id)).toContain(id);
	});
});

describe('origins', () => {
	const of = (app: string, content: string) =>
		origins({ ...env, APP_ORIGIN: app, CONTENT_ORIGIN: content });

	it('read the label from a host on a domain of its own or beside other services', () => {
		const own = of('https://webshard.example', 'https://{label}.webshard.example');
		expect(own.content('abcdefgh')).toBe('https://abcdefgh.webshard.example');
		expect(own.labelOf('abcdefgh.webshard.example')).toBe('abcdefgh');
		expect(own.labelOf('webshard.example')).toBeNull();

		const shared = of('https://mock.esse.dev', 'https://{label}-webshard.esse.dev');
		expect(shared.content('abcdefgh')).toBe('https://abcdefgh-webshard.esse.dev');
		expect(shared.labelOf('abcdefgh-webshard.esse.dev')).toBe('abcdefgh');
		for (const host of ['mock.esse.dev', 'status.esse.dev', 'x.abcdefgh-webshard.esse.dev']) {
			expect(shared.labelOf(host), host).toBeNull();
		}

		const local = of('http://localhost:4630', 'http://{label}.localhost:4630');
		expect(local.labelOf('abcdefgh.localhost:4630')).toBe('abcdefgh');
		expect(local.labelOf('abcdefgh.localhost:9999')).toBeNull();
	});

	it('refuse a template without {label} in the first part of the host name', () => {
		for (const content of [
			'https://webshard.example',
			'https://mock.{label}.example',
			'https://{label}',
			'ftp://{label}.webshard.example',
		]) {
			expect(() => of('https://webshard.example', content), content).toThrow('CONTENT_ORIGIN');
		}
	});

	it('refuse an app origin that would be read as a mock host', () => {
		expect(() =>
			of('https://abcdefgh.webshard.example', 'https://{label}.webshard.example'),
		).toThrow('APP_ORIGIN');
	});
});

describe('subdomain labels', () => {
	it('are drawn again when taken, and kept by a mock that already has one', async () => {
		const taken = (await create({ 'index.html': 'x' })) as { id: string; subdomain?: string };
		const held = (await getManifest(env.MOCKS, taken.id))!.subdomain;
		const draws = [held, held, 'zzzzzzzz'];
		const id = newId();
		expect(await claimLabel(env.DB, id, () => draws.shift()!)).toBe('zzzzzzzz');
		expect(await claimLabel(env.DB, id, () => 'yyyyyyyy')).toBe('zzzzzzzz');
		await expect(claimLabel(env.DB, newId(), () => held)).rejects.toThrow('no free label');
	});

	it('are given by the migration to mocks without one, and freed by a purge', async () => {
		const m = await create({ 'index.html': 'x' });
		const manifest = (await getManifest(env.MOCKS, m.id))!;
		const { subdomain: _, ...bare } = manifest;
		await env.MOCKS.put(`_meta/${m.id}.json`, JSON.stringify(bare));
		await env.DB.prepare('DELETE FROM labels WHERE mock_id = ?').bind(m.id).run();
		const res = await SELF.fetch(`${BASE}/_api/migrate-versions`, {
			method: 'POST',
			headers: AUTH,
		});
		expect(((await res.json()) as { labelled: string[] }).labelled).toContain(m.id);
		expect(await page(await file(m))).toBe('x');

		await SELF.fetch(`${BASE}/_api/mocks/${m.id}?purge=1`, { method: 'DELETE', headers: AUTH });
		const row = await env.DB.prepare('SELECT 1 FROM labels WHERE mock_id = ?').bind(m.id).first();
		expect(row).toBeNull();
	});
});
