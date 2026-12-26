#!/usr/bin/env node
// shard: publishes HTML pages to webshard and manages them. Runs on Node's type stripping, no build.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, renameSync } from 'node:fs';
import {
	chmod,
	mkdir,
	readFile,
	readdir,
	realpath,
	stat,
	unlink,
	writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { type Files, type Labels, isText, mergeFiles } from '../src/merge.ts';
import {
	type Activity,
	type Board,
	type BoardInput,
	type BoardMark,
	type BoardShard,
	type Comment,
	type FrameInput,
	type Proposal,
	type QuickShard,
	type Since,
	type VersionInfo,
	addFrame,
	boardInput,
	boardThreads,
	count,
	describeBoard,
	folderName,
	formatActivity,
	formatBoard,
	formatComments,
	formatDate,
	formatProposals,
	formatSince,
	formatVersions,
	hasConflictMarkers,
	isSafePath,
	localRefs,
	parseDuration,
	parseInvite,
	parseShardLink,
	parseSize,
	boardPages,
	pageLinks,
	quickBoard,
	resolveFrames,
	shardName,
	TEAM_PREVIEW,
} from './lib.ts';

const CONFIG_DIR = join(homedir(), '.config', 'webshard');
// Before the rename the CLI was `mock` and kept its files here: the first run moves them over,
// so the token and which local file is which link survive the rename.
const OLD_CONFIG_DIR = join(homedir(), '.config', 'mockbox');
if (!existsSync(CONFIG_DIR) && existsSync(OLD_CONFIG_DIR)) {
	renameSync(OLD_CONFIG_DIR, CONFIG_DIR);
	console.error(`shard: moved ${OLD_CONFIG_DIR} to ${CONFIG_DIR}`);
}
const CONFIG_FILE = join(CONFIG_DIR, 'config.json');
const REGISTRY_FILE = join(CONFIG_DIR, 'registry.json');
// The --with paths of each pushed file, so the next push of the same file brings them again.
const WITH_FILE = join(CONFIG_DIR, 'with.json');
// What each registered path was last synced with: its own file, so registry.json keeps the
// format (path to id) that older versions of the CLI read and write.
const BASES_FILE = join(CONFIG_DIR, 'bases.json');
// Each board file pushed: the board it made and the revision last read, so pushing the file again
// replaces that board at the same link, and is refused when someone changed it meanwhile.
const BOARDS_FILE = join(CONFIG_DIR, 'boards.json');

const HELP = `shard - self-hosted artifacts for any HTML, on webshard

  shard push <file.html|dir> [--ttl 30d|none] [--label text] [--with path]... [--new] [--no-copy]
            [--comments] [-m "what changed"] [--resolves 1,2] [--force] [--publish]
      Uploads a shard as a new version and prints its link: everyone with the link sees it at
      once. A file already pushed goes back to the same link; --new gives it a fresh one. The
      label defaults to the file's or folder's name. A single HTML file brings along the
      relative files it uses. --with adds files or folders the page loads from JavaScript; they
      are remembered. --comments turns comments on. -m gives the version a message; --resolves
      resolves those threads with the new version and that message. A push made from an older
      version than the latest is refused: the newer one is merged into the local files instead,
      to look at and push again (exit 2 when conflicts are left to resolve, 1 otherwise).
      --force publishes the local files anyway, replacing what came out meanwhile. A pulled copy
      whose latest version is someone else's is proposed, not pushed: --publish pushes it anyway.
  shard push <file.html|dir> --propose [n|new] [-m "what changed"] [--resolves 1,2]
      Offers the local files to the team as a proposal on the same link, without publishing
      them; with n, updates proposal n (a copy holding a proposal needs n, or new for another).
      A proposal made from an older version is merged onto the latest one by the server; on a
      conflict the marked files are written here (exit 2). Its preview link is for the team.
  shard pull <link|id|path> [dir] [--proposal n]
      A shard's latest version into a new folder (default: named after the shard, here), to
      propose or push from. On a path already pushed or pulled, brings it to the latest version,
      merging local changes (exit 2 on conflicts). --proposal n takes that proposal instead,
      merged here with the latest version when it is in conflict with it.
  shard proposals <id|path>        The proposals, open ones first, with their preview links
  shard accept <id|path> <n>       Publishes proposal n as the next version
  shard discard <id|path> <n> [-m "why"]  Closes proposal n without publishing it
  shard ls [--all]                 Live shards (--all: also deleted and expired)
  shard info <id|path>             Details of one shard
  shard versions <id|path>         Every version pushed, each with its own link
  shard ttl <id|path> <30d|none>   Sets or clears the expiry, counted from now
  shard rm <id|path> [--purge [--yes]]  Stops serving it (--purge: deletes it for good, after
                                   asking, or with --yes when no one is at the terminal)
  shard restore <id|path>          Serves a removed shard again
  shard comments <id|path> [--all] [--proposal n]
      Open comments as Markdown, for you or an agent (--all: resolved too; --proposal: only the
      threads written on that proposal). A board's link or id gives the board's threads
  shard comments <id|path> on|off  Turns the comments overlay on or off
  shard reply <id|path> <n> -m "..."  Answers thread n of a shard or a board, as you
  shard invite <id|path> <name>    A guest's personal link: comments under that name, verified.
                                   On a board, it holds on the board and in all its pages
  shard reviewers <id|path>        Who has a personal link, revoked ones included
  shard revoke <id|path> <name>    Stops the personal link of that name from writing
  shard open <id|path>             Opens the shard in the browser as you, a team member
  shard team [ls]                  The team, with the devices of each member
  shard team add <name>            Adds a member and prints their one-time invite (owner)
  shard team link [<name>]         Another one-time invite, for a member or for yourself
  shard team rm <name>             Removes a member: their keys stop, their comments stay (owner)
  shard log [<id|path>] [--limit n] Who did what, newest first
  shard login [--url https://host] [--name "Your name"]
      Saves the server and the token, or a team invite, read from stdin. With the owner's token
      it names the owner (--name, or git's user.name), so the team and guests see that name.

Boards lay pages of shards side by side at one link: the variants of a proposal, the screens of
a flow, one page at two widths. They show the shards live; a pinned version stays pinned.
<shard> is a pushed path, a link or an id; <board> is a board file pushed, a link or an id.
  shard board new "<title>" <shard>... [--proposals] [--pages] [--at 390|1440|WxH]...
            [--section "title"] [--order] [--ttl 30d] [--no-copy]
      One section with a frame per shard, and prints the link. --proposals puts each open
      proposal next to the latest version (the team sees those frames, guests do not); --pages
      shows every page of each shard in the order its links reach them, so the links become
      arrows; each --at is a width, in a section of its own when there are several; --order
      makes the frames a sequence to play.
  shard board push <board.json> [--ttl 30d] [--new] [--force]
      The board a JSON layout describes (docs/features/BOARDS.md), at the same link when that
      file was pushed before. A frame's "shard" may be a path pushed, relative to the file, or a
      link. Refused when the board changed since the file was pushed or pulled; --force
      replaces it anyway.
  shard board pull <board> [file.json]
      The board's current layout into a JSON file (default: the file it was pushed from, or one
      named after its title), to change and push again.
  shard board add <board> <shard> [--page p] [--version n | --proposal n] [--at W[xH]]
            [--section "title"] [--title "..."]
      One more frame, at the end of that section (a new one when no section has that title) or
      of the last one; without --at, as wide as the frame before it.
  shard board show <board>         Sections and frames with their ids, order and arrows, then the
                                   notes, drawings and threads people left on it
  shard board note <board> "<text>" [--near <frame>]
      A note on the board, under that frame or under everything
  shard board ls [--all]           Live boards (--all: also removed and expired)
  shard board title <board> "<title>"  Renames it
  shard board rm <board> [--purge [--yes]]  Stops serving it (--purge: deletes it for good)
  shard board restore <board>      Serves a removed board again

A link printed at a terminal is also copied to the clipboard (--no-copy: never); a proposal's
preview link and a team invite are only printed.

Config: WEBSHARD_URL and WEBSHARD_TOKEN, or ${CONFIG_FILE}.`;

interface Mock {
	id: string;
	url: string;
	label: string;
	comments: boolean;
	version: number;
	versions: VersionInfo[];
	proposals: Proposal[];
	openProposals: number;
	entry: string;
	files: string[];
	createdAt: string;
	updatedAt: string;
	expiresAt: string | null;
	deletedAt: string | null;
	live: boolean;
}

class ApiError extends Error {
	status: number;
	// The JSON of the error: a 409 carries what the CLI needs to merge.
	body: Record<string, unknown>;
	constructor(status: number, message: string, body: Record<string, unknown>) {
		super(message);
		this.status = status;
		this.body = body;
	}
}

// Exit codes beyond 1: conflicts left in the local files for whoever resolves them.
const EXIT_CONFLICTS = 2;

async function readJsonFile<T>(path: string, fallback: T): Promise<T> {
	if (!existsSync(path)) return fallback;
	return JSON.parse(await readFile(path, 'utf8')) as T;
}

async function writePrivate(path: string, data: unknown): Promise<void> {
	await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
	await writeFile(path, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
	await chmod(path, 0o600);
}

async function config(): Promise<{ url: string; token: string }> {
	const file = await readJsonFile<{ url?: string; token?: string }>(CONFIG_FILE, {});
	const url = (process.env.WEBSHARD_URL ?? file.url)?.replace(/\/$/, '');
	if (!url)
		throw new Error('no server: run "shard login --url https://your-host" or set WEBSHARD_URL');
	const token = process.env.WEBSHARD_TOKEN ?? file.token;
	if (!token) throw new Error('no token: run "shard login" or set WEBSHARD_TOKEN');
	return { url, token };
}

async function api(method: string, path: string, body?: FormData | object): Promise<Response> {
	const { url, token } = await config();
	const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
	let payload: FormData | string | undefined;
	if (body instanceof FormData) payload = body;
	else if (body) {
		payload = JSON.stringify(body);
		headers['Content-Type'] = 'application/json';
	}
	const res = await fetch(`${url}/_api${path}`, { method, headers, body: payload });
	if (!res.ok) {
		const text = await res.text();
		let message = text;
		let body: Record<string, unknown> = {};
		try {
			body = JSON.parse(text) as Record<string, unknown>;
			if (typeof body.error === 'string') message = body.error;
		} catch {
			// Not JSON (a Cloudflare error page): the raw text is the message.
		}
		throw new ApiError(
			res.status,
			`${method} ${path}: ${res.status} ${message.slice(0, 300)}`,
			body,
		);
	}
	return res;
}

async function getMock(id: string): Promise<Mock> {
	return (await (await api('GET', `/mocks/${id}`)).json()) as Mock;
}

type Me = { name: string; role: 'owner' | 'member' };
let whoami: Promise<Me> | undefined;

/** Who the saved key or token is: the name the server logs actions under, and the role. */
function me(): Promise<Me> {
	whoami ??= api('GET', '/me').then((res) => res.json() as Promise<Me>);
	return whoami;
}

/** A person as the CLI names them: "the owner" for an owner who never gave a name. */
const person = (name: string) => (name === 'owner' ? 'the owner' : name);

interface Bundle {
	files: Map<string, string>; // path inside the mock -> file on disk
	entry: string;
	// The folder the paths start from: where a file new to the shard lands when pulled.
	root: string;
	dir: boolean;
}

// The files of a mock. A directory is taken whole (dotfiles and node_modules aside) and opens
// on its index.html, or on `entry` when it was pulled from a shard that opens elsewhere. A
// single HTML file brings the files it references, its CSS included, from anywhere inside its
// git repository (or its own directory outside one): the upload starts from their common
// directory, so relative links keep working untouched. `extra` adds files or directories the
// page loads in a way no scan can see (a path built in JavaScript).
async function collect(target: string, extra: string[] = [], opens?: string): Promise<Bundle> {
	const info = await stat(target);
	if (info.isDirectory()) {
		const files = new Map<string, string>();
		for (const full of await walkFiles(target)) files.set(toPosix(relative(target, full)), full);
		if (opens !== undefined && opens !== 'index.html' && files.has(opens)) {
			return { files, entry: opens, root: target, dir: true };
		}
		if (!files.has('index.html')) throw new Error(`${target} has no index.html`);
		return { files, entry: 'index.html', root: target, dir: true };
	}
	if (!['.html', '.htm'].includes(extname(target).toLowerCase())) {
		throw new Error(`${target} is not an HTML file or a directory`);
	}

	const boundary = gitRoot(dirname(target)) ?? dirname(target);
	const found = new Set<string>([target]);
	const queue = [target];
	while (queue.length > 0) {
		const doc = queue.shift()!;
		for (const ref of localRefs(await readFile(doc, 'utf8'))) {
			const full = resolve(dirname(doc), ref);
			if (found.has(full) || !existsSync(full) || !(await stat(full)).isFile()) continue;
			if (!isInside(boundary, full)) {
				console.warn(`skipped ${ref}: it is outside ${boundary}`);
				continue;
			}
			found.add(full);
			if (extname(full).toLowerCase() === '.css') queue.push(full);
		}
	}

	for (const path of extra) {
		const base = await realpath(path);
		const list = (await stat(base)).isDirectory() ? await walkFiles(base) : [base];
		for (const full of list) {
			if (!isInside(boundary, full)) throw new Error(`${path} is outside ${boundary}`);
			found.add(full);
		}
	}

	const root = [...found].map(dirname).reduce(commonDir);
	const files = new Map<string, string>();
	for (const full of found) files.set(toPosix(relative(root, full)), full);
	// Alone in its directory level, the page becomes index.html and the link stays `/<id>/`.
	const entry = toPosix(relative(root, target));
	if (root === dirname(target) && !files.has('index.html')) {
		files.delete(entry);
		files.set('index.html', target);
		return { files, entry: 'index.html', root, dir: false };
	}
	return { files, entry, root, dir: false };
}

async function walkFiles(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...(await walkFiles(full)));
		else if (entry.isFile()) out.push(full);
	}
	return out;
}

