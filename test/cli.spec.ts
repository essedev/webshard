import { describe, expect, it } from 'vitest';
import {
	type Comment,
	type Proposal,
	count,
	folderName,
	formatActivity,
	formatComments,
	formatProposals,
	formatSince,
	formatVersions,
	hasConflictMarkers,
	isSafePath,
	localRefs,
	parseDuration,
	parseInvite,
	parseShardLink,
} from '../cli/lib';

describe('count', () => {
	it('keeps the noun singular only for one', () => {
		expect(count(1, 'file')).toBe('1 file');
		expect(count(0, 'file')).toBe('0 files');
		expect(count(23, 'file')).toBe('23 files');
	});
});

describe('parseDuration', () => {
	it('converts units to seconds and none to null', () => {
		expect(parseDuration('90m')).toBe(5400);
		expect(parseDuration('12h')).toBe(43200);
		expect(parseDuration('30d')).toBe(2592000);
		expect(parseDuration('2w')).toBe(1209600);
		expect(parseDuration('none')).toBeNull();
	});

	it('rejects anything else', () => {
		for (const v of ['', '30', '1y', '-1d', '1.5h']) expect(() => parseDuration(v), v).toThrow();
	});
});

describe('localRefs', () => {
	it('keeps relative files and drops URLs, root paths, data and anchors', () => {
		const html = `
			<link rel="stylesheet" href="style.css?v=2">
			<img src="./img/a%20b.png" srcset="img/a.png 1x, img/a@2x.png 2x">
			<video poster='media/p.jpg'></video>
			<a href="#top"></a><a href="https://x.dev/y.png"></a><a href="//cdn.x/y.js"></a>
			<a href="/abs.png"></a><a href="mailto:a@b.c"></a><img src="data:image/png;base64,AA">
			<div style="background: url('bg.webp')"></div><div style="background:url(#f)"></div>`;
		expect(localRefs(html).sort()).toEqual(
			['./img/a b.png', 'bg.webp', 'img/a.png', 'img/a@2x.png', 'media/p.jpg', 'style.css'].sort(),
		);
	});
});

describe('formatComments', () => {
	const base: Comment = {
		id: 'a',
		number: 2,
		parentId: null,
		deleted: false,
		version: 2,
		page: 'index.html',
		anchor: { selector: 'main > h1', text: 'Pricing' },
		body: 'Bigger\ntitle',
		author: { name: 'Mario', verified: true, role: 'reviewer' },
		resolvedAt: null,
		createdAt: '2026-11-20T14:03:00.000Z',
	};
	const comments: Comment[] = [
		{ ...base, id: 'old', version: 1, author: { name: 'Anna', verified: false, role: null } },
		base,
		{ ...base, id: 'done', resolvedAt: '2026-11-20T15:00:00.000Z', body: 'Fixed' },
		{ ...base, id: 'b', page: 'about.html', anchor: null, body: 'Typo' },
	];

	it('groups by page, newest version first, and hides resolved ones', () => {
		const text = formatComments('https://h/x/', 2, comments);
		const lines = text.split('\n');
		expect(lines.slice(0, 2)).toEqual(['# Comments on https://h/x/', '']);
		expect(lines[2]).toContain('shard push <file> --resolves <n>');
		expect(lines.slice(3)).toEqual([
			'',
			'## about.html, version 2, the one the link serves',
			'',
			'- **#2 Mario (verified)**, 2026-11-20 14:03',
			'  > Typo',
			'',
			'## index.html, version 2, the one the link serves',
			'',
			'- **#2 Mario (verified)**, 2026-11-20 14:03',
			'  On: `main > h1` "Pricing"',
			'  > Bigger',
			'  > title',
			'',
			'## index.html, version 1',
			'',
			'- **#2 Anna**, 2026-11-20 14:03',
			'  On: `main > h1` "Pricing"',
			'  > Bigger',
			'  > title',
		]);
	});

	it('marks team-only threads', () => {
		expect(formatComments('u', 2, [{ ...base, teamOnly: true }])).toContain(
			'- **#2 Mario (verified)**, 2026-11-20 14:03, team only',
		);
	});

	it('says how a thread was resolved', () => {
		const done: Comment = {
			...base,
			resolvedAt: '2026-11-20T15:00:00.000Z',
			resolution: { by: 'Simone', version: 3, note: 'Bigger title' },
		};
		expect(formatComments('u', 3, [done], true)).toContain(
			'- **#2 Mario (verified)**, 2026-11-20 14:03, resolved in version 3 by Simone: "Bigger title"',
		);
	});

	it('shows resolved ones with all, and says when nothing is open', () => {
		expect(formatComments('u', 2, comments, true)).toContain('2026-11-20 14:03, resolved');
		expect(formatComments('u', 2, [comments[2]])).toBe('no open comments');
		expect(formatComments('u', 2, [], true)).toBe('no comments');
	});
});

