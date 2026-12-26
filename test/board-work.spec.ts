import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { newId } from '../src/mocks';

// A board as a place to work: operations on the layout, its revisions, and what people draw,
// write and comment on it.

const BASE = 'https://webshard.esse.dev';
const OWNER = 'test-token';

type Frame = {
	id: string;
	x: number;
	y: number;
	w: number;
	h: number;
	section: string | null;
	placed?: true;
};
type Section = { id: string; x: number; y: number; w: number; h: number; title: string };
type Board = {
	id: string;
	rev: number;
	title: string;
	frames: Frame[];
	sections: Section[];
	order: string[];
};
type Mark = {
	id: string;
	kind: string;
	x: number;
	y: number;
	on: string | null;
	data: Record<string, unknown>;
	author: { name: string; team: boolean };
	mine: boolean;
	canEdit: boolean;
};
type OpsAnswer = {
	rev: number;
	results: { ok: boolean; code?: string; by?: string; error?: string }[];
};

function api(method: string, path: string, body?: object | FormData, bearer = OWNER) {
	const form = body instanceof FormData;
	return SELF.fetch(`${BASE}/_api${path}`, {
		method,
		headers: {
			Authorization: `Bearer ${bearer}`,
			...(body && !form ? { 'Content-Type': 'application/json' } : {}),
		},
		body: form ? body : body ? JSON.stringify(body) : undefined,
	});
}

function pub(method: string, path: string, key: string | null, body?: object) {
	return SELF.fetch(`${BASE}/_c${path}`, {
		method,
		headers: {
			...(key ? { 'X-Webshard-Key': key } : {}),
			...(body ? { 'Content-Type': 'application/json' } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
	});
}

async function shard(files: Record<string, string> = { 'index.html': '<p>x</p>' }) {
	const f = new FormData();
	for (const [path, body] of Object.entries(files))
		f.append(`file:${path}`, new Blob([body]), path);
	const res = await api('POST', '/mocks', f);
	expect(res.status).toBe(201);
	return ((await res.json()) as { id: string }).id;
}

async function member() {
	const name = `M${newId().slice(0, 8)}`;
	const added = (await (await api('POST', '/team', { name })).json()) as { code: string };
	const joined = (await (
		await SELF.fetch(`${BASE}/_c/join`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ code: added.code, device: 'browser' }),
		})
	).json()) as { key: string };
	return { key: joined.key, name };
}

async function board(sections: object[], extra: object = {}) {
	const res = await api('POST', '/boards', { sections, ...extra });
	expect(res.status).toBe(201);
	return (await res.json()) as Board;
}

async function ops(id: string, list: object[], extra: object = {}, bearer = OWNER) {
	const res = await api('POST', `/boards/${id}/ops`, { ops: list, ...extra }, bearer);
	return { status: res.status, body: (await res.json()) as OpsAnswer & { error?: string } };
}

async function read(id: string) {
	return (await (await api('GET', `/boards/${id}`)).json()) as Board;
}

async function view(id: string, key: string | null = null) {
	return (await (await pub('GET', `/${id}/board`, key)).json()) as {
		rev: number;
		lastBy: string;
		frames: { id: string; x: number }[];
		marks: Mark[];
		comments: {
			id: string;
			number: number;
			anchor: { board: { x: number; y: number; on: string | null; was?: string } };
		}[];
		threads: Record<string, number>;
	};
}

const stroke = (on: string | null, x = 10, y = 20) => ({
	kind: 'ink',
	x,
	y,
	on,
	data: {
		color: 2,
		width: 4,
		points: [
			[0, 0],
			[30, 5],
			[60, 40],
		],
	},
});