function gitRoot(dir: string): string | null {
	try {
		const out = execFileSync('git', ['rev-parse', '--show-toplevel'], {
			cwd: dir,
			stdio: ['ignore', 'pipe', 'ignore'],
		});
		return resolve(out.toString().trim());
	} catch {
		return null;
	}
}

function isInside(dir: string, file: string): boolean {
	const rel = relative(dir, file);
	return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function commonDir(a: string, b: string): string {
	const pa = a.split(sep);
	const pb = b.split(sep);
	let i = 0;
	while (i < pa.length && i < pb.length && pa[i] === pb[i]) i++;
	return pa.slice(0, i).join(sep) || sep;
}

const toPosix = (p: string) => p.split(sep).join('/');

function upload(
	files: Files,
	entry: string,
	opts: {
		ttl?: string;
		label?: string;
		message?: string;
		resolves?: string;
		base?: number;
		force?: boolean;
	},
) {
	const form = new FormData();
	for (const [path, bytes] of files) {
		form.append(`file:${path}`, new Blob([bytes as Uint8Array<ArrayBuffer>]), path);
	}
	form.append('entry', entry);
	if (opts.label !== undefined) form.append('label', opts.label);
	if (opts.message !== undefined) form.append('message', opts.message);
	if (opts.resolves !== undefined) form.append('resolves', opts.resolves);
	if (opts.base !== undefined) form.append('base', String(opts.base));
	if (opts.force) form.append('force', '1');
	if (opts.ttl !== undefined) {
		const seconds = parseDuration(opts.ttl);
		form.append('ttl', seconds === null ? 'none' : String(seconds));
	}
	return form;
}

/** What a registered path holds, so a push names its base and a pull knows what changed here. */
interface Local {
	id: string;
	// The version the local files were made from: the base of the next push or proposal.
	base: number;
	// The proposal the files hold, when they were pulled or proposed as one, and its revision.
	proposal?: number;
	rev?: number;
	// Made by `shard pull`: the shard may be someone else's, so a plain push refuses to publish
	// over a latest version that is not yours.
	pulled?: boolean;
	entry: string;
	// Shard path to the SHA-256 of that file in the version or proposal last synced: local
	// changes are told apart from it without asking the server.
	files: Record<string, string>;
}

async function readState() {
	return {
		registry: await readJsonFile<Record<string, string>>(REGISTRY_FILE, {}),
		bases: await readJsonFile<Record<string, Local>>(BASES_FILE, {}),
	};
}

async function saveLocal(key: string, local: Local): Promise<void> {
	const { registry, bases } = await readState();
	// A pulled copy stays one through every later sync of the same shard.
	const pulled = local.pulled ?? (bases[key]?.id === local.id && bases[key]?.pulled);
	registry[key] = local.id;
	bases[key] = { ...local, ...(pulled ? { pulled: true } : {}) };
	await writePrivate(REGISTRY_FILE, registry);
	await writePrivate(BASES_FILE, bases);
}

async function forget(key: string): Promise<void> {
	const { bases } = await readState();
	if (!(key in bases)) return;
	delete bases[key];
	await writePrivate(BASES_FILE, bases);
}

// A registered path and what it holds. A folder that was pulled is also found from its entry
// page, so `shard push shop/index.html` pushes the folder `shard pull` made, not a new shard.
async function registered(
	target: string,
): Promise<{ key: string; id: string; local?: Local } | null> {
	const full = await realpath(target);
	const { registry, bases } = await readState();
	const fit = (key: string) => {
		const local = bases[key];
		return { key, id: registry[key], local: local?.id === registry[key] ? local : undefined };
	};
	if (registry[full]) return fit(full);
	for (const [key, local] of Object.entries(bases)) {
		if (registry[key] === local.id && join(key, local.entry) === full) return fit(key);
	}
	return null;
}

async function resolveId(target: string): Promise<string> {
	if (existsSync(target)) {
		const found = await registered(target);
		if (!found) throw new Error(`${target} was never pushed or pulled`);
		return found.id;
	}
	const link = parseShardLink(target);
	if (link) return link.id;
	throw new Error(`${target} is neither a pushed file nor a shard link or id`);
}

function describe(m: Mock): string {
	const state = m.deletedAt ? 'removed' : m.live ? 'live' : 'expired';
	return [
		m.url,
		`  ${state}, version ${m.version}, ${count(m.files.length, 'file')}${m.comments ? ', comments on' : ''}` +
			(m.openProposals ? `, ${count(m.openProposals, 'open proposal')}` : '') +
			(m.label ? `, "${shardName(m.label)}"` : ''),
		`  updated ${formatDate(m.updatedAt)}, expires ${formatDate(m.expiresAt)}`,
	].join('\n');
}

// The clipboard is the user's: a link goes in only when a person reads this output at a terminal,
// never when an agent or a script runs the CLI, and never a credential (a team invite) or a link
// meant for the team only (a proposal's preview), which are printed instead.
/** Copies a link for the person at the terminal, and says so only when it did. */
function offerCopy(url: string, values: Record<string, unknown>): void {
	if (values['no-copy'] || !process.stdout.isTTY || process.platform !== 'darwin') return;
	try {
		execFileSync('pbcopy', { input: url, stdio: ['pipe', 'ignore', 'ignore'] });
	} catch {
		return;
	}
	console.log('  link copied');
}

/**
 * Asks before something that cannot be undone. Without a person at the terminal it is refused
 * unless `--yes` says the caller means it.
 */
async function confirm(question: string, values: Record<string, unknown>): Promise<void> {
	if (values.yes) return;
	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		throw new Error(`${question}: nobody is at the terminal to answer, add --yes to go ahead`);
	}
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		// Ctrl-D closes the question: the same as no.
		const answer = await rl.question(`${question}? [y/N] `).catch(() => '');
		if (!/^y(es)?$/i.test(answer.trim())) throw new Error('nothing was deleted');
	} finally {
		rl.close();
	}
}

