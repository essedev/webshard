import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { getManifest, newId } from '../src/mocks';

const BASE = 'https://webshard.esse.dev';
const OWNER = 'test-token';

type Proposal = {
	n: number;
	token: string;
	rev: number;
	base: number;
	state: string;
	conflicts: string[];
	resolves: number[];
	url: string;
	files: string[];
	from?: Record<string, string>;
	by: string;
	acceptedAs?: number;
	reason?: string | null;
};
type Version = {
	n: number;
	message?: string;
	by?: string;
	fromProposal?: number;
	from?: Record<string, string>;
};
type Mock = { id: string; version: number; versions: Version[]; proposals: Proposal[] };

const PAGE = [
	'<h1>Listino 2027</h1>',
	'<p>Tre piani</p>',
	'<div>Base</div>',
	'<div>Studio</div>',
	'<div>Agenzia</div>',
]
	.map((l) => `${l}\n`)
	.join('');

function form(files: Record<string, string>, extra: Record<string, string> = {}): FormData {
	const f = new FormData();
	for (const [path, body] of Object.entries(files))
		f.append(`file:${path}`, new Blob([body]), path);
	for (const [k, v] of Object.entries(extra)) f.append(k, v);
	return f;
}

function call(method: string, path: string, body?: FormData | object, token = OWNER) {
	const json = body !== undefined && !(body instanceof FormData);
	return SELF.fetch(`${BASE}/_api/mocks${path}`, {
		method,
		headers: {
			Authorization: `Bearer ${token}`,
			...(json ? { 'Content-Type': 'application/json' } : {}),
		},
		body: json ? JSON.stringify(body) : (body as FormData | undefined),
	});
}

async function create(files: Record<string, string> = { 'index.html': PAGE }) {
	const res = await call('POST', '', form(files));
	expect(res.status).toBe(201);
	return (await res.json()) as Mock;
}

async function push(id: string, files: Record<string, string>, extra: Record<string, string> = {}) {
	return call('PUT', `/${id}`, form(files, extra));
}

async function proposeTo(
	id: string,
	files: Record<string, string>,
	extra: Record<string, string> = {},
) {
	return call('POST', `/${id}/proposals`, form(files, extra));
}

async function mock(id: string) {
	return (await (await call('GET', `/${id}`)).json()) as Mock;
}

async function contentOrigin(id: string) {
	return `https://${(await getManifest(env.MOCKS, id))!.subdomain}-webshard.esse.dev`;
}

async function served(id: string, path = '') {
	const res = await SELF.fetch(`${await contentOrigin(id)}/${id}/${path}`);
	if (res.status !== 200) return res.status;
	return (await res.text()).replace(/<script src="\/_webshard\/frame\.js"[^>]*><\/script>$/, '');
}

async function member(name = `M${newId().slice(0, 8)}`) {
	const added = (await (
		await SELF.fetch(`${BASE}/_api/team`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${OWNER}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ name }),
		})
	).json()) as { code: string };
	const joined = (await (
		await SELF.fetch(`${BASE}/_c/join`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ code: added.code, device: 'cli' }),
		})
	).json()) as { key: string };
	return { name, key: joined.key };
}