describe('board operations', () => {
	it('move a frame, fix its row where it stands, and fit the section to its frames', async () => {
		const id = await shard();
		const b = await board([
			{
				frames: [
					{ id: 'a', shard: id },
					{ id: 'b', shard: id },
				],
			},
		]);
		const { status, body } = await ops(b.id, [{ op: 'move_frame', id: 'b', x: 2000, y: 700 }]);
		expect(status).toBe(200);
		expect(body).toEqual({ rev: 2, results: [{ ok: true }] });
		const after = await read(b.id);
		const [a, moved] = after.frames;
		expect(moved).toMatchObject({ x: 2000, y: 700, placed: true });
		// The other frame of the row no longer moves on its own.
		expect(a.placed).toBe(true);
		const s = after.sections[0];
		expect(s.x + s.w).toBe(2000 + moved.w + 80);
		expect(s.y + s.h).toBe(700 + moved.h + 80);
	});

	it('apply what they can and say who removed what is gone', async () => {
		const id = await shard();
		const b = await board([
			{
				frames: [
					{ id: 'a', shard: id },
					{ id: 'b', shard: id },
				],
			},
		]);
		const anna = await member();
		expect((await ops(b.id, [{ op: 'remove_frame', id: 'b' }], {}, anna.key)).body.results).toEqual(
			[{ ok: true }],
		);
		const { body } = await ops(b.id, [
			{ op: 'move_frame', id: 'b', x: 0, y: 0 },
			{ op: 'rename_section', id: 's1', title: 'Flusso' },
		]);
		expect(body.results[0]).toMatchObject({ ok: false, code: 'gone', by: anna.name });
		expect(body.results[0].error).toContain(`${anna.name} removed it`);
		expect(body.results[1]).toEqual({ ok: true });
		expect((await read(b.id)).sections[0].title).toBe('Flusso');
	});

	it('add a page at the end of a row, into a new section, or refuse it past the limit', async () => {
		const id = await shard({ 'index.html': '<a href="b.html">b</a>', 'b.html': 'b' });
		const b = await board([{ frames: [{ id: 'a', shard: id }] }]);
		const { body } = await ops(b.id, [
			{ op: 'add_frame', id: 'next', shard: id, page: 'b.html', section: 's1' },
			{ op: 'add_section', id: 'phone', title: 'Telefono', x: 0, y: 3000 },
			{ op: 'add_frame', shard: id, width: 390, section: 'phone', x: 80, y: 3110 },
		]);
		expect(body.results.every((r) => r.ok)).toBe(true);
		const after = await read(b.id);
		const [a, next, phone] = after.frames;
		expect(next.x).toBe(a.x + a.w + 120);
		expect(phone).toMatchObject({ id: 'f1', section: 'phone', w: 390 });
		// The arrow from a's link to b's page, drawn again.
		expect(
			(await (await api('GET', `/boards/${b.id}`)).json()) as { arrows: unknown[] },
		).toMatchObject({
			arrows: [{ from: 'a', to: 'next', kind: 'link' }],
		});

		const many = Array.from({ length: 22 }, () => ({ op: 'add_frame', shard: id, section: 's1' }));
		const full = await ops(b.id, many);
		expect(full.body.results.filter((r) => r.ok)).toHaveLength(21);
		expect(full.body.results.at(-1)).toMatchObject({ ok: false, code: 'limit' });
	});

	it('bring back a removed frame as it was, even when its shard is gone', async () => {
		const [one, two] = [await shard(), await shard()];
		const b = await board([
			{
				title: 'S',
				frames: [
					{ id: 'a', shard: one },
					{ id: 'b', shard: two },
					{ id: 'c', shard: one },
				],
			},
		]);
		await ops(b.id, [{ op: 'set_order', order: ['a', 'b', 'c'] }]);
		const before = await read(b.id);
		await ops(b.id, [{ op: 'remove_frame', id: 'b' }]);
		await api('DELETE', `/mocks/${two}`);
		// Meanwhile someone else changes the order, with the removed page still in it.
		const order = await ops(b.id, [{ op: 'set_order', order: ['c', 'b', 'a'] }]);
		expect(order.status).toBe(200);
		expect((await read(b.id)).order).toEqual(['c', 'a']);

		expect((await ops(b.id, [{ op: 'bring_back_frame', id: 'b' }])).body.results).toEqual([
			{ ok: true },
		]);
		const after = await read(b.id);
		expect(after.frames.find((f) => f.id === 'b')).toMatchObject(
			before.frames.find((f) => f.id === 'b')!,
		);
		expect(after.order).toEqual(['c', 'b', 'a']);
		// A frame whose shard is gone still takes a name.
		const named = await ops(b.id, [{ op: 'set_frame', id: 'b', title: 'Vecchia' }]);
		expect(named.body.results).toEqual([{ ok: true }]);
		for (const id of ['b', 'mai']) {
			const again = await ops(b.id, [{ op: 'bring_back_frame', id }]);
			expect(again.body.results[0]).toMatchObject({ ok: false });
		}
	});

	it('refuse a malformed batch whole, and a stale rev', async () => {
		const id = await shard();
		const b = await board([{ frames: [{ id: 'a', shard: id }] }]);
		expect((await ops(b.id, [{ op: 'fly', id: 'a' }])).status).toBe(400);
		expect((await ops(b.id, [{ op: 'move_frame', id: 'a', x: 'left', y: 0 }])).status).toBe(400);
		const stale = await ops(b.id, [{ op: 'set_title', title: 'x' }], { rev: 7 });
		expect(stale.status).toBe(409);
		expect((await read(b.id)).rev).toBe(1);
	});

	it('apply a request sent twice once', async () => {
		const id = await shard();
		const b = await board([{ frames: [{ id: 'a', shard: id }] }]);
		const requestId = newId();
		const first = await ops(b.id, [{ op: 'add_frame', shard: id, section: 's1' }], { requestId });
		const again = await ops(b.id, [{ op: 'add_frame', shard: id, section: 's1' }], { requestId });
		expect(again.body).toEqual(first.body);
		expect((await read(b.id)).frames).toHaveLength(2);
	});

	it('keep a section of frames when the section goes, outside any section', async () => {
		const id = await shard();
		const b = await board([
			{ frames: [{ id: 'a', shard: id }] },
			{ frames: [{ id: 'b', shard: id }] },
		]);
		await ops(b.id, [{ op: 'remove_section', id: 's2' }]);
		const after = await read(b.id);
		expect(after.sections.map((s) => s.id)).toEqual(['s1']);
		expect(after.frames.find((f) => f.id === 'b')).toMatchObject({ section: null, placed: true });
	});
});