/** A word for a shell command line, quoted when it needs to be. */
function quote(word: string): string {
	return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function hashes(files: Files): Record<string, string> {
	return Object.fromEntries([...files].map(([path, bytes]) => [path, sha256(bytes)]));
}

async function readBundle(bundle: Bundle): Promise<Files> {
	const files: Files = new Map();
	for (const [path, full] of bundle.files) files.set(path, await readFile(full));
	return files;
}

// Whether the local files are still exactly the version or proposal they were synced with.
function unchanged(files: Files, local: Local): boolean {
	const known = Object.keys(local.files);
	return (
		known.length === files.size &&
		known.every((path) => files.has(path) && sha256(files.get(path)!) === local.files[path])
	);
}

// The bundle of a registered path, with the --with paths remembered for it.
async function bundleOf(key: string, local?: Local, given: string[] = []): Promise<Bundle> {
	const withs = await readJsonFile<Record<string, string[]>>(WITH_FILE, {});
	for (const p of given) if (!existsSync(p)) throw new Error(`${p} does not exist`);
	const extra =
		given.length > 0 ? await Promise.all(given.map((p) => realpath(p))) : (withs[key] ?? []);
	const bundle = await collect(key, extra, local?.entry);
	if (given.length > 0) {
		withs[key] = extra;
		await writePrivate(WITH_FILE, withs);
	}
	return bundle;
}

// The files of a version or a proposal, a few at a time.
async function fetchSnapshot(
	id: string,
	kind: 'versions' | 'proposals',
	n: number,
	paths: string[],
): Promise<Files> {
	const out: Files = new Map();
	const queue = [...paths];
	const worker = async () => {
		for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
			if (!isSafePath(path)) throw new Error(`the shard has a file at an unsafe path: ${path}`);
			const encoded = path.split('/').map(encodeURIComponent).join('/');
			const res = await api('GET', `/mocks/${id}/${kind}/${n}/files/${encoded}`);
			out.set(path, new Uint8Array(await res.arrayBuffer()));
		}
	};
	await Promise.all(Array.from({ length: 6 }, worker));
	return out;
}

function versionOf(m: Mock, n: number): VersionInfo {
	const v = m.versions.find((x) => x.n === n);
	if (!v) throw new Error(`the shard has no version ${n}`);
	return v;
}

function proposalOf(m: Mock, n: number): Proposal {
	const p = (m.proposals ?? []).find((x) => x.n === n);
	if (!p) throw new Error(`the shard has no proposal ${n}`);
	return p;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
	a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);

interface Synced {
	conflicts: string[];
	written: string[];
	removed: string[];
	// Files a merge took out of the shard that stay on disk: a single page's files may be shared.
	left: string[];
	// Whether the local files came out exactly as `theirs`: nothing local was left to keep.
	even: boolean;
	local: (path: string) => string;
}

/**
 * Brings the local files of `key` to `theirs`: replaced outright when `base` is null, merged
 * three ways otherwise, keeping the local changes. The path then records `next` as what it
 * holds, with the hashes of `theirs`, so the local changes stay visible as changes.
 */
async function sync(
	key: string,
	bundle: Bundle,
	base: Files | null,
	theirs: Files,
	labels: Labels,
	next: Omit<Local, 'files'>,
): Promise<Synced> {
	const mine = await readBundle(bundle);
	const merged = base
		? await mergeFiles(base, mine, theirs, labels)
		: { files: theirs, conflicts: [] as string[] };
	const local = (path: string) => bundle.files.get(path) ?? join(bundle.root, ...path.split('/'));
	const even =
		merged.files.size === theirs.size &&
		[...merged.files].every(
			([path, bytes]) => theirs.has(path) && sameBytes(bytes, theirs.get(path)!),
		);
	const out: Synced = {
		conflicts: merged.conflicts,
		written: [],
		removed: [],
		left: [],
		even,
		local,
	};
	for (const [path, bytes] of merged.files) {
		if (!isSafePath(path)) throw new Error(`the shard has a file at an unsafe path: ${path}`);
		const before = mine.get(path);
		if (before && sameBytes(before, bytes)) continue;
		await mkdir(dirname(local(path)), { recursive: true });
		await writeFile(local(path), bytes);
		out.written.push(path);
	}
	for (const [path, full] of bundle.files) {
		if (merged.files.has(path)) continue;
		if (bundle.dir) {
			await unlink(full);
			out.removed.push(path);
		} else out.left.push(full);
	}
	await saveLocal(key, { ...next, files: hashes(theirs) });
	return out;
}

// What a sync did, and with conflicts what to do about them: the command that comes next.
function report(out: Synced, theirs: string, then: string): void {
	const changed = [
		out.written.length > 0 ? `updated ${count(out.written.length, 'file')}` : '',
		out.removed.length > 0 ? `removed ${out.removed.join(', ')}` : '',
	].filter(Boolean);
	if (changed.length > 0) console.log(`  ${changed.join(', ')}`);
	for (const full of out.left) {
		console.log(`  ${full} is no longer in ${theirs}: left on disk, it is not uploaded`);
	}
	if (out.conflicts.length === 0) return;
	console.log(`\nconflicts with ${theirs}, to resolve in:`);
	for (const path of out.conflicts) console.log(`  ${out.local(path)}`);
	console.log(
		'Each block between <<<<<<< and >>>>>>> holds both sides: keep the intent of both, guided\n' +
			'by the messages above, and remove the markers. A file that is not text keeps your side.\n' +
			`Then look at the page and ${then}`,
	);
}

/** `--propose` alone, `--propose n` or `--propose new`, as `main` reads it. */
type ProposeArg = number | 'new' | undefined;

async function push(target: string, values: Record<string, unknown>, proposalArg?: ProposeArg) {
	if (!existsSync(target)) throw new Error(`${target} does not exist`);
	const found = await registered(target);
	const key = found?.key ?? (await realpath(target));
	const known = values.new ? undefined : found?.id;
	const local = known ? found?.local : undefined;
	const bundle = await bundleOf(key, local, (values.with as string[] | undefined) ?? []);
	const files = await readBundle(bundle);
	if (!values.force) {
		const marked = [...files]
			.filter(
				([path, bytes]) => isText(path) && hasConflictMarkers(new TextDecoder().decode(bytes)),
			)
			.map(([path]) => bundle.files.get(path));
		if (marked.length > 0) {
			throw new Error(`conflict markers are still in ${marked.join(', ')}: resolve them first`);
		}
	}
	if (values.propose)
		return proposeFrom(target, key, known, local, bundle, files, values, proposalArg);
	let current: Mock | undefined;
	if (local?.proposal !== undefined) {
		current = await getMock(local.id);
		const p = current.proposals.find((x) => x.n === local.proposal);
		if (p && (p.state === 'open' || p.state === 'conflict')) {
			throw new Error(
				`${target} holds proposal ${p.n}: update it with "shard push ${quote(target)} --propose ${p.n}",` +
					` or publish it with "shard accept ${quote(target)} ${p.n}"`,
			);
		}
	}
	// A copy pulled from someone else's shard proposes by default: a push would reach everyone
	// with the link, the client included, over a version its author still owns.
	if (local?.pulled && !values.publish) {
		current ??= await getMock(local.id);
		const top = current.versions.find((v) => v.n === current!.version);
		const by = top?.by;
		const mine = (await me()).name;
		// A version accepted from my own proposal is mine to build on, whoever accepted it.
		if (by && by !== mine && top?.proposedBy !== mine) {
			throw new Error(
				`the latest version is ${person(by)}'s: propose it with --propose, or publish anyway` +
					' with --publish',
			);
		}
	}
	const opts = {
		ttl: values.ttl as string | undefined,
		label: values.label as string | undefined,
		message: values.message as string | undefined,
		resolves: values.resolves as string | undefined,
	};

	let mock: Mock | undefined;
	if (known) {
		try {
			const form = upload(files, bundle.entry, {
				...opts,
				base: local?.base,
				force: Boolean(values.force),
			});
			mock = (await (await api('PUT', `/mocks/${known}`, form)).json()) as Mock;
		} catch (e) {
			if (e instanceof ApiError && e.status === 409 && typeof e.body.latest === 'number') {
				return behind(target, key, local!, bundle, e.body, values);
			}
			if (!(e instanceof ApiError) || (e.status !== 404 && e.status !== 410)) throw e;
			console.warn('the previous link was removed: this push gets a new one');
		}
	}
	if (!mock) {
		// The file's or folder's name, never the path: the label reaches guests on boards, and the
		// folders above it are the publisher's own business.
		// The file's or the folder's name, never the local path; an index page takes its folder's.
		const label =
			opts.label ??
			(/^index\.html?$/i.test(basename(key)) ? basename(dirname(key)) : basename(key));
		if (opts.resolves) throw new Error('--resolves needs a shard that already has threads');
		mock = (await (
			await api('POST', '/mocks', upload(files, bundle.entry, { ...opts, label }))
		).json()) as Mock;
	}
	await saveLocal(key, {
		id: mock.id,
		base: mock.version,
		entry: bundle.entry,
		files: hashes(files),
	});
	if (values.comments && !mock.comments) {
		mock = (await (await api('PATCH', `/mocks/${mock.id}`, { comments: true })).json()) as Mock;
	}

	console.log(describe(mock));
	if (!mock.live)
		console.warn('  not served: it has expired, set a new expiry with --ttl or "shard ttl"');
	if (opts.resolves) {
		console.log(`  resolved ${threadList(opts.resolves)} with version ${mock.version}`);
	}
	reportConflicts(mock);
	offerCopy(mock.url, values);
}

/** `1,2` as `#1, #2`. */
const threadList = (resolves: string) =>
	resolves
		.split(',')
		.map((t) => t.trim())
		.filter(Boolean)
		.map((t) => `#${t}`)
		.join(', ');

