// The MCP server at `/mcp` on the app origin, over Streamable HTTP: the shards, their files,
// comments and proposals, and the boards that lay them out, for a client without a terminal (claude.ai, Claude Desktop, mobile) and
// for Claude Code. Every tool acts as one member of the team, the one behind the key or the
// OAuth grant (oauth.ts), through the same functions as `/_api`, so it writes the same activity
// log and the same webhook events. Files travel as text: whatever a tool does not send is kept
// from the version it starts from, images included.

import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { z } from 'zod';
import { type Comment, formatComments, parseShardLink } from '../cli/lib';
import {
	type Upload,
	announceBoardComment,
	boardOps,
	composeBoard,
	memberIdentity,
	signalBoard,
	openThreads,
	pushVersion,
	readUpload,
	removeBoard,
	replyToThread,
} from './api';
import { type Board, NOTE_W, getBoard, isBoardLive, listBoards, noteHeight } from './boards';
import {
	type CommentView,
	createBoardComment,
	createComment,
	listComments,
	threadByNumber,
	updateComment,
} from './comments';
import { type MarkView, createMark, listMarks, migrateNotes } from './marks';
import { BadRequest, Conflict, Forbidden } from './http';
import { signal } from './live';
import {
	type Manifest,
	type Proposal,
	type UploadFile,
	type Version,
	contentType,
	findProposal,
	findVersion,
	getFile,
	getManifest,
	isLive,
	isValidId,
	latest,
	listManifests,
	locate,
	openProposals,
} from './mocks';
import { origins } from './origins';
import { accept, discard, propose, proposalView } from './proposals';
import { type Actor, actorName } from './team';
import { notifyComment } from './webhook';

// What one read_files call returns at most, so a shard with many pages does not flood the
// model's context; a file left out is named, and asked for alone it may be up to SINGLE_CAP.
const READ_CAP = 512 * 1024;
const SINGLE_CAP = 2 * 1024 * 1024;

const INSTRUCTIONS = `webshard publishes HTML pages, called shards, each at a secret link, for people to review and comment on.
A shard has numbered versions: the link serves the latest. Comments are numbered threads on a page.
A proposal is a changed shard offered to the team on the same link without publishing it: a member accepts it (it becomes the next version) or discards it.

How to work:
- Find the shard with list_shards (by its label) or take the link the user gives; read it with get_shard, read_files and read_comments.
- To change a shard, propose by default: send only the text files you changed, with base set to the version you read them from. Files you do not send, images included, are kept.
- Publish (publish) only when the user asks to publish: it reaches everyone with the link at once, the client included.
- Never accept or discard a proposal on your own initiative: only when the user explicitly asks.
- When a proposal or a push answers comment threads, list them in resolves. Answer a thread you leave out with reply, saying why.
- On a conflict, resolve the conflict markers keeping the intent of both sides, guided by the two messages; if the two intents cannot both hold, ask the user.
- To show several pages together (the variants of a proposal, the screens of a flow, one page at two widths), compose a board with create_board and send its one link instead of several shard links.
- A board is changed by operations (update_board): move or resize a frame, add or remove a page, rename a section. People also draw and write notes on it, and comment on it: get_board reads them all, add_note leaves a note, reply and resolve take the board's id like a shard's.`;

/** The MCP endpoint for one request, acting as `actor`. */
export function serveMcp(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
): Promise<Response> {
	// Stateless: a server per request, with the caller already known, so nothing outlives it.
	return createMcpHandler(() => server(env, ctx, actor)).fetch(request);
}

/** The text result of a tool. */
function text(value: string): CallToolResult {
	return { content: [{ type: 'text', text: value }] };
}

/** A value as the JSON text of a tool's result. */
function data(value: unknown): CallToolResult {
	return text(JSON.stringify(value, null, 2));
}

function refusal(message: string): CallToolResult {
	return { content: [{ type: 'text', text: message }], isError: true };
}

// The errors the API answers with 400, 403 and 409 are the model's to read and act on; anything
// else is a failure of the Worker, which the SDK reports as an internal error.
async function run(work: () => Promise<CallToolResult>): Promise<CallToolResult> {
	try {
		return await work();
	} catch (e) {
		if (e instanceof Conflict) {
			return refusal(`${e.message}\n\n${JSON.stringify(e.detail, null, 2)}`);
		}
		if (e instanceof BadRequest || e instanceof Forbidden) return refusal(e.message);
		throw e;
	}
}

async function shardOf(env: Env, ref: string): Promise<Manifest> {
	const id = parseShardLink(ref)?.id;
	if (!id || !isValidId(id)) {
		throw new BadRequest(
			`"${ref}" is neither a shard id nor a link to one: list_shards gives both`,
		);
	}
	const m = await getManifest(env.MOCKS, id);
	if (!m || m.deletedAt) throw new BadRequest(`no shard ${id}`);
	return m;
}

