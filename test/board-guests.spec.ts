// The board as the only thing a guest is given: its frames open at the board's own addresses,
// which show the version on the board and nothing else of the shard, and stop with it.
import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { newId } from '../src/mocks';

const BASE = 'https://webshard.esse.dev';
const OWNER = 'test-token';

interface Frame {
	id: string;
	src: string | null;
	link: string | null;
	latest: number | null;
	version: number | null;
	same: string;
}
interface Comment {
	id: string;
	number: number | null;
	body: string;
	version: number;
	mine: boolean;
	canResolve: boolean;
	author: { name: string; verified: boolean };
}
interface Review {
	me: { name: string; verified?: boolean; team?: boolean; revoked?: boolean } | null;
	latest: number;
	versions: { n: number }[];
	proposals?: unknown[];
	comments: Comment[];
}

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

function upload(files: Record<string, string>) {
	const f = new FormData();
	for (const [path, body] of Object.entries(files)) {
		f.append(`file:${path}`, new Blob([body]), path);
	}
	return f;
}

async function made<T>(res: Response, status = 201): Promise<T> {
	expect(res.status, await res.clone().text()).toBe(status);
	return (await res.json()) as T;
}

/** A request under `/_c/` with a key, as a browser makes it. */
function browse(key: string | null, method: string, path: string, body?: object) {
	return SELF.fetch(`${BASE}/_c/${path}`, {
		method,
		headers: {
			...(key ? { 'X-Webshard-Key': key } : {}),
			...(body ? { 'Content-Type': 'application/json' } : {}),
			// Each test writes from an address of its own, so the rate limit stays out of the way.
			'CF-Connecting-IP': key ?? 'nobody',
		},
		body: body ? JSON.stringify(body) : undefined,
	});
}

const PAGES = {
	'index.html':
		'<link rel="stylesheet" href="style.css"><h1>Uno</h1><a href="plans.html">Piani</a>',
	'plans.html': '<h1>Piani</h1>',
	'style.css': 'h1 { color: red }',
};

/** A shard with comments on, two versions, and a board that follows it, pins v1 and offers a proposal. */
async function setup() {
	const shard = (
		await made<{ id: string; url: string }>(await api('POST', '/mocks', upload(PAGES)))
	).id;
	await made(await api('PATCH', `/mocks/${shard}`, { comments: true }), 200);
	const second = { ...PAGES, 'index.html': PAGES['index.html'].replace('Uno', 'Due') };
	await made(await api('PUT', `/mocks/${shard}`, upload(second)), 200);
	const proposal = await made<{ n: number; token: string }>(
		await api('POST', `/mocks/${shard}/proposals`, upload(second)),
	);
	const board = (
		await made<{ id: string }>(
			await api('POST', '/boards', {
				title: 'Per il cliente',
				sections: [
					{
						title: 'Pagine',
						frames: [
							{ id: 'now', shard },
							{ id: 'plans', shard, page: 'plans.html' },
							{ id: 'old', shard, version: 1 },
							{ id: 'offer', shard, proposal: proposal.n },
						],
					},
				],
			}),
		)
	).id;
	return { shard, board, proposal };
}

/** The page the review page frames, and the address of that frame. */
async function open(url: string) {
	const page = await SELF.fetch(url, { redirect: 'manual' });
	const html = await page.text();
	const src = /<iframe[^>]* src="([^"]+)"/.exec(html)?.[1].replace(/&amp;/g, '&') ?? '';
	return { page, html, src };
}

const status = async (url: string) => (await SELF.fetch(url, { redirect: 'manual' })).status;
const read = async (ref: string, key: string | null = null) =>
	made<Review>(await browse(key, 'GET', `${ref}/comments`), 200);
const comment = async (key: string | null, ref: string, body: object) =>
	browse(key, 'POST', `${ref}/comments`, { name: 'Marta', ...body });