// After a new version (a push or an accepted proposal) the server merges every open proposal onto
// it: the ones it could not merge are named, since their authors have to update them.
function reportConflicts(m: Mock): void {
	for (const p of m.proposals ?? []) {
		if (p.state !== 'conflict') continue;
		console.log(
			`  proposal ${p.n} by ${person(p.by)} now conflicts with version ${m.version}:` +
				` ${person(p.by)} has to update it before it can be accepted`,
		);
	}
}

// A push refused because newer versions came out after its base: they are merged into the local
// files, which now start from the latest version, for the author to look at and push again.
async function behind(
	target: string,
	key: string,
	local: Local,
	bundle: Bundle,
	body: Record<string, unknown>,
	values: Record<string, unknown>,
	propose?: { n: ProposeArg },
): Promise<void> {
	const m = await getMock(local.id);
	const what = propose ? `this proposal` : 'this push';
	console.log(
		`not ${propose ? 'proposed' : 'pushed'}: ${what} was made from version ${local.base}, and meanwhile:`,
	);
	console.log(formatSince((body.since as Since[] | undefined) ?? sinceOf(m, local.base)));
	const top = versionOf(m, m.version);
	const base = await fetchSnapshot(m.id, 'versions', local.base, versionOf(m, local.base).files);
	const theirs = await fetchSnapshot(m.id, 'versions', top.n, top.files);
	const mine = propose
		? typeof propose.n === 'number'
			? `proposal ${propose.n}`
			: 'proposal'
		: 'local';
	const out = await sync(
		key,
		bundle,
		base,
		theirs,
		{ mine, theirs: `version ${top.n}` },
		{
			id: m.id,
			base: top.n,
			entry: bundle.dir ? top.entry : bundle.entry,
			...(local.proposal !== undefined ? { proposal: local.proposal, rev: local.rev } : {}),
		},
	);
	// The same command again, with the message and the threads it was given: nothing to retype.
	const message = values.message as string | undefined;
	const resolves = values.resolves as string | undefined;
	const again = [
		`shard push ${quote(target)}`,
		propose ? ` --propose${propose.n !== undefined ? ` ${propose.n}` : ''}` : '',
		!propose && values.publish ? ' --publish' : '',
		message !== undefined ? ` -m ${quote(message)}` : propose ? ' -m "<what changed>"' : '',
		resolves !== undefined ? ` --resolves ${quote(resolves)}` : '',
	].join('');
	if (out.conflicts.length === 0) {
		console.log(`\nversion ${top.n} merged cleanly into ${target}: look at it, then: ${again}`);
		report(out, `version ${top.n}`, `push again: ${again}`);
		process.exitCode = 1;
		return;
	}
	report(out, `version ${top.n}`, `push again: ${again}`);
	process.exitCode = EXIT_CONFLICTS;
}

function sinceOf(m: Mock, base: number): Since[] {
	return m.versions
		.filter((v) => v.n > base)
		.map((v) => ({
			n: v.n,
			by: v.by ?? null,
			message: v.message ?? null,
			fromProposal: v.fromProposal ?? null,
		}));
}

