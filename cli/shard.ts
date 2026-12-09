#!/usr/bin/env node
// shard: publishes HTML pages to webshard and manages them. Runs on Node's type stripping, no build.

import { execFileSync } from 'node:child_process';
import { existsSync, renameSync } from 'node:fs';
import { chmod, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import {
	type Activity,
	type Comment,
	count,
	formatActivity,
	formatComments,
	formatDate,
	localRefs,
	parseDuration,
	parseInvite,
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
const ID_PATTERN = /^[0-9A-Za-z]{22}$/;

const HELP = `shard - self-hosted artifacts for any HTML, on webshard

  shard push <file.html|dir> [--ttl 30d|none] [--label text] [--with path]... [--new] [--no-copy]
            [--comments] [-m "what changed"] [--resolves 1,2]
      Uploads a shard as a new version and prints its link. A file already pushed goes back to
      the same link; --new gives it a fresh one. A single HTML file brings along the relative
      files it uses. --with adds files or folders the page loads from JavaScript; they are
      remembered. --comments turns comments on. -m gives the version a message; --resolves
      resolves those threads with the new version and that message.
  shard ls [--all]                 Live shards (--all: also deleted and expired)
  shard info <id|path>             Details of one shard
  shard versions <id|path>         Every version pushed, each with its own link
  shard ttl <id|path> <30d|none>   Sets or clears the expiry, counted from now
  shard rm <id|path> [--purge]     Stops serving it (--purge: deletes the files for good)
  shard restore <id|path>          Serves a removed shard again
  shard comments <id|path> [--all] Open comments as Markdown, for you or an agent (--all: resolved too)
  shard comments <id|path> on|off  Turns the comments overlay on or off
  shard reply <id|path> <n> -m "..."  Answers thread n, as you: why a comment was left out
  shard invite <id|path> <name>    A guest's personal link: comments under that name, verified
  shard reviewers <id|path>        Who has a personal link, revoked ones included
  shard revoke <id|path> <name>    Stops the personal link of that name from writing
  shard open <id|path>             Opens the shard in the browser as yourself, a member of the team
  shard team [ls]                  The team, with the devices of each member
  shard team add <name>            Adds a member and prints their one-time invite (owner)
  shard team link [<name>]         Another one-time invite, for a member or for yourself
  shard team rm <name>             Removes a member: their keys stop, their comments stay (owner)
  shard log [<id|path>] [--limit n] Who did what, newest first
  shard login [--url https://host]  Saves the server and the token, or a team invite (from stdin)

Config: WEBSHARD_URL and WEBSHARD_TOKEN, or ${CONFIG_FILE}.`;

interface Mock {
	id: string;
	url: string;
	label: string;
	comments: boolean;
	version: number;
	versions: { n: number; entry: string; files: string[]; createdAt: string; message?: string }[];
	files: string[];
	createdAt: string;
	updatedAt: string;
	expiresAt: string | null;
	deletedAt: string | null;
	live: boolean;
}

class ApiError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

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
		try {
			message = (JSON.parse(text) as { error?: string }).error ?? text;
		} catch {
			// Not JSON (a Cloudflare error page): the raw text is the message.
		}
		throw new ApiError(res.status, `${method} ${path}: ${res.status} ${message.slice(0, 300)}`);
	}
	return res;
}

interface Bundle {
	files: Map<string, string>; // path inside the mock -> file on disk
	entry: string;
}

