// Storage of a mock in R2: the files of version `n` under `m/<id>/<n>/`, the manifest under
// `_meta/<id>.json`. The manifest is the source of truth on whether a mock is served: a file
// without a live manifest, or outside the versions it lists, is never returned.

/** One upload of a mock: every push adds a version, and none is ever rewritten. */
export interface Version {
	n: number;
	// The page the version opens on: `index.html`, or a page deeper in the tree when the mock
	// is a single HTML file that uses files from sibling directories.
	entry: string;
	files: string[];
	createdAt: string;
	// What the push changed, in the words of whoever pushed it (`shard push -m`).
	message?: string;
}

/** The record of a mock: its versions, the last one being the one `/<id>/` serves. */
export interface Manifest {
	id: string;
	label: string;
	versions: Version[];
	// The label of the mock's own subdomain, `<subdomain>.<domain>`, unique among mocks.
	subdomain: string;
	// Whether the comments overlay is on. Absent on mocks pushed before comments existed: off.
	comments?: boolean;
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

/** The version `/<id>/` serves: the last one pushed. */
export function latest(m: Manifest): Version {
	return m.versions[m.versions.length - 1];
}

/** Version `n` of a mock, or null when it has none with that number. */
export function findVersion(m: Manifest, n: number): Version | null {
	return m.versions.find((v) => v.n === n) ?? null;
}

const metaKey = (id: string) => `_meta/${id}.json`;
const fileKey = (id: string, n: number, path: string) => `m/${id}/${n}/${path}`;

export async function getManifest(bucket: R2Bucket, id: string): Promise<Manifest | null> {
	const obj = await bucket.get(metaKey(id));
	return obj ? ((await obj.json()) as Manifest) : null;
}

export async function putManifest(bucket: R2Bucket, m: Manifest): Promise<void> {
	await bucket.put(metaKey(m.id), JSON.stringify(m), {
		httpMetadata: { contentType: 'application/json' },
	});
}

export function getFile(bucket: R2Bucket, id: string, n: number, path: string, onlyIf?: Headers) {
	return bucket.get(fileKey(id, n, path), onlyIf ? { onlyIf } : undefined);
}

// Writes the files of the manifest's last version, then the manifest that lists it: a reader
// never sees a manifest pointing at a missing file. Older versions stay untouched.
export async function writeVersion(
	bucket: R2Bucket,
	manifest: Manifest,
	files: UploadFile[],
): Promise<void> {
	const { n } = latest(manifest);
	for (const f of files) {
		await bucket.put(fileKey(manifest.id, n, f.path), f.body, {
			httpMetadata: { contentType: contentType(f.path) },
		});
	}
	await putManifest(bucket, manifest);
}

// Every object under the mock's prefix goes, whatever the manifest lists: purge leaves nothing.
export async function purge(bucket: R2Bucket, id: string): Promise<void> {
	await deletePrefix(bucket, `m/${id}/`);
	await bucket.delete(metaKey(id));
}

async function deletePrefix(bucket: R2Bucket, prefix: string): Promise<void> {
	let cursor: string | undefined;
	do {
		const page = await bucket.list({ prefix, cursor });
		if (page.objects.length > 0) await bucket.delete(page.objects.map((o) => o.key));
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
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