function review(method: string, id: string, rest = '', key?: string, body?: object) {
	return SELF.fetch(`${BASE}/_c/${id}/comments${rest}`, {
		method,
		headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Webshard-Key': key } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	});
}

describe('push with a base', () => {
	it('is refused when a newer version came out, and says which', async () => {
		const m = await create();
		expect(
			(await push(m.id, { 'index.html': 'two' }, { base: '1', message: 'second' })).status,
		).toBe(200);
		const stale = await push(m.id, { 'index.html': 'mine' }, { base: '1' });
		expect(stale.status).toBe(409);
		const body = (await stale.json()) as {
			latest: number;
			base: number;
			since: { n: number; message: string }[];
		};
		expect(body).toMatchObject({ latest: 2, base: 1, since: [{ n: 2, message: 'second' }] });
		expect(await served(m.id)).toBe('two');
		expect((await mock(m.id)).version).toBe(2);
	});

	it('goes out when forced, and the log says it replaced newer versions', async () => {
		const m = await create();
		await push(m.id, { 'index.html': 'two' });
		const forced = await push(m.id, { 'index.html': 'mine' }, { base: '1', force: '1' });
		expect(forced.status).toBe(200);
		expect(await served(m.id)).toBe('mine');
		const { activity } = (await (
			await SELF.fetch(`${BASE}/_api/activity?mock=${m.id}`, {
				headers: { Authorization: `Bearer ${OWNER}` },
			})
		).json()) as { activity: { action: string; detail: Record<string, unknown> }[] };
		expect(activity[0]).toMatchObject({ action: 'mock.push', detail: { version: 3, forced: 1 } });
	});

	it('without a base behaves as before, and records who pushed', async () => {
		const m = await create();
		expect((await push(m.id, { 'index.html': 'two' })).status).toBe(200);
		expect((await mock(m.id)).versions.map((v) => v.by)).toEqual(['owner', 'owner']);
	});

	it('never loses a version to a concurrent push', async () => {
		const m = await create();
		const results = await Promise.all(
			['a', 'b', 'c'].map((x) => push(m.id, { 'index.html': `page ${x}` })),
		);
		expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
		const after = await mock(m.id);
		expect(after.versions.map((v) => v.n)).toEqual([1, 2, 3, 4]);
		const pages = await Promise.all([2, 3, 4].map((n) => served(m.id, `@${n}/`)));
		expect(pages.sort()).toEqual(['page a', 'page b', 'page c']);
	});

	it('keeps the bytes of unchanged files instead of storing them again', async () => {
		const m = await create({ 'index.html': 'one', 'logo.png': 'PNG' });
		await push(m.id, { 'index.html': 'two', 'logo.png': 'PNG' });
		const v2 = (await mock(m.id)).versions[1];
		expect(v2.from).toEqual({ 'logo.png': '1' });
		expect(await served(m.id, 'logo.png')).toBe('PNG');
	});

	it('serves the files of a version for pull', async () => {
		const m = await create({ 'index.html': 'one', 'css/a.css': 'p{}' });
		await push(m.id, { 'index.html': 'two', 'css/a.css': 'p{}' });
		const res = await call('GET', `/${m.id}/versions/1/files/css/a.css`);
		expect(res.status).toBe(200);
		expect(await res.text()).toBe('p{}');
		expect(await (await call('GET', `/${m.id}/versions/1/files/index.html`)).text()).toBe('one');
		expect((await call('GET', `/${m.id}/versions/9/files/index.html`)).status).toBe(404);
		expect((await call('GET', `/${m.id}/versions/1/files/nope.html`)).status).toBe(404);
	});
});

describe('proposals', () => {
	it('are served at their secret path only, while the link keeps the latest version', async () => {
		const m = await create();
		const res = await proposeTo(
			m.id,
			{ 'index.html': PAGE.replace('Studio', 'Studio *') },
			{ message: 'Studio first' },
		);
		expect(res.status).toBe(201);
		const p = (await res.json()) as Proposal;
		expect(p).toMatchObject({ n: 1, rev: 1, base: 1, state: 'open', by: 'owner' });
		expect(p.url).toBe(`${BASE}/${m.id}/~${p.token}/`);
		expect(await served(m.id)).toBe(PAGE);
		expect(await served(m.id, `~${p.token}/`)).toContain('Studio *');
		expect(await served(m.id, `~${newId()}/`)).toBe(404);
		const html = await (
			await SELF.fetch(`${await contentOrigin(m.id)}/${m.id}/~${p.token}/`)
		).text();
		expect(html).toContain('data-webshard-version="1" data-webshard-proposal="1"');
	});

	it('turn comments on, since the team reviews them in the review page', async () => {
		const m = await create();
		await proposeTo(m.id, { 'index.html': 'x' });
		expect(((await mock(m.id)) as unknown as { comments: boolean }).comments).toBe(true);
	});

	it('exist for the team only on the review routes', async () => {
		const m = await create();
		await call('PATCH', `/${m.id}`, { comments: true });
		await proposeTo(m.id, { 'index.html': 'x' });
		const guest = (await (await review('GET', m.id)).json()) as Record<string, unknown>;
		expect(guest).not.toHaveProperty('proposals');
		const { key } = await member();
		const team = (await (await review('GET', m.id, '', key)).json()) as { proposals: Proposal[] };
		expect(team.proposals.map((p) => p.n)).toEqual([1]);
	});

	it('made from an older version are merged onto the latest one', async () => {
		const m = await create();
		await push(m.id, { 'index.html': PAGE.replace('Listino 2027', 'Prezzi 2027') });
		const res = await proposeTo(
			m.id,
			{ 'index.html': PAGE.replace('<div>Agenzia</div>', '<div>Agenzia+</div>') },
			{ base: '1' },
		);
		expect(res.status).toBe(201);
		const p = (await res.json()) as Proposal;
		expect(p.base).toBe(2);
		const page = await served(m.id, `~${p.token}/`);
		expect(page).toContain('Prezzi 2027');
		expect(page).toContain('Agenzia+');
	});

	it('that conflict with the latest version are refused with the marked files', async () => {
		const m = await create();
		await push(m.id, { 'index.html': PAGE.replace('Tre piani', 'Due piani') });
		const res = await proposeTo(
			m.id,
			{ 'index.html': PAGE.replace('Tre piani', 'Quattro piani') },
			{ base: '1' },
		);
		expect(res.status).toBe(409);
		const body = (await res.json()) as {
			conflicts: string[];
			files: Record<string, string>;
			latest: number;
		};
		expect(body.conflicts).toEqual(['index.html']);
		expect(body.latest).toBe(2);
		expect(body.files['index.html']).toContain(
			'<<<<<<< proposal\n<p>Quattro piani</p>\n=======\n<p>Due piani</p>\n>>>>>>> version 2\n',
		);
		expect((await mock(m.id)).proposals).toEqual([]);
	});

	it('follow every new version, or are marked as in conflict with it', async () => {
		const m = await create();
		const clean = (await (
			await proposeTo(m.id, {
				'index.html': PAGE.replace('<div>Agenzia</div>', '<div>Agenzia+</div>'),
			})
		).json()) as Proposal;
		const clash = (await (
			await proposeTo(m.id, { 'index.html': PAGE.replace('Listino 2027', 'Listino!') })
		).json()) as Proposal;
		await push(m.id, { 'index.html': PAGE.replace('Listino 2027', 'Prezzi 2027') });
		const after = await mock(m.id);
		const [a, b] = after.proposals;
		expect(a).toMatchObject({ n: clean.n, base: 2, rev: 2, state: 'open' });
		expect(await served(m.id, `~${a.token}/`)).toContain('Prezzi 2027');
		expect(b).toMatchObject({
			n: clash.n,
			base: 1,
			rev: 1,
			state: 'conflict',
			conflicts: ['index.html'],
		});
		const refused = await call('POST', `/${m.id}/proposals/${clash.n}/accept`);
		expect(refused.status).toBe(409);
		// Its author updates it from the latest version, and it can go out.
		const fixed = await call(
			'PUT',
			`/${m.id}/proposals/${clash.n}`,
			form({ 'index.html': PAGE.replace('Listino 2027', 'Prezzi 2027!') }, { base: '2' }),
		);
		expect(fixed.status).toBe(200);
		expect((await fixed.json()) as Proposal).toMatchObject({
			base: 2,
			rev: 2,
			state: 'open',
			conflicts: [],
		});
	});

	it('accepted become the next version, resolve their threads and carry the others along', async () => {
		const m = await create();
		await call('PATCH', `/${m.id}`, { comments: true });
		const thread = await review('POST', m.id, '', 'k'.repeat(22), {
			version: 1,
			page: 'index.html',
			anchor: { selector: 'div' },
			body: 'Studio must stand out',
			name: 'Giulia',
		});
		expect(thread.status).toBe(201);
		const { number } = (await thread.json()) as { number: number };
		const first = (await (
			await proposeTo(
				m.id,
				{ 'index.html': PAGE.replace('<div>Studio</div>', '<div class="pick">Studio</div>') },
				{ resolves: String(number), message: 'Studio in evidenza' },
			)
		).json()) as Proposal;
		const second = (await (
			await proposeTo(m.id, { 'index.html': PAGE.replace('Listino 2027', 'Prezzi 2027') })
		).json()) as Proposal;

		const res = await call('POST', `/${m.id}/proposals/${first.n}/accept`);
		expect(res.status).toBe(200);
		const { version, proposal } = (await res.json()) as { version: Version; proposal: Proposal };
		expect(version).toMatchObject({
			n: 2,
			message: 'Studio in evidenza',
			by: 'owner',
			fromProposal: first.n,
			proposedBy: 'owner',
		});
		expect(proposal).toMatchObject({ state: 'accepted', acceptedAs: 2 });
		expect(await served(m.id)).toContain('class="pick"');
		expect(await served(m.id, `~${first.token}/`)).toBe(404);

		const { comments } = (await (await call('GET', `/${m.id}/comments`)).json()) as {
			comments: { number: number; resolution: { version: number; note: string } | null }[];
		};
		expect(comments.find((c) => c.number === number)?.resolution).toMatchObject({
			version: 2,
			note: 'Studio in evidenza',
		});

		const other = (await mock(m.id)).proposals.find((p) => p.n === second.n)!;
		expect(other).toMatchObject({ base: 2, state: 'open' });
		expect(await served(m.id, `~${other.token}/`)).toContain('class="pick"');
		expect((await call('POST', `/${m.id}/proposals/${first.n}/accept`)).status).toBe(409);
	});

	it('discarded are no longer served, with the reason kept', async () => {
		const m = await create();
		const p = (await (await proposeTo(m.id, { 'index.html': 'x' })).json()) as Proposal;
		const res = await call('POST', `/${m.id}/proposals/${p.n}/discard`, { reason: 'not now' });
		expect(res.status).toBe(200);
		expect((await res.json()) as Proposal).toMatchObject({ state: 'discarded', reason: 'not now' });
		expect(await served(m.id, `~${p.token}/`)).toBe(404);
		expect((await call('POST', `/${m.id}/proposals/${p.n}/accept`)).status).toBe(409);
	});

	it('may send only the files they change, the others kept from the base', async () => {
		const m = await create({ 'index.html': PAGE, 'logo.png': 'PNG' });
		const res = await proposeTo(
			m.id,
			{ 'index.html': PAGE.replace('Studio', 'Studio!') },
			{ inherit: '1' },
		);
		expect(res.status).toBe(201);
		const p = (await res.json()) as Proposal;
		expect(p.files).toEqual(['index.html', 'logo.png']);
		expect(p.from).toEqual({ 'logo.png': '1' });
		expect(await served(m.id, `~${p.token}/logo.png`)).toBe('PNG');
		const accepted = (await (await call('POST', `/${m.id}/proposals/${p.n}/accept`)).json()) as {
			version: Version;
		};
		expect(accepted.version.n).toBe(2);
		expect(await served(m.id, 'logo.png')).toBe('PNG');
	});

	it('refuse an unknown thread, a missing entry page and more than the limit', async () => {
		const m = await create();
		expect((await proposeTo(m.id, { 'index.html': 'x' }, { resolves: '42' })).status).toBe(400);
		expect((await proposeTo(m.id, { 'other.html': 'x' })).status).toBe(400);
		for (let i = 0; i < 20; i++)
			expect((await proposeTo(m.id, { 'index.html': `x${i}` })).status).toBe(201);
		expect((await proposeTo(m.id, { 'index.html': 'one too many' })).status).toBe(400);
	});

	it('take threads from the team only, which an update can resolve', async () => {
		const m = await create();
		await call('PATCH', `/${m.id}`, { comments: true });
		const p = (await (await proposeTo(m.id, { 'index.html': PAGE })).json()) as Proposal;
		const on = {
			proposal: p.n,
			page: 'index.html',
			anchor: { selector: 'h1' },
			body: 'Thinner border',
		};
		expect((await review('POST', m.id, '', 'g'.repeat(22), { ...on, name: 'Guest' })).status).toBe(
			403,
		);
		const { key } = await member();
		const written = await review('POST', m.id, '', key, on);
		expect(written.status).toBe(201);
		const thread = (await written.json()) as {
			number: number;
			proposal: number;
			teamOnly: boolean;
		};
		expect(thread).toMatchObject({ proposal: p.n, teamOnly: true });
		const guest = (await (await review('GET', m.id)).json()) as { comments: unknown[] };
		expect(guest.comments).toEqual([]);

		const updated = await call(
			'PUT',
			`/${m.id}/proposals/${p.n}`,
			form(
				{ 'index.html': `${PAGE}<!-- thin -->\n` },
				{ resolves: String(thread.number), message: 'Thinner' },
			),
		);
		expect(updated.status).toBe(200);
		expect(((await updated.json()) as Proposal).resolves).toEqual([]);
		const { comments } = (await (await call('GET', `/${m.id}/comments`)).json()) as {
			comments: { number: number; resolution: { version: number | null; note: string } | null }[];
		};
		expect(comments.find((c) => c.number === thread.number)?.resolution).toMatchObject({
			version: null,
			note: 'proposal 1: Thinner',
		});
	});
});

describe('guards from the personas round', () => {
	const MARKED = 'a\n<<<<<<< proposal\nb\n=======\nc\n>>>>>>> version 2\nd\n';

	it('never publish or propose a page that still holds conflict markers', async () => {
		const m = await create();
		const pushed = await push(m.id, { 'index.html': MARKED });
		expect(pushed.status).toBe(400);
		expect(((await pushed.json()) as { error: string }).error).toContain(
			'conflict markers are still in index.html',
		);
		expect((await proposeTo(m.id, { 'index.html': MARKED })).status).toBe(400);
		// Forced, a push goes out as it is: the owner said so.
		expect((await push(m.id, { 'index.html': MARKED }, { force: '1' })).status).toBe(200);
	});

	it('keep the pages a browser did not drop when it asks to inherit them', async () => {
		const m = await create({ 'index.html': 'home', 'servizi.html': 'servizi' });
		expect((await push(m.id, { 'index.html': 'home 2' }, { inherit: '1' })).status).toBe(200);
		expect(await served(m.id, 'servizi.html')).toBe('servizi');
		expect(await served(m.id)).toBe('home 2');
	});

	it('move the threads of an accepted proposal to the version it became', async () => {
		const m = await create();
		const p = (await (await proposeTo(m.id, { 'index.html': `${PAGE}x\n` })).json()) as Proposal;
		const { key } = await member();
		const thread = (await (
			await review('POST', m.id, '', key, {
				proposal: p.n,
				page: 'index.html',
				anchor: { selector: 'h1' },
				body: 'Darker?',
			})
		).json()) as { id: string };
		await call('POST', `/${m.id}/proposals/${p.n}/accept`);
		const { comments } = (await (await review('GET', m.id, '', key)).json()) as {
			comments: { id: string; proposal: number | null; version: number }[];
		};
		expect(comments.find((c) => c.id === thread.id)).toMatchObject({ proposal: null, version: 2 });
	});

	it('give a page a new ETag in each version, even when its bytes did not change', async () => {
		const m = await create({ 'index.html': 'same', 'other.html': 'a' });
		const first = (await SELF.fetch(`${await contentOrigin(m.id)}/${m.id}/`)).headers.get('ETag');
		await push(m.id, { 'index.html': 'same', 'other.html': 'b' });
		const second = (await SELF.fetch(`${await contentOrigin(m.id)}/${m.id}/`)).headers.get('ETag');
		expect(second).not.toBe(first);
	});

	it('let the owner give themselves a name', async () => {
		const res = await SELF.fetch(`${BASE}/_api/me`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${OWNER}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Simone' }),
		});
		expect(await res.json()).toMatchObject({ name: 'Simone', role: 'owner' });
		const m = await create();
		await push(m.id, { 'index.html': 'two' });
		expect((await mock(m.id)).versions[1].by).toBe('Simone');
	});
});
