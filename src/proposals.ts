// Proposals: files offered to the team on a mock's link, served only at their own secret path
// (`/<id>/~<token>/`) until a member accepts one as the next version or discards it. A proposal
// made from an older version is merged onto the latest one here, on the server, with the merge
// the CLI uses too (merge.ts): clean, it moves to the latest version; with a conflict, nothing is
// stored and the caller gets the files with their markers. Every new version merges the open
// proposals onto itself, so a proposal is always either on the latest version or marked as in
// conflict with it, and accepting one never needs a merge (docs/features/PROPOSALS.md).

import { missingThreads, moveProposalThreads, proposalThreads, resolveThreads } from './comments';
import { BadRequest, Conflict } from './http';
import { type Source, hasConflictMarkers, isText, mergeTree } from './merge';
import {
	type Manifest,
	type Proposal,
	type UploadFile,
	type Version,
	dropDir,
	findProposal,
	findVersion,
	latest,
	mutate,
	newDir,
	newId,
	openProposals,
	readManifest,
	statFiles,
	writeFiles,
} from './mocks';
import { signal } from './live';
import { origins } from './origins';
import { type Actor, actorName, log } from './team';
import { notify } from './webhook';

/** How many proposals a mock may have waiting at once. */
export const MAX_OPEN = 20;

/** A proposal as the team reads it through the API: with the link of its preview. */
export function proposalView(p: Proposal, app: string, mockId: string) {
	return { ...p, url: `${app}/${mockId}/~${p.token}/` };
}

/** What a proposal is made of, as an upload or an MCP call brings it. */
export interface ProposalInput {
	files: UploadFile[];
	entry: string;
	// The version the files were made from; the latest when absent.
	base: number | null;
	message: string | null;
	// Null on an update that keeps the threads it already answers.
	resolves: number[] | null;
	// Files not sent are the base version's: the MCP sends only the text it changed.
	inherit: boolean;
}

// A file as a merge in the Worker sees it: where it is in R2 and its ETag (equal ETags, equal
// bytes), or new content not written yet. Bytes are read only when a text merge needs them.
interface Ref {
	key: string;
	etag: string;
	text?: string;
	body?: ArrayBuffer;
}

function source(bucket: R2Bucket): Source<Ref> {
	return {
		same: (a, b) => (a.key !== '' && a.key === b.key) || (a.etag !== '' && a.etag === b.etag),
		text: async (r) => {
			if (r.text !== undefined) return r.text;
			if (r.body) return new TextDecoder().decode(r.body);
			const obj = await bucket.get(r.key);
			if (!obj) throw new Error(`${r.key} is missing`);
			return obj.text();
		},
		fromText: (text) => ({ key: '', etag: '', text }),
	};
}

