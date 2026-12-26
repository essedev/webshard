import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { pageLinks } from '../src/boards';
import { newId } from '../src/mocks';

const BASE = 'https://webshard.esse.dev';
const OWNER = 'test-token';

type Frame = { id: string; x: number; y: number; w: number; h: number; section: string };
type Board = {
	id: string;
	url: string;
	rev: number;
	title: string;
	frames: Frame[];
	sections: { id: string; x: number; y: number; w: number; h: number }[];
	arrows: { from: string; to: string; kind: string }[];
	order: string[];
	deletedAt: string | null;
};
type PublicFrame = {
	name?: string | null;
	id: string;
	src: string | null;
	state: string;
	title: string | null;
	link: string | null;
	proposal: unknown;
};

function api(method: string, path: string, body?: object | FormData) {
	const form = body instanceof FormData;
	return SELF.fetch(`${BASE}/_api${path}`, {
		method,
		headers: {
			Authorization: `Bearer ${OWNER}`,
			...(body && !form ? { 'Content-Type': 'application/json' } : {}),
		},
		body: form ? body : body ? JSON.stringify(body) : undefined,
	});
}

async function shard(files: Record<string, string>) {
	const f = new FormData();
	for (const [path, body] of Object.entries(files))
		f.append(`file:${path}`, new Blob([body]), path);
	const res = await api('POST', '/mocks', f);
	expect(res.status).toBe(201);
	return ((await res.json()) as { id: string }).id;
}

async function propose(id: string, files: Record<string, string>) {
	const f = new FormData();
	for (const [path, body] of Object.entries(files))
		f.append(`file:${path}`, new Blob([body]), path);
	const res = await api('POST', `/mocks/${id}/proposals`, f);
	expect(res.status).toBe(201);
	return (await res.json()) as { n: number; token: string };
}

async function member() {
	const added = (await (
		await api('POST', '/team', { name: `M${newId().slice(0, 8)}` })
	).json()) as { code: string };
	const joined = (await (
		await SELF.fetch(`${BASE}/_c/join`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ code: added.code, device: 'browser' }),
		})
	).json()) as { key: string };
	return joined.key;
}

const FLOW = {
	'index.html': '<a href="plans.html">Piani</a>',
	'plans.html': '<a href="./pay.html?x=1">Paga</a><a href="https://example.com/pay.html">out</a>',
	'pay.html': '<p>Pay</p>',
};

