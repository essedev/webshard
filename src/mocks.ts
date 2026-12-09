// Storage of a mock in R2: the files of each version and proposal under `m/<id>/<dir>/`, the
// manifest under `_meta/<id>.json`. The manifest is the source of truth on whether a mock is
// served: a file without a live manifest, or outside the versions and proposals it lists, is never
// returned. Every write of a manifest is conditional on the one it was computed from (`mutate`),
// so two writers never lose each other's version; files go to a directory of their own first, so
// a writer that loses the race has overwritten nothing.

import type { Files } from './merge';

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
	// Where its files are, under `m/<id>/`: absent on versions written before proposals, whose
	// files are under their number.
	dir?: string;
	// Files whose bytes live in another directory of the mock: kept from an earlier version or
	// proposal instead of copied, since R2 has no copy and a merge changes few files.
	from?: Record<string, string>;
	// Who pushed it or accepted the proposal it came from; absent on older versions.
	by?: string;
	// The proposal it was accepted from, and who had proposed it.
	fromProposal?: number;
	proposedBy?: string;
}

/** Where a proposal stands: open, open but unmergeable with the latest version, or decided. */
export type ProposalState = 'open' | 'conflict' | 'accepted' | 'discarded';

/**
 * A set of files offered to the team on the mock's link without being served there: the link
 * keeps serving the latest version until a member accepts it (docs/features/PROPOSALS.md).
 */