describe('board revisions', () => {
	it('fold one person’s quick changes into one step, and keep another’s apart', async () => {
		const id = await shard();
		const b = await board([{ frames: [{ id: 'a', shard: id }] }]);
		const anna = await member();
		await ops(b.id, [{ op: 'move_frame', id: 'a', x: 100, y: 200 }], {}, anna.key);
		await ops(b.id, [{ op: 'move_frame', id: 'a', x: 300, y: 200 }], {}, anna.key);
		await ops(b.id, [{ op: 'set_title', title: 'Mio' }]);
		const res = (await (await api('GET', `/boards/${b.id}/revs`)).json()) as {
			rev: number;
			revisions: { rev: number; by: string; ops: string[] }[];
		};
		expect(res.rev).toBe(4);
		expect(res.revisions.map((r) => [r.rev, r.by])).toEqual([
			[4, expect.any(String)],
			[3, anna.name],
			[1, expect.any(String)],
		]);
		expect(res.revisions[1].ops).toEqual(['move_frame a']);
		// The folded step's layout is gone; the kept ones are readable.
		expect((await api('GET', `/boards/${b.id}/revs/2`)).status).toBe(404);
		const three = (await (await api('GET', `/boards/${b.id}/revs/3`)).json()) as {
			frames: Frame[];
			view: { frames: { src: string }[] };
		};
		expect(three.frames[0]).toMatchObject({ x: 300, y: 200 });
		expect(three.view.frames[0].src).toContain(`/${id}/`);
	});

	it('restore an old layout as a new revision, detaching what hung on frames it drops', async () => {
		const id = await shard();
		const b = await board([{ frames: [{ id: 'a', shard: id }] }]);
		await ops(b.id, [{ op: 'add_frame', id: 'b', shard: id, section: 's1' }]);
		const after = await read(b.id);
		const fb = after.frames.find((f) => f.id === 'b')!;
		const key = newId();
		const made = await pub('POST', `/${b.id}/marks`, key, { ...stroke('b'), name: 'Giulia' });
		expect(made.status).toBe(201);
		const mark = (await made.json()) as Mark;

		const res = await api('POST', `/boards/${b.id}/restore`, { rev: 1 });
		expect(await res.json()).toEqual({ rev: 3 });
		const restored = await read(b.id);
		expect(restored.frames.map((f) => f.id)).toEqual(['a']);
		const v = await view(b.id, key);
		expect(v.marks.find((m) => m.id === mark.id)).toMatchObject({
			on: null,
			x: fb.x + 10,
			y: fb.y + 20,
		});
		// Restoring is a step of its own, never folded.
		const revs = (await (await api('GET', `/boards/${b.id}/revs`)).json()) as {
			revisions: { ops: string[] }[];
		};
		expect(revs.revisions[0].ops).toEqual(['restore 1']);
	});

	it('are gone with the board when it is purged', async () => {
		const id = await shard();
		const b = await board([{ frames: [{ id: 'a', shard: id }] }]);
		await ops(b.id, [{ op: 'set_title', title: 'x' }]);
		expect((await api('DELETE', `/boards/${b.id}?purge=1`)).status).toBe(204);
		expect((await api('GET', `/boards/${b.id}/revs/1`)).status).toBe(404);
	});
});