describe('boards', () => {
	it('lay out sections and frames, and draw arrows from the links between pages', async () => {
		const id = await shard(FLOW);
		const res = await api('POST', '/boards', {
			title: 'Flusso',
			sections: [
				{
					title: 'Da telefono',
					frames: [
						{ id: 'home', shard: id, width: 390 },
						{ id: 'plans', shard: `${BASE}/${id}/`, page: 'plans.html', width: 390 },
						{ id: 'pay', shard: id, page: 'pay.html', width: 390 },
					],
				},
				{ title: 'Desktop', frames: [{ shard: id, page: 'plans.html' }] },
			],
			notes: [{ text: 'Una schermata sola per pagare', near: 'pay' }],
			order: 'sections',
		});
		expect(res.status).toBe(201);
		const b = (await res.json()) as Board;
		expect(b.url).toBe(`${BASE}/${b.id}/`);
		const [home, plans, pay, desk] = b.frames;
		expect([home.w, home.h]).toEqual([390, 842]);
		expect(plans.x).toBe(home.x + 390 + 120);
		expect(pay.x).toBe(plans.x + 390 + 120);
		expect(desk).toMatchObject({ id: 'f4', w: 1440, h: 900, section: 's2' });
		expect(desk.y).toBeGreaterThan(home.y + home.h);
		expect(b.sections[1].y).toBeGreaterThan(b.sections[0].y + b.sections[0].h);
		expect(b.arrows).toEqual([
			{ from: 'home', to: 'plans', kind: 'link' },
			{ from: 'plans', to: 'pay', kind: 'link' },
		]);
		// A note becomes a mark of the composer, attached under the frame it is about, and its
		// section grows to hold it.
		const { marks } = (await (await SELF.fetch(`${BASE}/_c/${b.id}/board`)).json()) as {
			marks: { kind: string; on: string; x: number; y: number; data: { text: string } }[];
		};
		expect(marks).toEqual([
			expect.objectContaining({
				kind: 'note',
				on: 'pay',
				x: 0,
				y: pay.h + 32,
				data: expect.objectContaining({ text: 'Una schermata sola per pagare' }),
			}),
		]);
		expect(b.sections[0].y + b.sections[0].h).toBeGreaterThan(pay.y + pay.h + 32 + 64);
		expect(b.sections[1].y).toBeGreaterThan(b.sections[0].y + b.sections[0].h);
		expect(b.order).toEqual(['home', 'plans', 'pay', 'f4']);
	});

	it('keep a frame placed by hand where it was put, and say so', async () => {
		const id = await shard({ 'index.html': 'x' });
		const res = await api('POST', '/boards', {
			sections: [{ frames: [{ shard: id }, { shard: id, x: 5000, y: 40 }] }],
		});
		const b = (await res.json()) as Board & { frames: (Frame & { placed?: boolean })[] };
		expect(b.frames[0].placed).toBeUndefined();
		expect(b.frames[1]).toMatchObject({ x: 5000, y: 40, placed: true });
	});

	it('refuse what they cannot show', async () => {
		const id = await shard(FLOW);
		const bad = async (body: object) => (await api('POST', '/boards', body)).status;
		expect(await bad({ sections: [] })).toBe(400);
		expect(await bad({ sections: [{ frames: [{ shard: newId() }] }] })).toBe(400);
		expect(await bad({ sections: [{ frames: [{ shard: id, page: 'nope.html' }] }] })).toBe(400);
		expect(await bad({ sections: [{ frames: [{ shard: id, version: 9 }] }] })).toBe(400);
		expect(await bad({ sections: [{ frames: [{ shard: id, proposal: 1 }] }] })).toBe(400);
		expect(await bad({ sections: [{ frames: [{ shard: id, width: 100 }] }] })).toBe(400);
		expect(
			await bad({
				sections: [
					{
						frames: [
							{ id: 'a', shard: id },
							{ id: 'a', shard: id },
						],
					},
				],
			}),
		).toBe(400);
		expect(
			await bad({ sections: [{ frames: Array.from({ length: 25 }, () => ({ shard: id })) }] }),
		).toBe(400);
		expect(await bad({ sections: [{ frames: [{ shard: id }] }], order: ['nope'] })).toBe(400);
		expect(
			await bad({ sections: [{ frames: [{ shard: id }] }], notes: [{ text: 'x', near: 'nope' }] }),
		).toBe(400);
	});

	it('are served at their link, with proposals only for the team', async () => {
		const id = await shard({ 'index.html': '<h1>v1</h1>' });
		const p = await propose(id, { 'index.html': '<h1>p1</h1>' });
		const created = (await (
			await api('POST', '/boards', {
				title: 'Varianti',
				sections: [
					{
						frames: [
							{ id: 'now', shard: id },
							{ id: 'p', shard: id, proposal: p.n, title: 'Proposta di Anna' },
						],
					},
				],
			})
		).json()) as Board;
		expect(created.arrows).toEqual([{ from: 'now', to: 'p', kind: 'fork' }]);

		const page = await SELF.fetch(`${BASE}/${created.id}/`);
		expect(page.status).toBe(200);
		expect(page.headers.get('Content-Security-Policy')).toContain("frame-src 'self'");
		expect(await page.text()).toContain('/_c/board.js');

		const guest = (await (await SELF.fetch(`${BASE}/_c/${created.id}/board`)).json()) as {
			frames: PublicFrame[];
			arrows: unknown[];
			me: unknown;
		};
		expect(guest.me).toBeNull();
		expect(guest.frames[0]).toMatchObject({
			src: `${BASE}/${created.id}~now/index.html?embed=1`,
			state: 'ok',
			link: `${BASE}/${created.id}~now/index.html`,
		});
		// The proposal's frame is not there at all for a guest, nor its arrow.
		expect(guest.frames.map((f) => f.id)).toEqual(['now']);
		expect(guest.arrows).toEqual([]);
		expect(JSON.stringify(guest)).not.toContain(p.token);

		const team = (await (
			await SELF.fetch(`${BASE}/_c/${created.id}/board`, {
				headers: { 'X-Webshard-Key': await member() },
			})
		).json()) as { frames: PublicFrame[] };
		expect(team.frames[1]).toMatchObject({
			src: `${BASE}/${id}/~${p.token}/index.html?embed=1`,
			state: 'ok',
			proposal: { n: p.n, by: 'owner', conflict: false },
			title: 'Proposta di Anna',
		});
	});

	it('name frames after the shard, never after the local path it was pushed from', async () => {
		const f = new FormData();
		f.append('file:index.html', new Blob(['<a href="pay.html">p</a>']), 'index.html');
		f.append('file:pay.html', new Blob(['pay']), 'pay.html');
		f.append('label', '/Users/simone/clienti/rossi/prezzi.html');
		const id = ((await (await api('POST', '/mocks', f)).json()) as { id: string }).id;
		const b = (await (
			await api('POST', '/boards', {
				sections: [{ frames: [{ shard: id }, { shard: id, page: 'pay.html' }] }],
			})
		).json()) as Board;
		const view = (await (await SELF.fetch(`${BASE}/_c/${b.id}/board`)).json()) as {
			frames: PublicFrame[];
		};
		expect(view.frames.map((x) => x.title)).toEqual(['prezzi', 'prezzi · pay']);
		expect(JSON.stringify(view)).not.toContain('/Users/');
		const g = new FormData();
		g.append('file:index.html', new Blob(['x']), 'index.html');
		g.append('label', '/Users/simone/work/landing/index.html');
		const other = ((await (await api('POST', '/mocks', g)).json()) as { id: string }).id;
		const b2 = (await (
			await api('POST', '/boards', { sections: [{ frames: [{ shard: other }] }] })
		).json()) as Board;
		const v2 = (await (await SELF.fetch(`${BASE}/_c/${b2.id}/board`)).json()) as {
			frames: PublicFrame[];
		};
		expect(v2.frames[0].title).toBe('landing');
	});

	it('close the gap a hidden proposal leaves, and drop its notes and steps for a guest', async () => {
		const id = await shard({ 'index.html': 'v1' });
		const p = await propose(id, { 'index.html': 'p1' });
		const b = (await (
			await api('POST', '/boards', {
				sections: [
					{
						frames: [
							{ id: 'a', shard: id },
							{ id: 'p', shard: id, proposal: p.n },
							{ id: 'c', shard: id, width: 390 },
						],
					},
				],
				notes: [
					{ text: 'internal', near: 'p' },
					{ text: 'about c', near: 'c' },
				],
				order: 'sections',
			})
		).json()) as Board;
		const stored = Object.fromEntries(b.frames.map((f) => [f.id, f]));
		const guest = (await (await SELF.fetch(`${BASE}/_c/${b.id}/board`)).json()) as {
			frames: (PublicFrame & { x: number })[];
			marks: { data: { text: string }; on: string }[];
			order: string[];
		};
		expect(guest.frames.map((f) => [f.id, f.x])).toEqual([
			['a', stored.a.x],
			['c', stored.c.x - stored.p.w - 120],
		]);
		// Notes hang on their frame, so they move with it.
		expect(guest.marks.map((n) => [n.data.text, n.on])).toEqual([['about c', 'c']]);
		expect(guest.order).toEqual(['a', 'c']);
		const view = guest as unknown as { sections: { w: number }[] };
		expect(view.sections[0].w).toBe(b.sections[0].w - stored.p.w - 120);
	});

	it('show the version a proposal became once accepted', async () => {
		const id = await shard({ 'index.html': 'v1' });
		const p = await propose(id, { 'index.html': 'p1' });
		const b = (await (
			await api('POST', '/boards', {
				sections: [{ frames: [{ id: 'p', shard: id, proposal: p.n }] }],
			})
		).json()) as Board;
		await api('POST', `/mocks/${id}/proposals/${p.n}/accept`);
		const team = (await (
			await SELF.fetch(`${BASE}/_c/${b.id}/board`, {
				headers: { 'X-Webshard-Key': await member() },
			})
		).json()) as { frames: PublicFrame[] };
		expect(team.frames[0]).toMatchObject({
			state: 'accepted',
			version: 2,
			src: `${BASE}/${id}/@2/index.html?embed=1`,
		});
	});

	it('refuse a field they do not know', async () => {
		const id = await shard({ 'index.html': 'x' });
		const res = await api('POST', '/boards', {
			sections: [{ frames: [{ shard: id, widht: 390 }] }],
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ error: 'unknown frame field: widht' });
	});

	it('let a review page be framed by a board of the same origin only', async () => {
		const id = await shard({ 'index.html': '<h1>x</h1>' });
		const res = await SELF.fetch(`${BASE}/${id}/`);
		expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'self'");
	});

	it('are replaced only over the revision the writer read', async () => {
		const id = await shard({ 'index.html': 'x' });
		const b = (await (
			await api('POST', '/boards', { sections: [{ frames: [{ shard: id }] }] })
		).json()) as Board;
		const two = {
			rev: 1,
			title: 'Due',
			sections: [{ frames: [{ shard: id }, { shard: id, width: 390 }] }],
		};
		const ok = await api('PUT', `/boards/${b.id}`, two);
		expect(ok.status).toBe(200);
		expect((await ok.json()) as Board).toMatchObject({ rev: 2, title: 'Due' });
		const stale = await api('PUT', `/boards/${b.id}`, { ...two, rev: 1 });
		expect(stale.status).toBe(409);
		expect(await stale.json()).toMatchObject({ rev: 2 });
	});

	it('are removed, restored and listed like shards', async () => {
		const id = await shard({ 'index.html': 'x' });
		const b = (await (
			await api('POST', '/boards', { title: 'Via', sections: [{ frames: [{ shard: id }] }] })
		).json()) as Board;
		expect((await api('DELETE', `/boards/${b.id}`)).status).toBe(200);
		expect((await SELF.fetch(`${BASE}/${b.id}/`)).status).toBe(404);
		expect((await SELF.fetch(`${BASE}/_c/${b.id}/board`)).status).toBe(404);
		const { boards } = (await (await api('GET', '/boards')).json()) as { boards: Board[] };
		expect(boards.some((x) => x.id === b.id)).toBe(false);
		expect((await api('PATCH', `/boards/${b.id}`, { restore: true })).status).toBe(200);
		expect((await SELF.fetch(`${BASE}/${b.id}/`)).status).toBe(200);
		expect((await api('DELETE', `/boards/${b.id}?purge=1`)).status).toBe(204);
		expect((await api('GET', `/boards/${b.id}`)).status).toBe(404);
	});
});

describe('pageLinks', () => {
	it('resolves relative links to pages of the same shard', () => {
		const links = pageLinks(
			'<a href="b.html">b</a><a href="../c.html#x">c</a><a href="sub/">d</a><a href="https://x.y/e.html">e</a><a href="/f.html">f</a><a href="g.css">g</a>',
			'docs/a.html',
		);
		expect([...links].sort()).toEqual(['c.html', 'docs/b.html', 'docs/sub/index.html']);
	});
});