// `push --propose [n]`: the local files as a proposal, made from the version they were synced
// with. The server merges a proposal that fell behind; on a conflict it stores nothing, and the
// same merge runs here so the markers land in the local files.
async function proposeFrom(
	target: string,
	key: string,
	known: string | undefined,
	local: Local | undefined,
	bundle: Bundle,
	files: Files,
	values: Record<string, unknown>,
	arg: ProposeArg,
): Promise<void> {
	if (!known) throw new Error(`${target} has no shard yet: push it first, or pull the shard`);
	for (const flag of ['ttl', 'label', 'comments', 'new', 'force', 'publish']) {
		if (values[flag] !== undefined) throw new Error(`--${flag} belongs to a push, not a proposal`);
	}
	// A copy holding a proposal that is still open would otherwise make a second one, the same
	// change twice for the team to tell apart: the author says which they mean.
	if (arg === undefined && local?.proposal !== undefined) {
		const held = (await getMock(known)).proposals.find((p) => p.n === local.proposal);
		if (held && (held.state === 'open' || held.state === 'conflict')) {
			throw new Error(
				`this copy holds proposal ${held.n}: --propose ${held.n} updates it, --propose new makes another`,
			);
		}
	}
	const n = typeof arg === 'number' ? arg : undefined;
	const form = upload(files, bundle.entry, {
		message: values.message as string | undefined,
		resolves: values.resolves as string | undefined,
		base: local?.base,
	});
	let p: Proposal;
	try {
		const res = n
			? await api('PUT', `/mocks/${known}/proposals/${n}`, form)
			: await api('POST', `/mocks/${known}/proposals`, form);
		p = (await res.json()) as Proposal;
	} catch (e) {
		if (e instanceof ApiError && e.status === 409 && typeof e.body.latest === 'number' && local) {
			return behind(target, key, local, bundle, e.body, values, { n: arg });
		}
		throw e;
	}
	const moved = local !== undefined && p.base > local.base;
	const next = { id: known, base: p.base, proposal: p.n, rev: p.rev, entry: p.entry };
	if (moved) {
		// The server merged the files onto a newer version: they become the local files, which
		// lose nothing, since they are what was just sent plus what came out meanwhile.
		const merged = await fetchSnapshot(known, 'proposals', p.n, p.files);
		const out = await sync(key, bundle, null, merged, { mine: '', theirs: '' }, next);
		console.log(`proposal ${p.n}, ${p.state}: ${p.url}`);
		console.log(`  ${TEAM_PREVIEW}`);
		console.log(`  merged onto version ${p.base}: the local files now hold the merged result`);
		report(out, `proposal ${p.n}`, '');
	} else {
		await saveLocal(key, { ...next, files: hashes(files) });
		console.log(`proposal ${p.n}, ${p.state}, on version ${p.base}: ${p.url}`);
		console.log(`  ${TEAM_PREVIEW}`);
	}
	if (p.resolves.length > 0) console.log(`  answers ${p.resolves.map((t) => `#${t}`).join(', ')}`);
	console.log('  the link keeps serving the latest version until the proposal is accepted');
}

// `shard pull`: a shard into a new folder, or a path already here brought to the latest version
// (or to a proposal), merging what changed locally.
async function pull(target: string, dir: string | undefined, proposalOpt: number | undefined) {
	if (existsSync(target) && dir === undefined) {
		const found = await registered(target);
		if (!found) throw new Error(`${target} was never pushed or pulled: pass a link or an id`);
		return update(target, found, proposalOpt);
	}
	let id: string;
	let proposal = proposalOpt;
	if (existsSync(target)) id = await resolveId(target);
	else {
		const link = parseShardLink(target);
		if (!link) throw new Error(`${target} is neither a path here nor a shard link or id`);
		id = link.id;
		proposal ??= link.proposal ?? undefined;
	}
	if (dir === undefined) {
		const { registry } = await readState();
		const here = Object.keys(registry).filter((k) => registry[k] === id && existsSync(k));
		if (here.length > 1) {
			throw new Error(`that shard is here more than once (${here.join(', ')}): pull one of them`);
		}
		if (here.length === 1) {
			console.log(`already at ${here[0]}: updating it`);
			return update(here[0], (await registered(here[0]))!, proposal);
		}
	}
	return fresh(id, dir, proposal);
}

/**
 * The files of a proposal in conflict, merged here with the latest version the same way a
 * refused push is: the markers land in the files, for whoever updates the proposal to resolve.
 */
async function mergeConflicted(
	m: Mock,
	p: Proposal,
	files: Files,
): Promise<{ files: Files; conflicts: string[]; top: VersionInfo; theirs: Files }> {
	const top = versionOf(m, m.version);
	const base = await fetchSnapshot(m.id, 'versions', p.base, versionOf(m, p.base).files);
	const theirs = await fetchSnapshot(m.id, 'versions', top.n, top.files);
	const merged = await mergeFiles(base, files, theirs, {
		mine: `proposal ${p.n}`,
		theirs: `version ${top.n}`,
	});
	return { files: merged.files, conflicts: merged.conflicts, top, theirs };
}

// What to run next in a copy of a proposal merged with the latest version.
function conflictNext(shown: string, p: Proposal, top: number, conflicts: string[]): void {
	if (conflicts.length === 0) {
		console.log(
			`  merged cleanly with version ${top}: look at it, then update the proposal with` +
				` "shard push ${quote(shown)} --propose ${p.n}"`,
		);
		return;
	}
	console.log(`  in conflict with version ${top}: resolve the markers in`);
	for (const path of conflicts) console.log(`    ${join(shown, ...path.split('/'))}`);
	console.log(`  then shard push ${quote(shown)} --propose ${p.n}`);
	process.exitCode = EXIT_CONFLICTS;
}

async function fresh(id: string, dir: string | undefined, proposal: number | undefined) {
	const m = await getMock(id);
	const p = proposal === undefined ? null : undecided(proposalOf(m, proposal));
	const snapshot = p ?? versionOf(m, m.version);
	const folder = resolve(dir ?? folderName(m.label, id));
	if (existsSync(folder)) {
		if (!(await stat(folder)).isDirectory()) throw new Error(`${folder} is not a folder`);
		if ((await readdir(folder)).length > 0) {
			throw new Error(`${folder} is not empty: pass a new or empty folder`);
		}
	}
	let files = p
		? await fetchSnapshot(id, 'proposals', p.n, p.files)
		: await fetchSnapshot(id, 'versions', snapshot.n, snapshot.files);
	// The files the local copy counts its changes from, and the version they start from.
	let synced = files;
	let base = p ? p.base : snapshot.n;
	let entry = snapshot.entry;
	const merged = p?.state === 'conflict' ? await mergeConflicted(m, p, files) : null;
	if (merged) {
		files = merged.files;
		synced = merged.theirs;
		base = merged.top.n;
		if (!files.has(entry)) entry = merged.top.entry;
	}
	await mkdir(folder, { recursive: true });
	const key = await realpath(folder);
	for (const [path, bytes] of files) {
		if (!isSafePath(path)) throw new Error(`the shard has a file at an unsafe path: ${path}`);
		const full = join(key, ...path.split('/'));
		await mkdir(dirname(full), { recursive: true });
		await writeFile(full, bytes);
	}
	await saveLocal(key, {
		id,
		base,
		...(p ? { proposal: p.n, rev: p.rev } : {}),
		entry,
		files: hashes(synced),
		pulled: true,
	});
	const shown = relative(process.cwd(), key) || '.';
	console.log(
		p
			? `proposal ${p.n} by ${person(p.by)} (made on version ${p.base}) of ${m.url} in ${shown}/`
			: `version ${snapshot.n} of ${m.url} in ${shown}/`,
	);
	console.log(`  ${count(files.size, 'file')}, the page is ${join(shown, entry)}`);
	if (merged) return conflictNext(shown, p!, merged.top.n, merged.conflicts);
	if (p)
		return console.log(`  update the proposal with "shard push ${quote(shown)} --propose ${p.n}"`);
	const by = snapshot.by;
	if (by && by !== (await me()).name) {
		console.log(
			`  propose your changes with "shard push ${quote(shown)} --propose": the version is` +
				` ${person(by)}'s, and --publish would show yours to everyone with the link at once`,
		);
	} else console.log(`  push it with "shard push ${quote(shown)}", or propose it with --propose`);
}

function undecided(p: Proposal): Proposal {
	if (p.state === 'accepted') {
		throw new Error(`proposal ${p.n} was accepted as version ${p.acceptedAs}: pull that instead`);
	}
	if (p.state === 'discarded') throw new Error(`proposal ${p.n} was discarded`);
	return p;
}

async function update(
	target: string,
	found: { key: string; id: string; local?: Local },
	proposal: number | undefined,
) {
	const { key, local } = found;
	if (!local) {
		throw new Error(
			`${target} was pushed before the CLI kept track of versions: push it once,` +
				' or pull the shard into a new folder',
		);
	}
	const m = await getMock(local.id);
	const bundle = await bundleOf(key, local);
	const mine = await readBundle(bundle);
	const changed = !unchanged(mine, local);

	// A proposal this copy held that was decided meanwhile: the copy follows the versions again.
	let held = local.proposal;
	if (held !== undefined) {
		const p = m.proposals.find((x) => x.n === held);
		if (!p || p.state === 'accepted' || p.state === 'discarded') {
			console.log(
				p?.state === 'accepted'
					? `proposal ${held} was accepted as version ${p.acceptedAs}`
					: `proposal ${held} was discarded: its changes stay in ${target} as local changes`,
			);
			held = undefined;
		}
	}

	if (proposal !== undefined) {
		const p = undecided(proposalOf(m, proposal));
		if (changed && held !== proposal) {
			throw new Error(
				`${target} has local changes: push or propose them first, or pull proposal` +
					` ${proposal} into another folder`,
			);
		}
		const theirs = await fetchSnapshot(m.id, 'proposals', p.n, p.files);
		// Untouched here and in conflict on the server: the copy gets the proposal merged with the
		// latest version, markers and all, as a fresh pull does.
		if (p.state === 'conflict' && !changed) {
			const merged = await mergeConflicted(m, p, theirs);
			const entry = nextEntry(bundle, merged.files.has(p.entry) ? p : merged.top);
			const next = { id: m.id, base: merged.top.n, proposal: p.n, rev: p.rev, entry };
			const out = await sync(key, bundle, null, merged.files, { mine: '', theirs: '' }, next);
			// What the copy counts its changes from is the latest version, not the merged files.
			await saveLocal(key, { ...next, files: hashes(merged.theirs) });
			console.log(`${target} holds proposal ${p.n} by ${person(p.by)}, made on version ${p.base}`);
			report(out, `proposal ${p.n}`, '');
			return conflictNext(target, p, merged.top.n, merged.conflicts);
		}
		const base = changed
			? await fetchSnapshot(m.id, 'versions', local.base, versionOf(m, local.base).files)
			: null;
		const next = { id: m.id, base: p.base, proposal: p.n, rev: p.rev, entry: nextEntry(bundle, p) };
		const out = await sync(
			key,
			bundle,
			base,
			theirs,
			{ mine: 'local', theirs: `proposal ${p.n}` },
			next,
		);
		console.log(`${target} holds proposal ${p.n} by ${person(p.by)}, made on version ${p.base}`);
		report(
			out,
			`proposal ${p.n}`,
			`update the proposal: shard push ${quote(target)} --propose ${p.n}`,
		);
		if (p.state === 'conflict') {
			console.log(
				`  it is in conflict with version ${m.version}: "shard push ${quote(target)} --propose ${p.n}"` +
					' merges it here and shows what to resolve',
			);
		}
		if (out.conflicts.length > 0) process.exitCode = EXIT_CONFLICTS;
		return;
	}

	const top = versionOf(m, m.version);
	if (local.base === top.n) {
		if (held !== local.proposal)
			await saveLocal(key, { ...local, proposal: undefined, rev: undefined });
		const holds = held !== undefined ? `, holding proposal ${held}` : '';
		return console.log(
			`${target} is at version ${top.n}, the latest${holds}${changed ? ', with local changes' : ''}`,
		);
	}
	console.log(`since version ${local.base}:`);
	console.log(formatSince(sinceOf(m, local.base)));
	const theirs = await fetchSnapshot(m.id, 'versions', top.n, top.files);
	// Untouched since the last sync, and holding a version: it simply becomes the latest one.
	const forward = !changed && local.proposal === undefined;
	const base = forward
		? null
		: await fetchSnapshot(m.id, 'versions', local.base, versionOf(m, local.base).files);
	const next = {
		id: m.id,
		base: top.n,
		...(held !== undefined ? { proposal: held, rev: local.rev } : {}),
		entry: nextEntry(bundle, top),
	};
	const out = await sync(
		key,
		bundle,
		base,
		theirs,
		{ mine: 'local', theirs: `version ${top.n}` },
		next,
	);
	const someoneElse = top.by !== undefined && top.by !== (await me()).name;
	const then =
		held !== undefined
			? `update the proposal: shard push ${quote(target)} --propose ${held}`
			: someoneElse
				? `propose it: shard push ${quote(target)} --propose`
				: `push it: shard push ${quote(target)} (or --propose)`;
	console.log(
		forward || out.even
			? `${target} is now at version ${top.n}`
			: `version ${top.n} merged into ${target}${out.conflicts.length === 0 ? ', cleanly: your changes are kept' : ''}`,
	);
	report(out, `version ${top.n}`, then);
	if (out.conflicts.length > 0) process.exitCode = EXIT_CONFLICTS;
}

// A pulled folder follows the page its shard opens on; a single page keeps its own.
function nextEntry(bundle: Bundle, snapshot: { entry: string }): string {
	return bundle.dir ? snapshot.entry : bundle.entry;
}

async function proposals(target: string) {
	const m = await getMock(await resolveId(target));
	console.log(`${m.url}, version ${m.version}`);
	console.log(formatProposals(m.proposals ?? []));
}

async function accept(target: string, n: number) {
	const id = await resolveId(target);
	const res = await api('POST', `/mocks/${id}/proposals/${n}/accept`);
	const { version, proposal } = (await res.json()) as { version: VersionInfo; proposal: Proposal };
	const m = await getMock(id);
	console.log(
		`proposal ${n} by ${person(proposal.by)} is version ${version.n}, served at ${m.url}`,
	);
	if (proposal.resolves.length > 0) {
		console.log(`  resolved ${proposal.resolves.map((t) => `#${t}`).join(', ')}`);
	}
	reportConflicts(m);
	// A copy here that holds exactly this proposal now holds that version.
	const { registry, bases } = await readState();
	for (const [key, local] of Object.entries(bases)) {
		if (registry[key] !== id || local.proposal !== n || local.rev !== proposal.rev) continue;
		await saveLocal(key, { ...local, base: version.n, proposal: undefined, rev: undefined });
	}
}

async function discard(target: string, n: number, reason: string | undefined) {
	const id = await resolveId(target);
	await api('POST', `/mocks/${id}/proposals/${n}/discard`, reason ? { reason } : {});
	console.log(`proposal ${n} discarded; the threads it answered stay open`);
}

interface Reviewer {
	id: string;
	name: string;
	role: 'owner' | 'reviewer';
	created_at: string;
	revoked_at: string | null;
}

async function comments(
	target: string,
	arg: string | undefined,
	all: boolean,
	only: number | undefined,
) {
	const id = await resolveId(target);
	if (arg === 'on' || arg === 'off') {
		const res = await api('PATCH', `/mocks/${id}`, { comments: arg === 'on' });
		return console.log(describe((await res.json()) as Mock));
	}
	if (arg !== undefined) {
		throw new Error('usage: shard comments <id|path> [on|off] [--all] [--proposal n]');
	}
	const mock = await getMock(id).catch(async (e: unknown) => {
		if (!(e instanceof ApiError) || e.status !== 404) throw e;
		// A board's threads, under the same command: its id has a shard's shape.
		const b = await boardApi<Board>('GET', `/boards/${id}`).catch(() => null);
		if (!b) throw e;
		const [{ marks }, { comments }] = await Promise.all([
			boardApi<{ marks: BoardMark[] }>('GET', `/boards/${id}/marks`),
			boardApi<{ comments: Comment[] }>('GET', `/boards/${id}/comments`),
		]);
		const lines = boardThreads(b, marks, comments, all);
		console.log(
			[`# ${b.title}`, b.url, '', ...(lines.length > 0 ? lines : ['no open threads'])].join('\n'),
		);
		return null;
	});
	if (!mock) return;
	if (only !== undefined) proposalOf(mock, only);
	const { comments: list } = (await (await api('GET', `/mocks/${id}/comments`)).json()) as {
		comments: Comment[];
	};
	if (!mock.comments && list.length === 0) {
		return console.log('comments are off: "shard comments <id|path> on" or "shard invite"');
	}
	// A member reading the threads of a shard whose latest version is someone else's is pointed
	// at a proposal: a push would put the fix in front of the client before the team saw it.
	const by = mock.versions.find((v) => v.n === mock.version)?.by;
	const who = await me();
	const propose = who.role === 'member' && by !== undefined && by !== who.name;
	console.log(
		formatComments(mock.url, mock.version, list, all, {
			proposals: mock.proposals ?? [],
			only,
			propose,
		}),
	);
}

/** The guests of a shard or a board: where the API keeps them, and the list. */
async function guests(target: string): Promise<{ path: string; list: Reviewer[] }> {
	const file = existsSync(target) && !(await registered(target));
	const id = file ? await resolveBoard(target) : await resolveId(target);
	const read = async (path: string) => ({
		path,
		list: ((await (await api('GET', path)).json()) as { reviewers: Reviewer[] }).reviewers,
	});
	if (file) return read(`/boards/${id}/reviewers`);
	return read(`/mocks/${id}/reviewers`).catch((e: unknown) => {
		// A board's id has a shard's shape: what is not a shard is looked for among the boards.
		if (!(e instanceof ApiError) || e.status !== 404) throw e;
		return read(`/boards/${id}/reviewers`);
	});
}

async function invite(target: string, name: string, values: Record<string, unknown>) {
	const { path } = await guests(target);
	const res = await api('POST', path, { name });
	const { url } = (await res.json()) as { url: string };
	console.log(`${url}\n  personal link of "${name}": whoever opens it comments as ${name}`);
	offerCopy(url, values);
}

async function revoke(target: string, name: string) {
	const { path, list } = await guests(target);
	const match = list.filter(
		(r) => r.role === 'reviewer' && !r.revoked_at && r.name.toLowerCase() === name.toLowerCase(),
	);
	if (match.length === 0) throw new Error(`no active personal link named "${name}"`);
	for (const r of match) await api('DELETE', `${path}/${r.id}`);
	console.log(`the link of "${name}" can no longer write; its comments stay`);
}

// The browser gets its member key through a one-time invite in the link: the review page uses it
// and swaps out the key that browser held before, so opening again leaves nothing behind. The
// owner's first invite also gives them a member record, named after git's user.name.
async function open(target: string) {
	const id = await resolveId(target);
	const mock = (await (await api('GET', `/mocks/${id}`)).json()) as Mock;
	const res = await api('POST', '/team/me/invites', { name: ownerName() });
	const { code } = (await res.json()) as { code: string };
	const url = `${mock.url}#i=${code}`;
	// Asked after the invite: the owner's first one is what gives them a name.
	const { name } = await me();
	if (process.platform === 'darwin') {
		execFileSync('open', [url]);
		console.log(`opened ${mock.url} as ${person(name)}`);
	} else {
		// The invite in it signs the browser in once: a link for this person only, not to share.
		console.log(`${url}\n  opens the shard as ${person(name)}, once: do not share it`);
	}
}

interface Member {
	id: string;
	name: string;
	role: 'owner' | 'member';
	created_at: string;
	devices: number;
}

async function team(sub: string | undefined, name: string | undefined) {
	const members = async () =>
		((await (await api('GET', '/team')).json()) as { members: Member[] }).members;
	const byName = async (n: string) => {
		const found = (await members()).find((m) => m.name.toLowerCase() === n.toLowerCase());
		if (!found) throw new Error(`no member named "${n}"`);
		return found;
	};
	// An invite is a credential: it is printed, never put on the clipboard.
	const printInvite = (who: string, invite: { url: string; expiresAt: string }) => {
		console.log(
			`${invite.url}\n  one-time invite for ${who}, valid until ${formatDate(invite.expiresAt)}:` +
				` open it in a browser, or paste it into "shard login"`,
		);
	};

	if (sub === undefined || sub === 'ls') {
		const list = await members();
		if (list.length === 0) return console.log('no members yet: "shard team add <name>"');
		return console.log(
			list
				.map(
					(m) =>
						`${m.name}${m.role === 'owner' ? ' (owner)' : ''}  ${count(m.devices, 'device')}` +
						`, since ${formatDate(m.created_at)}`,
				)
				.join('\n'),
		);
	}
	if (sub === 'add') {
		if (!name) throw new Error('usage: shard team add <name>');
		const res = await api('POST', '/team', { name });
		return printInvite(name, (await res.json()) as { url: string; expiresAt: string });
	}
	if (sub === 'link') {
		const target = name ? (await byName(name)).id : 'me';
		const res = await api('POST', `/team/${target}/invites`, { name: ownerName() });
		return printInvite(name ?? 'you', (await res.json()) as { url: string; expiresAt: string });
	}
	if (sub === 'rm') {
		if (!name) throw new Error('usage: shard team rm <name>');
		await api('DELETE', `/team/${(await byName(name)).id}`);
		return console.log(`${name} is out of the team: their keys stop, their comments stay`);
	}
	throw new Error('usage: shard team [ls | add <name> | link [<name>] | rm <name>]');
}

// The name the owner gets when the server first needs one and `shard login --name` never gave
// it: git's user.name, or nothing, and the server keeps "owner".
function ownerName(): string | undefined {
	try {
		const name = execFileSync('git', ['config', 'user.name'], {
			stdio: ['ignore', 'pipe', 'ignore'],
		})
			.toString()
			.trim();
		return name || undefined;
	} catch {
		return undefined;
	}
}

// The server comes from --url, then WEBSHARD_URL, then the one already saved: a fresh install
// has no default host, so a token is never sent to a server nobody chose.
async function login(given: string | undefined, name: string | undefined) {
	const saved = await readJsonFile<{ url?: string; token?: string }>(CONFIG_FILE, {});
	const url = (given ?? process.env.WEBSHARD_URL ?? saved.url)?.replace(/\/$/, '') ?? '';
	if (url && !/^https?:\/\//.test(url)) throw new Error(`not a URL: ${url}`);
	// Naming yourself again needs no token: the one saved is used.
	const keep = name !== undefined && Boolean(saved.url && saved.token) && given === undefined;
	if (process.stdin.isTTY) {
		process.stderr.write(
			keep
				? 'token or invite link, then Ctrl-D (Ctrl-D alone keeps the saved one): '
				: 'token or invite link, then Ctrl-D: ',
		);
	}
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
	let token = Buffer.concat(chunks).toString('utf8').trim();
	if (!token && keep) return nameMe(name);
	if (!token) {
		throw new Error(
			"nothing on stdin: pipe the owner's token or a team invite link into it, for example" +
				' "pbpaste | shard login --url https://your-host", or run it alone and paste, then Ctrl-D',
		);
	}

	// An invite is exchanged for a key of this machine's own; the invite is then spent.
	const invite = parseInvite(token);
	let server = url;
	if (!invite && !server) throw new Error('no server: run "shard login --url https://your-host"');
	if (invite) {
		if (invite.origin && given === undefined) server = invite.origin;
		const res = await fetch(`${server}/_c/join`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ code: invite.code, device: 'cli' }),
		});
		const body = (await res.json()) as { key?: string; error?: string; member?: { name: string } };
		if (!res.ok || !body.key) throw new Error(`invite not accepted: ${body.error ?? res.status}`);
		token = body.key;
	}
	if (!server) throw new Error('no server: paste the whole invite link, or pass --url');
	await writePrivate(CONFIG_FILE, { url: server, token });
	await api('GET', '/mocks');
	console.log(`saved in ${CONFIG_FILE}, ${server} accepts the key`);
	await nameMe(name);
}