describe('formatComments with replies', () => {
	const root: Comment = {
		id: 'r',
		number: 1,
		parentId: null,
		deleted: false,
		version: 1,
		page: 'index.html',
		anchor: null,
		body: 'Why blue?',
		author: { name: 'Anna', verified: false, role: null },
		resolvedAt: null,
		createdAt: '2026-11-20T14:03:00.000Z',
	};
	const reply: Comment = {
		...root,
		id: 'x',
		number: null,
		parentId: 'r',
		body: 'Brand color',
		author: { name: 'Mario', verified: true, role: 'reviewer' },
	};

	it('nests replies under the comment they answer, a deleted one as a placeholder', () => {
		const text = formatComments('u', 1, [root, reply]);
		expect(text).toContain(
			[
				'- **#1 Anna**, 2026-11-20 14:03',
				'  > Why blue?',
				'  - **Mario (verified)**, 2026-11-20 14:03',
				'    > Brand color',
			].join('\n'),
		);
		const gone = formatComments('u', 1, [{ ...root, deleted: true, body: '' }, reply]);
		expect(gone).toContain('- **#1** *deleted comment*\n  - **Mario (verified)**');
	});

	it('hides the replies of a resolved thread with it', () => {
		const resolved = { ...root, resolvedAt: '2026-11-20T15:00:00.000Z' };
		expect(formatComments('u', 1, [resolved, reply])).toBe('no open comments');
	});
});

describe('parseInvite', () => {
	it('takes the code from a link, with its origin, or alone', () => {
		const code = 'A'.repeat(22);
		expect(parseInvite(`https://webshard.example/_app/#i=${code}\n`)).toEqual({
			code,
			origin: 'https://webshard.example',
		});
		expect(parseInvite(`http://localhost:4630/abc/#i=${code}`)?.origin).toBe(
			'http://localhost:4630',
		);
		expect(parseInvite(code)).toEqual({ code, origin: null });
	});

	it('leaves tokens and anything else alone', () => {
		for (const v of ['a'.repeat(64), 'https://x.dev/#r=' + 'A'.repeat(22), 'A'.repeat(21), '']) {
			expect(parseInvite(v), v).toBeNull();
		}
	});
});

describe('formatActivity', () => {
	it('puts when, who, what, where and the detail on one line', () => {
		expect(
			formatActivity([
				{
					at: '2026-11-21T10:00:00.000Z',
					actor: 'Anna',
					action: 'mock.push',
					mock_id: 'X',
					detail: { version: 3 },
				},
				{
					at: '2026-11-21T09:00:00.000Z',
					actor: 'owner',
					action: 'team.add',
					mock_id: null,
					detail: { name: 'Anna' },
				},
			]),
		).toBe(
			'2026-11-21 10:00  Anna  mock.push  X  version=3\n2026-11-21 09:00  owner  team.add  name=Anna',
		);
		expect(formatActivity([])).toBe('no activity');
	});
});

const proposal: Proposal = {
	n: 2,
	rev: 1,
	base: 3,
	entry: 'index.html',
	files: ['index.html'],
	message: 'Studio up front',
	resolves: [1],
	by: 'Anna',
	state: 'open',
	conflicts: [],
	createdAt: '2026-12-01T10:00:00.000Z',
	updatedAt: '2026-12-01T11:00:00.000Z',
	url: 'https://h/x/~t/',
};

describe('formatComments with proposals', () => {
	const thread: Comment = {
		id: 'a',
		number: 1,
		parentId: null,
		deleted: false,
		version: 3,
		page: 'index.html',
		anchor: null,
		body: 'Lead with Studio',
		author: { name: 'Luca', verified: true, role: 'reviewer' },
		resolvedAt: null,
		proposal: null,
		createdAt: '2026-11-20T14:03:00.000Z',
	};
	const onProposal: Comment = {
		...thread,
		id: 'b',
		number: 4,
		proposal: 2,
		teamOnly: true,
		body: 'Too loud',
	};

	it('says which open proposal answers a thread, and groups proposal threads after', () => {
		const text = formatComments('u', 3, [onProposal, thread], false, { proposals: [proposal] });
		expect(text).toContain(
			'- **#1 Luca (verified)**, 2026-11-20 14:03\n  Answered by proposal 2 (Anna)\n',
		);
		expect(text.indexOf('## index.html, version 3')).toBeLessThan(
			text.indexOf('## index.html, proposal 2 by Anna, open, on version 3'),
		);
		expect(text).toContain('--propose <p> --resolves <n>');
	});

	it('leaves out proposals already decided', () => {
		const done = { ...proposal, state: 'discarded' as const };
		expect(formatComments('u', 3, [thread], false, { proposals: [done] })).not.toContain(
			'Answered by',
		);
	});

	it('prints only the threads of one proposal with only', () => {
		const text = formatComments('u', 3, [onProposal, thread], false, {
			proposals: [proposal],
			only: 2,
		});
		expect(text.split('\n')[0]).toBe('# Comments on proposal 2 of u');
		expect(text).toContain('`shard push <file> --propose 2 --resolves <n>');
		expect(text).toContain('Too loud');
		expect(text).not.toContain('Lead with Studio');
		expect(formatComments('u', 3, [thread], false, { only: 2 })).toBe(
			'no open comments on proposal 2',
		);
	});
});