describe('board marks', () => {
	it('are made by anyone with the link, under the name they give, and changed by them or the team', async () => {
		const id = await shard();
		const b = await board([{ frames: [{ id: 'a', shard: id }] }]);
		const giulia = newId();
		const made = (await (
			await pub('POST', `/${b.id}/marks`, giulia, { ...stroke('a'), name: 'Giulia' })
		).json()) as Mark;
		expect(made).toMatchObject({
			kind: 'ink',
			on: 'a',
			mine: true,
			canEdit: true,
			author: { name: 'Giulia', team: false },
		});

		const other = newId();
		const seen = (await view(b.id, other)).marks[0];
		expect(seen).toMatchObject({ mine: false, canEdit: false });
		expect((await pub('PATCH', `/${b.id}/marks/${made.id}`, other, { x: 0 })).status).toBe(403);
		expect((await pub('DELETE', `/${b.id}/marks/${made.id}`, other)).status).toBe(403);

		const m = await member();
		const moved = await pub('PATCH', `/${b.id}/marks/${made.id}`, m.key, { x: 50, on: null });
		expect(moved.status).toBe(200);
		expect((await moved.json()) as Mark).toMatchObject({ x: 50, on: null });
	});

	it('refuse what they cannot hold', async () => {
		const id = await shard();
		const b = await board([{ frames: [{ id: 'a', shard: id }] }]);
		const key = newId();
		const post = (body: object) => pub('POST', `/${b.id}/marks`, key, { name: 'G', ...body });
		expect((await post({ ...stroke(null), data: { points: [[0, 0]] } })).status).toBe(400);
		const long = Array.from({ length: 2001 }, (_, i) => [i, i]);
		expect((await post({ ...stroke(null), data: { points: long } })).status).toBe(400);
		expect((await post({ kind: 'note', x: 0, y: 0, data: { text: '' } })).status).toBe(400);
		expect(
			(await post({ kind: 'note', x: 0, y: 0, data: { text: 'x'.repeat(4001) } })).status,
		).toBe(400);
		expect((await post({ ...stroke('nope') })).status).toBe(400);
		expect((await post({ ...stroke(null), teamOnly: true })).status).toBe(403);
		expect((await pub('POST', `/${b.id}/marks`, key, stroke(null))).status).toBe(400);
		expect((await pub('POST', `/${b.id}/marks`, null, { ...stroke(null), name: 'G' })).status).toBe(
			403,
		);
	});

	it('keep what hangs on a deleted note where it was, and bring the note back', async () => {
		const id = await shard();
		const b = await board([{ frames: [{ id: 'a', shard: id }] }]);
		const m = await member();
		const note = (await (
			await pub('POST', `/${b.id}/marks`, m.key, {
				kind: 'note',
				x: 100,
				y: 50,
				on: 'a',
				data: { text: 'Prezzi' },
			})
		).json()) as Mark;
		const ink = (await (
			await pub('POST', `/${b.id}/marks`, m.key, stroke(note.id, 5, 6))
		).json()) as Mark;
		const frame = (await read(b.id)).frames[0];

		expect((await pub('DELETE', `/${b.id}/marks/${note.id}`, m.key)).status).toBe(204);
		const v = await view(b.id, m.key);
		expect(v.marks.map((x) => x.id)).toEqual([ink.id]);
		expect(v.marks[0]).toMatchObject({ on: null, x: frame.x + 100 + 5, y: frame.y + 50 + 6 });

		const back = await pub('PATCH', `/${b.id}/marks/${note.id}`, m.key, { deleted: false });
		expect(back.status).toBe(200);
		const history = (await (await api('GET', `/boards/${b.id}/revs`, undefined, m.key)).json()) as {
			marks: { kind: string; markId: string }[];
		};
		expect(history.marks.filter((e) => e.markId === note.id).map((e) => e.kind)).toEqual([
			'restore',
			'delete',
			'create',
		]);
	});

	it('come back on the plane when the frame or the note they were on is gone', async () => {
		const id = await shard();
		const b = await board([{ frames: [{ id: 'a', shard: id }] }]);
		const m = await member();
		const add = async (body: object) =>
			(await (await pub('POST', `/${b.id}/marks`, m.key, body)).json()) as Mark;
		const at = (on: string, x: number, y: number) => ({
			kind: 'note',
			x,
			y,
			on,
			data: { text: 'Prezzi' },
		});
		const frame = (await read(b.id)).frames[0];
		const note = await add(at('a', 100, 50));
		const over = await add(at(note.id, 5, 6));
		const arrow = await add({
			kind: 'arrow',
			data: { from: { x: 1, y: 2, on: 'a' }, to: { x: 3, y: 4, on: note.id } },
		});
		for (const x of [arrow, over, note]) {
			expect((await pub('DELETE', `/${b.id}/marks/${x.id}`, m.key)).status).toBe(204);
		}
		await ops(b.id, [{ op: 'remove_frame', id: 'a' }]);

		for (const x of [over, arrow, note]) {
			const back = await pub('PATCH', `/${b.id}/marks/${x.id}`, m.key, { deleted: false });
			expect(back.status).toBe(200);
		}
		const { marks } = await view(b.id, m.key);
		const seen = (x: Mark) => marks.find((k) => k.id === x.id);
		expect(seen(note)).toMatchObject({ on: null, x: frame.x + 100, y: frame.y + 50 });
		expect(seen(over)).toMatchObject({ on: null, x: frame.x + 105, y: frame.y + 56 });
		expect(seen(arrow)).toMatchObject({
			data: {
				from: { on: null, x: frame.x + 1, y: frame.y + 2 },
				to: { on: null, x: frame.x + 103, y: frame.y + 54 },
			},
		});
	});

	it('hide what hangs on a team-only note from anyone outside the team', async () => {
		const b = await board([{ title: 'S', frames: [{ id: 'a', shard: await shard() }] }]);
		const m = await member();
		const made = async (body: object) =>
			(await (await pub('POST', `/${b.id}/marks`, m.key, body)).json()) as Mark;
		const note = await made({
			kind: 'note',
			data: { text: 'solo noi', color: 1, w: 220 },
			x: 900,
			y: 900,
			on: null,
			teamOnly: true,
		});
		const arrow = await made({
			kind: 'arrow',
			data: {
				from: { on: note.id, x: 5, y: 5 },
				to: { on: 'a', x: 5, y: 5 },
				color: 1,
			},
			x: 0,
			y: 0,
			on: null,
		});
		expect((await view(b.id, m.key)).marks.map((x) => x.id)).toContain(arrow.id);
		expect((await view(b.id)).marks).toEqual([]);
	});

	it('hide what hangs on a proposal from anyone outside the team', async () => {
		const id = await shard();
		const p = (await (
			await api(
				'POST',
				`/mocks/${id}/proposals`,
				(() => {
					const f = new FormData();
					f.append('file:index.html', new Blob(['p']), 'index.html');
					return f;
				})(),
			)
		).json()) as { n: number };
		const b = await board([
			{
				frames: [
					{ id: 'a', shard: id },
					{ id: 'p', shard: id, proposal: p.n },
				],
			},
		]);
		const m = await member();
		await pub('POST', `/${b.id}/marks`, m.key, stroke('p'));
		const note = (await (
			await pub('POST', `/${b.id}/marks`, m.key, {
				kind: 'note',
				x: 0,
				y: 0,
				on: 'p',
				data: { text: 'internal' },
			})
		).json()) as Mark;
		await pub('POST', `/${b.id}/marks`, m.key, stroke(note.id));
		await pub('POST', `/${b.id}/comments`, m.key, {
			body: 'on p',
			anchor: { board: { x: 1, y: 1, on: 'p' } },
		});
		expect((await view(b.id, m.key)).marks).toHaveLength(3);
		const guest = await view(b.id, newId());
		expect(guest.marks).toEqual([]);
		expect(guest.comments).toEqual([]);
		// Nor can a guest attach to it.
		expect(
			(await pub('POST', `/${b.id}/marks`, newId(), { ...stroke('p'), name: 'G' })).status,
		).toBe(400);
	});
});