// The owner's token carries no name: until the owner has one, every version, reply and entry of
// the log reads "owner", which guests see too. The first name given sticks.
async function nameMe(given: string | undefined): Promise<void> {
	const who = await me();
	if (who.role !== 'owner' || who.name !== 'owner') {
		if (given !== undefined && given.trim() !== who.name) {
			console.log(`you are ${who.name}: the name was set before, and stays`);
		} else console.log(`you are ${who.name}`);
		return;
	}
	const name = given ?? ownerName();
	if (!name) {
		console.log(
			'you are "owner" to the team and to guests: name yourself with' +
				' shard login --name "Your name"',
		);
		return;
	}
	const res = await api('POST', '/me', { name });
	console.log(`you are ${((await res.json()) as { name: string }).name}`);
}

/** A board file pushed: the board it made and the revision last read of it. */
interface BoardRef {
	id: string;
	rev: number;
}

const readBoards = () => readJsonFile<Record<string, BoardRef>>(BOARDS_FILE, {});

// A 400 from the board routes is a layout the server cannot honor: its message is the whole
// story for whoever composed it, so it is printed alone.
async function boardApi<T>(method: string, path: string, body?: object): Promise<T> {
	try {
		const res = await api(method, path, body);
		return (res.status === 204 ? undefined : await res.json()) as T;
	} catch (e) {
		if (e instanceof ApiError && e.status === 400 && typeof e.body.error === 'string') {
			throw new Error(e.body.error);
		}
		throw e;
	}
}

async function getBoard(id: string): Promise<Board> {
	try {
		return await boardApi<Board>('GET', `/boards/${id}`);
	} catch (e) {
		if (e instanceof ApiError && e.status === 404) throw new Error(`no board ${id}`);
		throw e;
	}
}

const changed = (board: string, file: string) =>
	`the board changed since you read it: shard board pull ${quote(board)} ${quote(file)} to get it,` +
	' or --force to replace it';

/** The board a board file pushed, a link or an id names. */
async function resolveBoard(target: string): Promise<string> {
	if (existsSync(target)) {
		const known = (await readBoards())[await realpath(target)];
		if (!known)
			throw new Error(`${target} was never pushed as a board: shard board push ${target}`);
		return known.id;
	}
	const link = parseShardLink(target);
	if (link) return link.id;
	throw new Error(`${target} is neither a board file pushed nor a board link or id`);
}

/** The shard a path pushed (relative to `from`), a link or an id names, and a link's proposal. */
async function shardRef(
	target: string,
	from = process.cwd(),
): Promise<{ id: string; proposal: number | null }> {
	const full = resolve(from, target);
	if (existsSync(full)) {
		const found = await registered(full);
		if (!found) throw new Error(`${target} was never pushed or pulled: shard push ${target}`);
		return { id: found.id, proposal: null };
	}
	const link = parseShardLink(target);
	if (link) return link;
	throw new Error(`${target} is neither a pushed file nor a shard link or id`);
}

