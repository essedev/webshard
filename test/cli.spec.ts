import { describe, expect, it } from 'vitest';
import {
	type Comment,
	count,
	formatActivity,
	formatComments,
	localRefs,
	parseDuration,
	parseInvite,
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
