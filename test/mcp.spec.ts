import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { getManifest, newId } from '../src/mocks';

const BASE = 'https://webshard.esse.dev';
const OWNER = 'test-token';
const RESOURCE = `${BASE}/mcp`;
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

const PAGE = ['<h1>Listino 2027</h1>', '<div>Base</div>', '<div>Studio</div>', '<div>Agenzia</div>']
	.map((l) => `${l}\n`)
	.join('');

type ToolResult = { content: { type: string; text: string }[]; isError?: boolean };

function api(method: string, path: string, body?: FormData | object, token = OWNER) {
	const json = body !== undefined && !(body instanceof FormData);
	return SELF.fetch(`${BASE}/_api${path}`, {
		method,
		headers: {
			Authorization: `Bearer ${token}`,
			...(json ? { 'Content-Type': 'application/json' } : {}),
		},
		body: json ? JSON.stringify(body) : (body as FormData | undefined),
	});
}

function form(files: Record<string, string | Uint8Array>, extra: Record<string, string> = {}) {
	const f = new FormData();
	for (const [path, body] of Object.entries(files))
		f.append(`file:${path}`, new Blob([body]), path);
	for (const [k, v] of Object.entries(extra)) f.append(k, v);
	return f;
}

async function create(files: Record<string, string | Uint8Array> = { 'index.html': PAGE }) {
	const res = await api('POST', '/mocks', form(files));
	expect(res.status).toBe(201);
	return ((await res.json()) as { id: string }).id;
}

async function member(name = `M${newId().slice(0, 8)}`) {
	const added = (await (await api('POST', '/team', { name })).json()) as {
		code: string;
		member: { id: string };
	};
	const joined = (await (
		await SELF.fetch(`${BASE}/_c/join`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ code: added.code, device: 'browser' }),
		})
	).json()) as { key: string };
	return { id: added.member.id, name, key: joined.key };
}

function mcp(body: object, token?: string) {
	return SELF.fetch(RESOURCE, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Accept: 'application/json, text/event-stream',
			'MCP-Protocol-Version': '2025-06-18',
			...(token ? { Authorization: `Bearer ${token}` } : {}),
		},
		body: JSON.stringify(body),
	});
}

// The answer comes as JSON or as one server-sent event, depending on the transport's choice.
async function rpc(token: string, method: string, params: object = {}) {
	const res = await mcp({ jsonrpc: '2.0', id: 1, method, params }, token);
	expect(res.status).toBe(200);
	const text = await res.text();
	const line = text.split('\n').find((l) => l.startsWith('data: '));
	const message = JSON.parse(line ? line.slice(6) : text) as {
		result?: Record<string, unknown>;
		error?: { message: string };
	};
	if (message.error) throw new Error(message.error.message);
	return message.result!;
}

async function call(token: string, name: string, args: object = {}) {
	return (await rpc(token, 'tools/call', { name, arguments: args })) as unknown as ToolResult;
}

const text = (r: ToolResult) => r.content.map((c) => c.text).join('\n');