function printBoard(b: Board, values: Record<string, unknown>): void {
	console.log(describeBoard(b));
	if (!b.live) console.warn('  not served: it was removed or has expired');
	offerCopy(b.url, values);
}

// `board push`: the layout of a JSON file, as a new board or over the one that file made, named
// with the revision last read so a change someone made meanwhile is never overwritten unseen.
async function boardPush(file: string, values: Record<string, unknown>) {
	if (!existsSync(file)) throw new Error(`${file} does not exist`);
	const key = await realpath(file);
	let raw: unknown;
	try {
		raw = JSON.parse(await readFile(key, 'utf8'));
	} catch (e) {
		throw new Error(`${file} is not JSON: ${e instanceof Error ? e.message : String(e)}`);
	}
	// A first pass names the shards; each is resolved once, then the layout is built with them.
	const names = new Set<string>();
	resolveFrames(raw, (s) => {
		names.add(s);
		return { id: s, proposal: null };
	});
	const refs = new Map<string, { id: string; proposal: number | null }>();
	for (const name of names) refs.set(name, await shardRef(name, dirname(key)));
	const { rev: _ignored, notes, ...layout } = resolveFrames(raw, (s) => refs.get(s)!);
	const ttl = values.ttl === undefined ? undefined : parseDuration(values.ttl as string);

	const boards = await readBoards();
	const known = values.new ? undefined : boards[key];
	let board: Board | undefined;
	if (known) {
		// Notes are annotations of the board once it exists: a file brings them only to a new one.
		if (notes && notes.length > 0) {
			console.warn(
				'the notes of the file were left out: an existing board takes notes with "shard board note"',
			);
		}
		try {
			board = await boardApi<Board>(
				'PUT',
				`/boards/${known.id}`,
				values.force ? layout : { ...layout, rev: known.rev },
			);
		} catch (e) {
			if (e instanceof ApiError && e.status === 409) throw new Error(changed(known.id, file));
			if (e instanceof ApiError && e.status === 404) {
				console.warn('the previous board was deleted: this push makes a new one');
			} else {
				const now = await getBoard(known.id).catch(() => null);
				if (now?.deletedAt) {
					throw new Error(
						`the board of ${file} was removed: "shard board restore ${file}" serves it again,` +
							' --new gives the file a new board',
					);
				}
				throw e;
			}
		}
		if (board && ttl !== undefined) {
			board = await boardApi<Board>('PATCH', `/boards/${board.id}`, { ttl });
		}
	}
	board ??= await boardApi<Board>('POST', '/boards', {
		...layout,
		...(notes ? { notes } : {}),
		...(ttl !== undefined ? { ttl } : {}),
	});
	boards[key] = { id: board.id, rev: board.rev };
	await writePrivate(BOARDS_FILE, boards);
	printBoard(board, values);
}

// `board new`: the quick board, one section of the shards named, built by `quickBoard`.
async function boardNew(title: string, targets: string[], values: Record<string, unknown>) {
	const at = ((values.at as string[] | undefined) ?? []).map(parseSize);
	const shards: QuickShard[] = [];
	for (const target of targets) {
		const ref = await shardRef(target);
		const m = values.proposals || values.pages ? await getMock(ref.id) : undefined;
		const open = (m?.proposals ?? []).filter((p) => p.state === 'open' || p.state === 'conflict');
		if (values.proposals && open.length === 0) console.warn(`${target} has no open proposals`);
		shards.push({
			id: ref.id,
			proposal: ref.proposal,
			open: open.map((p) => ({ n: p.n })),
			pages: m && values.pages ? await pagesInOrder(m) : [],
		});
	}
	if (values.proposals && shards.some((s) => s.open.length > 0)) {
		console.warn('proposals are seen by the team only: guests will not see those frames');
	}
	const layout = quickBoard(title, shards, {
		at,
		proposals: Boolean(values.proposals),
		pages: Boolean(values.pages),
		section: values.section as string | undefined,
		order: Boolean(values.order),
	});
	const ttl = values.ttl === undefined ? undefined : parseDuration(values.ttl as string);
	const board = await boardApi<Board>('POST', '/boards', {
		...layout,
		...(ttl !== undefined ? { ttl } : {}),
	});
	printBoard(board, values);
}

// The pages of the latest version in the order a visitor meets them from the entry: each page is
// read for its links, so the frames of a flow come out in the flow's order.
async function pagesInOrder(m: Mock): Promise<string[]> {
	const top = versionOf(m, m.version);
	const pages = top.files.filter((f) => /\.html?$/i.test(f));
	const html = await fetchSnapshot(m.id, 'versions', top.n, pages);
	const links = new Map<string, string[]>();
	const text = new TextDecoder();
	for (const [page, bytes] of html) links.set(page, pageLinks(page, text.decode(bytes), top.files));
	return boardPages(top.entry, top.files, links);
}

// `board add`: read, append, write with the revision read. A change that lands in between is
// someone else's append or edit: the frame is added again on top of it, a few times at most.
async function boardAdd(
	target: string,
	shard: string,
	frame: Omit<FrameInput, 'shard'>,
	section?: string,
) {
	const id = await resolveBoard(target);
	const ref = await shardRef(shard);
	const pinned = frame.version !== undefined || frame.proposal !== undefined;
	const added: FrameInput = {
		shard: ref.id,
		...(!pinned && ref.proposal !== null ? { proposal: ref.proposal } : {}),
		...frame,
	};
	for (let attempt = 1; ; attempt++) {
		const before = await getBoard(id);
		if (before.deletedAt) throw new Error(`the board was removed: shard board restore ${target}`);
		const layout: BoardInput = addFrame(boardInput(before), added, section);
		try {
			const next = await boardApi<Board>('PUT', `/boards/${id}`, layout);
			const known = new Set(before.frames.map((f) => f.id));
			const f = next.frames.find((x) => !known.has(x.id));
			const s = next.sections.find((x) => x.id === f?.section);
			console.log(describeBoard(next));
			console.log(
				`  added ${f?.id}, ${f?.w}x${f?.h}, to ${s?.title ? `"${s.title}"` : '(untitled section)'}`,
			);
			return;
		} catch (e) {
			if (!(e instanceof ApiError) || e.status !== 409) throw e;
			if (attempt === 3) {
				throw new Error(`the board kept changing while the frame was added: try again`);
			}
		}
	}
}

async function boardShow(target: string) {
	const id = await resolveBoard(target);
	const b = await getBoard(id);
	const shards: Record<string, BoardShard> = {};
	for (const shard of new Set(b.frames.map((f) => f.shard))) {
		try {
			const m = await getMock(shard);
			const state = m.deletedAt ? 'removed' : m.live ? 'live' : 'expired';
			shards[shard] = { label: m.label, url: m.url, state };
		} catch (e) {
			if (!(e instanceof ApiError) || e.status !== 404) throw e;
		}
	}
	const [{ marks }, { comments }] = await Promise.all([
		boardApi<{ marks: BoardMark[] }>('GET', `/boards/${id}/marks`),
		boardApi<{ comments: Comment[] }>('GET', `/boards/${id}/comments`),
	]);
	// Only reading. A board file goes over the board from the revision it was pushed or pulled
	// at: showing the board must not make a stale file look current.
	console.log(formatBoard(b, shards, marks, comments));
}

// `board pull`: the layout as a composer writes it, into a file that `board push` takes back,
// with the revision read recorded so a push over a later change is refused.
async function boardPull(target: string, file: string | undefined) {
	const id = await resolveBoard(target);
	const b = await getBoard(id);
	const boards = await readBoards();
	const mine = Object.keys(boards).filter((k) => boards[k].id === id && existsSync(k));
	const out = resolve(file ?? (mine.length === 1 ? mine[0] : `${folderName(b.title, id)}.json`));
	if (existsSync(out)) {
		const real = await realpath(out);
		if (boards[real]?.id !== id) {
			throw new Error(`${out} exists and is not a file of this board: pass another name`);
		}
	}
	// The ids of the server's layout stay, so the order keeps pointing at its frames; the revision
	// lives in the CLI's records, not in the file. Notes stay on the board, apart from the layout.
	const { rev: _rev, ...layout } = boardInput(b);
	await writeFile(out, JSON.stringify(layout, null, '\t') + '\n');
	boards[await realpath(out)] = { id, rev: b.rev };
	await writePrivate(BOARDS_FILE, boards);
	const shown = relative(process.cwd(), out) || out;
	console.log(`rev ${b.rev} of ${b.url} in ${shown}`);
	console.log(`  change it, then: shard board push ${quote(shown)}`);
}