describe('board comments', () => {
	it('are numbered threads on the plane, a frame or a mark, read by the agent through the API', async () => {
		const id = await shard();
		const b = await board([{ frames: [{ id: 'a', shard: id }] }]);
		const key = newId();
		const ink = (await (
			await pub('POST', `/${b.id}/marks`, key, { ...stroke('a'), name: 'Giulia' })
		).json()) as Mark;
		const post = (anchor: object) =>
			pub('POST', `/${b.id}/comments`, key, { body: 'Questo?', name: 'Giulia', anchor });
		expect((await post({ board: { x: 0, y: 0, on: 'a' } })).status).toBe(201);
		expect((await post({ board: { x: 0, y: 0, on: ink.id } })).status).toBe(201);
		expect((await post({ board: { x: 5, y: 5, on: null } })).status).toBe(201);
		expect((await post({ board: { x: 0, y: 0, on: 'nope' } })).status).toBe(400);
		expect((await post({ selector: 'p' })).status).toBe(400);

		const { comments } = (await (await api('GET', `/boards/${b.id}/comments`)).json()) as {
			comments: { number: number; version: number; page: string }[];
		};
		expect(comments.map((c) => [c.number, c.version, c.page])).toEqual([
			[1, 0, ''],
			[2, 0, ''],
			[3, 0, ''],
		]);
		const resolved = await api('PATCH', `/boards/${b.id}/comments/2`, { resolved: true });
		expect(resolved.status).toBe(200);
		const reply = await api('POST', `/boards/${b.id}/comments/1/replies`, { body: 'Sì' });
		expect(reply.status).toBe(201);
	});

	it('stay where their frame was when it leaves, and keep their mark through a deletion', async () => {
		const id = await shard();
		const b = await board([
			{
				frames: [
					{ id: 'a', shard: id },
					{ id: 'b', shard: id },
				],
			},
		]);
		const m = await member();
		const fb = (await read(b.id)).frames[1];
		const ink = (await (await pub('POST', `/${b.id}/marks`, m.key, stroke('a'))).json()) as Mark;
		await pub('POST', `/${b.id}/comments`, m.key, {
			body: 'one',
			anchor: { board: { x: 3, y: 4, on: 'b' } },
		});
		await pub('POST', `/${b.id}/comments`, m.key, {
			body: 'two',
			anchor: { board: { x: 0, y: 0, on: ink.id } },
		});

		await ops(b.id, [{ op: 'remove_frame', id: 'b' }], {}, m.key);
		await pub('DELETE', `/${b.id}/marks/${ink.id}`, m.key);
		const fa = (await read(b.id)).frames[0];
		const v = await view(b.id, m.key);
		const [one, two] = v.comments;
		expect(one.anchor.board).toEqual({ x: fb.x + 3, y: fb.y + 4, on: null, was: 'frame' });
		// The thread keeps its mark, with the point the pin stood at: the stroke's last point.
		expect(two.anchor.board).toMatchObject({ on: ink.id, x: fa.x + 10 + 60, y: fa.y + 20 + 40 });
	});

	it('count the open threads of each frame’s page on the board', async () => {
		const id = await shard({ 'index.html': 'i', 'b.html': 'b' });
		await api('PATCH', `/mocks/${id}`, { comments: true });
		const b = await board([
			{
				frames: [
					{ id: 'a', shard: id },
					{ id: 'b', shard: id, page: 'b.html' },
				],
			},
		]);
		const key = newId();
		const comment = (page: string) =>
			pub('POST', `/${id}/comments`, key, { body: 'x', name: 'G', version: 1, page, anchor: {} });
		expect((await comment('index.html')).status).toBe(201);
		await comment('index.html');
		await comment('b.html');
		expect((await view(b.id)).threads).toEqual({ a: 2, b: 1 });
	});
});