export interface Proposal {
	n: number;
	// The secret of its preview, `/<id>/~<token>/`: the team gets it through the API.
	token: string;
	// Bumped by every update, by whoever made it or by a merge onto a newer version.
	rev: number;
	// The version its files were made from, or merged onto.
	base: number;
	dir: string;
	from?: Record<string, string>;
	entry: string;
	files: string[];
	message: string | null;
	// The thread numbers it answers, resolved when it is accepted.
	resolves: number[];
	by: string;
	byMember: string | null;
	state: ProposalState;
	// The paths a merge onto the latest version left in conflict, while the state says so.
	conflicts: string[];
	createdAt: string;
	updatedAt: string;
	decidedBy?: string;
	decidedAt?: string;
	acceptedAs?: number;
	reason?: string | null;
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
	// Absent on mocks that never had one.
	proposals?: Proposal[];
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

/** A proposal of a mock by its number, or null. */
export function findProposal(m: Manifest, n: number): Proposal | null {
	return m.proposals?.find((p) => p.n === n) ?? null;
}

/** The proposals still waiting for a decision. */
export function openProposals(m: Manifest): Proposal[] {
	return (m.proposals ?? []).filter((p) => p.state === 'open' || p.state === 'conflict');
}

/** The directory, under `m/<id>/`, of a version's or a proposal's files. */
export function dirOf(s: Version | Proposal): string {
	return s.dir ?? String(s.n);
}

/** The directory a file of a version or a proposal is stored under. */
export function locate(s: Version | Proposal, path: string): string {
	return s.from?.[path] ?? dirOf(s);
}

/** A fresh directory for files about to be written, never one a manifest already lists. */
export function newDir(prefix: string): string {
	return `${prefix}-${newId().slice(0, 12)}`;
}

const metaKey = (id: string) => `_meta/${id}.json`;
const fileKey = (id: string, dir: string, path: string) => `m/${id}/${dir}/${path}`;

export async function getManifest(bucket: R2Bucket, id: string): Promise<Manifest | null> {
	return (await readManifest(bucket, id))?.manifest ?? null;
}

/** The manifest with the ETag a conditional write of it needs. */
export async function readManifest(
	bucket: R2Bucket,
	id: string,
): Promise<{ manifest: Manifest; etag: string } | null> {
	const obj = await bucket.get(metaKey(id));
	return obj ? { manifest: (await obj.json()) as Manifest, etag: obj.etag } : null;
}

/**
 * Writes a manifest; with `etag`, only over the manifest it was computed from, and false when
 * someone wrote another one in between.
 */
export async function putManifest(bucket: R2Bucket, m: Manifest, etag?: string): Promise<boolean> {
	const written = await bucket.put(metaKey(m.id), JSON.stringify(m), {
		httpMetadata: { contentType: 'application/json' },
		...(etag ? { onlyIf: { etagMatches: etag } } : {}),
	});
	return written !== null;
}

/** How many times a conditional write reads again after losing a race before it gives up. */
const MUTATE_TRIES = 8;

/**
 * Applies `change` to the JSON document at `key` and writes the result only over the document it
 * read: when another writer got there first, it reads again and applies `change` again, so a
 * change is always computed from what it replaces. `change` throws to give up. Null when there
 * is no document. Manifests and boards both go through it.
 */
export async function mutateJson<D, T>(
	bucket: R2Bucket,
	key: string,
	change: (doc: D) => { next: D; result: T } | Promise<{ next: D; result: T }>,
): Promise<{ doc: D; result: T } | null> {
	for (let attempt = 0; attempt < MUTATE_TRIES; attempt++) {
		const obj = await bucket.get(key);
		if (!obj) return null;
		const { next, result } = await change((await obj.json()) as D);
		const written = await bucket.put(key, JSON.stringify(next), {
			httpMetadata: { contentType: 'application/json' },
			onlyIf: { etagMatches: obj.etag },
		});
		if (written !== null) return { doc: next, result };
	}
	throw new Error(`${key}: too many writers at once`);
}

/** mutateJson on a mock's manifest. */
export async function mutate<T>(
	bucket: R2Bucket,
	id: string,
	change: (m: Manifest) => { next: Manifest; result: T } | Promise<{ next: Manifest; result: T }>,
): Promise<{ manifest: Manifest; result: T } | null> {
	const done = await mutateJson(bucket, metaKey(id), change);
	return done ? { manifest: done.doc, result: done.result } : null;
}

export function getFile(bucket: R2Bucket, id: string, dir: string, path: string, onlyIf?: Headers) {
	return bucket.get(fileKey(id, dir, path), onlyIf ? { onlyIf } : undefined);
}

/** Writes files under a directory of a mock; the manifest that lists them comes after. */
export async function writeFiles(
	bucket: R2Bucket,
	id: string,
	dir: string,
	files: UploadFile[],
): Promise<void> {
	for (const f of files) {
		await bucket.put(fileKey(id, dir, f.path), f.body, {
			httpMetadata: { contentType: contentType(f.path) },
		});
	}
}

/** The files of a version or a proposal, read whole: what a merge works on. */
export async function readFiles(
	bucket: R2Bucket,
	id: string,
	s: Version | Proposal,
): Promise<Files> {
	const out: Files = new Map();
	for (const path of s.files) {
		const obj = await bucket.get(fileKey(id, locate(s, path), path));
		if (!obj) throw new Error(`m/${id}/${locate(s, path)}/${path} is missing`);
		out.set(path, new Uint8Array(await obj.arrayBuffer()));
	}
	return out;
}

/** Where each file of a version or a proposal is, with its ETag: equal ETags, equal bytes. */
export async function statFiles(
	bucket: R2Bucket,
	id: string,
	s: Version | Proposal,
): Promise<Map<string, { key: string; etag: string }>> {
	const etags = new Map<string, string>();
	for (const dir of new Set(s.files.map((p) => locate(s, p)))) {
		let cursor: string | undefined;
		do {
			const page = await bucket.list({ prefix: `m/${id}/${dir}/`, cursor });
			for (const o of page.objects) etags.set(o.key, o.etag);
			cursor = page.truncated ? page.cursor : undefined;
		} while (cursor);
	}
	const out = new Map<string, { key: string; etag: string }>();
	for (const path of s.files) {
		const key = fileKey(id, locate(s, path), path);
		out.set(path, { key, etag: etags.get(key) ?? '' });
	}
	return out;
}

/** Files left behind by a write that lost its race: no manifest will ever list them. */
export function dropDir(bucket: R2Bucket, id: string, dir: string): Promise<void> {
	return deletePrefix(bucket, `m/${id}/${dir}/`);
}

// The first version of a new mock: its files, then the manifest that lists it. A fresh id has no
// manifest to race with.
export async function writeVersion(
	bucket: R2Bucket,
	manifest: Manifest,
	files: UploadFile[],
): Promise<void> {
	await writeFiles(bucket, manifest.id, dirOf(latest(manifest)), files);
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
