import { describe, expect, it } from 'vitest';
import {
	type Board,
	type Comment,
	type Proposal,
	addFrame,
	boardInput,
	boardPages,
	count,
	describeBoard,
	formatBoard,
	parseSize,
	quickBoard,
	resolveFrames,
	folderName,
	formatActivity,
	formatComments,
	formatProposals,
	formatSince,
	formatVersions,
	hasConflictMarkers,
	isSafePath,
	localRefs,
	pageLinks,
	parseDuration,
	parseInvite,
	parseShardLink,
	shardName,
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

	it('points at a proposal when the latest version is not yours', () => {
		const head = formatComments('u', 2, comments, false, { propose: true }).split('\n')[2];
		expect(head).toContain('shard push <file> --propose --resolves <n>');
		expect(head).not.toContain('push the fix');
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
			'2026-11-21 10:00  Anna  pushed version 3  X\n' +
				'2026-11-21 09:00  the owner  added Anna to the team',
		);
		expect(formatActivity([])).toBe('no activity');
	});

	it('says what each action did, and shows one it does not know as it is', () => {
		const line = (action: string, detail: Record<string, unknown> | null) =>
			formatActivity([
				{ at: '2026-11-21T10:00:00.000Z', actor: 'Anna', action, mock_id: null, detail },
			]);
		expect(line('proposal.accept', { proposal: 2, version: 5 })).toContain(
			'accepted proposal 2 as version 5',
		);
		expect(line('mock.push', { version: 4, resolves: [1, 2] })).toContain(
			'pushed version 4, resolving #1, #2',
		);
		expect(line('proposal.update', { proposal: 1, base: 4, mergedFrom: 2 })).toContain(
			'updated proposal 1, made on version 2 and merged onto version 4',
		);
		expect(line('mock.update', { label: '/Users/x/work/pricing.html' })).toContain(
			'renamed the shard to "pricing"',
		);
		expect(line('future.thing', { a: 1 })).toContain('future.thing a=1');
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
				'  "Studio up front"\n  https://h/x/~t/\n  team preview: do not send it to the client',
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

describe('parseSize', () => {
	it('takes a width, or a width and a height', () => {
		expect(parseSize('390')).toEqual({ width: 390 });
		expect(parseSize('390x844')).toEqual({ width: 390, height: 844 });
		for (const v of ['', 'wide', '39', '390x', 'x844', '1440px'])
			expect(() => parseSize(v), v).toThrow();
	});
});

describe('quickBoard', () => {
	const a = { id: 'A', proposal: null, open: [], pages: ['index.html', 'cart.html'] };
	const b = {
		id: 'B',
		proposal: null,
		open: [
			{ n: 1, by: 'Anna', message: 'dense table' },
			{ n: 3, by: 'Luca', message: null },
		],
		pages: ['index.html'],
	};

	it('puts one frame per shard in one section, a link to a proposal on that proposal', () => {
		expect(quickBoard('T', [a, { ...b, proposal: 3 }], {})).toEqual({
			title: 'T',
			sections: [{ frames: [{ shard: 'A' }, { shard: 'B', proposal: 3 }] }],
		});
	});

	it('follows each latest version with its open proposals, untitled for the server to name', () => {
		const layout = quickBoard('T', [b], { proposals: true, section: 'Variants', order: true });
		expect(layout.order).toBe('sections');
		expect(layout.sections).toEqual([
			{
				title: 'Variants',
				frames: [{ shard: 'B' }, { shard: 'B', proposal: 1 }, { shard: 'B', proposal: 3 }],
			},
		]);
	});

	it('gives each width its own section, and every page with pages', () => {
		const layout = quickBoard('T', [a], {
			pages: true,
			at: [{ width: 390 }, { width: 1440, height: 1000 }],
		});
		expect(layout.sections).toEqual([
			{
				title: '390 px',
				frames: [
					{ shard: 'A', width: 390 },
					{ shard: 'A', page: 'cart.html', width: 390 },
				],
			},
			{
				title: '1440 px',
				frames: [
					{ shard: 'A', width: 1440, height: 1000 },
					{ shard: 'A', page: 'cart.html', width: 1440, height: 1000 },
				],
			},
		]);
	});
});

describe('boardPages', () => {
	it('lists the entry first, then the other pages, and no other files', () => {
		expect(boardPages('home.html', ['b.html', 'style.css', 'home.html', 'a/x.htm'])).toEqual([
			'home.html',
			'a/x.htm',
			'b.html',
		]);
	});

	it('follows the links from the entry breadth first, then the pages no link reaches', () => {
		const files = ['index.html', 'cart.html', 'pay.html', 'done.html', 'about.html', 'a.css'];
		const links = new Map([
			['index.html', ['cart.html', 'about.html']],
			['cart.html', ['pay.html', 'index.html']],
			['about.html', []],
		]);
		expect(boardPages('index.html', files, links)).toEqual([
			'index.html',
			'cart.html',
			'about.html',
			'pay.html',
			'done.html',
		]);
	});
});

describe('pageLinks', () => {
	it('resolves relative links to pages of the shard, in order, once each', () => {
		const html = `<a href="../index.html">home</a><a href="pay.html?x=1#top">pay</a>
			<a href="https://x.dev/a.html"></a><a href="pay.html"></a><link href="../a.css">
			<a href="./">here</a><a href="../../out.html"></a><a href="missing.html"></a>`;
		expect(
			pageLinks('shop/cart.html', html, [
				'index.html',
				'shop/pay.html',
				'shop/index.html',
				'shop/cart.html',
				'out.html',
			]),
		).toEqual(['index.html', 'shop/pay.html', 'shop/index.html']);
	});
});

describe('shardName', () => {
	it('names a shard by the last part of its label, without the extension', () => {
		expect(shardName('~/work/clients/acme/pricing.html')).toBe('pricing');
		expect(shardName('/Users/x/work/landing/index.html')).toBe('landing');
		expect(shardName('index.html')).toBe('index');
		expect(shardName('/Users/x/flow')).toBe('flow');
		expect(shardName('pricing.html')).toBe('pricing');
		expect(shardName('Pricing page')).toBe('Pricing page');
	});
});

const stored: Board = {
	id: 'BOARD',
	url: 'https://h/BOARD/',
	live: true,
	title: 'Checkout',
	sections: [
		{ id: 's1', title: 'Phone', note: null },
		{ id: 's2', title: 'Desktop', note: 'wide' },
	],
	frames: [
		{
			id: 'f1',
			shard: 'A',
			version: null,
			proposal: null,
			page: null,
			title: null,
			section: 's1',
			x: 80,
			y: 110,
			w: 390,
			h: 842,
		},
		{
			id: 'f2',
			shard: 'A',
			version: 2,
			proposal: null,
			page: 'cart.html',
			title: 'Cart',
			section: 's1',
			x: 590,
			y: 110,
			w: 390,
			h: 842,
		},
		{
			id: 'f3',
			shard: 'A',
			version: null,
			proposal: 4,
			page: null,
			title: null,
			section: 's2',
			x: 80,
			y: 1252,
			w: 1440,
			h: 900,
		},
	],
	arrows: [
		{ from: 'f1', to: 'f2', kind: 'link' },
		{ from: 'f1', to: 'f3', kind: 'fork' },
	],
	order: ['f1', 'f2', 'f3'],
	rev: 5,
	by: 'owner',
	updatedAt: '2026-12-09T10:00:00.000Z',
	expiresAt: null,
	deletedAt: null,
};

describe('boardInput and addFrame', () => {
	it('turn a stored board back into a layout, without positions, section order kept', () => {
		const input = boardInput(stored);
		expect(input.rev).toBe(5);
		expect(input.order).toBe('sections');
		expect(input.sections[0].frames[1]).toEqual({
			id: 'f2',
			shard: 'A',
			version: 2,
			page: 'cart.html',
			title: 'Cart',
			width: 390,
			height: 842,
		});
		expect(input.sections[1]).toMatchObject({ id: 's2', title: 'Desktop', note: 'wide' });
		expect(input).not.toHaveProperty('notes');
		expect(boardInput({ ...stored, order: ['f3', 'f1'] }).order).toEqual(['f3', 'f1']);
		expect(boardInput({ ...stored, order: [] }).order).toBeUndefined();
	});

	it('appends to the section of that title, as wide as the frame before it', () => {
		const next = addFrame(boardInput(stored), { shard: 'B' }, 'phone');
		expect(next.sections[0].frames[2]).toEqual({ shard: 'B', id: 'f4', width: 390, height: 842 });
		expect(boardInput(stored).sections[0].frames).toHaveLength(2);
	});

	it('appends to the last section by default, and opens a new one for an unknown title', () => {
		const last = addFrame(boardInput(stored), { shard: 'B', width: 1024 });
		expect(last.sections[1].frames.at(-1)).toEqual({ shard: 'B', width: 1024, id: 'f4' });
		const fresh = addFrame(boardInput(stored), { shard: 'B' }, 'Tablet');
		expect(fresh.sections[2]).toEqual({
			id: 's3',
			title: 'Tablet',
			frames: [{ shard: 'B', id: 'f4' }],
		});
	});
});

describe('resolveFrames', () => {
	const resolve = (s: string) =>
		s === 'shop.html'
			? { id: 'A', proposal: null }
			: { id: 'B', proposal: s.endsWith('?p=2') ? 2 : null };

	it('turns paths and links into ids, a link proposal unless the frame pins one', () => {
		const layout = resolveFrames(
			{
				title: 'T',
				sections: [
					{
						frames: [
							{ shard: 'shop.html', page: 'cart.html' },
							{ shard: 'https://h/B/?p=2' },
							{ shard: 'https://h/B/?p=2', version: 1 },
						],
					},
				],
			},
			resolve,
		);
		expect(layout.sections[0].frames).toEqual([
			{ shard: 'A', page: 'cart.html' },
			{ shard: 'B', proposal: 2 },
			{ shard: 'B', version: 1 },
		]);
	});

	it('says what is missing in a file that is not a layout', () => {
		expect(() => resolveFrames([], resolve)).toThrow(/JSON object/);
		expect(() => resolveFrames({ sections: {} }, resolve)).toThrow(/"sections"/);
		expect(() => resolveFrames({ sections: [{}] }, resolve)).toThrow(/section 1 needs "frames"/);
		expect(() => resolveFrames({ sections: [{ frames: [{}] }] }, resolve)).toThrow(/"shard"/);
	});
});

describe('describeBoard and formatBoard', () => {
	it('print the board with its frames, notes, order and arrows', () => {
		expect(describeBoard(stored)).toBe(
			'https://h/BOARD/\n  live, rev 5, 3 frames in 2 sections, "Checkout"\n' +
				'  updated 2026-12-09 10:00 by the owner, expires -',
		);
		const text = formatBoard(
			{ ...stored, frames: [...stored.frames, { ...stored.frames[0], id: 'f9', shard: 'Z' }] },
			{ A: { label: '~/work/shop', url: 'https://h/A/', state: 'removed' } },
			[
				{
					id: 'n1',
					kind: 'note',
					on: 'f2',
					data: { text: 'One screen to pay' },
					author: { name: 'Anna' },
					teamOnly: false,
				},
				{
					id: 'k1',
					kind: 'ink',
					on: 'f2',
					data: { over: { text: 'Famiglia' } },
					author: { name: 'Giulia' },
					teamOnly: false,
				},
			],
			[
				{
					id: 'c1',
					number: 1,
					parentId: null,
					deleted: false,
					version: 0,
					page: '',
					anchor: { board: { x: 0, y: 0, on: 'k1' } } as never,
					body: 'Too expensive?',
					author: { name: 'Giulia', verified: false, role: null },
					resolvedAt: null,
					createdAt: '2026-12-09T10:00:00.000Z',
				},
			],
		);
		expect(text).toContain('Shards:\n- shop: https://h/A/ (removed)\n- Z (gone)\n');
		expect(text).toContain('## Phone [s1]');
		expect(text).toContain('- f1: shop, entry page, latest version, 390x842');
		expect(text).toContain('- f2: shop, cart.html, version 2, 390x842, "Cart"');
		expect(text).toContain('## Desktop [s2]\n  wide\n- f3: shop, entry page, proposal 4');
		expect(text).toContain('- f9: Z (gone), entry page');
		expect(
			formatBoard({ ...stored, sections: [{ id: 's1', title: '', note: null }] }, {}),
		).toContain('## (untitled section) [s1]');
		expect(text).toContain('- n1 by Anna on f2: One screen to pay');
		expect(text).toContain('- k1, a stroke by Giulia on f2 over "Famiglia"');
		expect(text).toContain('- #1 by Giulia on the drawing k1: Too expensive?');
		expect(formatBoard(stored, {})).toContain('Order: f1 > f2 > f3 (plays as a sequence)');
		expect(formatBoard({ ...stored, order: [] }, {})).toContain('Order: none (not a sequence)');
		expect(text).toContain('- f1 > f2, a link\n- f1 > f3, a proposal of it');
	});
});
