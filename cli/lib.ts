// Pure helpers of the CLI, no filesystem: tested in `test/cli.spec.ts`.

const UNITS: Record<string, number> = { m: 60, h: 3600, d: 86400, w: 604800 };

// `30d`, `12h`, `90m`, `2w` to seconds; `none` to null (no expiry).
export function parseDuration(value: string): number | null {
	if (value === 'none') return null;
	const match = /^(\d+)([mhdw])$/.exec(value);
	if (!match) throw new Error(`invalid duration "${value}": use 90m, 12h, 30d, 2w or none`);
	return Number(match[1]) * UNITS[match[2]];
}

// The local files an HTML or CSS document points at: relative `src`, `href`, `poster`,
// `srcset` and `url()` references, without query or fragment. Absolute URLs, root paths,
// `data:` and anchors are not files of the mock.
export function localRefs(source: string): string[] {
	const raw: string[] = [];
	for (const m of source.matchAll(/\b(?:src|href|poster)\s*=\s*["']([^"']+)["']/gi)) raw.push(m[1]);
	for (const m of source.matchAll(/\bsrcset\s*=\s*["']([^"']+)["']/gi)) {
		for (const candidate of m[1].split(',')) raw.push(candidate.trim().split(/\s+/)[0]);
	}
	for (const m of source.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi)) raw.push(m[2]);

	const refs = new Set<string>();
	for (const ref of raw) {
		const clean = ref.trim().split(/[?#]/)[0];
		if (!clean || /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith('/')) continue;
		try {
			refs.add(decodeURIComponent(clean));
		} catch {
			refs.add(clean);
		}
	}
	return [...refs];
}

/** A count with its noun, plural unless the count is one: "1 file", "3 files". */
export function count(n: number, noun: string): string {
	return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** A date as `YYYY-MM-DD HH:MM` in the local time zone of whoever runs the CLI; `-` for none. */
export function formatDate(iso: string | null): string {
	if (!iso) return '-';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	const two = (n: number) => String(n).padStart(2, '0');
	return (
		`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` +
		` ${two(d.getHours())}:${two(d.getMinutes())}`
	);
}

/**
 * A shard's name for people: the last part of its label without the extension, as the server
 * names it on boards. Labels pushed before the CLI defaulted to a name are local paths, and the
 * folders they name are nobody else's business.
 */
export function shardName(label: string): string {
	const trimmed = label.trim();
	const parts = trimmed.split(/[\\/]/).filter(Boolean);
	let last = parts.pop() ?? trimmed;
	// An index page is named after its folder, as the server and the management page name it.
	if (/^index\.html?$/i.test(last) && parts.length > 0) last = parts.pop()!;
	return last.replace(/\.html?$/i, '') || trimmed;
}

/** A comment as `/_api/mocks/<id>/comments` returns it. */
export interface Comment {
	id: string;
	number: number | null;
	parentId: string | null;
	deleted: boolean;
	version: number;
	page: string;
	anchor: { selector?: string; text?: string } | null;
	body: string;
	author: { name: string; verified: boolean; role: 'owner' | 'reviewer' | null };
	resolvedAt: string | null;
	teamOnly?: boolean;
	resolution?: { by: string | null; version: number | null; note: string | null } | null;
	// The proposal the thread was written on, or null for a thread on a version.
	proposal?: number | null;
	createdAt: string;
}

// Markdown for whoever applies the feedback, often an agent: grouped by page and version, the
// version the link serves first, and for each thread where on the page it points, with its
// replies nested under it. Threads written on a proposal come after, grouped by proposal, since
// they are closed by updating that proposal rather than by a push; a thread that an open
// proposal answers says so, so the agent does not apply it a second time.
/** The comment threads of a mock as Markdown; resolved ones only with `all`. */
export function formatComments(
	url: string,
	latest: number,
	comments: Comment[],
	all = false,
	options: { proposals?: Proposal[]; only?: number; propose?: boolean } = {},
): string {
	const proposals = options.proposals ?? [];
	const replies = new Map<string, Comment[]>();
	for (const c of comments) {
		if (c.parentId) replies.set(c.parentId, [...(replies.get(c.parentId) ?? []), c]);
	}
	const shown = comments.filter(
		(c) =>
			!c.parentId &&
			(all || c.resolvedAt === null) &&
			(options.only === undefined || c.proposal === options.only),
	);
	if (shown.length === 0) {
		const on = options.only === undefined ? '' : ` on proposal ${options.only}`;
		return (all ? 'no comments' : 'no open comments') + on;
	}
	const answers = new Map<number, Proposal[]>();
	for (const p of proposals) {
		if (p.state !== 'open' && p.state !== 'conflict') continue;
		for (const t of p.resolves) answers.set(t, [...(answers.get(t) ?? []), p]);
	}
	// Version threads sort by page, newest version first; proposal threads after them, by proposal.
	const groups = new Map<string, Comment[]>();
	for (const c of shown) {
		const key = c.proposal
			? `1\u0000${pad(c.proposal)}\u0000${c.page}`
			: `0\u0000${c.page}\u0000${pad(1e9 - c.version)}`;
		groups.set(key, [...(groups.get(key) ?? []), c]);
	}
	const keys = [...groups.keys()].sort((a, b) => a.localeCompare(b));
	const out =
		options.only === undefined
			? [
					`# Comments on ${url}`,
					'',
					`The link serves version ${latest}. Threads are numbered: ` +
						(options.propose
							? 'propose the fix with `shard push <file> --propose --resolves <n> -m "<what changed>"`' +
								' (the latest version is not yours: the team decides what reaches the client)'
							: 'push the fix with `shard push <file> --resolves <n> -m "<what changed>"`') +
						', or answer one you leave out with `shard reply <file> <n> -m "<why>"`.',
				]
			: [
					`# Comments on proposal ${options.only} of ${url}`,
					'',
					"These threads are the team's, written on the proposal: close them by updating it," +
						` \`shard push <file> --propose ${options.only} --resolves <n> -m "<what changed>"\`.`,
				];
	if (options.only === undefined && keys.some((k) => k.startsWith('1'))) {
		out.push(
			'',
			"Threads written on a proposal are the team's: close them by updating that proposal," +
				' `shard push <file> --propose <p> --resolves <n> -m "<what changed>"`.',
		);
	}
	for (const key of keys) {
		const c0 = groups.get(key)![0];
		if (c0.proposal) {
			const p = proposals.find((x) => x.n === c0.proposal);
			const about = p ? ` by ${p.by}, ${proposalState(p)}` : '';
			out.push('', `## ${c0.page}, proposal ${c0.proposal}${about}`, '');
		} else {
			const live = c0.version === latest ? ', the one the link serves' : '';
			out.push('', `## ${c0.page}, version ${c0.version}${live}`, '');
		}
		for (const c of groups.get(key)!) {
			const state = (c.teamOnly ? ', team only' : '') + (c.resolvedAt ? `, ${resolved(c)}` : '');
			const number = c.number ? `#${c.number} ` : '';
			out.push(
				c.deleted
					? `- ${number ? `**${number.trim()}** ` : ''}*deleted comment*${state}`
					: `- ${byline(c, number)}${state}`,
			);
			const by = c.resolvedAt === null && c.number ? answers.get(c.number) : undefined;
			if (by) {
				out.push(`  Answered by ${by.map((p) => `proposal ${p.n} (${p.by})`).join(', ')}`);
			}
			const target = [
				c.anchor?.selector ? `\`${c.anchor.selector}\`` : '',
				c.anchor?.text ? `"${c.anchor.text}"` : '',
			]
				.filter(Boolean)
				.join(' ');
			if (target) out.push(`  On: ${target}`);
			if (!c.deleted) for (const line of c.body.split('\n')) out.push(`  > ${line}`);
			for (const r of replies.get(c.id) ?? []) {
				out.push(`  - ${byline(r)}`);
				for (const line of r.body.split('\n')) out.push(`    > ${line}`);
			}
		}
	}
	return out.join('\n');
}

function byline(c: Comment, number = ''): string {
	const who = c.author.verified ? `${c.author.name} (verified)` : c.author.name;
	return `**${number}${who}**, ${formatDate(c.createdAt)}`;
}

function resolved(c: Comment): string {
	const r = c.resolution;
	if (!r) return 'resolved';
	const parts = ['resolved'];
	if (r.version) parts.push(`in version ${r.version}`);
	if (r.by) parts.push(`by ${r.by}`);
	return parts.join(' ') + (r.note ? `: "${r.note}"` : '');
}

/** The code of a one-time invite, from the link or the bare code, with the link's origin. */
export function parseInvite(text: string): { code: string; origin: string | null } | null {
	const value = text.trim();
	if (/^[0-9A-Za-z]{22}$/.test(value)) return { code: value, origin: null };
	const match = /^(https?:\/\/[^/#?]+)\/[^#]*#i=([0-9A-Za-z]{22})$/.exec(value);
	return match ? { code: match[2], origin: match[1] } : null;
}

/** One entry of the activity log as the API returns it. */
export interface Activity {
	at: string;
	actor: string;
	action: string;
	mock_id: string | null;
	detail: Record<string, unknown> | null;
}

/** What an entry of the activity log did, in words; an action this CLI does not know, as it is. */
export function describeAction(action: string, detail: Record<string, unknown> | null): string {
	const d = detail ?? {};
	const resolving = (list: unknown) =>
		Array.isArray(list) && list.length > 0
			? `, resolving ${list.map((t) => `#${t}`).join(', ')}`
			: '';
	const merged = d.mergedFrom
		? `, made on version ${d.mergedFrom} and merged onto version ${d.base}`
		: '';
	const frames = typeof d.frames === 'number' ? `, ${count(d.frames, 'frame')}` : '';
	switch (action) {
		case 'mock.create':
			return 'published the shard';
		case 'mock.push':
			return (
				`pushed version ${d.version}` +
				(typeof d.forced === 'number' ? `, made on version ${d.forced} and forced` : '') +
				resolving(d.resolves)
			);
		case 'mock.update':
			return (
				Object.keys(d)
					.map((k) =>
						k === 'label'
							? `renamed the shard to "${shardName(String(d.label))}"`
							: k === 'ttl'
								? d.ttl
									? 'changed the expiry'
									: 'removed the expiry'
								: k === 'comments'
									? d.comments
										? 'turned comments on'
										: 'turned comments off'
									: k === 'restore'
										? 'restored the shard'
										: `changed ${k}`,
					)
					.join(', ') || 'changed the shard'
			);
		case 'mock.remove':
			return 'removed the shard';
		case 'mock.purge':
			return 'deleted a shard for good';
		case 'proposal.create':
			return `made proposal ${d.proposal}${merged}`;
		case 'proposal.update':
			return `updated proposal ${d.proposal}${merged}`;
		case 'proposal.accept':
			return `accepted proposal ${d.proposal} as version ${d.version}`;
		case 'proposal.discard':
			return `discarded proposal ${d.proposal}${d.reason ? `: "${d.reason}"` : ''}`;
		case 'comment.reply':
			return `replied to #${d.thread}`;
		case 'comment.delete':
			return 'deleted a comment';
		case 'guest.invite':
			return `gave ${d.name} a personal link`;
		case 'guest.revoke':
			return `revoked the personal link of ${d.name}`;
		case 'team.add':
			return `added ${d.name} to the team`;
		case 'team.remove':
			return `removed ${d.name} from the team`;
		case 'team.invite':
			return `made an invite for ${d.name === 'owner' ? 'the owner' : d.name}`;
		case 'team.join':
			return `connected ${d.device === 'cli' ? 'a terminal' : 'a browser'}`;
		case 'board.create':
			return `composed the board${frames}`;
		case 'board.update':
			return `changed the layout of the board${typeof d.rev === 'number' ? `, rev ${d.rev}` : ''}${frames}`;
		case 'board.edit':
			return 'title' in d
				? `renamed the board to "${d.title}"`
				: 'ttl' in d
					? d.ttl
						? 'changed the expiry of the board'
						: 'removed the expiry of the board'
					: 'edited the board';
		case 'board.remove':
			return 'removed the board';
		case 'board.restore':
			return 'restored the board';
		case 'board.purge':
			return 'deleted a board for good';
		default: {
			const rest = Object.entries(d)
				.map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
				.join(' ');
			return rest ? `${action} ${rest}` : action;
		}
	}
}

// One line per entry, newest first like the API's order: when, who, what, on which shard or board.
/** The activity log as plain lines. */
export function formatActivity(entries: Activity[]): string {
	if (entries.length === 0) return 'no activity';
	return entries
		.map((e) =>
			[
				formatDate(e.at),
				e.actor === 'owner' ? 'the owner' : e.actor,
				describeAction(e.action, e.detail),
				e.mock_id ?? '',
			]
				.filter(Boolean)
				.join('  '),
		)
		.join('\n');
}

// Fixed width, so numbers sort as text.
function pad(n: number): string {
	return String(n).padStart(10, '0');
}

/** A version of a shard as `/_api/mocks/<id>` lists it. */
export interface VersionInfo {
	n: number;
	entry: string;
	files: string[];
	createdAt: string;
	message?: string;
	by?: string;
	fromProposal?: number;
	proposedBy?: string;
}

/** A proposal as the API returns it, with the link of its preview. */
export interface Proposal {
	n: number;
	rev: number;
	base: number;
	entry: string;
	files: string[];
	message: string | null;
	resolves: number[];
	by: string;
	state: 'open' | 'conflict' | 'accepted' | 'discarded';
	conflicts: string[];
	createdAt: string;
	updatedAt: string;
	decidedBy?: string;
	decidedAt?: string;
	acceptedAs?: number;
	reason?: string | null;
	url: string;
}

/** A version that came out after a base, as a refused push lists it in `since`. */
export interface Since {
	n: number;
	by: string | null;
	message: string | null;
	fromProposal: number | null;
}

/** The versions that came out meanwhile, one line each: number, who, where from, message. */
export function formatSince(list: Since[]): string {
	return list
		.map(
			(v) =>
				`  version ${v.n}` +
				(v.by ? ` by ${v.by}` : '') +
				(v.fromProposal ? `, from proposal ${v.fromProposal}` : '') +
				(v.message ? `: "${v.message}"` : ''),
		)
		.join('\n');
}

/** Every version of a shard, newest first, with who pushed it and the proposal it came from. */
export function formatVersions(url: string, served: number, versions: VersionInfo[]): string {
	return versions
		.toReversed()
		.map(
			(v) =>
				`${url}@${v.n}/  ${formatDate(v.createdAt)}, ${count(v.files.length, 'file')}` +
				(v.by ? `, by ${v.by}` : '') +
				(v.fromProposal ? `, from proposal ${v.fromProposal}` : '') +
				(v.n === served ? ' (served at the link)' : '') +
				(v.message ? `\n    ${v.message}` : ''),
		)
		.join('\n');
}

// What a proposal's state means to whoever reads the list: in conflict says with what.
function proposalState(p: Proposal): string {
	switch (p.state) {
		case 'open':
			return `open, on version ${p.base}`;
		case 'conflict':
			return `in conflict with the latest version (${p.conflicts.join(', ')}), made on version ${p.base}`;
		case 'accepted':
			return `accepted as version ${p.acceptedAs}` + (p.decidedBy ? ` by ${p.decidedBy}` : '');
		case 'discarded':
			return 'discarded' + (p.decidedBy ? ` by ${p.decidedBy}` : '');
	}
}

/** What goes under every proposal preview link the CLI prints: the link reaches the team only. */
export const TEAM_PREVIEW = 'team preview: do not send it to the client';

/**
 * The proposals of a shard: the open ones first, oldest first, then the decided ones, newest
 * first. Each says who made it, its state, the threads it answers, its message and its preview.
 */
export function formatProposals(list: Proposal[]): string {
	if (list.length === 0) return 'no proposals';
	const waiting = (p: Proposal) => p.state === 'open' || p.state === 'conflict';
	const ordered = [
		...list.filter(waiting).sort((a, b) => a.n - b.n),
		...list.filter((p) => !waiting(p)).sort((a, b) => b.n - a.n),
	];
	return ordered
		.map((p) => {
			const lines = [`proposal ${p.n} by ${p.by}, ${proposalState(p)}`];
			const when = waiting(p)
				? `updated ${formatDate(p.updatedAt)}`
				: formatDate(p.decidedAt ?? null);
			lines[0] += `, ${when}`;
			if (p.resolves.length > 0) {
				lines.push(`  answers ${p.resolves.map((n) => `#${n}`).join(', ')}`);
			}
			if (p.message) lines.push(`  "${p.message}"`);
			if (p.state === 'discarded' && p.reason) lines.push(`  why discarded: "${p.reason}"`);
			if (waiting(p)) lines.push(`  ${p.url}`, `  ${TEAM_PREVIEW}`);
			return lines.join('\n');
		})
		.join('\n');
}

const ID = /^[0-9A-Za-z]{22}$/;

/**
 * The shard a link or a bare id names, and the proposal when the link is a review link on one
 * (`?p=<n>`). Any page of the shard will do: the review page, a version, a proposal's preview.
 */
export function parseShardLink(text: string): { id: string; proposal: number | null } | null {
	const value = text.trim();
	if (ID.test(value)) return { id: value, proposal: null };
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return null;
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
	const first = url.pathname.split('/')[1] ?? '';
	if (!ID.test(first)) return null;
	const p = url.searchParams.get('p');
	return { id: first, proposal: p && /^[1-9]\d{0,8}$/.test(p) ? Number(p) : null };
}

/** Whether a path of a shard can be written under a local folder without leaving it. */
export function isSafePath(path: string): boolean {
	if (path === '' || path.startsWith('/') || path.includes('\\') || path.includes('\0')) {
		return false;
	}
	return path.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/** The name of the folder a pulled shard goes into: its label's last part, or its id. */
export function folderName(label: string, id: string): string {
	const last = label.split(/[\\/]/).filter(Boolean).pop() ?? '';
	const name = last
		.replace(/\.html?$/i, '')
		.replace(/[^A-Za-z0-9._-]+/g, '-')
		.replace(/^[-.]+|-+$/g, '');
	return name || id;
}

/** Whether a text still holds the markers of a conflict left to resolve. */
export function hasConflictMarkers(text: string): boolean {
	return /^<{7} .*$[\s\S]*?^={7}$[\s\S]*?^>{7} /m.test(text);
}

/** A frame of a board as the API stores it, placed. */
export interface BoardFrame {
	id: string;
	shard: string;
	version: number | null;
	proposal: number | null;
	page: string | null;
	title: string | null;
	section: string | null;
	x: number;
	y: number;
	w: number;
	h: number;
	// Placed by hand: rebuilding the layout keeps its position.
	placed?: true;
}

/** A board as `/_api/boards/<id>` returns it. */
export interface Board {
	id: string;
	url: string;
	live: boolean;
	title: string;
	sections: { id: string; title: string; note: string | null }[];
	frames: BoardFrame[];
	arrows: { from: string; to: string; kind: 'link' | 'fork' }[];
	order: string[];
	rev: number;
	by: string;
	updatedAt: string;
	expiresAt: string | null;
	deletedAt: string | null;
}

/** A note or a drawing on a board, as `/_api/boards/<id>/marks` returns it. */
export interface BoardMark {
	id: string;
	kind: 'note' | 'ink' | 'arrow';
	on: string | null;
	data: {
		text?: string;
		from?: { on: string | null };
		to?: { on: string | null };
		over?: { selector?: string; text?: string };
	};
	author: { name: string };
	teamOnly: boolean;
}

/** A frame as a composer sends it: the shard and what of it to show; the server places it. */
export interface FrameInput {
	id?: string;
	shard: string;
	version?: number;
	proposal?: number;
	page?: string;
	title?: string;
	width?: number;
	height?: number;
	x?: number;
	y?: number;
}

/** A board's layout as a composer sends it (docs/features/BOARDS.md). */
export interface BoardInput {
	title?: string;
	sections: { id?: string; title?: string; note?: string; frames: FrameInput[] }[];
	notes?: { id?: string; text: string; by?: string; near?: string }[];
	order?: 'sections' | string[];
	rev?: number;
}

/** The width a page renders at on a board, and its height when given. */
export interface Size {
	width: number;
	height?: number;
}

/** `390`, `1440` or `390x844` as a frame's size. */
export function parseSize(value: string): Size {
	const match = /^(\d{3,4})(?:x(\d{3,4}))?$/.exec(value.trim());
	if (!match) throw new Error(`invalid size "${value}": use a width like 390 or 1440, or 390x844`);
	return match[2]
		? { width: Number(match[1]), height: Number(match[2]) }
		: { width: Number(match[1]) };
}

/** A shard named on the command line, with what `board new` needs to know of it. */
export interface QuickShard {
	id: string;
	// The proposal the link named (`?p=<n>`): that frame shows it instead of the latest version.
	proposal: number | null;
	// The open proposals of the shard, for --proposals.
	open: { n: number }[];
	// Its pages, in the order `boardPages` gives, for --pages.
	pages: string[];
}

/**
 * The layout `shard board new` sends: one section with a frame per shard, or one section per
 * width when several are asked for. With `proposals` each shard's open proposals follow its
 * latest version, so the server draws a fork to each; they carry no title, since the server names
 * a proposal frame for the team and a stored title is what a guest could still read. With `pages`
 * each page of a shard gets a frame, so the links between them become arrows.
 */
export function quickBoard(
	title: string,
	shards: QuickShard[],
	opts: { at?: Size[]; proposals?: boolean; pages?: boolean; section?: string; order?: boolean },
): BoardInput {
	const frames: FrameInput[] = [];
	for (const s of shards) {
		const pages = opts.pages && s.pages.length > 0 ? s.pages : [null];
		for (const [i, page] of pages.entries()) {
			// The entry page is the shard's default: leaving it out keeps the frame on it if it moves.
			const on = page !== null && i > 0 ? { page } : {};
			if (opts.proposals) {
				frames.push({ shard: s.id, ...on });
				for (const p of s.open) frames.push({ shard: s.id, proposal: p.n, ...on });
			} else {
				frames.push({
					shard: s.id,
					...on,
					...(s.proposal !== null ? { proposal: s.proposal } : {}),
				});
			}
		}
	}
	const sizes = opts.at && opts.at.length > 0 ? opts.at : [undefined];
	const sections = sizes.map((size) => {
		const label =
			sizes.length > 1 && size
				? `${opts.section ? `${opts.section}, ` : ''}${size.width} px`
				: (opts.section ?? '');
		return {
			...(label ? { title: label } : {}),
			frames: frames.map((f) => ({
				...f,
				...(size ? { width: size.width } : {}),
				...(size?.height ? { height: size.height } : {}),
			})),
		};
	});
	return { title, sections, ...(opts.order ? { order: 'sections' as const } : {}) };
}

/**
 * A stored board back as a composer's layout, to change and send again. Positions are left out:
 * the server places every frame again, so one added to a section pushes the next ones down
 * instead of overlapping them. A board read in section order stays so, the added frame included.
 */
export function boardInput(b: Board): BoardInput {
	const sections = b.sections.map((s) => ({
		id: s.id,
		...(s.title ? { title: s.title } : {}),
		...(s.note ? { note: s.note } : {}),
		frames: b.frames
			.filter((f) => f.section === s.id)
			.map((f): FrameInput => ({
				id: f.id,
				shard: f.shard,
				...(f.version !== null ? { version: f.version } : {}),
				...(f.proposal !== null ? { proposal: f.proposal } : {}),
				...(f.page !== null ? { page: f.page } : {}),
				...(f.title !== null ? { title: f.title } : {}),
				width: f.w,
				height: f.h,
				...(f.placed ? { x: f.x, y: f.y } : {}),
			})),
	}));
	const reading = sections.flatMap((s) => s.frames.map((f) => f.id!));
	const bySections =
		b.order.length > 0 &&
		b.order.length === reading.length &&
		b.order.every((id, i) => id === reading[i]);
	return {
		title: b.title,
		sections,
		...(bySections ? { order: 'sections' as const } : b.order.length > 0 ? { order: b.order } : {}),
		rev: b.rev,
	};
}

// Sections, frames and notes share one space of ids on a board.
function freeId(prefix: string, input: BoardInput): string {
	const taken = new Set<string>();
	for (const s of input.sections) {
		if (s.id) taken.add(s.id);
		for (const f of s.frames) if (f.id) taken.add(f.id);
	}
	for (const n of input.notes ?? []) if (n.id) taken.add(n.id);
	let i = 1;
	while (taken.has(`${prefix}${i}`)) i++;
	return `${prefix}${i}`;
}

/**
 * A layout with one more frame: at the end of the section of that title (a new one at the bottom
 * when none has it), or of the last section. Without a width it takes the width of the last
 * frame of its section, so a frame added to a phone section is a phone too.
 */
export function addFrame(input: BoardInput, frame: FrameInput, section?: string): BoardInput {
	const sections = input.sections.map((s) => ({ ...s, frames: [...s.frames] }));
	const next = { ...input, sections };
	let target = section
		? sections.find((s) => (s.title ?? '').trim().toLowerCase() === section.trim().toLowerCase())
		: sections.at(-1);
	if (!target) {
		target = { id: freeId('s', next), title: section, frames: [] };
		sections.push(target);
	}
	const last = target.frames.at(-1);
	const sized =
		frame.width === undefined && last?.width !== undefined
			? { ...frame, width: last.width, height: last.height }
			: frame;
	target.frames.push({ ...sized, id: frame.id ?? freeId('f', next) });
	return next;
}

/**
 * A board file's layout with each frame's shard as an id: `resolve` turns a local path or a link
 * into the shard, and a link's proposal (`?p=<n>`) holds when the frame names no version or
 * proposal of its own.
 */
export function resolveFrames(
	input: unknown,
	resolve: (shard: string) => { id: string; proposal: number | null },
): BoardInput {
	if (!input || typeof input !== 'object' || Array.isArray(input)) {
		throw new Error('a board file holds a JSON object: {"title": ..., "sections": [...]}');
	}
	const layout = input as BoardInput;
	if (!Array.isArray(layout.sections)) throw new Error('a board file needs "sections", a list');
	return {
		...layout,
		sections: layout.sections.map((s, si) => {
			if (!s || typeof s !== 'object' || !Array.isArray(s.frames)) {
				throw new Error(`section ${si + 1} needs "frames", a list`);
			}
			return {
				...s,
				frames: s.frames.map((f) => {
					if (!f || typeof f !== 'object' || typeof f.shard !== 'string') {
						throw new Error(`a frame of section ${si + 1} needs "shard": a path, a link or an id`);
					}
					const found = resolve(f.shard);
					const pinned = f.version !== undefined || f.proposal !== undefined;
					return {
						...f,
						shard: found.id,
						...(!pinned && found.proposal !== null ? { proposal: found.proposal } : {}),
					};
				}),
			};
		}),
	};
}

/** A board in a few lines: its link, state, revision, size, title and dates. */
export function describeBoard(b: Board): string {
	const state = b.deletedAt ? 'removed' : b.live ? 'live' : 'expired';
	return [
		b.url,
		`  ${state}, rev ${b.rev}, ${count(b.frames.length, 'frame')}` +
			(b.sections.length > 1 ? ` in ${b.sections.length} sections` : '') +
			`, "${b.title}"`,
		`  updated ${formatDate(b.updatedAt)} by ${b.by === 'owner' ? 'the owner' : b.by},` +
			` expires ${formatDate(b.expiresAt)}`,
	].join('\n');
}

/** A shard a board shows, as `shard board show` names it: its label, link and state. */
export interface BoardShard {
	label: string;
	url: string;
	state: 'live' | 'removed' | 'expired';
}

/**
 * A board as an agent or a person reads it before changing it: the shards it shows, each once
 * with its link, then each section with its frames (id, shard, page, what of it, size, title),
 * the reading order and the arrows; then what people left on it: notes and drawings with the
 * frame they are on, and the board's threads. A shard missing from `shards` is gone for good.
 */
export function formatBoard(
	b: Board,
	shards: Record<string, BoardShard>,
	marks: BoardMark[] = [],
	threads: Comment[] = [],
): string {
	const out = [describeBoard(b), '', 'Shards:'];
	const name = (id: string) =>
		shards[id] ? (shards[id].label ? shardName(shards[id].label) : id) : `${id} (gone)`;
	for (const id of new Set(b.frames.map((f) => f.shard))) {
		const s = shards[id];
		out.push(
			s ? `- ${name(id)}: ${s.url}${s.state === 'live' ? '' : ` (${s.state})`}` : `- ${name(id)}`,
		);
	}
	for (const s of b.sections) {
		out.push('', `## ${s.title || '(untitled section)'} [${s.id}]`);
		if (s.note) out.push(`  ${s.note}`);
		for (const f of b.frames.filter((x) => x.section === s.id)) {
			const what =
				f.proposal !== null
					? `proposal ${f.proposal}`
					: f.version !== null
						? `version ${f.version}`
						: 'latest version';
			out.push(
				`- ${f.id}: ${name(f.shard)}, ${f.page ?? 'entry page'}, ${what},` +
					` ${f.w}x${f.h}` +
					(f.title ? `, "${f.title}"` : ''),
			);
		}
	}
	const loose = b.frames.filter((f) => f.section === null);
	if (loose.length > 0) {
		out.push('', '## Outside any section');
		for (const f of loose)
			out.push(`- ${f.id}: ${name(f.shard)}, ${f.page ?? 'entry page'}, ${f.w}x${f.h}`);
	}
	const where = (on: string | null | undefined) => {
		if (!on) return '';
		if (b.frames.some((f) => f.id === on)) return ` on ${on}`;
		const m = marks.find((x) => x.id === on);
		return m ? ` on the ${m.kind === 'note' ? 'note' : 'drawing'} ${on}` : '';
	};
	const over = (m: BoardMark) =>
		m.data.over?.text ? ` over "${m.data.over.text.slice(0, 60)}"` : '';
	const notes = marks.filter((m) => m.kind === 'note');
	if (notes.length > 0) {
		out.push('', 'Notes:');
		for (const n of notes) out.push(`- ${n.id} by ${n.author.name}${where(n.on)}: ${n.data.text}`);
	}
	const drawings = marks.filter((m) => m.kind !== 'note');
	if (drawings.length > 0) {
		out.push('', 'Drawings:');
		for (const d of drawings) {
			out.push(
				d.kind === 'arrow'
					? `- ${d.id}, an arrow by ${d.author.name}, from${where(d.data.from?.on) || ' the plane'} to${where(d.data.to?.on) || ' the plane'}${over(d)}`
					: `- ${d.id}, a stroke by ${d.author.name}${where(d.on)}${over(d)}`,
			);
		}
	}
	const thread = boardThreads(b, marks, threads, true);
	if (thread.length > 0) out.push('', 'Threads:', ...thread);
	out.push(
		'',
		b.order.length > 0
			? `Order: ${b.order.join(' > ')} (plays as a sequence)`
			: 'Order: none (not a sequence)',
	);
	if (b.arrows.length > 0) {
		out.push('Arrows:');
		for (const a of b.arrows) {
			out.push(`- ${a.from} > ${a.to}, ${a.kind === 'link' ? 'a link' : 'a proposal of it'}`);
		}
	}
	return out.join('\n');
}

/**
 * The comment threads of a board, one line each with what it is attached to (a frame, a note, a
 * drawing) and its replies under it; resolved ones only with `all`.
 */
export function boardThreads(
	b: Pick<Board, 'frames'>,
	marks: BoardMark[],
	threads: Comment[],
	all: boolean,
): string[] {
	const out: string[] = [];
	const where = (on: string | null | undefined) => {
		if (!on) return '';
		if (b.frames.some((f) => f.id === on)) return ` on ${on}`;
		const m = marks.find((x) => x.id === on);
		return m ? ` on the ${m.kind === 'note' ? 'note' : 'drawing'} ${on}` : ' on something deleted';
	};
	for (const c of threads) {
		if (c.parentId !== null || c.deleted || (c.resolvedAt && !all)) continue;
		const point = (c.anchor as { board?: { on?: string | null } } | null)?.board;
		out.push(
			`- #${c.number} by ${c.author.name}${where(point?.on)}${c.resolvedAt ? ' (resolved)' : ''}: ${c.body}`,
		);
		for (const r of threads.filter((x) => x.parentId === c.id && !x.deleted)) {
			out.push(`  - ${r.author.name}: ${r.body}`);
		}
	}
	return out;
}

const isPage = (path: string) => /\.html?$/i.test(path);

/**
 * The pages of a shard a board can show, in the order a visitor meets them: the entry, then the
 * pages its links reach, breadth first, then the pages no link reaches, by path. `links` holds the
 * pages each page links to, in the order they appear on it (`pageLinks`).
 */
export function boardPages(
	entry: string,
	files: string[],
	links: Map<string, string[]> = new Map(),
): string[] {
	const pages = new Set(files.filter(isPage));
	const seen = [entry];
	for (let i = 0; i < seen.length; i++) {
		for (const next of links.get(seen[i]) ?? []) {
			if (pages.has(next) && !seen.includes(next)) seen.push(next);
		}
	}
	return [...seen, ...[...pages].filter((p) => !seen.includes(p)).sort()];
}

/**
 * The pages of a shard a page links to, as paths of the shard, in the order they appear: its
 * relative links resolved against its folder, a link to a folder taken as its index.html.
 */
export function pageLinks(page: string, html: string, files: string[]): string[] {
	const known = new Set(files.filter(isPage));
	const out: string[] = [];
	for (const ref of localRefs(html)) {
		const target = ref.endsWith('/') ? `${ref}index.html` : ref;
		if (!isPage(target)) continue;
		const parts = page.split('/').slice(0, -1);
		let inside = true;
		for (const seg of target.split('/')) {
			if (seg === '' || seg === '.') continue;
			if (seg === '..') inside = parts.pop() !== undefined && inside;
			else parts.push(seg);
		}
		const path = parts.join('/');
		if (inside && known.has(path) && path !== page && !out.includes(path)) out.push(path);
	}
	return out;
}