// Threads live on shards and on boards, whose ids have the same shape.
async function threadHolder(
	env: Env,
	ref: string,
): Promise<{ kind: 'shard'; id: string; m: Manifest } | { kind: 'board'; id: string; b: Board }> {
	const id = parseShardLink(ref)?.id;
	if (id && isValidId(id)) {
		const m = await getManifest(env.MOCKS, id);
		if (m && !m.deletedAt) return { kind: 'shard', id, m };
		const b = await getBoard(env.MOCKS, id);
		if (b && !b.deletedAt) return { kind: 'board', id, b };
	}
	throw new BadRequest(
		`"${ref}" is neither a shard nor a board: list_shards and list_boards give both`,
	);
}

function versionOf(m: Manifest, n: number | undefined): Version {
	if (n === undefined) return latest(m);
	const v = findVersion(m, n);
	if (!v) throw new BadRequest(`shard ${m.id} has no version ${n}: its latest is ${latest(m).n}`);
	return v;
}

function proposalOf(m: Manifest, n: number): Proposal {
	const p = findProposal(m, n);
	if (!p) throw new BadRequest(`shard ${m.id} has no proposal ${n}`);
	return p;
}

async function boardOf(env: Env, ref: string): Promise<Board> {
	// A board's link has the shape of a shard's: its id is the first segment of the path.
	const id = parseShardLink(ref)?.id;
	if (!id || !isValidId(id)) {
		throw new BadRequest(
			`"${ref}" is neither a board id nor a link to one: list_boards gives both`,
		);
	}
	const b = await getBoard(env.MOCKS, id);
	if (!b || b.deletedAt) throw new BadRequest(`no board ${id}`);
	return b;
}

// A board as the model reads it: what a composer sends, with the label of each frame's shard and
// the positions of frames placed by hand; then what people left on it, described rather than drawn:
// notes with the frame they are on, drawings with their author, their frame and the element of the
// page they were drawn on, and the board's comment threads with what each is attached to.
async function boardDetail(env: Env, b: Board, app: string, actor: Actor) {
	const labels = new Map<string, string | null>();
	for (const f of b.frames) {
		if (labels.has(f.shard)) continue;
		const m = await getManifest(env.MOCKS, f.shard);
		labels.set(f.shard, m && isLive(m) ? m.label : null);
	}
	await migrateNotes(env.DB, env.MOCKS, b);
	const identity = await memberIdentity(env.DB, actor, undefined);
	const marks = await listMarks(env.DB, b, identity);
	const threads = await listComments(env.DB, b.id, { kind: 'all' });
	const frameName = (id: string | null) => {
		const f = id ? b.frames.find((x) => x.id === id) : undefined;
		return f
			? (f.title ?? `${labels.get(f.shard) ?? f.shard}${f.page ? ` · ${f.page}` : ''}`)
			: null;
	};
	const where = (on: string | null) => {
		if (on === null) return null;
		if (b.frames.some((f) => f.id === on)) return { frame: on, name: frameName(on) };
		const m = marks.find((x) => x.id === on);
		return m ? { [m.kind === 'ink' ? 'drawing' : m.kind]: on } : { gone: on };
	};
	const over = (m: MarkView) => (m.data.over ? { over: m.data.over } : {});
	return {
		id: b.id,
		title: b.title,
		url: `${app}/${b.id}/`,
		live: isBoardLive(b),
		rev: b.rev,
		by: b.by,
		updatedAt: b.updatedAt,
		expiresAt: b.expiresAt,
		sections: b.sections.map((s) => ({
			id: s.id,
			title: s.title,
			...(s.note ? { note: s.note } : {}),
			frames: b.frames.filter((f) => f.section === s.id).map(frameDetail),
		})),
		// Frames outside any section, where someone put them by hand.
		...(b.frames.some((f) => f.section === null)
			? { loose: b.frames.filter((f) => f.section === null).map(frameDetail) }
			: {}),
		order: b.order,
		arrows: b.arrows,
		notes: marks
			.filter((m) => m.kind === 'note')
			.map((m) => ({
				id: m.id,
				text: m.data.text,
				by: m.author.name,
				on: where(m.on),
				...(m.teamOnly ? { teamOnly: true } : {}),
			})),
		drawings: marks
			.filter((m) => m.kind !== 'note')
			.map((m) => ({
				id: m.id,
				kind: m.kind === 'ink' ? 'stroke' : 'arrow',
				by: m.author.name,
				...(m.kind === 'arrow'
					? {
							from: where((m.data.from as { on: string | null }).on),
							to: where((m.data.to as { on: string | null }).on),
						}
					: { on: where(m.on) }),
				...over(m),
			})),
		comments: threadsOf(threads).map(({ root, replies }) => {
			const point = (root.anchor as { board?: { on?: string | null; was?: string } }).board;
			return {
				thread: root.number,
				by: root.author.name,
				body: root.body,
				on: where(point?.on ?? null) ?? (point?.was ? { gone: point.was } : 'the board'),
				...(root.anchor && (root.anchor as { element?: unknown }).element
					? { over: (root.anchor as { element?: unknown }).element }
					: {}),
				resolved: root.resolvedAt !== null,
				...(root.teamOnly ? { teamOnly: true } : {}),
				replies: replies.map((r) => ({ by: r.author.name, body: r.body })),
			};
		}),
	};
	function frameDetail(f: Board['frames'][number]) {
		return {
			id: f.id,
			shard: f.shard,
			// Null when the shard is gone: the frame stays on the board, empty.
			label: labels.get(f.shard) ?? null,
			page: f.page,
			version: f.version,
			proposal: f.proposal,
			title: f.title,
			width: f.w,
			height: f.h,
			...(f.placed ? { x: f.x, y: f.y } : {}),
		};
	}
}