async function board(sub: string | undefined, args: string[], values: Record<string, unknown>) {
	const need = (n: number) => {
		if (args.length !== n) throw new Error(`usage: see "shard --help"`);
	};
	const number = (value: unknown, what: string) => {
		if (value === undefined) return undefined;
		if (typeof value !== 'string' || !/^[1-9]\d{0,8}$/.test(value)) {
			throw new Error(`${what} must be a number, not "${String(value)}"`);
		}
		return Number(value);
	};
	switch (sub) {
		case 'new':
			if (args.length < 2) throw new Error('usage: shard board new "<title>" <shard>...');
			return boardNew(args[0], args.slice(1), values);
		case 'push':
			need(1);
			return boardPush(args[0], values);
		case 'add': {
			need(2);
			const at = (values.at as string[] | undefined) ?? [];
			if (at.length > 1) throw new Error('board add takes one --at');
			const version = number(values.version, '--version');
			const proposal = number(values.proposal, '--proposal');
			if (version !== undefined && proposal !== undefined) {
				throw new Error('--version or --proposal, not both');
			}
			const size = at.length === 1 ? parseSize(at[0]) : undefined;
			return boardAdd(
				args[0],
				args[1],
				{
					...(values.page !== undefined ? { page: values.page as string } : {}),
					...(version !== undefined ? { version } : {}),
					...(proposal !== undefined ? { proposal } : {}),
					...(size ? { width: size.width, ...(size.height ? { height: size.height } : {}) } : {}),
					...(values.title !== undefined ? { title: values.title as string } : {}),
				},
				values.section as string | undefined,
			);
		}
		case 'show':
			need(1);
			return boardShow(args[0]);
		case 'note': {
			need(2);
			const id = await resolveBoard(args[0]);
			const near = values.near as string | undefined;
			const b = await getBoard(id);
			const f = near === undefined ? undefined : b.frames.find((x) => x.id === near);
			if (near !== undefined && !f)
				throw new Error(`the board has no frame ${near}: shard board show lists them`);
			const bottom = Math.max(0, ...b.frames.map((x) => x.y + x.h));
			const mark = await boardApi<BoardMark>('POST', `/boards/${id}/marks`, {
				kind: 'note',
				data: { text: args[1] },
				...(f ? { on: f.id, x: 0, y: f.h + 32 } : { x: 80, y: bottom + 120 }),
			});
			return console.log(`note ${mark.id}${f ? ` under ${f.id}` : ''} on ${b.url}`);
		}
		case 'pull':
			if (args.length < 1 || args.length > 2)
				throw new Error('usage: shard board pull <board> [file.json]');
			return boardPull(args[0], args[1]);
		case 'ls': {
			need(0);
			const { boards } = await boardApi<{ boards: Board[] }>(
				'GET',
				`/boards${values.all ? '?all=1' : ''}`,
			);
			if (boards.length === 0) return console.log('no boards');
			return console.log(boards.map(describeBoard).join('\n'));
		}
		case 'title': {
			need(2);
			const id = await resolveBoard(args[0]);
			return console.log(
				describeBoard(await boardApi<Board>('PATCH', `/boards/${id}`, { title: args[1] })),
			);
		}
		case 'rm': {
			need(1);
			const id = await resolveBoard(args[0]);
			if (values.purge) {
				const b = await getBoard(id);
				await confirm(`delete the board "${b.title}" (${id}) for good`, values);
				await boardApi('DELETE', `/boards/${id}?purge=1`);
				const boards = await readBoards();
				for (const k of Object.keys(boards)) if (boards[k].id === id) delete boards[k];
				await writePrivate(BOARDS_FILE, boards);
				return console.log(`${id} deleted for good`);
			}
			return console.log(describeBoard(await boardApi<Board>('DELETE', `/boards/${id}`)));
		}
		case 'restore': {
			need(1);
			const id = await resolveBoard(args[0]);
			return console.log(
				describeBoard(await boardApi<Board>('PATCH', `/boards/${id}`, { restore: true })),
			);
		}
		default:
			throw new Error(
				'usage: shard board new|push|pull|add|show|ls|title|rm|restore, see "shard --help"',
			);
	}
}

async function main() {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			ttl: { type: 'string' },
			url: { type: 'string' },
			label: { type: 'string' },
			new: { type: 'boolean' },
			'no-copy': { type: 'boolean' },
			with: { type: 'string', multiple: true },
			all: { type: 'boolean' },
			purge: { type: 'boolean' },
			comments: { type: 'boolean' },
			limit: { type: 'string' },
			message: { type: 'string', short: 'm' },
			resolves: { type: 'string' },
			force: { type: 'boolean' },
			publish: { type: 'boolean' },
			yes: { type: 'boolean' },
			name: { type: 'string' },
			// `--propose` alone creates a proposal; the number after it, a positional, names one.
			propose: { type: 'boolean' },
			proposal: { type: 'string' },
			// Boards.
			at: { type: 'string', multiple: true },
			proposals: { type: 'boolean' },
			pages: { type: 'boolean' },
			section: { type: 'string' },
			near: { type: 'string' },
			order: { type: 'boolean' },
			page: { type: 'string' },
			version: { type: 'string' },
			title: { type: 'string' },
			help: { type: 'boolean', short: 'h' },
		},
	});
	const [command, ...args] = positionals;
	const need = (n: number) => {
		if (args.length !== n) throw new Error(`usage: see "shard --help"`);
	};
	const number = (value: string | undefined, what: string) => {
		if (value === undefined) return undefined;
		if (!/^[1-9]\d{0,8}$/.test(value)) throw new Error(`${what} must be a number, not "${value}"`);
		return Number(value);
	};
	if (!command || values.help) return console.log(HELP);
	if (command === 'board') return board(args[0], args.slice(1), values);
	const proposal = number(values.proposal as string | undefined, '--proposal');
	switch (command) {
		case 'push': {
			if (values.propose && args.length === 2) {
				// The proposal's number, or `new`, may come before or after the path.
				// The other word must be the path: a folder named `new` or `2` here is still the path.
				const which = /^([1-9]\d{0,8}|new)$/;
				const i = args.findIndex((a, k) => which.test(a) && existsSync(args[1 - k]));
				if (i < 0) throw new Error('usage: shard push <path> --propose [n|new]');
				return push(args[1 - i], values, args[i] === 'new' ? 'new' : Number(args[i]));
			}
			need(1);
			return push(args[0], values);
		}
		case 'pull':
			if (args.length < 1 || args.length > 2) throw new Error('usage: see "shard --help"');
			return pull(args[0], args[1], proposal);
		case 'proposals':
			need(1);
			return proposals(args[0]);
		case 'accept':
			need(2);
			return accept(args[0], number(args[1], 'the proposal')!);
		case 'discard':
			need(2);
			return discard(args[0], number(args[1], 'the proposal')!, values.message as string);
		case 'ls': {
			need(0);
			const { mocks } = (await (
				await api('GET', `/mocks${values.all ? '?all=1' : ''}`)
			).json()) as {
				mocks: Mock[];
			};
			if (mocks.length === 0) return console.log('no shards');
			return console.log(mocks.map(describe).join('\n'));
		}
		case 'info': {
			need(1);
			const m = await getMock(await resolveId(args[0]));
			console.log(describe(m));
			if (m.openProposals > 0) console.log(`  proposals waiting: "shard proposals ${args[0]}"`);
			return;
		}
		case 'versions': {
			need(1);
			const m = await getMock(await resolveId(args[0]));
			return console.log(formatVersions(m.url, m.version, m.versions));
		}
		case 'ttl': {
			need(2);
			const ttl = parseDuration(args[1]);
			const res = await api('PATCH', `/mocks/${await resolveId(args[0])}`, { ttl });
			return console.log(describe((await res.json()) as Mock));
		}
		case 'rm': {
			need(1);
			const id = await resolveId(args[0]);
			if (values.purge) {
				const m = await getMock(id);
				const what = m.label ? `"${shardName(m.label)}" (${id})` : id;
				await confirm(`delete the shard ${what} for good, with its versions and comments`, values);
				await api('DELETE', `/mocks/${id}?purge=1`);
				const registry = await readJsonFile<Record<string, string>>(REGISTRY_FILE, {});
				for (const [path, known] of Object.entries(registry)) {
					if (known !== id) continue;
					delete registry[path];
					await forget(path);
				}
				await writePrivate(REGISTRY_FILE, registry);
				return console.log(`${id} deleted for good`);
			}
			return console.log(describe((await (await api('DELETE', `/mocks/${id}`)).json()) as Mock));
		}
		case 'restore': {
			need(1);
			const res = await api('PATCH', `/mocks/${await resolveId(args[0])}`, { restore: true });
			return console.log(describe((await res.json()) as Mock));
		}
		case 'comments':
			if (args.length < 1 || args.length > 2) throw new Error('usage: see "shard --help"');
			return comments(args[0], args[1], Boolean(values.all), proposal);
		case 'invite':
			need(2);
			return invite(args[0], args[1], values);
		case 'reviewers': {
			need(1);
			const { list } = await guests(args[0]);
			if (list.length === 0) return console.log('no personal links');
			return console.log(
				list
					.map(
						(r) =>
							`${r.name}${r.role === 'owner' ? ' (owner)' : ''}  ${formatDate(r.created_at)}` +
							(r.revoked_at ? `, revoked ${formatDate(r.revoked_at)}` : ''),
					)
					.join('\n'),
			);
		}
		case 'revoke':
			need(2);
			return revoke(args[0], args[1]);
		case 'open':
			need(1);
			return open(args[0]);
		case 'reply': {
			need(2);
			if (!values.message) throw new Error('usage: shard reply <id|path> <n> -m "..."');
			const id = await resolveId(args[0]);
			const body = { body: values.message, name: ownerName() };
			await api('POST', `/mocks/${id}/comments/${args[1]}/replies`, body).catch(
				async (e: unknown) => {
					// A board's thread: the same number, on the board.
					if (!(e instanceof ApiError) || e.status !== 404) throw e;
					await boardApi('POST', `/boards/${id}/comments/${args[1]}/replies`, body);
				},
			);
			return console.log(`replied to #${args[1]}`);
		}
		case 'team':
			if (args.length > 2) throw new Error('usage: see "shard --help"');
			return team(args[0], args[1]);
		case 'log': {
			if (args.length > 1) throw new Error('usage: see "shard --help"');
			const query = new URLSearchParams({ limit: String(values.limit ?? 30) });
			if (args[0]) query.set('mock', await resolveId(args[0]));
			const { activity } = (await (await api('GET', `/activity?${query}`)).json()) as {
				activity: Activity[];
			};
			return console.log(formatActivity(activity));
		}
		case 'login':
			need(0);
			return login(values.url as string | undefined, values.name as string | undefined);
		default:
			throw new Error(`unknown command "${command}": see "shard --help"`);
	}
}

main().catch((e: unknown) => {
	// A refusal the server explains (a 4xx with a message) is printed as the server says it; the
	// method, path and status stay for what it does not explain.
	const message =
		e instanceof ApiError && e.status < 500 && typeof e.body.error === 'string'
			? e.body.error
			: e instanceof Error
				? e.message
				: String(e);
	console.error(`shard: ${message}`);
	process.exit(1);
});