describe('formatProposals', () => {
	it('lists the open ones first, then the decided ones newest first', () => {
		const list: Proposal[] = [
			{
				...proposal,
				n: 1,
				state: 'accepted',
				acceptedAs: 4,
				decidedBy: 'Simone',
				decidedAt: '2026-12-02T09:00:00.000Z',
			},
			{ ...proposal, n: 3, state: 'conflict', conflicts: ['index.html'], resolves: [] },
			proposal,
			{ ...proposal, n: 4, state: 'discarded', decidedBy: 'Simone', reason: 'too loud' },
		];
		const text = formatProposals(list);
		const heads = text.split('\n').filter((l) => l.startsWith('proposal'));
		expect(heads.map((l) => l.split(' ')[1])).toEqual(['2', '3', '4', '1']);
		expect(text).toContain(
			'proposal 2 by Anna, open, on version 3, updated 2026-12-01 11:00\n  answers #1\n' +
				'  "Studio up front"\n  https://h/x/~t/',
		);
		expect(text).toContain('in conflict with the latest version (index.html), made on version 3');
		expect(text).toContain('accepted as version 4 by Simone, 2026-12-02 09:00');
		expect(text).toContain('why discarded: "too loud"');
		// Decided proposals are no longer served: no preview link.
		expect(text.match(/~t\//g)).toHaveLength(2);
		expect(formatProposals([])).toBe('no proposals');
	});
});

describe('formatVersions and formatSince', () => {
	it('say who pushed and which proposal a version came from', () => {
		const versions = [
			{ n: 1, entry: 'index.html', files: ['index.html'], createdAt: '2026-12-01T10:00:00Z' },
			{
				n: 2,
				entry: 'index.html',
				files: ['index.html', 'a.css'],
				createdAt: '2026-12-02T10:00:00Z',
				by: 'Anna',
				fromProposal: 1,
				message: 'Studio up front',
			},
		];
		expect(formatVersions('https://h/x/', 2, versions)).toBe(
			'https://h/x/@2/  2026-12-02 10:00, 2 files, by Anna, from proposal 1 (served at the link)\n' +
				'    Studio up front\n' +
				'https://h/x/@1/  2026-12-01 10:00, 1 file',
		);
		expect(
			formatSince([
				{ n: 2, by: 'Anna', message: 'Studio up front', fromProposal: 1 },
				{ n: 3, by: null, message: null, fromProposal: null },
			]),
		).toBe('  version 2 by Anna, from proposal 1: "Studio up front"\n  version 3');
	});
});

describe('parseShardLink', () => {
	const id = 'A1'.repeat(11);
	it('finds the id in any link of the shard, and the proposal of a review link', () => {
		expect(parseShardLink(id)).toEqual({ id, proposal: null });
		expect(parseShardLink(`https://h.dev/${id}/`)).toEqual({ id, proposal: null });
		expect(parseShardLink(`https://h.dev/${id}/?p=3`)).toEqual({ id, proposal: 3 });
		expect(parseShardLink(`https://ab-shard.h.dev/${id}/~tok/index.html`)?.id).toBe(id);
		expect(parseShardLink(`http://localhost:4630/${id}/@2/`)?.id).toBe(id);
	});

	it('rejects anything else', () => {
		for (const v of ['', 'x', `ftp://h/${id}/`, 'https://h.dev/_app/', `https://h.dev/a/${id}/`]) {
			expect(parseShardLink(v), v).toBeNull();
		}
	});
});

describe('isSafePath', () => {
	it('accepts paths that stay inside the folder only', () => {
		for (const ok of ['index.html', 'img/a b.png', 'a/b/c.css'])
			expect(isSafePath(ok), ok).toBe(true);
		for (const bad of ['', '/etc/x', '../x', 'a/../../x', 'a//b', './a', 'a\\b']) {
			expect(isSafePath(bad), bad).toBe(false);
		}
	});
});

describe('folderName', () => {
	it('takes the last part of the label, without the extension, or the id', () => {
		expect(folderName('~/work/pricing.html', 'ID')).toBe('pricing');
		expect(folderName('~/work/site', 'ID')).toBe('site');
		expect(folderName('Pricing page: v2', 'ID')).toBe('Pricing-page-v2');
		expect(folderName('', 'ID')).toBe('ID');
		expect(folderName('..', 'ID')).toBe('ID');
	});
});

describe('hasConflictMarkers', () => {
	it('finds a whole conflict block, and nothing less', () => {
		expect(hasConflictMarkers('a\n<<<<<<< local\nb\n=======\nc\n>>>>>>> version 4\nd\n')).toBe(
			true,
		);
		expect(hasConflictMarkers('<<<<<<< local\nonly an opening\n')).toBe(false);
		expect(hasConflictMarkers('<p>=======</p>')).toBe(false);
	});
});