function threadsOf(comments: CommentView[]) {
	return comments
		.filter((c) => c.parentId === null && !c.deleted)
		.map((root) => ({
			root,
			replies: comments.filter((c) => c.parentId === root.id && !c.deleted),
		}));
}

function isText(path: string): boolean {
	const type = contentType(path);
	return (
		type.startsWith('text/') ||
		type.startsWith('application/json') ||
		type.startsWith('image/svg+xml')
	);
}

// The upload goes through the same multipart parsing as `/_api`, so its paths, sizes, entry page
// and fields are checked by the very code that checks the CLI's.
async function upload(
	files: UploadFile[],
	fields: Record<string, string | undefined>,
	inherit: boolean,
): Promise<Upload> {
	const form = new FormData();
	for (const f of files) form.append(`file:${f.path}`, new Blob([f.body]), f.path);
	for (const [k, v] of Object.entries(fields)) if (v !== undefined) form.append(k, v);
	return readUpload(new Request('https://mcp.invalid/', { method: 'POST', body: form }), inherit);
}

function textFiles(files: { path: string; content: string }[]): UploadFile[] {
	return files.map((f) => ({
		path: f.path,
		body: new TextEncoder().encode(f.content).buffer as ArrayBuffer,
	}));
}

function proposalSummary(p: Proposal, app: string, id: string) {
	const { url } = proposalView(p, app, id);
	return {
		n: p.n,
		state: p.state,
		base: p.base,
		by: p.by,
		message: p.message,
		resolves: p.resolves,
		conflicts: p.conflicts,
		entry: p.entry,
		files: p.files,
		url,
		createdAt: p.createdAt,
		updatedAt: p.updatedAt,
		...(p.decidedBy ? { decidedBy: p.decidedBy, decidedAt: p.decidedAt } : {}),
		...(p.acceptedAs ? { acceptedAs: p.acceptedAs } : {}),
		...(p.reason ? { reason: p.reason } : {}),
	};
}

function sinceText(since: unknown): string {
	if (!Array.isArray(since)) return '';
	return since
		.map(
			(v: { n: number; by: string | null; message: string | null; fromProposal: number | null }) =>
				`- version ${v.n}` +
				(v.by ? ` by ${v.by}` : '') +
				(v.fromProposal ? `, from proposal ${v.fromProposal}` : '') +
				(v.message ? `: "${v.message}"` : ''),
		)
		.join('\n');
}

const shardArg = z
	.string()
	.describe('The shard: its id, or any link to it (the review link, a version, a proposal).');
const filesArg = z
	.array(
		z.object({
			path: z.string().describe('Relative path in the shard, like index.html or css/site.css.'),
			content: z.string().describe('The whole text of the file.'),
		}),
	)
	.describe(
		'Only the text files you changed or added, each whole. Files not sent are kept as they are in the base.',
	);
const boardArg = z.string().describe('The board: its id, or its link.');
// The layout a composer sends (docs/features/BOARDS.md). Kept loose on purpose: layout() in
// boards.ts checks ranges and references, so its messages are the ones the model reads.
const layoutArgs = {
	title: z.string().optional().describe('The title of the board, shown at its top.'),
	sections: z
		.array(
			z.object({
				id: z
					.string()
					.optional()
					.describe('Lowercase letters, digits and dashes; s1, s2... when absent.'),
				title: z.string().optional().describe('What the row shows, like "Variants for thread #3".'),
				note: z.string().optional().describe('A line under the title.'),
				frames: z
					.array(
						z.object({
							id: z
								.string()
								.optional()
								.describe(
									'Lowercase letters, digits and dashes, to name it in notes and order; f1, f2... when absent.',
								),
							shard: z.string().describe('The shard: its id or any link to it.'),
							page: z
								.string()
								.optional()
								.describe(
									'An HTML page of the shard, like plans.html; its entry page when absent.',
								),
							version: z
								.number()
								.int()
								.positive()
								.optional()
								.describe('Pin this version; the latest when absent.'),
							proposal: z
								.number()
								.int()
								.positive()
								.optional()
								.describe('Show this open proposal instead (seen by the team only).'),
							title: z
								.string()
								.optional()
								.describe("The frame's caption; the shard's label when absent."),
							width: z
								.number()
								.int()
								.optional()
								.describe(
									'The width the page renders at, 280 to 2560: 390 for a phone, 1440 (the default) for a desktop.',
								),
							height: z
								.number()
								.int()
								.optional()
								.describe(
									'The window height, 280 to 4000; a phone, tablet or desktop window for that width when absent.',
								),
							x: z
								.number()
								.int()
								.optional()
								.describe('Only to keep a frame get_board returned with x and y: placed by hand.'),
							y: z.number().int().optional().describe('With x.'),
						}),
					)
					.describe('The frames of the row, left to right.'),
			}),
		)
		.describe('Rows of frames, stacked from the top: at most 12 sections and 24 frames in all.'),
	notes: z
		.array(
			z.object({
				text: z.string().describe('The note, up to 4000 characters.'),
				near: z
					.string()
					.optional()
					.describe('The id of the frame it sits beside; below the last section when absent.'),
			}),
		)
		.optional()
		.describe('At most 40. Only when creating: later, add_note.'),
	order: z
		.union([z.literal('sections'), z.array(z.string())])
		.optional()
		.describe(
			'"sections" to read the frames as the sections list them, or a list of frame ids; absent when the board is not a sequence (a flow is one, variants are not).',
		),
};
const threadsArg = z
	.array(z.number().int().positive())
	.describe('Numbers of the comment threads this change answers.');

