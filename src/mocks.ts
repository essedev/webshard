// Storage of a mock in R2: the files under `m/<id>/`, the manifest under `_meta/<id>.json`.
// The manifest is the source of truth on whether a mock is served: a file without a live
// manifest is never returned.

export interface Manifest {
	id: string;
	label: string;
	// The page `/<id>/` opens: `index.html`, or a page deeper in the tree when the mock is a
	// single HTML file that uses files from sibling directories.
	entry: string;
	files: string[];
	createdAt: string;
	updatedAt: string;
	expiresAt: string | null;
	deletedAt: string | null;
}

export interface UploadFile {
	path: string;
	body: ArrayBuffer;
}

const ID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
// 62^22 > 2^128: the 16 random bytes always fit in 22 characters.
const ID_LENGTH = 22;
const ID_PATTERN = /^[0-9A-Za-z]{22}$/;
const SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;

export const MAX_FILES = 200;
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

export function newId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	let n = 0n;
	for (const b of bytes) n = (n << 8n) | BigInt(b);
	let out = '';
	while (n > 0n) {
		out = ID_ALPHABET[Number(n % 62n)] + out;
		n /= 62n;
	}
	return out.padStart(ID_LENGTH, '0');
}

export function isValidId(id: string): boolean {
	return ID_PATTERN.test(id);
}

// A relative path made of plain segments: no leading slash, no `.` or `..`, no empty segment.
export function isValidPath(path: string): boolean {
	if (path.length === 0 || path.length > 512) return false;
	return path.split('/').every((s) => SEGMENT_PATTERN.test(s) && s !== '.' && s !== '..');
}

export function isLive(m: Manifest, now = new Date()): boolean {
	if (m.deletedAt) return false;
	return m.expiresAt === null || new Date(m.expiresAt) > now;
}

const metaKey = (id: string) => `_meta/${id}.json`;
const fileKey = (id: string, path: string) => `m/${id}/${path}`;

export async function getManifest(bucket: R2Bucket, id: string): Promise<Manifest | null> {
	const obj = await bucket.get(metaKey(id));
	return obj ? ((await obj.json()) as Manifest) : null;
}

export async function putManifest(bucket: R2Bucket, m: Manifest): Promise<void> {
	await bucket.put(metaKey(m.id), JSON.stringify(m), {
		httpMetadata: { contentType: 'application/json' },
	});
}

export function getFile(bucket: R2Bucket, id: string, path: string, onlyIf?: Headers) {
	return bucket.get(fileKey(id, path), onlyIf ? { onlyIf } : undefined);
}

// Writes the new files, then the manifest that points at them, then removes the files the
// previous version had and this one does not: a reader never sees a manifest pointing at a
// missing file.
export async function writeVersion(
	bucket: R2Bucket,
	manifest: Manifest,
	files: UploadFile[],
	previous: Manifest | null,
): Promise<void> {
	for (const f of files) {
		await bucket.put(fileKey(manifest.id, f.path), f.body, {
			httpMetadata: { contentType: contentType(f.path) },
		});
	}
	await putManifest(bucket, manifest);
	if (previous) {
		const kept = new Set(manifest.files);
		const stale = previous.files.filter((p) => !kept.has(p)).map((p) => fileKey(manifest.id, p));
		if (stale.length > 0) await bucket.delete(stale);
	}
}

export async function purge(bucket: R2Bucket, m: Manifest): Promise<void> {
	const keys = m.files.map((p) => fileKey(m.id, p));
	for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
	await bucket.delete(metaKey(m.id));
}

export async function listManifests(bucket: R2Bucket): Promise<Manifest[]> {
	const keys: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await bucket.list({ prefix: '_meta/', cursor });
		keys.push(...page.objects.map((o) => o.key));
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	const manifests = await Promise.all(
		keys.map(async (k) => {
			const obj = await bucket.get(k);
			return obj ? ((await obj.json()) as Manifest) : null;
		}),
	);
	return manifests
		.filter((m): m is Manifest => m !== null)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const TYPES: Record<string, string> = {
	html: 'text/html; charset=utf-8',
	htm: 'text/html; charset=utf-8',
	css: 'text/css; charset=utf-8',
	js: 'text/javascript; charset=utf-8',
	mjs: 'text/javascript; charset=utf-8',
	json: 'application/json',
	svg: 'image/svg+xml',
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	avif: 'image/avif',
	ico: 'image/x-icon',
	woff: 'font/woff',
	woff2: 'font/woff2',
	ttf: 'font/ttf',
	otf: 'font/otf',
	mp4: 'video/mp4',
	webm: 'video/webm',
	mp3: 'audio/mpeg',
	pdf: 'application/pdf',
	txt: 'text/plain; charset=utf-8',
	md: 'text/plain; charset=utf-8',
};

export function contentType(path: string): string {
	const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
	return TYPES[ext] ?? 'application/octet-stream';
}
