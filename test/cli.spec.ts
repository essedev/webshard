import { describe, expect, it } from 'vitest';
import { localRefs, parseDuration } from '../cli/lib';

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