function server(env: Env, ctx: ExecutionContext, actor: Actor): McpServer {
	const app = origins(env).app;
	const s = new McpServer({ name: 'webshard', version: '1.0.0' }, { instructions: INSTRUCTIONS });
	const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
	const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

	s.registerTool(
		'list_shards',
		{
			title: 'List shards',
			description:
				'The live shards, newest change first: id, label (usually the file name it was published from), link, latest version, open comment threads and open proposals. Use it to find the shard the user means by name.',
			annotations: read,
		},
		() =>
			run(async () => {
				const now = new Date();
				const open = await openThreads(env.DB);
				const shards = (await listManifests(env.MOCKS)).filter((m) => isLive(m, now));
				return data({
					you: actorName(actor),
					shards: shards.map((m) => ({
						id: m.id,
						label: m.label,
						url: `${app}/${m.id}/`,
						version: latest(m).n,
						openThreads: open.get(m.id) ?? 0,
						openProposals: openProposals(m).length,
						updatedAt: m.updatedAt,
						expiresAt: m.expiresAt,
					})),
				});
			}),
	);

	s.registerTool(
		'get_shard',
		{
			title: 'Get a shard',
			description:
				'One shard in full: its versions (number, message, who, the proposal it came from), its proposals (state, base version, message, threads it answers, files in conflict, preview link), how many threads are open (read_comments reads them) and the files of the latest version.',
			inputSchema: z.object({ shard: shardArg }),
			annotations: read,
		},
		({ shard }) =>
			run(async () => {
				const m = await shardOf(env, shard);
				const top = latest(m);
				const open = await openThreads(env.DB, m.id);
				return data({
					id: m.id,
					label: m.label,
					url: `${app}/${m.id}/`,
					live: isLive(m),
					comments: m.comments ?? false,
					expiresAt: m.expiresAt,
					openThreads: open.get(m.id) ?? 0,
					latest: { n: top.n, entry: top.entry, files: top.files },
					versions: m.versions.map((v) => ({
						n: v.n,
						createdAt: v.createdAt,
						by: v.by ?? null,
						message: v.message ?? null,
						fromProposal: v.fromProposal ?? null,
					})),
					proposals: (m.proposals ?? []).map((p) => proposalSummary(p, app, m.id)),
				});
			}),
	);

	s.registerTool(
		'read_files',
		{
			title: 'Read files',
			description: `The text files (HTML, CSS, JavaScript, SVG, JSON) of a version, the latest by default, or of a proposal, each whole between <file path="..."> tags. Images and other binary files are listed, not returned; they are kept when you propose or publish. Read before changing a shard, and remember the version you read: it is the base of what you propose. At most ${READ_CAP / 1024} KB per call: files left out are named, ask for them by path.`,
			inputSchema: z.object({
				shard: shardArg,
				version: z
					.number()
					.int()
					.positive()
					.optional()
					.describe('A version number; the latest when absent.'),
				proposal: z
					.number()
					.int()
					.positive()
					.optional()
					.describe('A proposal number, to read its files instead of a version.'),
				paths: z.array(z.string()).optional().describe('Only these files.'),
			}),
			annotations: read,
		},
		({ shard, version, proposal, paths }) =>
			run(async () => {
				const m = await shardOf(env, shard);
				if (version !== undefined && proposal !== undefined) {
					throw new BadRequest('read a version or a proposal, not both');
				}
				const snap: Version | Proposal =
					proposal === undefined ? versionOf(m, version) : proposalOf(m, proposal);
				const wanted = paths ?? snap.files;
				const missing = wanted.filter((p) => !snap.files.includes(p));
				if (missing.length > 0) throw new BadRequest(`no file ${missing.join(', ')} there`);
				const binary = wanted.filter((p) => !isText(p));
				const cap = wanted.length === 1 ? SINGLE_CAP : READ_CAP;
				const omitted: string[] = [];
				const parts: string[] = [];
				let used = 0;
				for (const path of wanted.filter(isText)) {
					const obj = await getFile(env.MOCKS, m.id, locate(snap, path), path);
					if (!obj) throw new Error(`${m.id}: ${path} is missing from storage`);
					if (used + obj.size > cap) {
						await obj.body.cancel();
						omitted.push(`${path} (${obj.size} bytes)`);
						continue;
					}
					used += obj.size;
					parts.push(`<file path="${path}">\n${await obj.text()}\n</file>`);
				}
				const what =
					proposal === undefined
						? `version ${snap.n}${snap.n === latest(m).n ? ', the latest' : ''}`
						: `proposal ${proposal} (${(snap as Proposal).state}, on version ${(snap as Proposal).base})`;
				const head = [`Shard ${m.id} "${m.label}", ${what}, entry page ${snap.entry}.`];
				if (binary.length > 0) head.push(`Binary files, not shown: ${binary.join(', ')}.`);
				if (omitted.length > 0) {
					head.push(
						`Left out, over the size of one call: ${omitted.join(', ')}. Ask for them by path.`,
					);
				}
				return text([head.join('\n'), ...parts].join('\n\n'));
			}),
	);

	s.registerTool(
		'read_comments',
		{
			title: 'Read comments',
			description:
				'The comment threads of a shard as Markdown, grouped by page and version: each thread has a number, who wrote it, the element it points at and its replies, and says when an open proposal already answers it. Open threads only, unless include_resolved.',
			inputSchema: z.object({
				shard: shardArg,
				include_resolved: z.boolean().optional().describe('Also the resolved threads.'),
			}),
			annotations: read,
		},
		({ shard, include_resolved }) =>
			run(async () => {
				const m = await shardOf(env, shard);
				const url = `${app}/${m.id}/`;
				const comments = await listComments(env.DB, m.id, { kind: 'all' });
				const md = formatComments(
					url,
					latest(m).n,
					comments as unknown as Comment[],
					include_resolved ?? false,
					{ proposals: (m.proposals ?? []).map((p) => proposalView(p, app, m.id)) },
				);
				// The CLI's opening names its commands; the threads below it are the same for both.
				const body = md.indexOf('\n## ');
				if (body === -1) return text(md);
				return text(
					[
						`# Comments on ${url}`,
						'',
						`The link serves version ${latest(m).n}. Threads are numbered: answer them in a proposal (propose, with their numbers in resolves), answer one you leave out with reply, and close one that needs no change with resolve. Threads written on a proposal are the team's: close them by updating that proposal (propose with proposal and resolves).`,
					].join('\n') +
						'\n' +
						md.slice(body),
				);
			}),
	);

	s.registerTool(
		'propose',
		{
			title: 'Propose a change',
			description:
				'Offers a changed shard to the team without publishing it: the link keeps serving the latest version until someone accepts the proposal. The default way to change a shard. Send only the text files you changed, whole, and base = the version you read them from; files not sent are kept. With proposal = n it updates proposal n instead of making a new one (base = the version its files were on when you read them). Made from an older version it is merged onto the latest; if the merge conflicts, nothing is saved and the answer carries the files with conflict markers: resolve them and call again with base = the latest version.',
			inputSchema: z.object({
				shard: shardArg,
				base: z.number().int().positive().describe('The version the files were read from.'),
				files: filesArg,
				message: z
					.string()
					.max(500)
					.optional()
					.describe('What changed and why, for whoever decides: one or two sentences.'),
				resolves: threadsArg.optional(),
				proposal: z
					.number()
					.int()
					.positive()
					.optional()
					.describe('Update this proposal instead of making a new one.'),
				entry: z
					.string()
					.optional()
					.describe("The page the shard opens on; the base version's when absent."),
			}),
			annotations: write,
		},
		({ shard, base, files, message, resolves, proposal, entry }) =>
			run(async () => {
				const m = await shardOf(env, shard);
				const from = versionOf(m, base);
				const own = proposal === undefined ? null : proposalOf(m, proposal);
				const up = await upload(
					textFiles(files),
					{
						entry: entry ?? own?.entry ?? from.entry,
						base: String(base),
						message,
						resolves: resolves?.join(','),
						inherit: '1',
					},
					true,
				);
				let p: Proposal;
				try {
					p = await propose(
						env,
						ctx,
						actor,
						m.id,
						{
							files: up.files,
							entry: up.entry,
							base: up.base,
							message: up.message ?? null,
							resolves: proposal === undefined || up.resolvesGiven ? up.resolves : null,
							inherit: up.inherit,
						},
						proposal,
					);
				} catch (e) {
					if (!(e instanceof Conflict) || !('conflicts' in e.detail)) throw e;
					const d = e.detail as {
						conflicts: string[];
						latest: number;
						files: Record<string, string>;
						since: unknown;
					};
					return refusal(
						[
							`Conflict: ${e.message}. Nothing was saved.`,
							`Versions that came out since version ${base}:\n${sinceText(d.since)}`,
							`Files in conflict: ${d.conflicts.join(', ')}. Below, each with the markers <<<<<<< (yours) ======= >>>>>>> (version ${d.latest}). Resolve them keeping the intent of both sides; if they cannot both hold, ask the user. Then call propose again with base ${d.latest}${proposal ? ` and proposal ${proposal}` : ''}, sending the resolved files and any other file you changed, reapplied on version ${d.latest} (read it with read_files).`,
							...Object.entries(d.files).map(
								([path, body]) => `<file path="${path}">\n${body}\n</file>`,
							),
						].join('\n\n'),
					);
				}
				return data({
					proposal: proposalSummary(p, app, m.id),
					note: `Proposal ${p.n} is on version ${p.base}. Open the preview link to look at it; the shard's link still serves version ${latest(m).n}.`,
				});
			}),
	);

	s.registerTool(
		'publish',
		{
			title: 'Publish a version',
			description:
				'Publishes changed files as the next version of a shard: everyone with the link sees it at once, the client included. Only when the user asks to publish; otherwise propose. Send only the text files you changed, whole, and base = the version you read them from, which must still be the latest: if someone published meanwhile it is refused, and you read the new version and apply your change again (or propose instead, which merges).',
			inputSchema: z.object({
				shard: shardArg,
				base: z
					.number()
					.int()
					.positive()
					.describe('The version the files were read from: it must be the latest.'),
				files: filesArg,
				message: z
					.string()
					.max(500)
					.optional()
					.describe('What changed, for the reviewers: the version picker shows it.'),
				resolves: threadsArg.optional(),
				entry: z
					.string()
					.optional()
					.describe("The page the shard opens on; the base version's when absent."),
			}),
			annotations: { ...write, idempotentHint: false },
		},
		({ shard, base, files, message, resolves, entry }) =>
			run(async () => {
				const m = await shardOf(env, shard);
				const from = versionOf(m, base);
				// A push carries every file of the version: the ones not sent are read from the base.
				const sent = new Set(files.map((f) => f.path));
				const kept: UploadFile[] = [];
				for (const path of from.files) {
					if (sent.has(path)) continue;
					const obj = await getFile(env.MOCKS, m.id, locate(from, path), path);
					if (!obj) throw new Error(`${m.id}: ${path} is missing from storage`);
					kept.push({ path, body: await obj.arrayBuffer() });
				}
				const up = await upload(
					[...textFiles(files), ...kept],
					{
						entry: entry ?? from.entry,
						base: String(base),
						message,
						resolves: resolves?.join(','),
					},
					false,
				);
				let pushed: Manifest | null;
				try {
					pushed = await pushVersion(env, ctx, actor, m, up);
				} catch (e) {
					if (!(e instanceof Conflict) || !('since' in e.detail)) throw e;
					return refusal(
						`Refused: ${e.message}. Nothing was published.\n${sinceText(e.detail.since)}\nRead the latest version with read_files, apply your change to it and publish again with that base, or propose instead.`,
					);
				}
				if (!pushed) throw new BadRequest(`no shard ${m.id}`);
				const v = latest(pushed);
				return data({
					version: v.n,
					url: `${app}/${m.id}/`,
					files: v.files,
					message: v.message ?? null,
					resolved: up.resolves,
					openProposals: openProposals(pushed).map((p) => ({ n: p.n, state: p.state })),
				});
			}),
	);

	s.registerTool(
		'accept_proposal',
		{
			title: 'Accept a proposal',
			description:
				'Publishes a proposal as the next version of the shard: everyone with the link sees it at once, and the threads it answers are resolved. Only when the user explicitly asks to accept this proposal: never on your own initiative, not even after making it. Refused when the proposal is in conflict with the latest version.',
			inputSchema: z.object({
				shard: shardArg,
				proposal: z.number().int().positive().describe('The proposal number.'),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		({ shard, proposal }) =>
			run(async () => {
				const m = await shardOf(env, shard);
				const done = await accept(env, ctx, actor, m.id, proposal);
				return data({
					version: done.version.n,
					url: `${app}/${m.id}/`,
					resolved: done.proposal.resolves,
				});
			}),
	);

	s.registerTool(
		'discard_proposal',
		{
			title: 'Discard a proposal',
			description:
				'Closes a proposal without publishing it; the threads it answered stay open. Only when the user explicitly asks to discard this proposal: never on your own initiative.',
			inputSchema: z.object({
				shard: shardArg,
				proposal: z.number().int().positive().describe('The proposal number.'),
				reason: z.string().max(500).optional().describe("Why, in the user's words."),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		({ shard, proposal, reason }) =>
			run(async () => {
				const m = await shardOf(env, shard);
				const p = await discard(env, ctx, actor, m.id, proposal, reason?.trim() || null);
				return data(proposalSummary(p, app, m.id));
			}),
	);

	s.registerTool(
		'comment',
		{
			title: 'Comment',
			description:
				"Opens a new comment thread on a page of a shard, as the user: on the latest version unless a version or a proposal is given (a thread on a proposal is seen by the team only). Point it at an element with a CSS selector and the element's text, or leave both out for the page as a whole.",
			inputSchema: z.object({
				shard: shardArg,
				body: z.string().describe('The comment.'),
				page: z.string().optional().describe('The HTML page; the entry page when absent.'),
				version: z
					.number()
					.int()
					.positive()
					.optional()
					.describe('The version to comment on; the latest when absent.'),
				proposal: z
					.number()
					.int()
					.positive()
					.optional()
					.describe(
						'A proposal number, to comment on it instead of a version: the thread is seen by the team only.',
					),
				selector: z.string().optional().describe('A CSS selector of the element.'),
				element_text: z.string().optional().describe("The element's visible text."),
				team_only: z.boolean().optional().describe('Seen by the team only.'),
			}),
			annotations: write,
		},
		({ shard, body, page, version, proposal, selector, element_text, team_only }) =>
			run(async () => {
				const m = await shardOf(env, shard);
				if (!m.comments) {
					throw new BadRequest(
						'comments are off on this shard: they turn on from the management page, or when someone is invited to review it',
					);
				}
				if (version !== undefined && proposal !== undefined) {
					throw new BadRequest('comment on a version or a proposal, not both');
				}
				const snap = proposal === undefined ? versionOf(m, version) : proposalOf(m, proposal);
				const anchor = {
					...(selector ? { selector } : {}),
					...(element_text ? { text: element_text } : {}),
				};
				const comment = await createComment(
					env.DB,
					m,
					await memberIdentity(env.DB, actor, undefined),
					{
						...(proposal === undefined ? { version: snap.n } : { proposal }),
						page: page ?? snap.entry,
						anchor,
						body,
						...(team_only ? { teamOnly: true } : {}),
					},
				);
				signal(env, ctx, m.id);
				notifyComment(env, ctx, { id: m.id, label: m.label, url: `${app}/${m.id}/` }, comment);
				return data({ thread: comment.number, page: comment.page, version: comment.version });
			}),
	);

	s.registerTool(
		'reply',
		{
			title: 'Reply to a thread',
			description:
				'Replies to comment thread n of a shard or a board, as the user: to say why a comment was left out, or to answer a question.',
			inputSchema: z.object({
				shard: z.string().describe('The shard or the board: its id, or its link.'),
				thread: z.number().int().positive().describe('The thread number.'),
				body: z.string().describe('The reply.'),
			}),
			annotations: write,
		},
		({ shard, thread, body }) =>
			run(async () => {
				const target = await threadHolder(env, shard);
				const id = await threadByNumber(env.DB, target.id, thread);
				if (!id) throw new BadRequest(`${target.id} has no thread numbered ${thread}`);
				if (target.kind === 'shard') {
					const comment = await replyToThread(env, ctx, actor, target.m, thread, id, { body });
					return data({ thread, reply: comment.id });
				}
				const comment = await createBoardComment(
					env.DB,
					target.id,
					await memberIdentity(env.DB, actor, undefined),
					{ parent: id, body },
					async () => false,
				);
				announceBoardComment(env, ctx, target.b, comment);
				return data({ thread, reply: comment.id });
			}),
	);

	s.registerTool(
		'resolve',
		{
			title: 'Resolve a thread',
			description:
				'Marks comment thread n of a shard or a board as resolved, as the user: for a thread that needs no change or was settled in the conversation. A thread on a shard fixed by a change is resolved by listing it in resolves of propose or publish instead.',
			inputSchema: z.object({
				shard: z.string().describe('The shard or the board: its id, or its link.'),
				thread: z.number().int().positive().describe('The thread number.'),
			}),
			annotations: { ...write, idempotentHint: true },
		},
		({ shard, thread }) =>
			run(async () => {
				const target = await threadHolder(env, shard);
				const id = await threadByNumber(env.DB, target.id, thread);
				if (!id) throw new BadRequest(`${target.id} has no thread numbered ${thread}`);
				const done = await updateComment(
					env.DB,
					target.id,
					id,
					await memberIdentity(env.DB, actor, undefined),
					{ resolved: true },
				);
				if (!done) throw new BadRequest(`${target.id} has no thread numbered ${thread}`);
				if (target.kind === 'shard') signal(env, ctx, target.id);
				else signalBoard(env, ctx, target.id, { kind: 'comments' });
				return data({ thread, resolvedAt: done.resolvedAt });
			}),
	);

	s.registerTool(
		'list_boards',
		{
			title: 'List boards',
			description:
				'The live boards, newest change first: id, title, link, how many frames, the titles of their sections, rev. Use it to find the board the user means by name.',
			annotations: read,
		},
		() =>
			run(async () => {
				const now = new Date();
				const boards = (await listBoards(env.MOCKS)).filter((b) => isBoardLive(b, now));
				return data({
					boards: boards.map((b) => ({
						id: b.id,
						title: b.title,
						url: `${app}/${b.id}/`,
						frames: b.frames.length,
						sections: b.sections.map((x) => x.title),
						rev: b.rev,
						by: b.by,
						updatedAt: b.updatedAt,
						expiresAt: b.expiresAt,
					})),
				});
			}),
	);

	s.registerTool(
		'get_board',
		{
			title: 'Get a board',
			description:
				"A board's layout: its sections, each with its frames (shard and its label, page, pinned version or proposal, width and height), reading order, the arrows the server drew between frames, and rev. Then what people left on it: notes with the frame they are on, drawings (strokes and arrows) with their author, frame and the element of the page under them, and the board's comment threads with what each is attached to. A drawing without a thread is a mark whose meaning you do not know: do not guess it. Change the layout with update_board.",
			inputSchema: z.object({ board: boardArg }),
			annotations: read,
		},
		({ board }) =>
			run(async () => data(await boardDetail(env, await boardOf(env, board), app, actor))),
	);

	s.registerTool(
		'create_board',
		{
			title: 'Create a board',
			description:
				"Lays pages of shards out side by side on one plane, at a link of its own: each frame is the shard's review page, so people comment inside it as on the shard's link. Make one when the user wants to compare or walk through several pages: the variants of a proposal next to the current version, the screens of a flow in order, one page on a phone and on a desktop. Each section is a row; the server places the frames and draws arrows between pages that link to each other. Send the user the board's link instead of several shard links.",
			inputSchema: z.object(layoutArgs),
			annotations: { ...write, idempotentHint: false },
		},
		(layout) =>
			run(async () => {
				const b = await composeBoard(env, actor, layout);
				return data({
					board: b.id,
					url: `${app}/${b.id}/`,
					rev: b.rev,
					frames: b.frames.length,
					arrows: b.arrows.length,
				});
			}),
	);

	s.registerTool(
		'update_board',
		{
			title: 'Update a board',
			description:
				"Changes a board's layout by operations, applied in order on its latest revision: each one that names a frame or section someone removed meanwhile fails alone and says who removed it, the others apply. Operations: move_frame {id, x, y, section?}, resize_frame {id, w, h}, add_frame {shard, page?, version?, proposal?, title?, width?, height?, section?, x?, y?}, set_frame {id, page?, version?, proposal?, title?}, remove_frame {id}, bring_back_frame {id} (a frame removed lately, as it was), add_section {title, note?, x?, y?}, move_section {id, x, y}, rename_section {id, title?, note?}, remove_section {id} (its frames stay, outside any section), set_order {order}, set_title {title}, replace_layout {layout} (a whole layout as create_board takes it, without notes). Notes, drawings and comments stay. Send rev to be refused instead when the board changed since you read it.",
			inputSchema: z.object({
				board: boardArg,
				ops: z
					.array(
						z
							.object({
								op: z.enum([
									'move_frame',
									'resize_frame',
									'add_frame',
									'set_frame',
									'remove_frame',
									'bring_back_frame',
									'add_section',
									'move_section',
									'rename_section',
									'remove_section',
									'set_order',
									'set_title',
									'replace_layout',
								]),
							})
							.passthrough(),
					)
					.describe('The operations, in order.'),
				rev: z
					.number()
					.int()
					.positive()
					.optional()
					.describe('The rev get_board gave, to refuse the change if the board moved since.'),
			}),
			annotations: { ...write, idempotentHint: false },
		},
		({ board, ops, rev }) =>
			run(async () => {
				const current = await boardOf(env, board);
				let done: Awaited<ReturnType<typeof boardOps>>;
				try {
					done = await boardOps(env, ctx, actor, current.id, { ops, rev });
				} catch (e) {
					if (!(e instanceof Conflict)) throw e;
					return refusal(
						`Refused: the board changed since rev ${rev}, it is now at rev ${String(e.detail.rev)}. Nothing was saved. Read it again with get_board and decide again.`,
					);
				}
				if (!done) throw new BadRequest(`no board ${current.id}`);
				return data({
					board: current.id,
					url: `${app}/${current.id}/`,
					rev: done.rev,
					results: done.results,
				});
			}),
	);

	s.registerTool(
		'add_note',
		{
			title: 'Add a note to a board',
			description:
				'Leaves a note on a board, as the user: under the frame it is about, or under everything when it names none. For a remark people read next to the pages; for something that needs an answer, a reply to a thread is better.',
			inputSchema: z.object({
				board: boardArg,
				text: z.string().describe('The note, up to 4000 characters.'),
				near: z.string().optional().describe('The id of the frame it is about.'),
				team_only: z.boolean().optional().describe('Seen by the team only.'),
			}),
			annotations: { ...write, idempotentHint: false },
		},
		({ board, text, near, team_only }) =>
			run(async () => {
				const b = await boardOf(env, board);
				await migrateNotes(env.DB, env.MOCKS, b);
				const identity = await memberIdentity(env.DB, actor, undefined);
				const marks = await listMarks(env.DB, b, identity);
				let place: { x: number; y: number; on: string | null };
				if (near !== undefined) {
					const f = b.frames.find((x) => x.id === near);
					if (!f) throw new BadRequest(`board ${b.id} has no frame ${near}`);
					// Under the frame, below the notes already there.
					const below = marks
						.filter((m) => m.kind === 'note' && m.on === f.id && m.y >= f.h)
						.map((m) => m.y + noteHeight(String(m.data.text), Number(m.data.w ?? NOTE_W)));
					place = { x: 0, y: Math.max(f.h + 32, ...below.map((y) => y + 32)), on: f.id };
				} else {
					const bottom = Math.max(
						0,
						...b.sections.map((x) => x.y + x.h),
						...b.frames.map((f) => f.y + f.h),
					);
					place = { x: 80, y: bottom + 120, on: null };
				}
				const mark = await createMark(env.DB, b, identity, {
					kind: 'note',
					data: { text },
					...place,
					...(team_only ? { teamOnly: true } : {}),
				});
				signalBoard(env, ctx, b.id, { kind: 'marks' });
				return data({ board: b.id, note: mark.id, on: mark.on });
			}),
	);

	s.registerTool(
		'remove_board',
		{
			title: 'Remove a board',
			description:
				'Removes a board: its link stops working for everyone; the shards on it are not touched. Only when the user explicitly asks to remove this board: never on your own initiative.',
			inputSchema: z.object({ board: boardArg }),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		({ board }) =>
			run(async () => {
				const current = await boardOf(env, board);
				const b = await removeBoard(env, ctx, actor, current.id);
				if (!b) throw new BadRequest(`no board ${current.id}`);
				return data({ board: b.id, removedAt: b.deletedAt });
			}),
	);

	return s;
}
