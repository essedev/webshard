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
	createdAt: string;
}

// Markdown for whoever applies the feedback, often an agent: grouped by page and version, the
// version the link serves first, and for each thread where on the page it points, with its
// replies nested under it.
/** The comment threads of a mock as Markdown; resolved ones only with `all`. */
export function formatComments(
	url: string,
	latest: number,
	comments: Comment[],
	all = false,
): string {
	const replies = new Map<string, Comment[]>();
	for (const c of comments) {
		if (c.parentId) replies.set(c.parentId, [...(replies.get(c.parentId) ?? []), c]);
	}
	const shown = comments.filter((c) => !c.parentId && (all || c.resolvedAt === null));
	if (shown.length === 0) return all ? 'no comments' : 'no open comments';
	const groups = new Map<string, Comment[]>();
	for (const c of shown) {
		const key = `${c.page}\u0000${c.version}`;
		groups.set(key, [...(groups.get(key) ?? []), c]);
	}
	const keys = [...groups.keys()].sort((a, b) => {
		const [pa, va] = a.split('\u0000');
		const [pb, vb] = b.split('\u0000');
		return pa.localeCompare(pb) || Number(vb) - Number(va);
	});
	const out = [
		`# Comments on ${url}`,
		'',
		`The link serves version ${latest}. Threads are numbered: push the fix with` +
			' `shard push <file> --resolves <n> -m "<what changed>"`, or answer one you leave out with' +
			' `shard reply <file> <n> -m "<why>"`.',
	];
	for (const key of keys) {
		const [page, version] = key.split('\u0000');
		const live = Number(version) === latest ? ', the one the link serves' : '';
		out.push('', `## ${page}, version ${version}${live}`, '');
		for (const c of groups.get(key)!) {
			const state = (c.teamOnly ? ', team only' : '') + (c.resolvedAt ? `, ${resolved(c)}` : '');
			const number = c.number ? `#${c.number} ` : '';
			out.push(
				c.deleted
					? `- ${number ? `**${number.trim()}** ` : ''}*deleted comment*${state}`
					: `- ${byline(c, number)}${state}`,
			);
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