// The files of a mock. A directory is taken whole (dotfiles and node_modules aside) and opens
// on its index.html. A single HTML file brings the files it references, its CSS included,
// from anywhere inside its git repository (or its own directory outside one): the upload
// starts from their common directory, so relative links keep working untouched. `extra` adds
// files or directories the page loads in a way no scan can see (a path built in JavaScript).
async function collect(target: string, extra: string[] = []): Promise<Bundle> {
	const info = await stat(target);
	if (info.isDirectory()) {
		const files = new Map<string, string>();
		for (const full of await walkFiles(target)) files.set(toPosix(relative(target, full)), full);
		if (!files.has('index.html')) throw new Error(`${target} has no index.html`);
		return { files, entry: 'index.html' };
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
		return { files, entry: 'index.html' };
	}
	return { files, entry };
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

async function upload(
	bundle: Bundle,
	opts: { ttl?: string; label?: string; message?: string; resolves?: string },
) {
	const form = new FormData();
	for (const [path, full] of bundle.files) {
		form.append(`file:${path}`, new Blob([await readFile(full)]), path);
	}
	form.append('entry', bundle.entry);
	if (opts.label !== undefined) form.append('label', opts.label);
	if (opts.message !== undefined) form.append('message', opts.message);
	if (opts.resolves !== undefined) form.append('resolves', opts.resolves);
	if (opts.ttl !== undefined) {
		const seconds = parseDuration(opts.ttl);
		form.append('ttl', seconds === null ? 'none' : String(seconds));
	}
	return form;
}

async function resolveId(target: string): Promise<string> {
	if (existsSync(target)) {
		const registry = await readJsonFile<Record<string, string>>(REGISTRY_FILE, {});
		const id = registry[await realpath(target)];
		if (!id) throw new Error(`${target} was never pushed`);
		return id;
	}
	if (ID_PATTERN.test(target)) return target;
	throw new Error(`${target} is neither a pushed file nor a shard id`);
}

function describe(m: Mock): string {
	const state = m.deletedAt ? 'removed' : m.live ? 'live' : 'expired';
	return [
		m.url,
		`  ${state}, version ${m.version}, ${count(m.files.length, 'file')}${m.comments ? ', comments on' : ''}` +
			(m.label ? `, "${m.label}"` : ''),
		`  updated ${formatDate(m.updatedAt)}, expires ${formatDate(m.expiresAt)}`,
	].join('\n');
}

function copy(text: string): boolean {
	if (process.platform !== 'darwin') return false;
	try {
		execFileSync('pbcopy', { input: text });
		return true;
	} catch {
		return false;
	}
}

async function push(target: string, values: Record<string, unknown>) {
	if (!existsSync(target)) throw new Error(`${target} does not exist`);
	const key = await realpath(target);
	const withs = await readJsonFile<Record<string, string[]>>(WITH_FILE, {});
	const given = (values.with as string[] | undefined) ?? [];
	for (const p of given) if (!existsSync(p)) throw new Error(`${p} does not exist`);
	const extra =
		given.length > 0 ? await Promise.all(given.map((p) => realpath(p))) : (withs[key] ?? []);
	const bundle = await collect(key, extra);
	if (given.length > 0) {
		withs[key] = extra;
		await writePrivate(WITH_FILE, withs);
	}
	const opts = {
		ttl: values.ttl as string | undefined,
		label: values.label as string | undefined,
		message: values.message as string | undefined,
		resolves: values.resolves as string | undefined,
	};
	const registry = await readJsonFile<Record<string, string>>(REGISTRY_FILE, {});
	const known = values.new ? undefined : registry[key];

	let mock: Mock | undefined;
	if (known) {
		try {
			mock = (await (
				await api('PUT', `/mocks/${known}`, await upload(bundle, opts))
			).json()) as Mock;
		} catch (e) {
			if (!(e instanceof ApiError) || (e.status !== 404 && e.status !== 410)) throw e;
			console.warn('the previous link was removed: this push gets a new one');
		}
	}
	if (!mock) {
		const home = homedir();
		const label = opts.label ?? (isInside(home, key) ? `~/${relative(home, key)}` : key);
		if (opts.resolves) throw new Error('--resolves needs a shard that already has threads');
		mock = (await (
			await api('POST', '/mocks', await upload(bundle, { ...opts, label }))
		).json()) as Mock;
	}
	registry[key] = mock.id;
	await writePrivate(REGISTRY_FILE, registry);
	if (values.comments && !mock.comments) {
		mock = (await (await api('PATCH', `/mocks/${mock.id}`, { comments: true })).json()) as Mock;
	}

	console.log(describe(mock));
	if (!mock.live)
		console.warn('  not served: it has expired, set a new expiry with --ttl or "shard ttl"');
	if (!values['no-copy'] && copy(mock.url)) console.log('  link copied');
}

interface Reviewer {
	id: string;
	name: string;
	role: 'owner' | 'reviewer';
	created_at: string;
	revoked_at: string | null;
}

async function comments(target: string, arg: string | undefined, all: boolean) {
	const id = await resolveId(target);
	if (arg === 'on' || arg === 'off') {
		const res = await api('PATCH', `/mocks/${id}`, { comments: arg === 'on' });
		return console.log(describe((await res.json()) as Mock));
	}
	if (arg !== undefined) throw new Error('usage: shard comments <id|path> [on|off] [--all]');
	const mock = (await (await api('GET', `/mocks/${id}`)).json()) as Mock;
	const { comments: list } = (await (await api('GET', `/mocks/${id}/comments`)).json()) as {
		comments: Comment[];
	};
	if (!mock.comments && list.length === 0) {
		return console.log('comments are off: "shard comments <id|path> on" or "shard invite"');
	}
	console.log(formatComments(mock.url, mock.version, list, all));
}

async function reviewers(id: string): Promise<Reviewer[]> {
	return ((await (await api('GET', `/mocks/${id}/reviewers`)).json()) as { reviewers: Reviewer[] })
		.reviewers;
}

async function invite(target: string, name: string, noCopy: boolean) {
	const id = await resolveId(target);
	const res = await api('POST', `/mocks/${id}/reviewers`, { name });
	const { url } = (await res.json()) as { url: string };
	console.log(`${url}\n  personal link of "${name}": whoever opens it comments as ${name}`);
	if (!noCopy && copy(url)) console.log('  link copied');
}

async function revoke(target: string, name: string) {
	const id = await resolveId(target);
	const match = (await reviewers(id)).filter(
		(r) => r.role === 'reviewer' && !r.revoked_at && r.name.toLowerCase() === name.toLowerCase(),
	);
	if (match.length === 0) throw new Error(`no active personal link named "${name}"`);
	for (const r of match) await api('DELETE', `/mocks/${id}/reviewers/${r.id}`);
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
	if (process.platform === 'darwin') execFileSync('open', [url]);
	else console.log(url);
}

interface Member {
	id: string;
	name: string;
	role: 'owner' | 'member';
	created_at: string;
	devices: number;
}

async function team(sub: string | undefined, name: string | undefined, noCopy: boolean) {
	const members = async () =>
		((await (await api('GET', '/team')).json()) as { members: Member[] }).members;
	const byName = async (n: string) => {
		const found = (await members()).find((m) => m.name.toLowerCase() === n.toLowerCase());
		if (!found) throw new Error(`no member named "${n}"`);
		return found;
	};
	const printInvite = (who: string, invite: { url: string; expiresAt: string }) => {
		console.log(
			`${invite.url}\n  one-time invite for ${who}, valid until ${formatDate(invite.expiresAt)}:` +
				` open it in a browser, or paste it into "shard login"`,
		);
		if (!noCopy && copy(invite.url)) console.log('  link copied');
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

function ownerName(): string {
	try {
		const name = execFileSync('git', ['config', 'user.name'], {
			stdio: ['ignore', 'pipe', 'ignore'],
		})
			.toString()
			.trim();
		return name || 'owner';
	} catch {
		return 'owner';
	}
}

// The server comes from --url, then WEBSHARD_URL, then the one already saved: a fresh install
// has no default host, so a token is never sent to a server nobody chose.
async function login(given: string | undefined) {
	const saved = await readJsonFile<{ url?: string }>(CONFIG_FILE, {});
	const url = (given ?? process.env.WEBSHARD_URL ?? saved.url)?.replace(/\/$/, '') ?? '';
	if (url && !/^https?:\/\//.test(url)) throw new Error(`not a URL: ${url}`);
	if (process.stdin.isTTY) process.stderr.write('token or invite link, then Ctrl-D: ');
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
	let token = Buffer.concat(chunks).toString('utf8').trim();
	if (!token) throw new Error('empty token');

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
		console.log(`joined as ${body.member?.name}`);
	}
	if (!server) throw new Error('no server: paste the whole invite link, or pass --url');
	await writePrivate(CONFIG_FILE, { url: server, token });
	await api('GET', '/mocks');
	console.log(`saved in ${CONFIG_FILE}, ${server} accepts the key`);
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
			help: { type: 'boolean', short: 'h' },
		},
	});
	const [command, ...args] = positionals;
	const need = (n: number) => {
		if (args.length !== n) throw new Error(`usage: see "shard --help"`);
	};

	if (!command || values.help) return console.log(HELP);
	switch (command) {
		case 'push':
			need(1);
			return push(args[0], values);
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
		case 'info':
			need(1);
			return console.log(
				describe((await (await api('GET', `/mocks/${await resolveId(args[0])}`)).json()) as Mock),
			);
		case 'versions': {
			need(1);
			const m = (await (await api('GET', `/mocks/${await resolveId(args[0])}`)).json()) as Mock;
			return console.log(
				m.versions
					.toReversed()
					.map(
						(v) =>
							`${m.url}@${v.n}/  ${formatDate(v.createdAt)}, ${count(v.files.length, 'file')}` +
							(v.n === m.version ? ' (served at the link)' : '') +
							(v.message ? `\n    ${v.message}` : ''),
					)
					.join('\n'),
			);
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
				await api('DELETE', `/mocks/${id}?purge=1`);
				const registry = await readJsonFile<Record<string, string>>(REGISTRY_FILE, {});
				for (const [path, known] of Object.entries(registry))
					if (known === id) delete registry[path];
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
			return comments(args[0], args[1], Boolean(values.all));
		case 'invite':
			need(2);
			return invite(args[0], args[1], Boolean(values['no-copy']));
		case 'reviewers': {
			need(1);
			const list = await reviewers(await resolveId(args[0]));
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
			await api('POST', `/mocks/${id}/comments/${args[1]}/replies`, {
				body: values.message,
				name: ownerName(),
			});
			return console.log(`replied to #${args[1]}`);
		}
		case 'team':
			if (args.length > 2) throw new Error('usage: see "shard --help"');
			return team(args[0], args[1], Boolean(values['no-copy']));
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
			return login(values.url as string | undefined);
		default:
			throw new Error(`unknown command "${command}": see "shard --help"`);
	}
}

main().catch((e: unknown) => {
	console.error(`shard: ${e instanceof Error ? e.message : String(e)}`);
	process.exit(1);
});