// R2's ETag of a single-part upload is the MD5 of its bytes: computing it lets an uploaded file
// be recognized as one already stored.
async function md5(body: ArrayBuffer): Promise<string> {
	const digest = await crypto.subtle.digest('MD5', body);
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function refsOf(bucket: R2Bucket, id: string, s: Version | Proposal) {
	return new Map<string, Ref>(await statFiles(bucket, id, s));
}

async function uploadRefs(files: UploadFile[]): Promise<Map<string, Ref>> {
	const out = new Map<string, Ref>();
	for (const f of files) out.set(f.path, { key: '', etag: await md5(f.body), body: f.body });
	return out;
}

// Files equal to a stored one are not stored again: the snapshot points at the stored bytes.
function reuse(refs: Map<string, Ref>, stored: Map<string, Ref>): void {
	for (const [path, ref] of refs) {
		const old = stored.get(path);
		if (ref.key === '' && old && old.etag !== '' && old.etag === ref.etag) refs.set(path, old);
	}
}

/**
 * Writes the new files of a snapshot under a fresh directory; the others stay where they are,
 * listed in `from`. Returns what a version or a proposal records about its files.
 */
export async function store(
	bucket: R2Bucket,
	id: string,
	prefix: string,
	refs: Map<string, Ref>,
): Promise<{ dir: string; from: Record<string, string>; files: string[] }> {
	const dir = newDir(prefix);
	const from: Record<string, string> = {};
	const writes: UploadFile[] = [];
	for (const [path, ref] of refs) {
		if (ref.key !== '') {
			const tail = `/${path}`;
			from[path] = ref.key.slice(`m/${id}/`.length, ref.key.length - tail.length);
		} else {
			writes.push({
				path,
				body: ref.body ?? (new TextEncoder().encode(ref.text ?? '').buffer as ArrayBuffer),
			});
		}
	}
	await writeFiles(bucket, id, dir, writes);
	return { dir, from, files: [...refs.keys()].sort() };
}

/** The version files pushed now would become, sharing the bytes the latest one already has. */
export async function versionFiles(
	bucket: R2Bucket,
	m: Manifest,
	files: UploadFile[],
	inherit = false,
): Promise<{ dir: string; from: Record<string, string>; files: string[] }> {
	const refs = await uploadRefs(files);
	const kept = await refsOf(bucket, m.id, latest(m));
	reuse(refs, kept);
	// A browser drops the files it changed: the others stay as the latest version has them.
	if (inherit) for (const [path, ref] of kept) if (!refs.has(path)) refs.set(path, ref);
	return store(bucket, m.id, 'v', refs);
}

/**
 * Refuses files that still hold a conflict block: a merge left it for someone to resolve, and
 * whatever path the files took (the CLI, the MCP server, a drop in the browser), it must not
 * reach a client.
 */
export function refuseConflictMarkers(files: UploadFile[]): void {
	for (const f of files) {
		if (!isText(f.path)) continue;
		if (hasConflictMarkers(new TextDecoder().decode(f.body))) {
			throw new BadRequest(
				`conflict markers are still in ${f.path}: resolve them (keep what both sides meant), then send it again`,
			);
		}
	}
}

/** The newer versions a push or a proposal made from `base` would undo, for the 409 that says so. */
export function since(m: Manifest, base: number) {
	return m.versions
		.filter((v) => v.n > base)
		.map((v) => ({
			n: v.n,
			by: v.by ?? null,
			message: v.message ?? null,
			fromProposal: v.fromProposal ?? null,
			proposedBy: v.proposedBy ?? null,
		}));
}

// Thrown inside a manifest write when the latest version moved since the files were merged: the
// caller starts over from the new one.
class Moved extends Error {}

/**
 * Creates a proposal, or updates proposal `n`: merged onto the latest version when made from an
 * older one, a Conflict carrying the marked files when that merge does not go through.
 */
export async function propose(
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	id: string,
	input: ProposalInput,
	n?: number,
): Promise<Proposal> {
	for (let attempt = 0; attempt < 3; attempt++) {
		const read = await readManifest(env.MOCKS, id);
		if (!read) throw new BadRequest('no such shard');
		try {
			return await tryPropose(env, ctx, actor, read.manifest, input, n);
		} catch (e) {
			if (!(e instanceof Moved)) throw e;
		}
	}
	throw new Conflict('the shard keeps changing: try again');
}

async function tryPropose(
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	m: Manifest,
	input: ProposalInput,
	n: number | undefined,
): Promise<Proposal> {
	const bucket = env.MOCKS;
	if (m.deletedAt) throw new BadRequest('the shard was removed');
	const existing = n === undefined ? null : findProposal(m, n);
	if (n !== undefined) {
		if (!existing) throw new BadRequest(`no proposal ${n}`);
		if (existing.state === 'accepted' || existing.state === 'discarded') {
			throw new BadRequest(`proposal ${n} was already ${existing.state}`);
		}
	} else if (openProposals(m).length >= MAX_OPEN) {
		throw new BadRequest(`a shard holds at most ${MAX_OPEN} open proposals`);
	}

	refuseConflictMarkers(input.files);
	const resolves = input.resolves ?? [];
	const missing = await missingThreads(env.DB, m.id, resolves);
	if (missing.length > 0) throw new BadRequest(`no thread numbered ${missing.join(', ')}`);
	// Threads on this very proposal close with the update; the others when it is accepted.
	const own = n === undefined ? [] : await proposalThreads(env.DB, m.id, n, resolves);
	const later = resolves.filter((r) => !own.includes(r));

	const top = latest(m);
	const baseN = input.base ?? top.n;
	const base = findVersion(m, baseN);
	if (!base) throw new BadRequest(`no version ${baseN}`);
	const baseRefs = await refsOf(bucket, m.id, base);
	let refs = await uploadRefs(input.files);
	if (input.inherit) for (const [path, ref] of baseRefs) if (!refs.has(path)) refs.set(path, ref);
	if (!refs.has(input.entry)) throw new BadRequest(`entry page is missing: ${input.entry}`);

	if (base.n < top.n) {
		const merged = await mergeTree(
			baseRefs,
			refs,
			await refsOf(bucket, m.id, top),
			{ mine: n === undefined ? 'proposal' : `proposal ${n}`, theirs: `version ${top.n}` },
			source(bucket),
		);
		if (merged.conflicts.length > 0) {
			const files: Record<string, string> = {};
			const src = source(bucket);
			for (const path of merged.conflicts) {
				const ref = merged.files.get(path);
				if (ref?.text !== undefined) files[path] = await src.text(ref);
			}
			throw new Conflict(
				`version ${top.n} changed what this proposal changes, from version ${base.n}`,
				{
					conflicts: merged.conflicts,
					latest: top.n,
					base: base.n,
					files,
					since: since(m, base.n),
				},
			);
		}
		refs = merged.files;
		if (!refs.has(input.entry)) throw new BadRequest(`entry page is missing: ${input.entry}`);
	} else reuse(refs, baseRefs);

	const snapshot = await store(bucket, m.id, 'p', refs);
	const now = new Date().toISOString();
	let written: Proposal;
	try {
		const done = await mutate(bucket, m.id, (current) => {
			if (latest(current).n !== top.n) throw new Moved();
			const before = n === undefined ? null : findProposal(current, n);
			if (n !== undefined && (!before || before.rev !== existing!.rev)) throw new Moved();
			const p: Proposal = before
				? {
						...before,
						...snapshot,
						rev: before.rev + 1,
						base: top.n,
						entry: input.entry,
						message: input.message ?? before.message,
						resolves:
							input.resolves === null
								? before.resolves
								: [...new Set([...before.resolves, ...later])],
						state: 'open',
						conflicts: [],
						updatedAt: now,
					}
				: {
						n: Math.max(0, ...(current.proposals ?? []).map((x) => x.n)) + 1,
						token: newId(),
						rev: 1,
						base: top.n,
						...snapshot,
						entry: input.entry,
						message: input.message,
						resolves: later,
						by: actorName(actor),
						byMember: actor.member?.id ?? null,
						state: 'open',
						conflicts: [],
						createdAt: now,
						updatedAt: now,
					};
			const proposals = before
				? (current.proposals ?? []).map((x) => (x.n === p.n ? p : x))
				: [...(current.proposals ?? []), p];
			// A proposal is reviewed in the review page, which shows its bar only with comments on:
			// proposing turns them on, as inviting a guest does.
			return { next: { ...current, proposals, comments: true, updatedAt: now }, result: p };
		});
		if (!done) throw new BadRequest('no such shard');
		written = done.result;
	} catch (e) {
		await dropDir(bucket, m.id, snapshot.dir);
		throw e;
	}

	if (own.length > 0) {
		await resolveThreads(env.DB, m.id, own, {
			by: actorName(actor),
			version: null,
			note: input.message ? `proposal ${written.n}: ${input.message}` : `proposal ${written.n}`,
		});
	}
	await log(env.DB, actor, n === undefined ? 'proposal.create' : 'proposal.update', m.id, {
		proposal: written.n,
		base: written.base,
		...(base.n < top.n ? { mergedFrom: base.n } : {}),
	});
	signal(env, ctx, m.id);
	announce(env, ctx, m, n === undefined ? 'proposal.created' : 'proposal.updated', written, actor);
	return written;
}

/** Publishes proposal `n` as the next version and resolves the threads it answers. */
export async function accept(
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	id: string,
	n: number,
): Promise<{ version: Version; proposal: Proposal }> {
	const now = new Date().toISOString();
	const done = await mutate(env.MOCKS, id, (m) => {
		if (m.deletedAt) throw new BadRequest('the shard was removed');
		const p = findProposal(m, n);
		if (!p) throw new BadRequest(`no proposal ${n}`);
		if (p.state === 'accepted' || p.state === 'discarded') {
			throw new Conflict(`proposal ${n} was already ${p.state}`, { state: p.state });
		}
		const top = latest(m);
		if (p.state === 'conflict' || p.base !== top.n) {
			throw new Conflict(
				`proposal ${n} conflicts with version ${top.n}: update it from version ${top.n} (the update merges it, and shows what still conflicts), then accept it`,
				{ state: 'conflict', conflicts: p.conflicts, latest: top.n, base: p.base },
			);
		}
		const version: Version = {
			n: top.n + 1,
			entry: p.entry,
			files: p.files,
			createdAt: now,
			...(p.message ? { message: p.message } : {}),
			dir: p.dir,
			...(p.from && Object.keys(p.from).length > 0 ? { from: p.from } : {}),
			by: actorName(actor),
			fromProposal: p.n,
			proposedBy: p.by,
		};
		const decided: Proposal = {
			...p,
			state: 'accepted',
			decidedBy: actorName(actor),
			decidedAt: now,
			acceptedAs: version.n,
		};
		return {
			next: {
				...m,
				versions: [...m.versions, version],
				proposals: (m.proposals ?? []).map((x) => (x.n === n ? decided : x)),
				updatedAt: now,
			},
			result: { version, proposal: decided },
		};
	});
	if (!done) throw new BadRequest('no such shard');
	const { version, proposal } = done.result;
	// Threads written on the proposal now belong to the version it became: still the team's, and
	// still where the review page shows that version's threads.
	await moveProposalThreads(env.DB, id, proposal.n, version.n);
	await resolveThreads(env.DB, id, proposal.resolves, {
		by: actorName(actor),
		version: version.n,
		note: proposal.message,
	});
	await log(env.DB, actor, 'proposal.accept', id, { proposal: n, version: version.n });
	announce(env, ctx, done.manifest, 'proposal.accepted', proposal, actor);
	await mergeOpen(env, ctx, id);
	signal(env, ctx, id);
	return done.result;
}

/** Closes proposal `n` without publishing it; the threads it answered stay open. */
export async function discard(
	env: Env,
	ctx: ExecutionContext,
	actor: Actor,
	id: string,
	n: number,
	reason: string | null,
): Promise<Proposal> {
	const now = new Date().toISOString();
	const done = await mutate(env.MOCKS, id, (m) => {
		const p = findProposal(m, n);
		if (!p) throw new BadRequest(`no proposal ${n}`);
		if (p.state === 'accepted' || p.state === 'discarded') {
			throw new Conflict(`proposal ${n} was already ${p.state}`, { state: p.state });
		}
		const decided: Proposal = {
			...p,
			state: 'discarded',
			decidedBy: actorName(actor),
			decidedAt: now,
			reason,
		};
		return {
			next: {
				...m,
				proposals: (m.proposals ?? []).map((x) => (x.n === n ? decided : x)),
				updatedAt: now,
			},
			result: decided,
		};
	});
	if (!done) throw new BadRequest('no such shard');
	await log(env.DB, actor, 'proposal.discard', id, { proposal: n, ...(reason ? { reason } : {}) });
	announce(env, ctx, done.manifest, 'proposal.discarded', done.result, actor);
	signal(env, ctx, id);
	return done.result;
}

/**
 * Merges every open proposal made from an older version onto the latest one: after a push or an
 * acceptance. A clean merge moves the proposal to the latest version; a conflict marks it, and
 * whoever made it updates it. A failure here is logged and never fails the write that caused it.
 */
export async function mergeOpen(env: Env, ctx: ExecutionContext, id: string): Promise<void> {
	const bucket = env.MOCKS;
	const read = await readManifest(bucket, id);
	if (!read) return;
	const m = read.manifest;
	const top = latest(m);
	for (const p of openProposals(m)) {
		if (p.base >= top.n) continue;
		try {
			const base = findVersion(m, p.base);
			if (!base) continue;
			const merged = await mergeTree(
				await refsOf(bucket, id, base),
				await refsOf(bucket, id, p),
				await refsOf(bucket, id, top),
				{ mine: `proposal ${p.n}`, theirs: `version ${top.n}` },
				source(bucket),
			);
			const clean = merged.conflicts.length === 0;
			const snapshot = clean ? await store(bucket, id, 'p', merged.files) : null;
			const now = new Date().toISOString();
			const done = await mutate(bucket, id, (current) => {
				const still = findProposal(current, p.n);
				// Someone updated or decided it meanwhile, or a newer version came: that one merges it.
				if (!still || still.rev !== p.rev || latest(current).n !== top.n) {
					return { next: current, result: null };
				}
				const next: Proposal = snapshot
					? {
							...still,
							...snapshot,
							entry: snapshot.files.includes(still.entry) ? still.entry : top.entry,
							rev: still.rev + 1,
							base: top.n,
							state: 'open',
							conflicts: [],
							updatedAt: now,
						}
					: { ...still, state: 'conflict', conflicts: merged.conflicts, updatedAt: now };
				return {
					next: {
						...current,
						proposals: (current.proposals ?? []).map((x) => (x.n === p.n ? next : x)),
					},
					result: next,
				};
			});
			if (!done?.result && snapshot) await dropDir(bucket, id, snapshot.dir);
			if (done?.result && !clean && p.state !== 'conflict') {
				announce(env, ctx, done.manifest, 'proposal.conflict', done.result, null);
			}
		} catch (e) {
			console.error('proposals: merge onto the latest version failed', id, p.n, e);
		}
	}
}

/** The open proposals answering each thread, by thread number: the review page shows them. */
export function answers(m: Manifest): Map<number, number[]> {
	const out = new Map<number, number[]>();
	for (const p of openProposals(m)) {
		for (const t of p.resolves) out.set(t, [...(out.get(t) ?? []), p.n]);
	}
	return out;
}

function announce(
	env: Env,
	ctx: ExecutionContext,
	m: Manifest,
	event: string,
	p: Proposal,
	actor: Actor | null,
): void {
	const app = origins(env).app;
	notify(env, ctx, m.id, {
		event,
		mock: { id: m.id, label: m.label, url: `${app}/${m.id}/` },
		proposal: proposalView(p, app, m.id),
		by: actor ? actorName(actor) : null,
	});
}
