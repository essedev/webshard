import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { newId } from '../src/mocks';

const BASE = 'https://webshard.esse.dev';
const OWNER = 'test-token';

type Comment = {
	id: string;
	body: string;
	mine: boolean;
	teamOnly: boolean;
	author: { name: string; verified: boolean; role: string | null };
};

function api(method: string, path: string, token = OWNER, body?: object) {
	return SELF.fetch(`${BASE}/_api${path}`, {
		method,
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		body: body ? JSON.stringify(body) : undefined,
	});
}

async function createMock(token = OWNER) {
	const f = new FormData();
	f.append('file:index.html', new Blob(['<h1>hi</h1>']), 'index.html');
	const res = await SELF.fetch(`${BASE}/_api/mocks`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${token}` },
		body: f,
	});
	expect(res.status).toBe(201);
	return ((await res.json()) as { id: string }).id;
}

function joinWith(code: string, device = 'browser', replace?: string) {
	return SELF.fetch(`${BASE}/_c/join`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ code, device, replace }),
	});
}

// A new member and the key of one of their devices.
async function member(name = `M${newId().slice(0, 8)}`) {
	const res = await api('POST', '/team', OWNER, { name });
	expect(res.status).toBe(201);
	const added = (await res.json()) as { member: { id: string }; url: string; code: string };
	expect(added.url).toBe(`${BASE}/_app/#i=${added.code}`);
	const joined = (await (await joinWith(added.code)).json()) as { key: string };
	return { id: added.member.id, name, key: joined.key };
}

function comments(method: string, id: string, rest: string, key?: string, body?: object) {
	const headers: Record<string, string> = { 'Content-Type': 'application/json' };
	if (key) headers['X-Webshard-Key'] = key;
	return SELF.fetch(`${BASE}/_c/${id}/comments${rest}`, {
		method,
		headers,
		body: body ? JSON.stringify(body) : undefined,
	});
}

const draft = (extra: object = {}) => ({
	version: 1,
	page: 'index.html',
	anchor: { selector: 'h1' },
	body: 'Bigger',
	name: 'Someone',
	...extra,
});

describe('invites', () => {
	it('hand out a key once, and only within their week', async () => {
		const res = await api('POST', '/team', OWNER, { name: 'Anna' + newId().slice(0, 4) });
		const { code } = (await res.json()) as { code: string };
		const first = await joinWith(code);
		expect(first.status).toBe(201);
		expect((await joinWith(code)).status).toBe(403);

		const m = await member();
		const again = (await (await api('POST', `/team/${m.id}/invites`)).json()) as { code: string };
		await env.DB.prepare(
			"UPDATE invites SET expires_at = '2000-01-01T00:00:00.000Z' WHERE used_at IS NULL",
		).run();
		expect((await joinWith(again.code)).status).toBe(403);
		expect((await joinWith('short')).status).toBe(400);
	});

	it('revoke the key a browser held when it joins again', async () => {
		const m = await member();
		const invite = (await (await api('POST', `/team/${m.id}/invites`)).json()) as { code: string };
		const second = (await (await joinWith(invite.code, 'browser', m.key)).json()) as {
			key: string;
		};
		expect((await api('GET', '/mocks', m.key)).status).toBe(401);
		expect((await api('GET', '/mocks', second.key)).status).toBe(200);
	});
});

describe('roles', () => {
	it('let members work on mocks and keep the team and purges to the owner', async () => {
		const m = await member();
		const id = await createMock(m.key);
		expect((await api('PATCH', `/mocks/${id}`, m.key, { label: 'x' })).status).toBe(200);
		expect((await api('POST', `/mocks/${id}/reviewers`, m.key, { name: 'Guest' })).status).toBe(
			201,
		);
		expect((await api('DELETE', `/mocks/${id}?purge=1`, m.key)).status).toBe(403);
		expect((await api('POST', '/team', m.key, { name: 'Nope' })).status).toBe(403);
		expect((await api('DELETE', `/team/${m.id}`, m.key)).status).toBe(403);
		expect((await api('GET', '/team', m.key)).status).toBe(200);
		expect((await api('GET', '/mocks', 'x'.repeat(44))).status).toBe(401);
	});

	it('give the owner a name of their own through an invite for themselves', async () => {
		const res = await api('POST', '/team/me/invites', OWNER, { name: 'Simone' });
		expect(res.status).toBe(201);
		const { code } = (await res.json()) as { code: string };
		const { key, member: who } = (await (await joinWith(code, 'cli')).json()) as {
			key: string;
			member: { name: string; role: string };
		};
		expect(who).toEqual({ name: 'Simone', role: 'owner' });
		const id = await createMock(key);
		expect((await api('DELETE', `/mocks/${id}?purge=1`, key)).status).toBe(204);
		const again = await api('POST', '/team/me/invites', OWNER, { name: 'Other' });
		expect(again.status).toBe(201);
		const team = (await (await api('GET', '/team')).json()) as { members: { role: string }[] };
		expect(team.members.filter((x) => x.role === 'owner')).toHaveLength(1);
	});

	it('stop a removed member at once and keep their comments', async () => {
		const m = await member();
		const id = await createMock();
		await api('PATCH', `/mocks/${id}`, OWNER, { comments: true });
		expect((await comments('POST', id, '', m.key, draft())).status).toBe(201);
		expect((await api('DELETE', `/team/${m.id}`)).status).toBe(200);
		expect((await api('GET', '/mocks', m.key)).status).toBe(401);
		expect((await comments('POST', id, '', m.key, draft())).status).toBe(403);
		const list = (await (await comments('GET', id, '')).json()) as { comments: Comment[] };
		expect(list.comments).toHaveLength(1);
	});
});

describe('member comments', () => {
	it('are verified and editable from any device of the member', async () => {
		const m = await member('Carla' + newId().slice(0, 4));
		const id = await createMock();
		await api('PATCH', `/mocks/${id}`, OWNER, { comments: true });
		const c = (await (await comments('POST', id, '', m.key, draft())).json()) as Comment;
		expect(c.author).toEqual({ name: m.name, verified: true, role: 'member' });

		const invite = (await (await api('POST', `/team/${m.id}/invites`)).json()) as { code: string };
		const other = ((await (await joinWith(invite.code, 'cli')).json()) as { key: string }).key;
		const edited = await comments('PATCH', id, `/${c.id}`, other, { body: 'From the laptop' });
		expect(((await edited.json()) as Comment).body).toBe('From the laptop');
		const me = (await (await comments('GET', id, '', other)).json()) as { me: unknown };
		expect(me.me).toEqual({ name: m.name, verified: true, role: 'member', team: true });
	});

	it('keep team-only threads away from guests and plain links', async () => {
		const m = await member();
		const id = await createMock();
		await api('PATCH', `/mocks/${id}`, OWNER, { comments: true });
		const browser = newId();
		const hidden = (await (
			await comments('POST', id, '', m.key, draft({ teamOnly: true }))
		).json()) as Comment;
		expect(hidden.teamOnly).toBe(true);
		const reply = (await (
			await comments('POST', id, '', m.key, { parent: hidden.id, body: 'Agreed' })
		).json()) as Comment;
		expect(reply.teamOnly).toBe(true);

		const seen = (await (await comments('GET', id, '', browser)).json()) as { comments: Comment[] };
		expect(seen.comments).toEqual([]);
		expect(
			(await comments('POST', id, '', browser, { parent: hidden.id, body: 'x', name: 'B' })).status,
		).toBe(400);
		expect((await comments('PATCH', id, `/${hidden.id}`, browser, { resolved: true })).status).toBe(
			404,
		);
		expect((await comments('POST', id, '', browser, draft({ teamOnly: true }))).status).toBe(403);

		const owner = (await (await api('GET', `/mocks/${id}/comments`)).json()) as {
			comments: Comment[];
		};
		expect(owner.comments.map((c) => c.id)).toEqual([hidden.id, reply.id]);
	});
});

describe('activity', () => {
	it('logs who did what, newest first, per mock', async () => {
		const m = await member('Dario' + newId().slice(0, 4));
		const id = await createMock(m.key);
		await api('PATCH', `/mocks/${id}`, OWNER, { comments: true });
		await api('DELETE', `/mocks/${id}`, m.key);
		const res = await api('GET', `/activity?mock=${id}`, m.key);
		const { activity } = (await res.json()) as {
			activity: { actor: string; action: string; detail: Record<string, unknown> | null }[];
		};
		expect(activity.map((a) => a.action)).toEqual(['mock.remove', 'mock.update', 'mock.create']);
		expect(activity[0].actor).toBe(m.name);
		expect(activity[1].actor).not.toBe(m.name);
		expect(activity[2].actor).toBe(m.name);
		expect(activity[1].detail).toEqual({ comments: true });
	});
});

describe('management page', () => {
	it('is a page without data, under a strict policy, at /_app/ only', async () => {
		const page = await SELF.fetch(`${BASE}/_app/`);
		expect(page.status).toBe(200);
		expect(await page.text()).toContain('<script src="/_c/app.js" defer></script>');
		expect(page.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
		const bare = await SELF.fetch(`${BASE}/_app`, { redirect: 'manual' });
		expect(bare.headers.get('Location')).toBe('/_app/');
		expect((await SELF.fetch(`${BASE}/_app/x`)).status).toBe(404);
		for (const name of ['app.js', 'app.css']) {
			expect((await SELF.fetch(`${BASE}/_c/${name}`)).status, name).toBe(200);
		}
	});

	it("serves the brand's font and mark from its own origin, and lets the pages load them", async () => {
		const font = await SELF.fetch(`${BASE}/_c/sora.woff2`);
		expect(font.status).toBe(200);
		expect(font.headers.get('Content-Type')).toContain('font/woff2');
		const icon = await SELF.fetch(`${BASE}/_c/favicon.svg`);
		expect(icon.status).toBe(200);
		expect(icon.headers.get('Content-Type')).toContain('image/svg+xml');
		const page = await SELF.fetch(`${BASE}/_app/`);
		expect(page.headers.get('Content-Security-Policy')).toContain("font-src 'self'");
		expect(await page.text()).toContain('href="/_c/favicon.svg"');
	});

	it('gets who is signed in and the open threads of each mock', async () => {
		const m = await member('Eva' + newId().slice(0, 4));
		expect(await (await api('GET', '/me', m.key)).json()).toEqual({ name: m.name, role: 'member' });
		const id = await createMock();
		await api('PATCH', `/mocks/${id}`, OWNER, { comments: true });
		const first = (await (await comments('POST', id, '', m.key, draft())).json()) as Comment;
		await comments('POST', id, '', m.key, draft());
		await comments('POST', id, '', m.key, { parent: first.id, body: 'reply' });
		await comments('PATCH', id, `/${first.id}`, m.key, { resolved: true });
		const one = (await (await api('GET', `/mocks/${id}`)).json()) as { open: number };
		expect(one.open).toBe(1);
		const all = (await (await api('GET', '/mocks')).json()) as {
			mocks: { id: string; open: number }[];
		};
		expect(all.mocks.find((x) => x.id === id)?.open).toBe(1);
	});
});

describe('live updates', () => {
	it('tell a page open on the mock that something changed, and only that', async () => {
		const id = await createMock();
		await api('PATCH', `/mocks/${id}`, OWNER, { comments: true });
		const res = await SELF.fetch(`${BASE}/_c/${id}/live`, { headers: { Upgrade: 'websocket' } });
		expect(res.status).toBe(101);
		const ws = res.webSocket!;
		ws.accept();
		const next = () =>
			new Promise<string>((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error('no message')), 2000);
				ws.addEventListener(
					'message',
					(e) => {
						clearTimeout(timer);
						resolve(String(e.data));
					},
					{ once: true },
				);
			});

		const first = next();
		await comments('POST', id, '', newId(), draft());
		expect(await first).toBe('changed');

		const second = next();
		const f = new FormData();
		f.append('file:index.html', new Blob(['v2']), 'index.html');
		await SELF.fetch(`${BASE}/_api/mocks/${id}`, {
			method: 'PUT',
			headers: { Authorization: `Bearer ${OWNER}` },
			body: f,
		});
		expect(await second).toBe('changed');
		ws.close();
	});

	it('answer the same 404 when comments are off or there is no upgrade', async () => {
		const id = await createMock();
		const off = await SELF.fetch(`${BASE}/_c/${id}/live`, { headers: { Upgrade: 'websocket' } });
		expect(off.status).toBe(404);
		await api('PATCH', `/mocks/${id}`, OWNER, { comments: true });
		expect((await SELF.fetch(`${BASE}/_c/${id}/live`)).status).toBe(404);
	});
});
