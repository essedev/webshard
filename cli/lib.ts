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

export function formatDate(iso: string | null): string {
	return iso ? iso.slice(0, 16).replace('T', ' ') : '-';
}