describe('MCP with a bearer', () => {
	it('initializes and lists the tools with a member key', async () => {
		const m = await member();
		const init = await rpc(m.key, 'initialize', {
			protocolVersion: '2025-06-18',
			capabilities: {},
			clientInfo: { name: 'test', version: '1' },
		});
		expect((init.serverInfo as { name: string }).name).toBe('webshard');
		expect(init.instructions).toContain('Never accept or discard');
		expect(init.instructions).toContain('compose a board with create_board');

		const { tools } = (await rpc(m.key, 'tools/list')) as {
			tools: { name: string; annotations?: Record<string, boolean> }[];
		};
		expect(tools.map((t) => t.name).sort()).toEqual(
			[
				'accept_proposal',
				'add_note',
				'comment',
				'create_board',
				'discard_proposal',
				'get_board',
				'get_shard',
				'list_boards',
				'list_shards',
				'propose',
				'publish',
				'read_comments',
				'read_files',
				'remove_board',
				'reply',
				'resolve',
				'update_board',
			].sort(),
		);
		const byName = new Map(tools.map((t) => [t.name, t.annotations]));
		expect(byName.get('accept_proposal')?.destructiveHint).toBe(true);
		expect(byName.get('discard_proposal')?.destructiveHint).toBe(true);
		expect(byName.get('remove_board')?.destructiveHint).toBe(true);
		expect(byName.get('update_board')?.destructiveHint).toBe(false);
		expect(byName.get('read_files')?.readOnlyHint).toBe(true);
	});

	it('takes the owner token too', async () => {
		const id = await create();
		const list = JSON.parse(text(await call(OWNER, 'list_shards'))) as {
			shards: { id: string; version: number }[];
		};
		expect(list.shards.find((s) => s.id === id)?.version).toBe(1);
	});

	it('answers 401 with the resource metadata without a bearer, or with a bad or revoked one', async () => {
		const ping = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
		const none = await mcp(ping);
		expect(none.status).toBe(401);
		expect(none.headers.get('WWW-Authenticate')).toContain(
			`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
		);

		const bad = await mcp(ping, 'x'.repeat(40));
		expect(bad.status).toBe(401);
		expect(bad.headers.get('WWW-Authenticate')).toContain('invalid_token');

		const m = await member();
		expect((await mcp(ping, m.key)).status).toBe(200);
		expect((await api('DELETE', `/team/${m.id}`)).status).toBe(200);
		expect((await mcp(ping, m.key)).status).toBe(401);
	});
});

describe('MCP tools', () => {
	it('reads the files of a version, binary ones only by name', async () => {
		const id = await create({ 'index.html': PAGE, 'logo.png': new Uint8Array([137, 80, 78, 71]) });
		const m = await member();
		const out = text(await call(m.key, 'read_files', { shard: `${BASE}/${id}/` }));
		expect(out).toContain('version 1, the latest');
		expect(out).toContain('Binary files, not shown: logo.png');
		expect(out).toContain(`<file path="index.html">\n${PAGE}\n</file>`);
	});

	it('proposes from text files, keeps the others, and accepts as the member', async () => {
		const id = await create({ 'index.html': PAGE, 'logo.png': new Uint8Array([1, 2, 3]) });
		const m = await member();
		const changed = PAGE.replace('<div>Studio</div>', '<div class="best">Studio</div>');
		const made = await call(m.key, 'propose', {
			shard: id,
			base: 1,
			files: [{ path: 'index.html', content: changed }],
			message: 'Studio in evidence',
		});
		expect(made.isError).toBeFalsy();
		const { proposal } = JSON.parse(text(made)) as {
			proposal: { n: number; state: string; files: string[]; url: string };
		};
		expect(proposal).toMatchObject({ n: 1, state: 'open', files: ['index.html', 'logo.png'] });
		expect(proposal.url).toMatch(new RegExp(`^${BASE}/${id}/~[0-9A-Za-z]{22}/$`));
		// Not published: the link still serves version 1.
		expect((await getManifest(env.MOCKS, id))!.versions).toHaveLength(1);

		const accepted = JSON.parse(
			text(await call(m.key, 'accept_proposal', { shard: id, proposal: 1 })),
		) as { version: number };
		expect(accepted.version).toBe(2);
		const v2 = text(await call(m.key, 'read_files', { shard: id }));
		expect(v2).toContain('<div class="best">Studio</div>');
		expect(v2).toContain('Binary files, not shown: logo.png');

		const manifest = (await getManifest(env.MOCKS, id))!;
		expect(manifest.versions[1]).toMatchObject({ by: m.name, fromProposal: 1 });
		const { activity } = (await (await api('GET', `/activity?mock=${id}`)).json()) as {
			activity: { actor: string; action: string }[];
		};
		expect(activity.map((a) => [a.actor, a.action])).toEqual(
			expect.arrayContaining([
				[m.name, 'proposal.create'],
				[m.name, 'proposal.accept'],
			]),
		);
	});

	it('returns the files with conflict markers when the merge conflicts, and saves nothing', async () => {
		const id = await create();
		const m = await member();
		const pushed = await api(
			'PUT',
			`/mocks/${id}`,
			form({ 'index.html': PAGE.replace('Studio', 'Studio Pro') }, { base: '1' }),
		);
		expect(pushed.status).toBe(200);
		const res = await call(m.key, 'propose', {
			shard: id,
			base: 1,
			files: [{ path: 'index.html', content: PAGE.replace('Studio', 'Studio Plus') }],
		});
		expect(res.isError).toBe(true);
		const out = text(res);
		expect(out).toContain('Files in conflict: index.html');
		expect(out).toContain('<<<<<<<');
		expect(out).toContain('>>>>>>>');
		expect(out).toContain('call propose again with base 2');
		expect((await getManifest(env.MOCKS, id))!.proposals ?? []).toHaveLength(0);
	});

	it('refuses to accept a proposal in conflict, with the next step as the server says it', async () => {
		const id = await create();
		const m = await member();
		const made = await call(m.key, 'propose', {
			shard: id,
			base: 1,
			files: [{ path: 'index.html', content: PAGE.replace('Studio', 'Studio Plus') }],
		});
		expect(made.isError).toBeFalsy();
		const pushed = await api(
			'PUT',
			`/mocks/${id}`,
			form({ 'index.html': PAGE.replace('Studio', 'Studio Pro') }, { base: '1' }),
		);
		expect(pushed.status).toBe(200);
		const res = await call(m.key, 'accept_proposal', { shard: id, proposal: 1 });
		expect(res.isError).toBe(true);
		expect(text(res).split('\n')[0]).toBe(
			'proposal 1 conflicts with version 2: update it from version 2 (the update merges it,' +
				' and shows what still conflicts), then accept it',
		);
		expect((await getManifest(env.MOCKS, id))!.versions).toHaveLength(2);
	});

	it('publishes only from the latest version, keeping the files not sent', async () => {
		const id = await create({ 'index.html': PAGE, 'logo.png': new Uint8Array([9, 9]) });
		const m = await member();
		const ok = await call(m.key, 'publish', {
			shard: id,
			base: 1,
			files: [{ path: 'index.html', content: PAGE.replace('Base', 'Starter') }],
			message: 'Base becomes Starter',
		});
		expect(ok.isError).toBeFalsy();
		expect(JSON.parse(text(ok))).toMatchObject({ version: 2, files: ['index.html', 'logo.png'] });

		const stale = await call(m.key, 'publish', {
			shard: id,
			base: 1,
			files: [{ path: 'index.html', content: PAGE }],
		});
		expect(stale.isError).toBe(true);
		expect(text(stale)).toContain('Nothing was published');
		expect(text(stale)).toContain(`version 2 by ${m.name}: "Base becomes Starter"`);
		expect((await getManifest(env.MOCKS, id))!.versions).toHaveLength(2);
	});

	it('reads, opens, answers and resolves comment threads', async () => {
		const id = await create();
		expect((await api('PATCH', `/mocks/${id}`, { comments: true })).status).toBe(200);
		const browser = newId();
		const posted = await SELF.fetch(`${BASE}/_c/${id}/comments`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-Webshard-Key': browser },
			body: JSON.stringify({
				version: 1,
				page: 'index.html',
				anchor: { selector: 'body > div:nth-child(3)', text: 'Studio' },
				body: 'Put Studio in evidence',
				name: 'Client',
			}),
		});
		expect(posted.status).toBe(201);
		const m = await member();

		const md = text(await call(m.key, 'read_comments', { shard: id }));
		expect(md).toContain(`# Comments on ${BASE}/${id}/`);
		expect(md).toContain('answer them in a proposal');
		expect(md).not.toContain('shard push');
		// The opening paragraph and the first page each stand on their own.
		expect(md).toMatch(/\(propose with proposal and resolves\)\.\n\n## index\.html, version 1/);
		expect(md).toContain('**#1 Client**');
		expect(md).toContain('> Put Studio in evidence');

		const opened = JSON.parse(
			text(
				await call(m.key, 'comment', { shard: id, body: 'And the price?', element_text: 'Base' }),
			),
		) as { thread: number };
		expect(opened.thread).toBe(2);
		expect(
			(await call(m.key, 'reply', { shard: id, thread: 1, body: 'On it' })).isError,
		).toBeFalsy();
		expect((await call(m.key, 'resolve', { shard: id, thread: 2 })).isError).toBeFalsy();

		const after = text(await call(m.key, 'read_comments', { shard: id }));
		expect(after).toContain(`**${m.name} (verified)**`);
		expect(after).toContain('> On it');
		expect(after).not.toContain('And the price?');
		const missing = await call(m.key, 'reply', { shard: id, thread: 9, body: 'x' });
		expect(missing.isError).toBe(true);
	});

	it('refuses a shard it cannot find, as a result the model reads', async () => {
		const m = await member();
		const res = await call(m.key, 'get_shard', { shard: 'nothing here' });
		expect(res.isError).toBe(true);
		expect(text(res)).toContain('neither a shard id nor a link');
	});
});

describe('MCP board tools', () => {
	type Detail = {
		id: string;
		title: string;
		url: string;
		rev: number;
		sections: {
			id: string;
			title: string;
			frames: {
				id: string;
				shard: string;
				label: string | null;
				page: string | null;
				width: number;
			}[];
		}[];
		notes: { id: string; text: string; near: string | null }[];
		order: string[];
		arrows: { from: string; to: string; kind: string }[];
	};

	async function activity(id: string) {
		const { activity } = (await (await api('GET', `/activity?mock=${id}`)).json()) as {
			activity: { actor: string; action: string }[];
		};
		return activity.map((a) => [a.actor, a.action]);
	}

	it('creates a board from a layout and reads it back, labels and arrows included', async () => {
		const res = await api(
			'POST',
			'/mocks',
			form(
				{ 'index.html': '<a href="plans.html">Plans</a>', 'plans.html': PAGE },
				{ label: 'listino' },
			),
		);
		const { id } = (await res.json()) as { id: string };
		const m = await member();
		const made = await call(m.key, 'create_board', {
			title: 'Listino flow',
			sections: [
				{
					title: 'Desktop',
					frames: [
						{ id: 'home', shard: `${BASE}/${id}/` },
						{ id: 'plans', shard: id, page: 'plans.html' },
					],
				},
				{ title: 'Phone', frames: [{ id: 'home-phone', shard: id, width: 390 }] },
			],
			notes: [{ text: 'One screen to pay', near: 'plans' }],
			order: 'sections',
		});
		expect(made.isError).toBeFalsy();
		const created = JSON.parse(text(made)) as { board: string; url: string; rev: number };
		expect(created.url).toBe(`${BASE}/${created.board}/`);
		expect(created.rev).toBe(1);

		const board = JSON.parse(
			text(await call(m.key, 'get_board', { board: created.url })),
		) as Detail;
		expect(board).toMatchObject({ id: created.board, title: 'Listino flow', rev: 1 });
		expect(board.sections.map((s) => s.title)).toEqual(['Desktop', 'Phone']);
		expect(board.sections[0].frames).toEqual([
			expect.objectContaining({
				id: 'home',
				shard: id,
				label: 'listino',
				page: null,
				width: 1440,
			}),
			expect.objectContaining({ id: 'plans', shard: id, page: 'plans.html' }),
		]);
		expect(board.sections[1].frames[0]).toMatchObject({ id: 'home-phone', width: 390 });
		expect(board.notes).toEqual([
			expect.objectContaining({
				text: 'One screen to pay',
				by: m.name,
				on: { frame: 'plans', name: expect.stringContaining('plans') },
			}),
		]);
		expect(board.order).toEqual(['home', 'plans', 'home-phone']);
		expect(board.arrows).toContainEqual({ from: 'home', to: 'plans', kind: 'link' });
		expect(await activity(created.board)).toContainEqual([m.name, 'board.create']);
	});

	it('lists the live boards and leaves out a removed one', async () => {
		const id = await create();
		const m = await member();
		const make = async (title: string) =>
			(
				JSON.parse(
					text(
						await call(m.key, 'create_board', { title, sections: [{ frames: [{ shard: id }] }] }),
					),
				) as { board: string }
			).board;
		const kept = await make('Kept');
		const gone = await make('Gone');

		const removed = await call(m.key, 'remove_board', { board: gone });
		expect(removed.isError).toBeFalsy();
		expect(await activity(gone)).toContainEqual([m.name, 'board.remove']);

		const { boards } = JSON.parse(text(await call(m.key, 'list_boards'))) as {
			boards: { id: string; title: string; url: string; frames: number; sections: string[] }[];
		};
		expect(boards.find((b) => b.id === kept)).toMatchObject({
			title: 'Kept',
			url: `${BASE}/${kept}/`,
			frames: 1,
			sections: [''],
		});
		expect(boards.some((b) => b.id === gone)).toBe(false);
		const read = await call(m.key, 'get_board', { board: gone });
		expect(read.isError).toBe(true);
		expect(text(read)).toContain(`no board ${gone}`);
	});

	it('changes a layout by operations, each refused alone, and refuses a stale rev', async () => {
		const id = await create();
		const m = await member();
		const { board } = JSON.parse(
			text(await call(m.key, 'create_board', { sections: [{ frames: [{ id: 'a', shard: id }] }] })),
		) as { board: string };

		const ok = await call(m.key, 'update_board', {
			board,
			rev: 1,
			ops: [
				{ op: 'add_frame', id: 'b', shard: id, width: 390, section: 's1' },
				{ op: 'remove_frame', id: 'nope' },
			],
		});
		expect(ok.isError).toBeFalsy();
		expect(JSON.parse(text(ok))).toMatchObject({
			rev: 2,
			results: [{ ok: true }, { ok: false, code: 'gone' }],
		});
		expect(await activity(board)).toContainEqual([m.name, 'board.update']);

		const stale = await call(m.key, 'update_board', {
			board,
			rev: 1,
			ops: [{ op: 'set_title', title: 'Late' }],
		});
		expect(stale.isError).toBe(true);
		expect(text(stale)).toContain('changed since rev 1, it is now at rev 2');
		expect(text(stale)).toContain('Read it again with get_board');
		const after = JSON.parse(text(await call(m.key, 'get_board', { board }))) as Detail;
		expect(after.rev).toBe(2);
		expect(after.sections[0].frames).toHaveLength(2);
	});

	it('leaves a note under a frame and answers a board thread by its number', async () => {
		const id = await create();
		const m = await member();
		const { board } = JSON.parse(
			text(await call(m.key, 'create_board', { sections: [{ frames: [{ id: 'a', shard: id }] }] })),
		) as { board: string };
		const noted = await call(m.key, 'add_note', { board, text: 'Too much text', near: 'a' });
		expect(JSON.parse(text(noted))).toMatchObject({ on: 'a' });

		// A guest comments on the board, the agent answers and resolves it.
		const guestKey = newId();
		const posted = await SELF.fetch(`${BASE}/_c/${board}/comments`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-Webshard-Key': guestKey },
			body: JSON.stringify({
				body: 'Is this the final flow?',
				name: 'Giulia',
				anchor: { board: { x: 10, y: 20, on: 'a' } },
			}),
		});
		expect(posted.status).toBe(201);
		expect(
			(await call(m.key, 'reply', { shard: board, thread: 1, body: 'Yes' })).isError,
		).toBeFalsy();
		expect((await call(m.key, 'resolve', { shard: board, thread: 1 })).isError).toBeFalsy();

		const detail = JSON.parse(text(await call(m.key, 'get_board', { board }))) as {
			notes: { text: string; on: { frame: string } }[];
			comments: {
				thread: number;
				by: string;
				resolved: boolean;
				on: { frame: string };
				replies: unknown[];
			}[];
		};
		expect(detail.notes).toEqual([
			expect.objectContaining({
				text: 'Too much text',
				on: expect.objectContaining({ frame: 'a' }),
			}),
		]);
		expect(detail.comments).toEqual([
			expect.objectContaining({
				thread: 1,
				by: 'Giulia',
				resolved: true,
				on: expect.objectContaining({ frame: 'a' }),
				replies: [{ by: m.name, body: 'Yes' }],
			}),
		]);
	});

	it("refuses a layout naming an unknown shard with the server's message", async () => {
		const m = await member();
		const missing = newId();
		const res = await call(m.key, 'create_board', {
			sections: [{ frames: [{ shard: missing }] }],
		});
		expect(res.isError).toBe(true);
		expect(text(res)).toBe(`no live shard ${missing}`);
	});
});

describe('OAuth', () => {
	it('publishes the metadata of the resource and of the authorization server', async () => {
		const prm = (await (
			await SELF.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)
		).json()) as Record<string, unknown>;
		expect(prm).toMatchObject({ resource: RESOURCE, authorization_servers: [BASE] });
		const asm = (await (
			await SELF.fetch(`${BASE}/.well-known/oauth-authorization-server`)
		).json()) as Record<string, unknown>;
		expect(asm).toMatchObject({
			issuer: BASE,
			authorization_endpoint: `${BASE}/authorize`,
			token_endpoint: `${BASE}/oauth/token`,
			registration_endpoint: `${BASE}/oauth/register`,
			code_challenge_methods_supported: ['S256'],
			client_id_metadata_document_supported: true,
		});
		expect(asm.token_endpoint_auth_methods_supported).toContain('none');
	});

	it('leaves the other routes as they were', async () => {
		expect((await SELF.fetch(`${BASE}/.well-known/other`)).status).toBe(404);
		expect((await SELF.fetch(`${BASE}/mcp/more`)).status).toBe(404);
		const label = (await getManifest(env.MOCKS, await create()))!.subdomain;
		expect((await SELF.fetch(`https://${label}-webshard.esse.dev/mcp`)).status).toBe(404);
	});

	it('runs the whole flow: registration, consent as a member, code, token, tools, revocation', async () => {
		const id = await create();
		const m = await member();

		const registered = await SELF.fetch(`${BASE}/oauth/register`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				client_name: 'Claude',
				redirect_uris: [CALLBACK],
				token_endpoint_auth_method: 'none',
				grant_types: ['authorization_code', 'refresh_token'],
				response_types: ['code'],
			}),
		});
		expect(registered.status).toBe(201);
		const { client_id } = (await registered.json()) as { client_id: string };

		const verifier = newId() + newId() + newId();
		const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
		const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=+$/, '');
		const query = new URLSearchParams({
			response_type: 'code',
			client_id,
			redirect_uri: CALLBACK,
			code_challenge: challenge,
			code_challenge_method: 'S256',
			state: 'st4te',
			scope: 'shards',
			resource: RESOURCE,
		});
		const page = await SELF.fetch(`${BASE}/authorize?${query}`);
		expect(page.status).toBe(200);
		expect(page.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
		expect(page.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
		const html = await page.text();
		expect(html).toContain('<script src="/_c/authorize.js" defer></script>');
		expect(html).toContain('data-client="Claude"');
		expect(html).toContain('data-redirect="claude.ai"');
		const handle = /data-handle="([^"]+)"/.exec(html)![1];
		const cookie = page.headers.get('Set-Cookie')!.split(';')[0];

		const decide = (body: object) =>
			SELF.fetch(`${BASE}/authorize`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Cookie: cookie },
				body: JSON.stringify({ handle, ...body }),
			});
		// A key that is not a member's does not get a grant, and leaves the handle usable.
		expect((await decide({ decision: 'approve', key: 'y'.repeat(44) })).status).toBe(403);
		const approved = await decide({ decision: 'approve', key: m.key });
		expect(approved.status).toBe(200);
		const { redirectTo } = (await approved.json()) as { redirectTo: string };
		const back = new URL(redirectTo);
		expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
		expect(back.searchParams.get('state')).toBe('st4te');
		expect(back.searchParams.get('iss')).toBe(BASE);
		// The handle works once.
		expect((await decide({ decision: 'approve', key: m.key })).status).toBe(400);

		const token = await SELF.fetch(`${BASE}/oauth/token`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				grant_type: 'authorization_code',
				code: back.searchParams.get('code')!,
				redirect_uri: CALLBACK,
				client_id,
				code_verifier: verifier,
				resource: RESOURCE,
			}),
		});
		expect(token.status).toBe(200);
		const { access_token, refresh_token } = (await token.json()) as {
			access_token: string;
			refresh_token: string;
		};
		expect(refresh_token).toBeTruthy();

		const made = await call(access_token, 'propose', {
			shard: id,
			base: 1,
			files: [{ path: 'index.html', content: PAGE.replace('Agenzia', 'Agency') }],
		});
		expect(made.isError).toBeFalsy();
		expect((await getManifest(env.MOCKS, id))!.proposals![0].by).toBe(m.name);

		// Removing the member revokes their keys, and with them the token, at the next request.
		expect((await api('DELETE', `/team/${m.id}`)).status).toBe(200);
		const after = await mcp(
			{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
			access_token,
		);
		expect(after.status).toBe(401);
	});

	it('sends the browser back with access_denied when the member cancels', async () => {
		const registered = (await (
			await SELF.fetch(`${BASE}/oauth/register`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					client_name: 'Claude',
					redirect_uris: [CALLBACK],
					token_endpoint_auth_method: 'none',
				}),
			})
		).json()) as { client_id: string };
		const query = new URLSearchParams({
			response_type: 'code',
			client_id: registered.client_id,
			redirect_uri: CALLBACK,
			code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
			code_challenge_method: 'S256',
			state: 's',
		});
		const page = await SELF.fetch(`${BASE}/authorize?${query}`);
		const handle = /data-handle="([^"]+)"/.exec(await page.text())![1];
		const denied = await SELF.fetch(`${BASE}/authorize`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Cookie: page.headers.get('Set-Cookie')!.split(';')[0],
			},
			body: JSON.stringify({ handle, decision: 'deny' }),
		});
		expect(denied.status).toBe(200);
		const back = new URL(((await denied.json()) as { redirectTo: string }).redirectTo);
		expect(back.searchParams.get('error')).toBe('access_denied');
	});

	it('shows a request it cannot trust on the page instead of redirecting', async () => {
		const res = await SELF.fetch(`${BASE}/authorize?response_type=code&client_id=nobody`);
		expect(res.status).toBe(400);
		expect(await res.text()).toContain('data-error=');
	});
});