describe('a board given to a guest', () => {
	it('never carries the id of a shard, its other versions or its proposals', async () => {
		const { shard, board, proposal } = await setup();
		const text = await (await browse(null, 'GET', `${board}/board`)).text();
		expect(text).not.toContain(shard);
		expect(text).not.toContain(proposal.token);
		const frames = (JSON.parse(text) as { frames: Frame[] }).frames;
		expect(frames.map((f) => f.id)).toEqual(['now', 'plans', 'old']);
		expect(frames[0].src).toBe(`${BASE}/${board}~now/index.html?embed=1`);
		expect(frames[0].link).toBe(`${BASE}/${board}~now/index.html`);
		// The pinned frame does not say that a newer version exists.
		expect(frames[2]).toMatchObject({ version: 1, latest: 1 });
		// Frames of one version are told apart from a frame of another: a link followed in the
		// first is looked for in the second, not in the third.
		expect(frames.map((f) => f.same)).toEqual(['now', 'now', 'old']);

		for (const f of frames) {
			const { page, html, src } = await open(f.src!);
			expect(page.status).toBe(200);
			expect(html + src).not.toContain(shard);
			const inside = await SELF.fetch(src);
			expect(inside.status).toBe(200);
			expect(await inside.text()).not.toContain(shard);
		}
		const review = await read(`${board}~now`);
		expect(review).toMatchObject({ latest: 2, versions: [{ n: 2 }] });
		expect(review.proposals).toBeUndefined();
	});

	it('gives the team the shard itself, as before', async () => {
		const { shard, board } = await setup();
		const { code } = await made<{ code: string }>(
			await api('POST', '/team', { name: `M${newId().slice(0, 8)}` }),
		);
		const { key } = await made<{ key: string }>(
			await browse(null, 'POST', 'join', { code, device: 'browser' }),
		);
		const view = await made<{ frames: Frame[] }>(await browse(key, 'GET', `${board}/board`), 200);
		expect(view.frames.map((f) => f.src!.startsWith(`${BASE}/${shard}/`))).toEqual([
			true,
			true,
			true,
			true,
		]);
		expect(view.frames[2].latest).toBe(2);
	});

	it('serves every file of the version on the board, and nothing outside it', async () => {
		const { shard, board, proposal } = await setup();
		const now = await open(`${BASE}/${board}~now/index.html`);
		const host = new URL(now.src).origin;
		expect(await (await SELF.fetch(now.src)).text()).toContain('Due');
		expect(await (await SELF.fetch(`${host}/${board}~old/index.html`)).text()).toContain('Uno');
		expect(await (await SELF.fetch(`${host}/${board}~now/style.css`)).text()).toContain('red');
		// A page the board does not show is still one of that version: its links work.
		expect(await status(`${BASE}/${board}~old/plans.html`)).toBe(200);
		expect(await status(`${BASE}/${board}~now`)).toBe(301);

		for (const path of [
			`${board}~now/@1/index.html`,
			`${board}~now/~${proposal.token}/index.html`,
			`${board}~offer/index.html`,
			`${board}~none/index.html`,
			`${board}~now~old/index.html`,
			`${board}~now/none.html`,
			`${shard}~now/index.html`,
		]) {
			expect(await status(`${BASE}/${path}`), path).toBe(404);
			expect(await status(`${host}/${path}`), path).toBe(404);
		}
		// On another shard's host the same address is not found.
		const other = await made<{ url: string }>(await api('POST', '/mocks', upload(PAGES)));
		const elsewhere = new URL((await open(`${other.url}index.html`)).src).origin;
		expect(await status(`${elsewhere}/${board}~now/index.html`)).toBe(404);
	});

	it('ends with the frame, the board and the shard', async () => {
		const { shard, board } = await setup();
		const host = new URL((await open(`${BASE}/${board}~now/index.html`)).src).origin;
		const served = async (frame: string) => [
			await status(`${BASE}/${board}~${frame}/index.html`),
			await status(`${host}/${board}~${frame}/index.html`),
			(await browse(null, 'GET', `${board}~${frame}/comments`)).status,
		];
		expect(await served('plans')).toEqual([200, 200, 200]);
		await api('POST', `/boards/${board}/ops`, { ops: [{ op: 'remove_frame', id: 'plans' }] });
		expect(await served('plans')).toEqual([404, 404, 404]);
		expect(await served('now')).toEqual([200, 200, 200]);
		await api('DELETE', `/boards/${board}`);
		expect(await served('now')).toEqual([404, 404, 404]);
		await api('PATCH', `/boards/${board}`, { restore: true });
		expect(await served('now')).toEqual([200, 200, 200]);
		await api('DELETE', `/mocks/${shard}`);
		expect(await served('now')).toEqual([404, 404, 404]);
	});

	it('takes comments in a frame, which the shard receives', async () => {
		const { shard, board } = await setup();
		const key = newId();
		const sent = await made<Comment>(
			await comment(key, `${board}~now`, {
				version: 2,
				page: 'index.html',
				anchor: { selector: 'h1' },
				body: 'Titolo troppo lungo',
			}),
		);
		expect(sent).toMatchObject({ mine: true, version: 2, author: { name: 'Marta' } });
		const { comments } = await made<{ comments: Comment[] }>(
			await api('GET', `/mocks/${shard}/comments`),
			200,
		);
		expect(comments.map((c) => c.body)).toEqual(['Titolo troppo lungo']);
		// A pinned frame shows one version, and no other can be written on from there.
		const newer = await comment(key, `${board}~old`, {
			version: 2,
			page: 'index.html',
			anchor: { selector: 'h1' },
			body: 'x',
		});
		expect(newer.status).toBe(400);
	});

	it('takes what was being written when a new version came out', async () => {
		const { shard, board } = await setup();
		const [marta, luca] = [newId(), newId()];
		const place = { version: 2, page: 'index.html', anchor: { selector: 'h1' } };
		const theirs = await made<Comment>(
			await comment(luca, `${board}~now`, { ...place, body: 'di Luca', name: 'Luca' }),
		);
		await made(await api('PUT', `/mocks/${shard}`, upload(PAGES)), 200);
		// Marta's page is still on version 2.
		const at = `${board}~now`;
		await made(await comment(marta, at, { ...place, body: 'mio' }));
		await made(await comment(marta, at, { parent: theirs.id, body: 'anche per me' }));
		expect((await read(at, luca)).comments.map((c) => c.body)).toEqual(['di Luca', 'anche per me']);
		expect((await read(at, marta)).comments.map((c) => c.body)).toEqual(['mio']);
	});

	it('does not name a later version, or its note, on a frame pinned to an earlier one', async () => {
		const { shard, board } = await setup();
		const place = { version: 1, page: 'index.html', anchor: { selector: 'h1' } };
		const c = await made<Comment>(await comment(newId(), shard, { ...place, body: 'x' }));
		const files = upload(PAGES);
		files.append('message', 'nota della v3');
		files.append('resolves', String(c.number));
		await made(await api('PUT', `/mocks/${shard}`, files), 200);
		const whole = await (await browse(null, 'GET', `${shard}/comments`)).text();
		expect(whole).toContain('nota della v3');
		const at = `${board}~old/comments`;
		for (const path of [at, `${at}/${c.id}/history`]) {
			const text = await (await browse(newId(), 'GET', path)).text();
			expect(text).not.toContain('nota della v3');
			expect(text).not.toContain('"version":3');
		}
		expect((await read(`${board}~old`)).comments[0]).toMatchObject({
			resolution: { version: null, note: null },
		});
	});

	it('refuses a revoked key on every address, the board’s and the shard’s', async () => {
		const { shard, board } = await setup();
		const place = { version: 2, page: 'index.html', anchor: { selector: 'h1' } };
		for (const [home, other] of [
			[`/mocks/${shard}`, `${board}~now`],
			[`/boards/${board}`, shard],
		]) {
			const guest = await made<{ id: string; url: string }>(
				await api('POST', `${home}/reviewers`, { name: 'Vera' }),
			);
			const key = guest.url.split('#r=')[1];
			const own = home.startsWith('/mocks') ? shard : `${board}~now`;
			const c = await made<Comment>(
				await browse(key, 'POST', `${own}/comments`, { ...place, body: 'mio' }),
			);
			await made(await api('DELETE', `${home}/reviewers/${guest.id}`), 200);
			for (const ref of [own, other]) {
				const res = await browse(key, 'PATCH', `${ref}/comments/${c.id}`, { body: 'cambiato' });
				expect(res.status, ref).not.toBe(200);
			}
		}
	});

	it('is purged whole, and what its guest wrote on a shard stays under their name', async () => {
		const { shard, board } = await setup();
		const guest = await made<{ url: string }>(
			await api('POST', `/boards/${board}/reviewers`, { name: 'Giulia Riva' }),
		);
		await made(await api('POST', `/boards/${board}/reviewers`, { name: 'Mai Venuto' }));
		const key = guest.url.split('#r=')[1];
		await made(
			await browse(key, 'POST', `${board}~now/comments`, {
				version: 2,
				page: 'index.html',
				anchor: { selector: 'h1' },
				body: 'Qui',
			}),
		);
		expect((await api('DELETE', `/boards/${board}?purge=1`)).status).toBe(204);
		expect((await api('GET', `/boards/${board}`)).status).toBe(404);
		const { comments } = await made<{ comments: Comment[] }>(
			await api('GET', `/mocks/${shard}/comments`),
			200,
		);
		expect(comments[0].author).toMatchObject({ name: 'Giulia Riva', verified: true });
	});

	it('shows the threads of the version on show, and the guest’s own from earlier ones', async () => {
		const { shard, board } = await setup();
		const [marta, luca] = [newId(), newId()];
		const on = (version: number, body: string) => ({
			version,
			page: 'index.html',
			anchor: { selector: 'h1' },
			body,
		});
		const mine = await made<Comment>(await comment(marta, `${board}~now`, on(2, 'mio')));
		const theirs = await made<Comment>(
			await comment(luca, shard, { ...on(2, 'di Luca'), name: 'Luca' }),
		);
		await made(await comment(luca, shard, { ...on(1, 'sulla vecchia'), name: 'Luca' }));
		const bodies = async (ref: string, key: string) =>
			(await read(ref, key)).comments.map((c) => c.body).sort();
		expect(await bodies(`${board}~now`, marta)).toEqual(['di Luca', 'mio']);
		expect(await bodies(`${board}~old`, marta)).toEqual(['mio', 'sulla vecchia']);

		// A new version comes out: Marta still finds her question and the answer to it.
		await made(await api('PUT', `/mocks/${shard}`, upload(PAGES)), 200);
		await made(
			await api('POST', `/mocks/${shard}/comments/${mine.number}/replies`, { body: 'Fatto' }),
		);
		expect(await bodies(`${board}~now`, marta)).toEqual(['Fatto', 'mio']);
		expect(await bodies(`${board}~now`, luca)).toEqual(['di Luca'].concat('sulla vecchia').sort());

		// What is out of sight is out of reach too, with the id in hand.
		const at = `${board}~now/comments`;
		const reply = { parent: theirs.id, body: 'x', name: 'Marta' };
		expect((await browse(marta, 'POST', `${board}~old/comments`, reply)).status).toBe(400);
		expect((await browse(marta, 'GET', `${at}/${theirs.id}/history`)).status).toBe(404);
		expect((await browse(marta, 'PATCH', `${at}/${theirs.id}`, { resolved: true })).status).toBe(
			404,
		);
		expect((await browse(marta, 'DELETE', `${at}/${theirs.id}`)).status).toBe(404);
		// Her own she can take back, and bring back again; the answer to it stays in sight.
		expect((await browse(marta, 'DELETE', `${at}/${mine.id}`)).status).toBe(204);
		expect(await bodies(`${board}~now`, marta)).toEqual(['', 'Fatto']);
		expect((await browse(marta, 'PATCH', `${at}/${mine.id}`, { deleted: false })).status).toBe(200);
	});

	it('never shows a thread of a proposal or of the team', async () => {
		const { shard, board, proposal } = await setup();
		const { code } = await made<{ code: string }>(
			await api('POST', '/team', { name: `M${newId().slice(0, 8)}` }),
		);
		const { key } = await made<{ key: string }>(
			await browse(null, 'POST', 'join', { code, device: 'browser' }),
		);
		const base = { page: 'index.html', anchor: { selector: 'h1' } };
		await made(
			await browse(key, 'POST', `${shard}/comments`, {
				...base,
				version: 2,
				body: 'a',
				teamOnly: true,
			}),
		);
		await made(
			await browse(key, 'POST', `${shard}/comments`, { ...base, proposal: proposal.n, body: 'b' }),
		);
		await made(await browse(key, 'POST', `${shard}/comments`, { ...base, version: 2, body: 'c' }));
		expect((await read(`${board}~now`, newId())).comments.map((c) => c.body)).toEqual(['c']);
		expect((await read(`${board}~now`, key)).comments.map((c) => c.body).sort()).toEqual([
			'a',
			'c',
		]);
	});

	it('is commented under a verified name with a personal link, on the board and in its frames', async () => {
		const { board, shard } = await setup();
		const guest = await made<{ id: string; url: string }>(
			await api('POST', `/boards/${board}/reviewers`, { name: 'Giulia Riva' }),
		);
		expect(guest.url).toMatch(new RegExp(`^${BASE}/${board}/#r=`));
		const key = guest.url.split('#r=')[1];
		const inFrame = await made<Comment>(
			await browse(key, 'POST', `${board}~now/comments`, {
				version: 2,
				page: 'index.html',
				anchor: { selector: 'h1' },
				body: 'Qui',
			}),
		);
		const onBoard = await made<Comment>(
			await browse(key, 'POST', `${board}/comments`, {
				anchor: { board: { x: 10, y: 10, on: null } },
				body: 'Là',
			}),
		);
		for (const c of [inFrame, onBoard]) {
			expect(c.author).toMatchObject({ name: 'Giulia Riva', verified: true });
		}
		expect((await read(`${board}~now`, key)).me).toMatchObject({ name: 'Giulia Riva' });
		// It is the board's link, not the shard's.
		expect((await read(shard, key)).me).toBeNull();

		const list = await made<{ reviewers: { name: string }[] }>(
			await api('GET', `/boards/${board}/reviewers`),
			200,
		);
		expect(list.reviewers.map((r) => r.name)).toEqual(['Giulia Riva']);
		await made(await api('DELETE', `/boards/${board}/reviewers/${guest.id}`), 200);
		expect((await read(`${board}~now`, key)).me).toEqual({ revoked: true });
		const after = await browse(key, 'POST', `${board}/comments`, {
			anchor: { board: { x: 0, y: 0, on: null } },
			body: 'x',
		});
		expect(after.status).toBe(403);
	});
});
