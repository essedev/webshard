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

export function formatDate(iso: string | null): string {
	return iso ? iso.slice(0, 16).replace('T', ' ') : '-';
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
	options: { proposals?: Proposal[]; only?: number } = {},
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
					`The link serves version ${latest}. Threads are numbered: push the fix with` +
						' `shard push <file> --resolves <n> -m "<what changed>"`, or answer one you leave out' +
						' with `shard reply <file> <n> -m "<why>"`.',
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

// One line per entry, oldest at the bottom like the API's order: when, who, what, on which mock.
/** The activity log as plain lines. */
export function formatActivity(entries: Activity[]): string {
	if (entries.length === 0) return 'no activity';
	return entries
		.map((e) => {
			const detail = e.detail
				? Object.entries(e.detail)
						.map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
						.join(' ')
				: '';
			return [formatDate(e.at), e.actor, e.action, e.mock_id ?? '', detail]
				.filter(Boolean)
				.join('  ');
		})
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
			if (waiting(p)) lines.push(`  ${p.url}`);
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
