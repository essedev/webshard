// @ts-check
// The review page of webshard, on the app origin: the bar, the list, the threads, the keys and the
// calls to the API. The mock runs in the frame on an origin of its own, where frame.js resolves
// anchors and draws pins; the two talk only through postMessage, each checking the other's origin,
// so the mock's JavaScript never sees a key or a comment it was not shown as a pin number.
// Comment text is always set through textContent: it is user input and never becomes markup.

(() => {
	/** @typedef {{ selector?: string, x?: number, y?: number, text?: string, tag?: string }} Anchor */
	/** @typedef {{ name: string, verified: boolean, role: 'owner' | 'reviewer' | null }} Author */
	/**
	 * @typedef {{ id: string, parentId: string | null, deleted: boolean, version: number,
	 *   page: string, anchor: Anchor, body: string,
	 *   proposal?: number | null,
	 *   author: Author, mine: boolean, canResolve: boolean, teamOnly: boolean, number: number | null,
	 *   resolution: { by: string | null, version: number | null, note: string | null } | null,
	 *   resolvedAt: string | null, createdAt: string,
	 *   updatedAt: string }} Comment
	 */
	/**
	 * One moment in the life of a thread, from `comments/<id>/history`.
	 * @typedef {{ at: string, kind: 'write' | 'edit' | 'delete' | 'restore' | 'resolve' | 'reopen',
	 *   commentId: string, reply: boolean, actor: string | null, verified: boolean, text?: string,
	 *   version?: number | null, note?: string | null, restorable?: boolean }} HistoryEntry
	 */
	/** @typedef {{ name: string, verified: true, role: string, team?: boolean } | { revoked: true } | null} Me */
	/**
	 * An open proposal, which only the team receives. `base` is the version its files start from;
	 * in `conflict` the server could not merge it onto the latest one.
	 * @typedef {{ n: number, token: string, rev: number, base: number, state: 'open' | 'conflict',
	 *   conflicts: string[], message: string | null, resolves: number[], by: string, entry: string,
	 *   files: string[], createdAt: string, updatedAt: string }} Proposal
	 */
	/**
	 * @typedef {{ me: Me, latest: number, versions: { n: number, createdAt: string,
	 *   message?: string | null, by?: string | null, fromProposal?: number | null,
	 *   proposedBy?: string | null }[],
	 *   proposals?: Proposal[], comments: Comment[] }} Data
	 */

	/** A failure as the page shows it: a sentence, and the server's own words for whoever needs them. */
	/** @typedef {{ text: string, detail: string }} Failure */

	const frameEl = /** @type {HTMLIFrameElement | null} */ (
		document.getElementById('webshard-frame')
	);
	if (!frameEl) return;
	const iframe = frameEl;
	const mockId = iframe.dataset.id ?? '';
	const frameOrigin = iframe.dataset.origin ?? '';
	const commentsOn = iframe.dataset.comments === '1';
	// The page and version on show, as the frame reports them on every load. On a proposal the
	// version is the one it starts from, and `shown` is its number.
	let version = 0;
	/** @type {number | null} */
	let shown = null;
	let page = '';
	let pageTitle = '';

	// On a touch screen there is no key to hint at and nothing to click: the words say "tap".
	const touch = matchMedia('(hover: none), (pointer: coarse)').matches;
	const italian = /^it\b/i.test(navigator.language);
	const T = italian ? IT(touch) : EN(touch);
	// The server writes `lang="en"`; the page says the language it actually speaks.
	document.documentElement.lang = italian ? 'it' : 'en';

	// Inside a board (`?embed=1`) this page is one frame of the plane: a compact bar, no first-visit
	// note, Esc with nothing open hands the frame back to the board, and every address the page
	// opens keeps `embed=1`, so the frame stays embedded wherever the reviewer goes.
	const embedded = new URLSearchParams(location.search).get('embed') === '1';
	if (embedded) document.documentElement.classList.add('embedded');
	/** An address on this origin, kept embedded inside a board. @param {string} href */
	const keep = (href) => {
		if (!embedded) return href;
		const u = new URL(href, location.href);
		u.searchParams.set('embed', '1');
		return u.pathname + u.search + u.hash;
	};
	/** A message to the board around this page, on the same origin. @param {string} type @param {Record<string, unknown>} [msg] */
	const tellBoard = (type, msg = {}) => {
		if (embedded && window.parent !== window) {
			window.parent.postMessage({ webshard: 1, type, ...msg }, location.origin);
		}
	};

	// Identity, strongest first: a member's key (valid on every mock, from a one-time invite that
	// arrives as `#i=<code>`), a guest's personal link for this mock (`#r=<key>`; for a frame of a
	// board, whose id here is `<board>~<frame>`, the board's personal link), or a key the
	// browser makes. Keys move to storage and leave the address bar, so copying the URL does not
	// share them.
	const MEMBER_KEY = 'webshard:member';
	const REVIEWER_KEY = `webshard:r:${mockId.split('~')[0]}`;
	const BROWSER_KEY = 'webshard:key';
	const NAME_KEY = 'webshard:name';
	// Set once the first-visit hint was dismissed or a first comment placed: it shows only once.
	const HINTED_KEY = 'webshard:hinted';
	const memory = new Map();
	/** @param {string} k */
	const load = (k) => {
		try {
			return localStorage.getItem(k) ?? memory.get(k) ?? null;
		} catch {
			return memory.get(k) ?? null;
		}
	};
	/** @param {string} k @param {string} v */
	const save = (k, v) => {
		memory.set(k, v);
		try {
			localStorage.setItem(k, v);
		} catch {
			// Storage blocked (private mode, policies): the key lasts as long as the page.
		}
	};

	let focusId = '';
	// A thread opened from the list on another version: if the frame does not find it there,
	// `then` is the next version to try (the resolving version first, then its own).
	const THEN_KEY = 'webshard:then';
	/** @type {{ id: string, then: string } | null} */
	let lookFor = null;

	/** @type {Promise<void>} */
	let joined = Promise.resolve();
	const hash = /^#(r|c|i)=([A-Za-z0-9_-]{1,64})$/.exec(location.hash);
	if (hash) {
		if (hash[1] === 'r') save(REVIEWER_KEY, hash[2]);
		else if (hash[1] === 'i') joined = joinTeam(hash[2]);
		else focusId = hash[2];
		history.replaceState(history.state, '', location.pathname + location.search);
	}

	/** @param {string} code */
	async function joinTeam(code) {
		try {
			const res = await fetch('/_c/join', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ code, device: 'browser', replace: load(MEMBER_KEY) ?? undefined }),
			});
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? String(res.status));
			save(MEMBER_KEY, body.key);
		} catch (e) {
			ui.error = failure(/** @type {Error} */ (e).message, T.joinFailed);
		}
	}

	// A proposal is the team's: whoever opens its preview link without a member key gets a plain
	// note and the shard's own link instead of the proposal. The check runs before anything of the
	// proposal is on screen; after the first read, a key the server no longer knows closes it too.
	const proposalPath = location.pathname.startsWith(`/${mockId}/~`);
	let gated = false;
	function gate() {
		if (gated) return;
		gated = true;
		iframe.src = 'about:blank';
		iframe.style.display = 'none';
		latestFrame?.remove();
		document.body.classList.remove('has-bar', 'compare-split', 'compare-latest');
		chrome.replaceChildren(
			h(
				'div',
				{ class: 'gate', role: 'note' },
				embedded ? null : h('span', { class: 'mark', title: 'webshard' }, MARK()),
				h('p', {}, T.proposalTeamOnly),
				h('a', { class: 'btn primary', href: keep(`/${mockId}/`) }, T.openShard),
			),
		);
	}

	// The key that speaks for a verified name: a member's, or this mock's personal link.
	const reviewerKey = () => load(MEMBER_KEY) ?? load(REVIEWER_KEY);
	// The key that writes: the personal one when there is one, otherwise the browser's, created on
	// the first write so a reader who never writes leaves nothing behind.
	const writeKey = () => {
		const r = reviewerKey();
		if (r) return r;
		let k = load(BROWSER_KEY);
		if (!k) {
			const bytes = crypto.getRandomValues(new Uint8Array(24));
			k = btoa(String.fromCharCode(...bytes))
				.replace(/\+/g, '-')
				.replace(/\//g, '_');
			save(BROWSER_KEY, k);
		}
		return k;
	};
	const readKey = () => reviewerKey() ?? load(BROWSER_KEY);

	/** @type {Data} */
	let data = { me: null, latest: 0, versions: [], comments: [] };
	const ui = {
		placing: false,
		panel: false,
		showResolved: false,
		/** @type {null | { kind: 'draft', anchor: Anchor, x: number, y: number } | { kind: 'thread', id: string, editing: string | null, confirming: string | null }} */
		popover: null,
		// Where the open thread's pin, or the draft's, sits in the frame; null when not on show.
		/** @type {{ x: number, y: number } | null} */
		at: null,
		/** @type {Failure | null} */
		error: null,
		// A one-time note at the foot of the page (a decision just taken, what changed since the
		// last visit), with an optional way to see what it is about.
		/** @type {{ text: string, action?: { label: string, run: () => void } } | null} */
		notice: null,
		/** @type {Record<string, string>} */
		fields: {},
		// The field to focus after the next render.
		focus: '',
		// A member's next comment is for the team only.
		teamOnly: false,
		// The field a submit found wrong, marked until the reviewer types in it.
		invalid: '',
		// The events of the open thread, read from its history: null while they load.
		/** @type {{ id: string, entries: HistoryEntry[] | null } | null} */
		history: null,
		// The thread whose folded replies are open, and the messages shown whole past eight lines.
		expanded: '',
		/** @type {Set<string>} */
		fullText: new Set(),
		// The messages whose text before an edit is open.
		/** @type {Set<string>} */
		before: new Set(),
		// The field being sent, the failure of the last send, and the request id of each field,
		// kept until a send succeeds so that a retry is the same request.
		sending: '',
		/** @type {{ key: string, failure: Failure } | null} */
		sendError: null,
		/** @type {Record<string, string>} */
		requestIds: {},
		// The messages of the open thread the reviewer has seen, how many arrived out of sight,
		// whether the conversation is scrolled to its end, and whether to scroll there next.
		/** @type {{ thread: string, ids: Set<string> }} */
		seen: { thread: '', ids: new Set() },
		incoming: 0,
		atBottom: true,
		toBottom: false,
		// The thread whose link was just copied, and whether the box takes the focus once drawn.
		copied: '',
		focusBox: false,
		// The version picker in the bar is open.
		versions: false,
		// The guest is choosing a name at the foot of the list.
		naming: false,
		// On a proposal: what the frames show, the latest version, the proposal or both side by
		// side; the reason field of a discard being open; the question before an accept; the
		// decision on its way; its failure.
		/** @type {'latest' | 'proposal' | 'split'} */
		compare: 'proposal',
		discarding: false,
		confirmAccept: false,
		/** @type {'' | 'accept' | 'discard'} */
		deciding: '',
		/** @type {Failure | null} */
		decideError: null,
	};

	// Announcements for screen readers, in a region that outlives the rebuilt overlay.
	const live = document.createElement('div');
	live.className = 'sr';
	live.setAttribute('aria-live', 'polite');
	document.body.append(live);
	/** @param {string} text */
	const say = (text) => {
		live.textContent = '';
		setTimeout(() => (live.textContent = text), 30);
	};

	// API.
	/** @param {string} method @param {string} path @param {object} [body] */
	async function request(method, path, body) {
		/** @type {Record<string, string>} */
		const headers = {};
		const key = method === 'GET' ? readKey() : writeKey();
		if (key) headers['X-Webshard-Key'] = key;
		if (body) headers['Content-Type'] = 'application/json';
		let res;
		try {
			res = await fetch(`/_c/${mockId}/comments${path}`, {
				method,
				headers,
				body: body ? JSON.stringify(body) : undefined,
			});
		} catch {
			throw new Error(T.offline);
		}
		if (!res.ok) {
			let message = `${res.status}`;
			try {
				message = (await res.json()).error ?? message;
			} catch {
				// Not JSON: the status is all there is to say.
			}
			throw new Error(message);
		}
		return res.status === 204 ? null : res.json();
	}

	// The server answers in English, in words meant for a terminal: the page says in a sentence of
	// its own what a person can meet, and keeps the server's text for a tooltip.
	/**
	 * The failure behind a message from the server or the network, in this page's words.
	 * @param {string} raw @param {string} [lead] what did not happen, said before the reason
	 * @returns {Failure}
	 */
	function failure(raw, lead = '') {
		const text = explain(raw);
		return { text: lead ? `${lead} ${text}` : text, detail: raw === T.offline ? '' : raw };
	}

	/** The sentence for a failure: the known ones by name, any other as "try again". @param {string} raw */
	function explain(raw) {
		let m;
		if (raw === T.offline) return T.errOffline;
		if (/invite was already used or has expired|invalid invite/.test(raw)) return T.errInvite;
		if (/too many (writes|attempts)/.test(raw)) return T.errTooMany;
		if (/too many comments/.test(raw)) return T.errFull;
		if ((m = /was already (accepted|discarded)/.exec(raw))) {
			return m[1] === 'accepted' ? T.errAccepted : T.errDiscarded;
		}
		if ((m = /conflicts with version (\d+)/.exec(raw))) return T.errConflict(Number(m[1]));
		if (/conflict markers are still in/.test(raw)) return T.errMarkers;
		if (/came out after version|keeps changing/.test(raw)) return T.errBehind;
		if (/^unauthorized$|^401$/.test(raw)) return T.errKey;
		if (/not your comment/.test(raw)) return T.errNotYours;
		if (/a thread is resolved by/.test(raw)) return T.errResolve;
		if (/the comment was deleted/.test(raw)) return T.errDeleted;
		if (
			/^not found$|^404$|no such shard|^no shard|the shard was removed|unknown (proposal|parent|version)|^no proposal/.test(
				raw,
			)
		) {
			return T.errGone;
		}
		return T.errGeneric;
	}

	/** A failure on screen: its sentence, with the server's words in the tooltip. @param {Failure} f */
	const failureText = (f) => h('span', { class: 'grow', title: f.detail || undefined }, f.text);

	// Notes kept for the next page this tab opens: the decision on a proposal, which then loads
	// the latest version. Session storage, so it is said once and only in this tab.
	const DECIDED_KEY = `webshard:decided:${mockId}`;
	/** @param {string} k */
	const loadSession = (k) => {
		try {
			return sessionStorage.getItem(k);
		} catch {
			return null;
		}
	};
	/** @param {string} k @param {string | null} v */
	const saveSession = (k, v) => {
		try {
			if (v === null) sessionStorage.removeItem(k);
			else sessionStorage.setItem(k, v);
		} catch {
			// Storage blocked: the note is not said, and nothing else depends on it.
		}
	};

	// The revision of the proposal on show that the frame loaded: an update, by whoever made it or
	// by a merge onto a newer version, reloads the frame, so nobody accepts files they have not seen.
	/** @type {number | null} */
	let shownRev = null;
	let framePath = '';

	/** The open thread this guest no longer gets from the server, since a newer version is out. */
	let beyond = '';
	async function refresh() {
		await joined;
		try {
			const before = data;
			data = await request('GET', '');
			// Once a newer version is out, a guest of a board gets the threads of that one: the one open
			// here stays until the page moves on, with the answer being written in it.
			const open = ui.popover?.kind === 'thread' ? ui.popover.id : '';
			const held =
				follows && open && data.latest > version && !data.comments.some((c) => c.id === open);
			if (held) {
				data.comments.push(...before.comments.filter((c) => c.id === open || c.parentId === open));
			}
			// A key the server does not count on the team sees no proposal.
			if (shown !== null && !onTeam()) return gate();
			const p = proposalOnShow();
			if (p) {
				if (shownRev !== null && p.rev !== shownRev && framePath) {
					iframe.src = `${frameOrigin}${framePath}`;
				}
				shownRev = p.rev;
			}
			beyond = held ? open : '';
			await reloadHistory();
			ui.error = null;
			if (!greeted) {
				greeted = true;
				greet();
			}
		} catch (e) {
			ui.error = failure(/** @type {Error} */ (e).message, T.loadFailed);
		}
		render();
	}

	// A frame of a board that follows the shard shows its latest version: when one is pushed, the
	// frame moves on to it, as soon as nothing is being written here, and the board reads what it
	// says about the frame again. On its own the page only says that a newer version exists.
	const follows = embedded && shown === null && !/^\/[^/]+\/@/.test(location.pathname);
	let toldVersion = 0;
	let leaving = false;
	/** Whether something is being written or sent, in the box that is open. */
	function busy() {
		const p = ui.popover;
		return (
			ui.sending !== '' ||
			p?.kind === 'draft' ||
			(p?.kind === 'thread' && (!!p.editing || !!ui.fields[`reply:${p.id}`]?.trim()))
		);
	}
	// What was written in a box closed since goes along to the newer version, by its address.
	const FIELDS_KEY = 'webshard:fields:';
	const carried = loadSession(FIELDS_KEY + location.pathname);
	if (carried) {
		saveSession(FIELDS_KEY + location.pathname, null);
		try {
			Object.assign(ui.fields, JSON.parse(carried));
		} catch {
			// Not what this page wrote: the fields start empty.
		}
	}
	async function moveOn() {
		if (!follows || data.latest <= version) return;
		if (toldVersion !== data.latest) {
			toldVersion = data.latest;
			tellBoard('version', {});
		}
		if (leaving || busy()) return;
		leaving = true;
		try {
			// A page the newer version no longer has gives way to the one the shard opens on.
			const there = await fetch(location.href, { method: 'HEAD', cache: 'no-store' });
			if (!busy()) {
				const path = there.status === 404 ? `/${mockId}/` : location.pathname;
				const kept = Object.entries(ui.fields).filter(
					([k, x]) => (k === 'draft' || k.startsWith('reply:')) && x.trim(),
				);
				if (kept.length) {
					saveSession(FIELDS_KEY + path, JSON.stringify(Object.fromEntries(kept)));
				}
				if (path === location.pathname) location.reload();
				else location.replace(`${path}?embed=1`);
				return;
			}
		} catch {
			// The network failed: the version on show stays until the next try.
		}
		setTimeout(() => {
			leaving = false;
			moveOn();
		}, 3000);
	}

	// What the first read of the page has to say once: the decision just taken in this tab, or
	// the threads of this reviewer that a version resolved since the last visit.
	let greeted = false;
	// The latest version this browser has seen of the shard, to tell what is new on the next visit.
	const SEEN_KEY = `webshard:seen:${mockId}`;
	function greet() {
		const decided = loadSession(DECIDED_KEY);
		if (decided) {
			saveSession(DECIDED_KEY, null);
			try {
				const d = JSON.parse(decided);
				ui.notice = {
					text: d.kind === 'accept' ? T.acceptedAs(d.n, d.v) : T.discarded(d.n),
				};
				say(ui.notice.text);
			} catch {
				// A note from an older page: nothing to say.
			}
		}
		// Only the latest version counts as seen: a link to an older one is a look back.
		if (shown !== null || version !== data.latest) return;
		const before = Number(load(SEEN_KEY) ?? 0);
		if (before !== data.latest) save(SEEN_KEY, String(data.latest));
		if (!before || before >= data.latest || ui.notice) return;
		const mine = data.comments.filter(
			(c) =>
				!c.parentId &&
				c.resolvedAt !== null &&
				(c.resolution?.version ?? 0) > before &&
				(c.mine || repliesOf(c.id).some((r) => r.mine)),
		);
		if (mine.length === 0) return;
		const versions = [...new Set(mine.map((c) => /** @type {number} */ (c.resolution?.version)))];
		ui.notice = {
			text:
				versions.length === 1
					? T.resolvedSince(versions[0], mine.length)
					: T.resolvedSinceMany(mine.length),
			action: {
				label: T.show,
				run: () => {
					ui.notice = null;
					if (mine.length === 1) return openFromList(mine[0]);
					ui.showResolved = true;
					ui.panel = true;
					render();
				},
			},
		};
		say(ui.notice.text);
	}

	/** @param {() => Promise<void>} action */
	async function run(action) {
		try {
			await action();
			await reloadHistory();
			ui.error = null;
		} catch (e) {
			ui.error = failure(/** @type {Error} */ (e).message);
		}
		render();
	}

	// The open history follows every change, the reviewer's own and those the room signals.
	async function reloadHistory() {
		const open = ui.history;
		if (!open || open.id === beyond) return;
		/** @type {{ history: HistoryEntry[] }} */
		const res = await request('GET', `/${open.id}/history`);
		if (ui.history === open) open.entries = res.history;
	}

	// Accepting and discarding are the management API's, under the member's key: the review page
	// does not decide anything through `/_c/`. Either way the link then serves the latest version.
	/** @param {'accept' | 'discard'} kind */
	async function decide(kind) {
		const p = proposalOnShow();
		const key = load(MEMBER_KEY);
		if (!p || !key || ui.deciding) return;
		ui.deciding = kind;
		ui.confirmAccept = false;
		ui.decideError = null;
		render();
		try {
			const reason = take('discard');
			/** @type {Response} */
			let res;
			try {
				res = await fetch(`/_api/mocks/${mockId}/proposals/${p.n}/${kind}`, {
					method: 'POST',
					headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
					body: JSON.stringify(kind === 'discard' && reason ? { reason } : {}),
				});
			} catch {
				throw new Error(T.offline);
			}
			if (!res.ok) {
				let message = `${res.status}`;
				try {
					message = (await res.json()).error ?? message;
				} catch {
					// Not JSON: the status is all there is to say.
				}
				throw new Error(message);
			}
			// The latest version, which the link now serves, says what became of the proposal.
			let v = data.latest + 1;
			if (kind === 'accept') {
				try {
					const body = await res.json();
					const n = typeof body.version === 'number' ? body.version : body.version?.n;
					if (Number.isInteger(n)) v = n;
				} catch {
					// The version is the next one: the server answered without saying it.
				}
			}
			saveSession(DECIDED_KEY, JSON.stringify({ kind, n: p.n, v }));
			location.href = keep(`/${mockId}/`);
		} catch (e) {
			const message = /** @type {Error} */ (e).message;
			const conflict = /conflicts with version (\d+)/.exec(message);
			ui.decideError = conflict
				? { text: T.conflictSentence(Number(conflict[1]), person(p.by)), detail: message }
				: failure(message, kind === 'accept' ? T.acceptFailed : T.discardFailed);
			ui.deciding = '';

			// A refusal usually means the proposal changed meanwhile: the row shows what it is now.
			await refresh();
		}
	}

	/** @param {Comment} c */
	function upsert(c) {
		const i = data.comments.findIndex((x) => x.id === c.id);
		if (i === -1) data.comments.push(c);
		else data.comments[i] = c;
	}

	/**
	 * @param {string} tag
	 * @param {Record<string, any>} [props]
	 * @param {(Node | string | null | false | undefined)[]} children
	 * @returns {HTMLElement}
	 */
	function h(tag, props = {}, ...children) {
		const el = document.createElement(tag);
		for (const [k, v] of Object.entries(props)) {
			if (v === undefined || v === null || v === false) continue;
			if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
			else if (k === 'class') el.className = v;
			else if (k === 'style') el.style.cssText = v;
			else if (k in el && k !== 'list') /** @type {any} */ (el)[k] = v;
			else el.setAttribute(k, v === true ? '' : String(v));
		}
		for (const c of children) {
			if (c === null || c === undefined || c === false) continue;
			el.append(typeof c === 'string' ? document.createTextNode(c) : c);
		}
		return el;
	}

	const chrome = h('div', { class: 'chrome' });
	document.body.append(chrome);
	// With comments on, the bar takes the top of the window and the mock's frame starts below it.
	if (commentsOn) document.body.classList.add('has-bar');

	// Messages to and from the frame. Only the frame of this page, from the mock's origin, is heard.
	/** @param {string} type @param {Record<string, unknown>} [msg] */
	const tell = (type, msg = {}) =>
		iframe.contentWindow?.postMessage({ webshard: 1, type, ...msg }, frameOrigin);

	// Rendering. The page's part is rebuilt from `data` and `ui` on every change, and the frame is
	// told which pins to draw: a mock holds at most a few hundred comments.
	/** The threads the frame found an element for. @type {Set<string>} */
	let placed = new Set();
	let sent = '';

	// Threads written on a proposal belong to it: they show only while that proposal is on screen.
	/** @param {Comment} c */
	const inScope = (c) => (c.proposal ?? null) === null || c.proposal === shown;

	// Whether a thread was written on the very files on show: its pin is then solid and its CSS
	// path enough. A version's thread seen on a proposal is not, even on the proposal's base.
	/** @param {Comment} c */
	const onShow = (c) => (c.proposal ?? null) === shown && c.version === version;

	// Pins, numbers and the list are about threads: the comments without a parent. The open
	// thread keeps its pin even when resolved, so a resolved one opened from the list or a link
	// shows where it was.
	function visible() {
		const active = ui.popover?.kind === 'thread' ? ui.popover.id : '';
		return data.comments.filter(
			(c) =>
				!c.parentId && inScope(c) && (ui.showResolved || c.resolvedAt === null || c.id === active),
		);
	}

	/** The open proposals, for the team only. */
	const proposals = () => (onTeam() ? (data.proposals ?? []) : []);

	/** The proposal on screen, while it is still open. */
	const proposalOnShow = () =>
		shown === null ? null : (proposals().find((p) => p.n === shown) ?? null);

	/** A path of the mock as a URL path, each segment encoded. @param {string} path */
	const pathHref = (path) => path.split('/').map(encodeURIComponent).join('/');

	/**
	 * The address of a proposal on the app origin, on `path` when the proposal has that page and
	 * on its entry page otherwise.
	 * @param {Proposal} p @param {string} path
	 */
	const proposalHref = (p, path) =>
		`/${mockId}/~${p.token}/${p.files.includes(path) ? pathHref(path) : ''}`;

	/** @param {string} id */
	function repliesOf(id) {
		return data.comments.filter((c) => c.parentId === id);
	}

	/** @param {Comment} root */
	function summary(root) {
		const first = root.deleted ? repliesOf(root.id)[0] : root;
		return first ? `${cap(person(first.author.name))}: ${first.body}` : '';
	}

	function render() {
		if (gated || !commentsOn || !page) return;
		moveOn();
		const numbers = numbering();
		const threads = visible()
			.filter((c) => c.page === page)
			.map((c) => ({
				id: c.id,
				n: numbers.get(c.id),
				anchor: c.anchor,
				same: onShow(c),
				done: c.resolvedAt !== null,
			}));
		// The board counts the open threads of the page each frame shows, in the frame's head.
		const open = threads.filter((t) => t.same && !t.done).length;
		if (open !== toldOpen) {
			toldOpen = open;
			tellBoard('open', { count: open });
		}
		const msg = {
			threads,
			active: ui.popover?.kind === 'thread' ? ui.popover.id : '',
			draft: ui.popover?.kind === 'draft',
		};
		const json = JSON.stringify(msg);
		if (json !== sent) {
			sent = json;
			tell('threads', msg);
		}
		renderChrome();
		pinLatest(numbers);
		position();
	}

	let toldOpen = -1;

	// Beside a proposal, the latest version shows the pins of the threads written on it, to look
	// at: a click opens the thread, and nothing new is placed there.
	let sentLatest = '';
	let latestPage = '';
	/** @param {Map<string, number>} numbers */
	function pinLatest(numbers) {
		const on = document.body.classList;
		if (!on.contains('compare-split') && !on.contains('compare-latest')) return;
		if (!latestFrame?.contentWindow || !latestReady) return;
		const threads = data.comments
			.filter(
				(c) =>
					!c.parentId &&
					(c.proposal ?? null) === null &&
					c.page === latestPage &&
					(ui.showResolved || c.resolvedAt === null),
			)
			.map((c) => ({
				id: c.id,
				n: numbers.get(c.id),
				anchor: c.anchor,
				same: c.version === data.latest,
				done: c.resolvedAt !== null,
			}));
		const active = ui.popover?.kind === 'thread' ? ui.popover.id : '';
		const msg = { threads, active, draft: false };
		const json = JSON.stringify(msg);
		if (json === sentLatest) return;
		sentLatest = json;
		latestFrame.contentWindow.postMessage({ webshard: 1, type: 'threads', ...msg }, frameOrigin);
	}

	// The numbers the server gives threads: the same for everyone, and the ones the CLI uses.
	function numbering() {
		/** @type {Map<string, number>} */
		const n = new Map();
		for (const c of data.comments) if (c.number) n.set(c.id, c.number);
		return n;
	}

	function renderChrome() {
		// The events of a thread are read when it opens, and dropped when it closes.
		const threadId = ui.popover?.kind === 'thread' ? ui.popover.id : '';
		if (!threadId) {
			ui.history = null;
			ui.seen = { thread: '', ids: new Set() };
		} else if (ui.history?.id !== threadId) {
			ui.history = { id: threadId, entries: null };
			reloadHistory().then(render, () => {});
		}
		// The conversation is rebuilt on every change: it keeps where the reviewer had scrolled.
		const oldBody = chrome.querySelector('.popover .body');
		const kept = oldBody?.getAttribute('data-thread') === threadId ? oldBody.scrollTop : 0;
		const numbers = numbering();
		const open = data.comments.filter((c) => !c.parentId && inScope(c) && c.resolvedAt === null);
		const revoked = data.me !== null && 'revoked' in data.me;
		const proposalRow = renderProposalRow();
		const mode = proposalRow && proposalOnShow() ? ui.compare : 'proposal';

		/** @type {HTMLElement[]} */
		const parts = [renderBar(open.length, revoked)];
		if (proposalRow) parts.push(proposalRow);
		if (mode === 'split') parts.push(...paneLabels());
		if (ui.error) {
			parts.push(
				h(
					'div',
					{ class: 'toast', role: 'alert' },
					icon('alert'),
					failureText(ui.error),
					iconButton('close', T.close, () => ((ui.error = null), render())),
				),
			);
		} else if (ui.notice) {
			const action = ui.notice.action;
			parts.push(
				h(
					'div',
					{ class: 'toast ok', role: 'status' },
					icon('check'),
					h('span', { class: 'grow' }, ui.notice.text),
					action ? h('button', { class: 'btn quiet', onclick: action.run }, action.label) : null,
					iconButton('close', T.close, () => ((ui.notice = null), render())),
				),
			);
		}
		if (ui.panel) parts.push(renderPanel(numbers, revoked));
		if (ui.versions) parts.push(renderVersions());
		const popover = renderPopover(numbers, revoked);
		if (popover) parts.push(popover);
		if (showHint(revoked)) parts.push(renderHint());
		// The rebuilt field gets the focus back, with the caret where it was.
		const active = /** @type {HTMLInputElement | HTMLTextAreaElement | null} */ (
			document.activeElement
		);
		const focusKey = ui.focus || active?.dataset?.field || '';
		const caret =
			!ui.focus && active && 'selectionStart' in active
				? [active.selectionStart, active.selectionEnd]
				: null;
		ui.focus = '';
		chrome.replaceChildren(...parts);
		layoutFrames(mode);
		for (const t of chrome.querySelectorAll('textarea')) fit(t);
		pointHint();
		const menu = /** @type {HTMLElement | null} */ (chrome.querySelector('.vmenu'));
		const trigger = chrome.querySelector('.bar .version');
		if (menu && trigger) {
			const left = trigger.getBoundingClientRect().left;
			menu.style.left = `${Math.max(8, Math.min(left, innerWidth - menu.offsetWidth - 8))}px`;
		}
		// "Show all" only under a message that the eight lines really cut.
		for (const text of chrome.querySelectorAll('.popover .text.clamp')) {
			const more = /** @type {HTMLElement | null} */ (text.nextElementSibling);
			if (more && text.scrollHeight > text.clientHeight + 1) more.hidden = false;
		}
		const body = /** @type {HTMLElement | null} */ (chrome.querySelector('.popover .body'));
		if (body) {
			body.scrollTop = ui.toBottom ? body.scrollHeight : kept;
			ui.toBottom = false;
			const track = () => {
				ui.atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 4;
				if (ui.atBottom && ui.incoming > 0) {
					for (const id of (body.dataset.ids ?? '').split(',')) ui.seen.ids.add(id);
					ui.incoming = 0;
					render();
				}
			};
			body.addEventListener('scroll', track, { passive: true });
			ui.atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 4;
		}
		if (ui.focusBox) {
			ui.focusBox = false;
			/** @type {HTMLElement | null} */ (chrome.querySelector('.popover'))?.focus({
				preventScroll: true,
			});
		}
		const field = focusKey
			? /** @type {HTMLInputElement | HTMLTextAreaElement | null} */ (
					chrome.querySelector(`[data-field="${CSS.escape(focusKey)}"]`)
				)
			: null;
		if (field) {
			field.focus({ preventScroll: true });
			if (caret) field.setSelectionRange(caret[0], caret[1]);
		}
	}

	// The bar: which page and version this is on the left, the threads and Comment on the right.
	// An older version says so in the bar, with the way to the latest.
	/** @param {number} openCount @param {boolean} revoked */
	function renderBar(openCount, revoked) {
		// In a board the version button says it already, and a banner would push the frame's layout.
		const older = !embedded && shown === null && data.latest > version;
		const versions = [...data.versions].sort((a, b) => b.n - a.n);
		const offered = proposals();
		const label = shown === null ? T.versionOf(version, data.latest) : T.proposalN(shown);
		const toggle = () => (ui.versions ? closeVersions() : openVersions());
		const picker = h(
			'button',
			{
				class: `version${ui.versions ? ' on' : ''}`,
				'aria-haspopup': 'listbox',
				'aria-expanded': String(ui.versions),
				'aria-label': `${T.version}: ${label}`,
				onclick: toggle,
			},
			label,
			icon('chevron'),
		);
		// The team's way to the proposals: the same list as the version button, proposals first.
		const offeredButton =
			offered.length > 0
				? h(
						'button',
						{
							class: `props${ui.versions ? ' on' : ''}`,
							'aria-haspopup': 'listbox',
							'aria-expanded': String(ui.versions),
							'aria-label': T.proposalsCount(offered.length),
							onclick: toggle,
						},
						h('span', { class: 'n' }, String(offered.length)),
						h('span', { class: 'label' }, T.proposalsWord(offered.length)),
					)
				: null;
		return h(
			'div',
			{ class: 'bar' },
			embedded ? null : h('span', { class: 'mark', title: 'webshard' }, MARK()),
			h(
				'div',
				{ class: 'where' },
				h('strong', {}, pageTitle || page),
				pageTitle && page ? h('span', { class: 'path' }, page) : null,
			),
			versions.length > 1 || offered.length > 0
				? picker
				: h('span', { class: 'version' }, shown === null ? T.versionOf(version, version) : label),
			offeredButton,
			older
				? h(
						'span',
						{ class: 'older' },
						T.olderVersion(version, data.latest),
						' ',
						h('a', { href: `/${mockId}/` }, T.goLatest),
					)
				: null,
			h('span', { class: 'grow' }),
			h(
				'button',
				{
					class: `threads${ui.panel ? ' on' : ''}`,
					title: T.list,
					'aria-label': T.commentsCount(openCount),
					'aria-expanded': String(ui.panel),
					onclick: () => ((ui.panel = !ui.panel), render()),
				},
				h('span', { class: 'label' }, T.comments),
				h('span', { class: 'count' }, String(openCount)),
			),
			h(
				'button',
				{
					class: `primary${ui.placing ? ' on' : ''}`,
					disabled: revoked,
					title: revoked ? T.revoked : T.placeHint,
					onclick: () => setPlacing(!ui.placing),
				},
				icon('comment'),
				ui.placing ? T.cancel : T.comment,
			),
		);
	}

	// The versions of the mock, newest first, each with when it was pushed and its message. Arrows
	// move between them, Enter opens one, Esc or a click elsewhere closes the list.
	// The team sees the open proposals above them, each opening on the same page when it has it.
	function renderVersions() {
		const versions = [...data.versions].sort((a, b) => b.n - a.n);
		const offered = proposals();
		const team = onTeam();
		/** @param {number} n */
		const go = (n) => {
			if (shown === null && n === version) return closeVersions();
			location.href = keep(n === data.latest ? `/${mockId}/` : `/${mockId}/@${n}/`);
		};
		/** @param {Proposal} p */
		const goProposal = (p) => {
			if (p.n === shown) return closeVersions();
			location.href = keep(proposalHref(p, page));
		};
		/** @param {Proposal} p */
		const proposalItem = (p) =>
			h(
				'button',
				{
					class: 'vitem',
					role: 'option',
					'aria-selected': String(p.n === shown),
					onclick: () => goProposal(p),
				},
				h(
					'span',
					{ class: 'vline' },
					h('b', {}, T.proposalN(p.n)),
					h('span', { class: 'vby' }, `· ${person(p.by)}`),
					p.state === 'conflict'
						? h('span', { class: 'chip conflict' }, T.conflictChip)
						: h('span', { class: 'chip prop' }, T.fromV(p.base)),
					h('span', { class: 'grow' }),
					h('span', { class: 'meta', title: fullDate(p.updatedAt) }, when(p.updatedAt)),
					p.n === shown ? icon('check') : null,
				),
				h('span', { class: 'vmsg' }, proposalLine(p)),
			);
		/** @param {string} text */
		const group = (text) => h('div', { class: 'vgroup', role: 'presentation' }, text);
		return h(
			'div',
			{
				class: 'vmenu',
				role: 'listbox',
				'aria-label': T.version,
				onkeydown: (/** @type {KeyboardEvent} */ e) => {
					const items = /** @type {HTMLElement[]} */ ([...chrome.querySelectorAll('.vitem')]);
					const at = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
					const to = {
						ArrowDown: Math.min(at + 1, items.length - 1),
						ArrowUp: Math.max(at - 1, 0),
						Home: 0,
						End: items.length - 1,
					}[e.key];
					if (to !== undefined) {
						e.preventDefault();
						items[to]?.focus();
					} else if (e.key === 'Escape') {
						e.preventDefault();
						e.stopPropagation();
						closeVersions();
					} else if (e.key === 'Tab') closeVersions(false);
				},
			},
			offered.length > 0 ? group(T.proposalsGroup) : null,
			...offered.map(proposalItem),
			offered.length > 0 ? group(T.versionsGroup) : null,
			...versions.map((v) => {
				const on = shown === null && v.n === version;
				// Proposals are the team's: a guest is not told that a version was one.
				const from =
					team && v.fromProposal
						? T.fromProposal(v.fromProposal, v.proposedBy ? person(v.proposedBy) : null)
						: '';
				// Where the version came from first: a long message is cut at the end of the line.
				const msg = [from, v.message ?? ''].filter(Boolean).join(' · ');
				return h(
					'button',
					{
						class: 'vitem',
						role: 'option',
						'aria-selected': String(on),
						onclick: () => go(v.n),
					},
					h(
						'span',
						{ class: 'vline' },
						h('b', {}, `v${v.n}`),
						v.n === data.latest ? h('span', { class: 'chip' }, T.latestChip) : null,
						h('span', { class: 'grow' }),
						h('span', { class: 'meta', title: fullDate(v.createdAt) }, when(v.createdAt)),
						on ? icon('check') : null,
					),
					msg ? h('span', { class: 'vmsg' }, msg) : null,
				);
			}),
		);
	}

	/** A proposal's message and the threads it answers, on one line. @param {Proposal} p */
	const proposalLine = (p) =>
		[p.message ?? T.noMessage, p.resolves.length > 0 ? T.answersList(p.resolves) : '']

			.filter(Boolean)
			.join(' · ');

	// The second row, under the bar, while a proposal is on screen: who made it and from where,
	// what it answers, the comparison with the latest version, and the decision.
	function renderProposalRow() {
		if (shown === null || !onTeam()) return null;
		const p = proposalOnShow();
		if (!p) {
			return h(
				'div',
				{ class: 'prow' },
				h(
					'span',
					{ class: 'what' },
					h(
						'span',
						{ class: 'line' },
						h('span', { class: 'chip' }, T.proposalN(shown)),
						h('span', {}, T.proposalGone),
					),
				),
				h('a', { class: 'btn', href: keep(`/${mockId}/`) }, T.goLatest),
			);
		}
		const conflict = p.state === 'conflict';
		const busy = ui.deciding !== '';
		/** @param {'latest' | 'proposal' | 'split'} mode @param {string} text */
		const segButton = (mode, text) =>
			h(
				'button',
				{
					'aria-pressed': String(ui.compare === mode),
					onclick: () => setCompare(mode),
				},
				text,
			);
		const answers =
			p.resolves.length > 0
				? h(
						'span',
						{ class: 'resolves' },
						T.answersWord,
						...p.resolves.flatMap((n, i) => {
							const thread = data.comments.find((c) => !c.parentId && c.number === n);
							return [
								i > 0 ? ', ' : ' ',
								thread
									? h(
											'button',
											{ class: 'btn link', onclick: () => openComment(thread.id) },
											`#${n}`,
										)
									: `#${n}`,
							];
						}),
					)
				: null;
		const discardKey = 'discard';
		const submitDiscard = () => decide('discard');
		const cancelDiscard = () => {
			clear(discardKey);
			ui.discarding = false;
			render();
		};
		const cancelAccept = () => {
			ui.confirmAccept = false;
			ui.focus = 'accept';
			render();
		};
		const actions = ui.confirmAccept
			? h(
					'span',
					{
						class: 'decide confirm',
						role: 'alertdialog',
						'aria-label': T.acceptAs(data.latest + 1),
					},
					h('span', { class: 'ask' }, T.acceptAsk(p.n, data.latest + 1)),
					h(
						'button',
						{ class: 'btn', 'data-field': 'accept-cancel', disabled: busy, onclick: cancelAccept },
						T.cancel,
					),
					h(
						'button',
						{ class: 'btn primary', disabled: busy, onclick: () => decide('accept') },
						ui.deciding === 'accept' ? T.accepting : T.confirm,
					),
				)
			: ui.discarding
				? h(
						'span',
						{ class: 'decide discard' },
						bind(
							discardKey,
							/** @type {HTMLInputElement} */ (
								h('input', {
									class: 'field',
									placeholder: T.discardWhy,
									'aria-label': T.discardWhy,
									maxLength: 500,
									disabled: busy,
									onkeydown: (/** @type {KeyboardEvent} */ e) => {
										if (e.key === 'Enter' && !e.isComposing) {
											e.preventDefault();
											submitDiscard();
										}
									},
								})
							),
						),
						h('button', { class: 'btn', disabled: busy, onclick: cancelDiscard }, T.cancel),
						h(
							'button',
							{ class: 'btn danger', disabled: busy, onclick: submitDiscard },
							ui.deciding === 'discard' ? T.discarding : T.discard,
						),
					)
				: h(
						'span',
						{ class: 'decide' },
						h(
							'button',
							{
								class: 'btn',
								disabled: busy,
								onclick: () => {
									ui.discarding = true;
									ui.confirmAccept = false;
									ui.decideError = null;
									ui.focus = discardKey;
									render();
								},
							},
							T.discard,
						),
						h(
							'button',
							{
								class: 'btn primary',
								'data-field': 'accept',
								disabled: busy || conflict,
								title: conflict ? T.conflictSentence(data.latest, person(p.by)) : undefined,
								onclick: () => {
									ui.confirmAccept = true;
									ui.discarding = false;
									ui.decideError = null;
									ui.focus = 'accept-cancel';
									render();
								},
							},
							ui.deciding === 'accept' ? T.accepting : T.acceptAs(data.latest + 1),
						),
					);
		return h(
			'div',
			{ class: 'prow', role: 'region', 'aria-label': T.proposalN(p.n) },
			h(
				'span',
				{ class: 'what' },
				h(
					'span',
					{ class: 'line' },
					conflict
						? h('span', { class: 'chip conflict' }, T.conflictChip)
						: h('span', { class: 'chip prop' }, T.proposalChip),
					h(
						'span',
						{ class: 'pby' },
						h('b', {}, cap(person(p.by))),
						` · ${T.startsFrom(p.base, data.latest)}`,
					),
				),
				h(
					'span',
					{ class: 'sub' },
					h('span', { class: 'text' }, p.message ?? T.noMessage),
					answers ? ' · ' : null,
					answers,
				),
				conflict
					? h(
							'span',
							{ class: 'sub warn' },
							T.conflictSentence(data.latest, person(p.by)),
							p.conflicts.length > 0 ? ` ${T.conflictFiles(p.conflicts)}` : '',
						)
					: null,
			),
			h(
				'span',
				{ class: 'seg', role: 'group', 'aria-label': T.compare },
				segButton('latest', `v${data.latest}`),
				segButton('proposal', T.proposalChip),
				segButton('split', T.sideBySide),
			),
			actions,
			ui.decideError
				? h('p', { class: 'err', role: 'alert' }, icon('alert'), failureText(ui.decideError))
				: null,
		);
	}

	// The labels over the two frames side by side: which is the latest, which the proposal.
	function paneLabels() {
		const p = proposalOnShow();
		return [
			h('div', { class: 'plabel latest' }, T.latestPane(data.latest)),
			h(
				'div',
				{ class: 'plabel proposal' },
				h('span', { class: 'chip prop' }, T.proposalChip),
				p ? T.proposalBy(person(p.by)) : '',
			),
		];
	}

	/** @param {'latest' | 'proposal' | 'split'} mode */
	function setCompare(mode) {
		ui.compare = mode;
		// With the proposal out of sight, nothing on it can be pointed at or open.
		if (mode === 'latest') {
			ui.popover = null;
			ui.at = null;
			setPlacing(false);
		}
		render();
	}

	// The frames follow the bar and the second row, whose height depends on the window, and the
	// comparison: the latest version gets a frame of its own, beside the proposal or instead of it.
	// Only the proposal's frame talks to this page: pins and new comments stay on the proposal.
	/** @type {HTMLIFrameElement | null} */
	let latestFrame = null;
	// Whether the latest frame reported a page: when it loads without one, the page is not in the
	// latest version and the frame falls back to its entry.
	let latestReady = false;
	/** @param {'latest' | 'proposal' | 'split'} mode */
	function layoutFrames(mode) {
		const row = /** @type {HTMLElement | null} */ (chrome.querySelector('.prow'));
		const top = `${48 + (row ? row.offsetHeight : 0)}px`;
		if (document.body.style.getPropertyValue('--top') !== top) {
			document.body.style.setProperty('--top', top);
		}
		document.body.classList.toggle('compare-split', mode === 'split');
		document.body.classList.toggle('compare-latest', mode === 'latest');
		if (mode === 'proposal') return;
		if (!latestFrame) {
			latestFrame = document.createElement('iframe');
			latestFrame.id = 'webshard-latest';
			latestFrame.title = T.latestFrame;
			latestFrame.setAttribute('sandbox', iframe.getAttribute('sandbox') ?? '');
			latestFrame.setAttribute('allow', iframe.getAttribute('allow') ?? '');
			latestFrame.addEventListener('load', () => {
				const f = latestFrame;
				if (!f || !f.dataset.want || latestReady || f.dataset.fallback) return;
				f.dataset.fallback = '1';
				f.src = `${frameOrigin}/${mockId}/`;
			});
		}
		// The page, and the latest version it was loaded for: a newer one reloads it.
		const want = `${pathHref(page)}@${data.latest}`;
		if (latestFrame.dataset.want !== want) {
			latestFrame.dataset.want = want;
			delete latestFrame.dataset.fallback;
			latestReady = false;
			latestFrame.src = `${frameOrigin}/${mockId}/${pathHref(page)}`;
		}
		if (!latestFrame.isConnected) iframe.after(latestFrame);
	}

	function openVersions() {
		ui.versions = true;
		render();
		/** @type {HTMLElement | null} */ (
			chrome.querySelector('.vitem[aria-selected="true"]') ?? chrome.querySelector('.vitem')
		)?.focus();
	}

	/** @param {boolean} [refocus] */
	function closeVersions(refocus = true) {
		ui.versions = false;
		render();
		if (refocus) /** @type {HTMLElement | null} */ (chrome.querySelector('.bar .version'))?.focus();
	}

	// A click elsewhere closes the list; one inside the mock's frame takes the focus out of this
	// window, which closes it too.
	document.addEventListener('pointerdown', (e) => {
		if (!ui.versions || !(e.target instanceof Element)) return;
		if (!e.target.closest('.vmenu, .bar .version, .bar .props')) closeVersions(false);
	});
	addEventListener('blur', () => {
		if (ui.versions) closeVersions(false);
	});

	// The first visit points at the gesture once, under the Comment button. Not over a proposal's
	// row: whoever sees one is on the team, and the note would cover the decision.
	/** @param {boolean} revoked */
	function showHint(revoked) {
		return (
			!embedded &&
			!revoked &&
			shown === null &&
			!ui.placing &&
			!ui.popover &&
			!ui.panel &&
			load(HINTED_KEY) === null
		);
	}

	function renderHint() {
		return h(
			'div',
			{ class: 'hint', role: 'note' },
			h('strong', {}, T.hintTitle),
			h('p', {}, T.hintBody),
			h(
				'div',
				{ class: 'row' },
				touch
					? h('span', { class: 'grow' })
					: h(
							'span',
							{ class: 'keys grow' },
							h('kbd', {}, 'C'),
							` ${T.hintStart} · `,
							h('kbd', {}, 'Esc'),
							` ${T.hintStop}`,
						),
				h('button', { class: 'btn', onclick: () => (save(HINTED_KEY, '1'), render()) }, T.gotIt),
			),
		);
	}

	// The note's arrow points at the middle of the Comment button, wherever the bar puts it.
	function pointHint() {
		const hint = /** @type {HTMLElement | null} */ (chrome.querySelector('.hint'));
		const button = chrome.querySelector('.bar .primary');
		if (!hint || !button) return;
		const b = button.getBoundingClientRect();
		const right = hint.getBoundingClientRect().right;
		hint.style.setProperty('--arrow', `${right - (b.left + b.width / 2)}px`);
	}

	// The list: open or resolved threads, this page first, with who is commenting at the bottom.
	/** @param {Map<string, number>} numbers @param {boolean} revoked */
	function renderPanel(numbers, revoked) {
		const roots = data.comments.filter((c) => !c.parentId && inScope(c));
		const open = roots.filter((c) => c.resolvedAt === null);
		const resolved = roots.filter((c) => c.resolvedAt !== null);
		const listed = ui.showResolved ? resolved : open;
		// On a proposal, its own threads come first, under its name.
		const onProposal = listed.filter((c) => (c.proposal ?? null) !== null);
		const here = listed.filter((c) => (c.proposal ?? null) === null && c.page === page);
		const elsewhere = listed.filter((c) => (c.proposal ?? null) === null && c.page !== page);
		const active = ui.popover?.kind === 'thread' ? ui.popover.id : '';
		const p = proposalOnShow();

		/** @param {Comment} c */
		const item = (c) => {
			const replies = repliesOf(c.id);
			const local = c.page === page && placed.has(c.id);
			const mine = (c.proposal ?? null) !== null;
			const goes = local ? null : whereTo(c);
			const meta = [
				c.page === page ? (mine ? '' : `v${c.version}`) : c.page,
				replies.length > 0 ? T.replies(replies.length) : '',
				c.page === page && goes?.version ? T.opensOn(goes.version) : '',
			]
				.filter(Boolean)
				.join(' · ');
			const r = c.resolution;
			return h(
				'li',
				{},
				h(
					'button',
					{
						class: `item${c.resolvedAt ? ' done' : ''}${c.id === active ? ' on' : ''}`,
						onclick: () => openFromList(c),
					},
					tag(numbers.get(c.id), c),
					h(
						'span',
						{ class: 'line' },
						c.deleted
							? h('em', { class: 'gone' }, T.deleted)
							: h('b', {}, cap(person(c.author.name))),
						!c.deleted && c.author.verified ? verifiedMark() : null,
						h('span', { class: 'meta' }, meta),
						c.teamOnly && !mine ? h('span', { class: 'chip team' }, T.teamOnly) : null,
					),
					h('span', { class: 'body' }, c.deleted ? (replies[0]?.body ?? '') : c.body),
					c.resolvedAt && r && (r.version || r.by)
						? h('span', { class: 'how' }, icon('check'), T.resolvedHow(r))
						: null,
				),
			);
		};

		const me = data.me;
		const name = load(NAME_KEY);
		// The name is chosen in place, at the foot of the list: Enter saves, Esc leaves it as it was.
		const changeName = () => {
			ui.fields.rename = name ?? '';
			ui.naming = true;
			ui.focus = 'rename';
			render();
		};
		const saveName = () => {
			const next = take('rename');
			if (!next) {
				ui.focus = 'rename';
				return render();
			}
			save(NAME_KEY, next.slice(0, 60));
			clear('rename');
			ui.naming = false;
			render();
		};
		const cancelName = () => (clear('rename'), (ui.naming = false), render());
		const naming =
			ui.naming && !revoked && !(me && 'name' in me)
				? h(
						'footer',
						{ class: 'naming' },
						bind(
							'rename',
							/** @type {HTMLInputElement} */ (
								h('input', {
									class: 'field',
									placeholder: T.yourName,
									'aria-label': T.yourName,
									'aria-describedby': 'webshard-rename-note',
									maxLength: 60,
									onkeydown: (/** @type {KeyboardEvent} */ e) => {
										if (e.key === 'Enter' && !e.isComposing) {
											e.preventDefault();
											saveName();
										}
									},
								})
							),
						),
						h('p', { class: 'help', id: 'webshard-rename-note' }, T.nameNext),
						h(
							'div',
							{ class: 'row' },
							h('span', { class: 'grow' }),
							h('button', { class: 'btn', onclick: cancelName }, T.cancel),
							h('button', { class: 'btn primary', onclick: saveName }, T.save),
						),
					)
				: null;
		const footer = naming
			? naming
			: revoked
				? h('footer', { class: 'note' }, icon('lock'), h('span', {}, T.revoked))
				: me && 'name' in me
					? h(
							'footer',
							{},
							h('span', {}, T.as, ' ', h('b', {}, person(me.name))),

							verifiedMark(),
							h('span', { class: 'grow' }),
						)
					: name
						? h(
								'footer',
								{},
								h('span', { class: 'grow' }, T.as, ' ', h('b', {}, name)),
								h('button', { class: 'btn quiet', onclick: changeName }, T.changeName),
							)
						: h(
								'footer',
								{},
								h('span', { class: 'grow' }, T.noName),
								h('button', { class: 'btn', onclick: changeName }, T.setName),
							);

		/** @param {boolean} on @param {string} label @param {number} n */
		const filter = (on, label, n) =>
			h(
				'button',
				{
					'aria-pressed': String(ui.showResolved === on),
					onclick: () => ((ui.showResolved = on), render()),
				},
				label,
				h('em', {}, String(n)),
			);

		const empty =
			listed.length === 0
				? ui.showResolved
					? h('div', { class: 'empty' }, h('p', {}, T.noResolved))
					: h(
							'div',
							{ class: 'empty' },
							h('p', {}, T.empty),
							touch
								? h('p', { class: 'keys' }, T.emptyTap)
								: h('p', { class: 'keys' }, T.press, ' ', h('kbd', {}, 'C'), ' ', T.emptyHow),
						)
				: null;

		return h(
			'aside',
			{ class: 'panel', 'aria-label': T.list },
			h(
				'header',
				{},
				h('strong', { class: 'grow' }, T.comments),

				h(
					'span',
					{ class: 'seg' },
					filter(false, T.open, open.length),
					filter(true, T.resolvedTab, resolved.length),
				),
				iconButton('close', T.close, () => ((ui.panel = false), render())),
			),
			h(
				'div',
				{ class: 'list' },
				empty,
				onProposal.length > 0 && shown !== null ? h('h3', {}, T.proposalThreads(shown)) : null,
				onProposal.length > 0 ? h('ol', {}, ...onProposal.map(item)) : null,
				onProposal.length > 0 && here.length > 0 ? h('h3', {}, T.thisPage) : null,
				here.length > 0 ? h('ol', {}, ...here.map(item)) : null,
				elsewhere.length > 0 ? h('h3', {}, T.otherPages) : null,
				elsewhere.length > 0 ? h('ol', {}, ...elsewhere.map(item)) : null,
			),
			footer,
		);
	}

	// Text fields keep their value in `ui.fields`, keyed by what they are for: the overlay is
	// rebuilt on every change, and the mock changing its DOM or a refresh must not wipe what the
	// reviewer is typing.
	/**
	 * @template {HTMLInputElement | HTMLTextAreaElement} E
	 * @param {string} key @param {E} el @param {() => void} [submit] @returns {E}
	 */
	function bind(key, el, submit) {
		el.dataset.field = key;
		if (key in ui.fields) el.value = ui.fields[key];
		el.addEventListener('input', () => {
			ui.fields[key] = el.value;
			if (el instanceof HTMLTextAreaElement) fit(el);
			const button = /** @type {HTMLButtonElement | null} */ (
				chrome.querySelector(`[data-send-for="${CSS.escape(key)}"]`)
			);
			if (button) button.disabled = ui.sending === key || !el.value.trim();
			// Typing in a field marked wrong takes the mark away.
			if (ui.invalid === key) {
				ui.invalid = '';
				render();
			}
		});
		if (submit) {
			el.addEventListener('keydown', (e) => {
				const k = /** @type {KeyboardEvent} */ (e);
				if (k.key === 'Enter' && (k.metaKey || k.ctrlKey)) submit();
			});
		}
		return el;
	}

	/** @param {string} key */
	const take = (key) => {
		const value = (ui.fields[key] ?? '').trim();
		return value;
	};
	/** @param {string[]} keys */
	const clear = (...keys) => keys.forEach((k) => delete ui.fields[k]);

	const onTeam = () => Boolean(data.me && 'team' in data.me && data.me.team);

	// An owner who never gave a name acts as "owner": the page says "the owner" instead.
	/** A name as the page prints it. @param {string} name */
	const person = (name) => (name === 'owner' ? T.owner : name);
	/** A name at the start of a line. @param {string} text */
	const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);

	// The order matters, not the second: the time today, "yesterday", then the day; the full date
	// is in the tooltip.
	/** A date as a byline shows it. @param {string} iso */
	const when = (iso) => {
		const d = new Date(iso);
		const now = new Date();
		const day = (/** @type {Date} */ x) =>
			new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
		const days = Math.round((day(now) - day(d)) / 86400000);
		if (days === 0) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
		if (days === 1) return T.yesterday;
		return d.toLocaleDateString(undefined, {
			day: 'numeric',
			month: 'short',
			...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
		});
	};
	/** @param {string} iso */
	const fullDate = (iso) =>
		new Date(iso).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' });

	// The shortcut that sends a field, with the modifier of this platform.
	const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
	/** @param {string} what */
	const keysHint = (what) =>
		touch
			? null
			: h('span', { class: 'keys' }, h('kbd', {}, MOD), ' ', h('kbd', {}, '↵'), ` ${what}`);

	/** The number of a thread, in the state its pin shows. @param {number | undefined} n @param {Comment} c */
	const tag = (n, c) =>
		h(
			'span',
			{ class: `tag${c.resolvedAt ? ' done' : ''}${onShow(c) ? '' : ' other'}` },
			String(n ?? ''),
		);

	const verifiedMark = () =>
		h('span', { class: 'verified', title: T.verified, 'aria-label': T.verified }, icon('verified'));

	/** @param {Parameters<typeof icon>[0]} name @param {string} label @param {() => void} onclick */
	const iconButton = (name, label, onclick) =>
		h(
			'button',
			{ class: 'btn quiet icon', title: label, 'aria-label': label, onclick },
			icon(name),
		);

	// The name field of a guest who has none yet: what it is for, or what is wrong with it.
	const nameField = () => {
		const invalid = ui.invalid === 'name';
		return [
			bind(
				'name',
				/** @type {HTMLInputElement} */ (
					h('input', {
						class: `field${invalid ? ' invalid' : ''}`,
						placeholder: T.yourName,
						maxLength: 60,
						'aria-invalid': invalid ? 'true' : undefined,
						'aria-describedby': 'webshard-name-note',
					})
				),
			),
			invalid
				? h('p', { class: 'err', id: 'webshard-name-note' }, icon('alert'), T.nameNeeded)
				: h('p', { class: 'help', id: 'webshard-name-note' }, T.nameHelp),
		];
	};

	// The name a comment goes out under, when it is already known.
	const signedAs = () => (data.me && 'name' in data.me ? person(data.me.name) : load(NAME_KEY));

	/**
	 * The name a guest typed, saved for the next comments; false when it is missing and the field
	 * is now marked.
	 */
	const takeName = () => {
		const name = take('name');
		if (!name) {
			ui.invalid = 'name';
			ui.focus = 'name';
			return false;
		}
		save(NAME_KEY, name.slice(0, 60));
		clear('name');
		return true;
	};

	// A comment or a reply goes out through here: the field shows that it is sending, and a failure
	// stays under that field, with the text intact and the same request id for the retry, so the
	// server never writes it twice.
	/** @param {string} key @param {(requestId: string) => Promise<void>} action */
	async function send(key, action) {
		if (ui.sending) return;
		ui.sending = key;
		ui.sendError = null;
		render();
		try {
			await action((ui.requestIds[key] ??= newRequestId()));
			delete ui.requestIds[key];
		} catch (e) {
			const message = /** @type {Error} */ (e).message;
			ui.sendError = { key, failure: failure(message, T.notSent) };
			say(ui.sendError.failure.text);
		}
		ui.sending = '';
		try {
			await reloadHistory();
		} catch {
			// The history follows at the next signal of the room.
		}
		render();
	}

	const newRequestId = () => {
		const bytes = crypto.getRandomValues(new Uint8Array(12));
		return btoa(String.fromCharCode(...bytes))
			.replace(/\+/g, '-')
			.replace(/\//g, '_');
	};

	/** The button that sends the field `key`: off while the field is empty or sending. @param {string} key @param {string} label @param {() => void} onclick */
	const sendButton = (key, label, onclick) =>
		h(
			'button',
			{
				class: 'btn primary',
				'data-send-for': key,
				title: `${label} (${MOD}↵)`,
				disabled: ui.sending === key || !(ui.fields[key] ?? '').trim(),
				onclick,
			},
			ui.sending === key ? T.sending : label,
		);

	/** The failure of the last send from `key`, under its field. @param {string} key @param {() => void} retry */
	const sendFailure = (key, retry) =>
		ui.sendError?.key === key
			? h(
					'p',
					{ class: 'err', role: 'alert' },
					icon('alert'),
					failureText(ui.sendError.failure),
					h('button', { class: 'btn link', onclick: retry }, T.retry),
				)
			: null;

	/** @param {Map<string, number>} numbers @param {boolean} revoked */
	function renderPopover(numbers, revoked) {
		const p = ui.popover;
		if (!p) return null;
		if (p.kind === 'draft') return renderDraft(p);
		const root = data.comments.find((x) => x.id === p.id);
		if (!root) return null;
		return renderThread(p, root, numbers, revoked);
	}

	/** @param {{ kind: 'draft', anchor: Anchor, x: number, y: number }} p */
	function renderDraft(p) {
		const needsName = !reviewerKey() && !load(NAME_KEY);
		const submit = () =>
			send('draft', async (requestId) => {
				const body = take('draft');
				if (!body) return;
				if (needsName && !takeName()) return;
				// A thread on a proposal names the proposal, and the server keeps it for the team.
				const where =
					shown === null
						? { version, teamOnly: onTeam() && ui.teamOnly ? true : undefined }
						: { proposal: shown };
				const c = await request('POST', '', {
					...where,
					page,
					anchor: p.anchor,
					body,
					name: load(NAME_KEY) ?? undefined,
					requestId,
				});
				upsert(c);
				clear('draft');
				// The reviewer may have moved on while the request was out: only the draft that
				// was sent turns into its thread.
				if (ui.popover === p) {
					ui.popover = { kind: 'thread', id: c.id, editing: null, confirming: null };
				}
			});
		const who = signedAs();
		return h(
			'div',
			{ class: 'popover draft', role: 'dialog', 'aria-label': T.newComment },
			h(
				'div',
				{ class: 'foot' },
				!needsName && who ? h('p', { class: 'who' }, T.as, ' ', h('b', {}, who)) : null,
				...(needsName ? nameField() : []),
				bind(
					'draft',
					/** @type {HTMLTextAreaElement} */ (
						h('textarea', {
							class: 'field tall',
							placeholder: T.placeholder,
							'aria-label': T.newComment,
							maxLength: 4000,
							rows: 3,
							disabled: ui.sending === 'draft',
						})
					),
					submit,
				),
				h(
					'div',
					{ class: 'row' },
					shown !== null
						? h('span', { class: 'chip team', title: T.teamOnProposal }, T.teamOnly)
						: onTeam()
							? h(
									'label',
									{ class: 'toggle' },
									h('input', {
										type: 'checkbox',
										checked: ui.teamOnly,
										onchange: (/** @type {Event} */ e) => {
											ui.teamOnly = /** @type {HTMLInputElement} */ (e.target).checked;
										},
									}),
									h('i', { 'aria-hidden': 'true' }),
									T.teamOnly,
								)
							: keysHint(T.toSend),
					h('span', { class: 'grow' }),
					h(
						'button',
						{
							class: 'btn',
							onclick: () => (
								clear('draft'),
								(ui.invalid = ''),
								(ui.sendError = null),
								(ui.popover = null),
								render()
							),
						},
						T.cancel,
					),
					sendButton('draft', T.send, submit),
				),
				sendFailure('draft', submit),
			),
		);
	}

	// One conversation: the messages and, at their moment, what happened to the thread (resolved,
	// reopened, a comment deleted or brought back). Edits are not lines of their own: they mark
	// their message, which opens what it said before for whoever may read it. Four replies or more
	// fold, keeping the first message and the last two; a message over eight lines folds too.
	/**
	 * @param {{ kind: 'thread', id: string, editing: string | null, confirming: string | null }} p
	 * @param {Comment} root @param {Map<string, number>} numbers @param {boolean} revoked
	 */
	function renderThread(p, root, numbers, revoked) {
		const messages = [root, ...repliesOf(root.id)];
		const entries = ui.history?.id === root.id ? (ui.history.entries ?? []) : [];

		// What the reviewer has already seen of this thread: what arrives later and out of sight
		// waits behind the "new replies" button instead of moving the conversation.
		if (ui.seen.thread !== root.id) {
			ui.seen = { thread: root.id, ids: new Set(messages.map((m) => m.id)) };
			ui.expanded = '';
			ui.incoming = 0;
		} else {
			const fresh = messages.filter((m) => !ui.seen.ids.has(m.id));
			if (fresh.length > 0) {
				if (ui.atBottom || fresh.every((m) => m.mine)) {
					for (const m of fresh) ui.seen.ids.add(m.id);
					ui.toBottom = true;
				} else {
					ui.incoming = fresh.length;
					if (fresh.some((m) => !m.mine)) say(T.newReplies(fresh.length));
				}
			}
		}

		/** @type {Map<string, HistoryEntry[]>} */
		const edits = new Map();
		const placeholders = new Set(messages.filter((m) => m.deleted).map((m) => m.id));
		const restorable = new Set();
		/** @type {({ at: string, message: Comment } | { at: string, event: HistoryEntry })[]} */
		const items = messages.map((m) => ({ at: m.createdAt, message: m }));
		for (const e of entries) {
			if (e.kind === 'write') continue;
			if (e.kind === 'edit') {
				if (e.text !== undefined) edits.set(e.commentId, [...(edits.get(e.commentId) ?? []), e]);
				continue;
			}
			// A deleted opener with live replies is already on show, as its placeholder.
			if (e.kind === 'delete' && placeholders.has(e.commentId)) {
				if (e.restorable) restorable.add(e.commentId);
				continue;
			}
			items.push({ at: e.at, event: e });
		}
		items.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

		/** @type {(typeof items[number] | { gap: number, events: number })[]} */
		let shown = items;
		const replies = messages.length - 1;
		if (ui.expanded !== root.id && replies >= 4) {
			const keepFrom = items.findIndex(
				(i) => 'message' in i && i.message === messages[replies - 1],
			);
			const middle = items.slice(1, keepFrom);
			const hidden = middle.filter((i) => 'message' in i).length;
			shown = [items[0], { gap: hidden, events: middle.length - hidden }, ...items.slice(keepFrom)];
		}

		/** @param {Comment} m */
		const message = (m) => {
			if (m.deleted) {
				return h(
					'div',
					{ class: 'msg' },
					h(
						'div',
						{ class: 'by' },
						h('p', { class: 'gone grow' }, T.deleted),
						restorable.has(m.id) ? restoreButton(m.id) : null,
					),
				);
			}
			const editing = p.editing === m.id;
			const confirming = p.confirming === m.id;
			const key = `edit:${m.id}`;
			const startEdit = () => {
				ui.fields[key] = m.body;
				p.editing = m.id;
				p.confirming = null;
				ui.focus = key;
				render();
			};
			const before = edits.get(m.id) ?? [];
			const edited = m.updatedAt !== m.createdAt;
			const byline = h(
				'div',
				{ class: 'by' },
				h('b', {}, cap(person(m.author.name))),
				m.author.verified ? verifiedMark() : null,
				h('span', { class: 'meta', title: fullDate(m.createdAt) }, when(m.createdAt)),
				edited
					? before.length > 0
						? h(
								'button',
								{
									class: 'btn link edited',
									'aria-expanded': String(ui.before.has(m.id)),
									onclick: () => (
										ui.before.has(m.id) ? ui.before.delete(m.id) : ui.before.add(m.id),
										render()
									),
								},
								`· ${T.edited}`,
							)
						: h('span', { class: 'meta' }, `· ${T.edited}`)
					: null,
				m.mine && !revoked && !editing && !confirming
					? h(
							'span',
							{ class: 'acts' },
							iconButton('edit', T.edit, startEdit),
							iconButton('trash', T.delete, () => ((p.confirming = m.id), render())),
						)
					: null,
			);

			if (editing) {
				const saveEdit = () =>
					run(async () => {
						upsert(await request('PATCH', `/${m.id}`, { body: take(key) }));
						clear(key);
						p.editing = null;
					});
				return h(
					'div',
					{ class: 'msg' },
					byline,
					bind(
						key,
						/** @type {HTMLTextAreaElement} */ (
							h('textarea', { class: 'field tall', maxLength: 4000, rows: 3 })
						),
						saveEdit,
					),
					h(
						'div',
						{ class: 'row' },
						h('span', { class: 'grow' }, keysHint(T.toSave)),
						h(
							'button',
							{ class: 'btn', onclick: () => (clear(key), (p.editing = null), render()) },
							T.cancel,
						),
						h('button', { class: 'btn primary', onclick: saveEdit }, T.save),
					),
				);
			}
			const whole = ui.fullText.has(m.id);
			return h(
				'div',
				{ class: 'msg' },
				byline,
				h('p', { class: `text${whole ? '' : ' clamp'}` }, m.body),
				whole
					? null
					: h(
							'button',
							{
								class: 'btn link more',
								hidden: true,
								onclick: () => (ui.fullText.add(m.id), render()),
							},
							T.showAll,
						),
				...(ui.before.has(m.id)
					? before.map((e) =>
							h('p', { class: 'was' }, h('span', {}, T.before(when(e.at))), e.text ?? ''),
						)
					: []),
				confirming
					? h(
							'div',
							{ class: 'confirm', role: 'alert' },
							h('p', {}, T.confirmDelete),
							h(
								'button',
								{ class: 'btn', onclick: () => ((p.confirming = null), render()) },
								T.cancel,
							),
							h(
								'button',
								{
									class: 'btn danger',
									onclick: () =>
										run(async () => {
											await request('DELETE', `/${m.id}`);
											p.confirming = null;
											data = await request('GET', '');
											if (ui.popover === p && !data.comments.some((x) => x.id === root.id)) {
												ui.popover = null;
											}
										}),
								},
								T.delete,
							),
						)
					: null,
			);
		};

		/** @param {HistoryEntry} e */
		const line = (e) =>
			h(
				'div',
				{ class: 'sys' },
				icon(e.kind === 'resolve' ? 'check' : e.kind === 'delete' ? 'trash' : 'reopen'),
				// A resolution reads like the one at the top of a resolved thread.
				e.kind === 'resolve'
					? h(
							'span',
							{ class: 'grow' },
							`${T.resolvedHow({ by: e.actor, version: e.version ?? null })} · `,
							h('span', { title: fullDate(e.at) }, when(e.at)),
						)
					: h(
							'span',
							{ class: 'grow' },
							h('b', {}, e.actor ? cap(person(e.actor)) : T.someone),
							` ${T.event(e)} · `,
							h('span', { title: fullDate(e.at) }, when(e.at)),
						),
				e.restorable ? restoreButton(e.commentId) : null,
			);

		const replyKey = `reply:${root.id}`;
		const replyNeedsName = !reviewerKey() && !load(NAME_KEY);
		const sendReply = () =>
			send(replyKey, async (requestId) => {
				const body = take(replyKey);
				if (!body) return;
				if (replyNeedsName && !takeName()) return;
				upsert(
					await request('POST', '', {
						parent: root.id,
						body,
						name: load(NAME_KEY) ?? undefined,
						requestId,
					}),
				);
				clear(replyKey);
				ui.focus = replyKey;
			});

		const resolution = root.resolution;
		const close = () => ((ui.popover = null), (ui.invalid = ''), render());
		const copyLink = async () => {
			try {
				await navigator.clipboard.writeText(`${location.origin}${location.pathname}#c=${root.id}`);
				ui.copied = root.id;
				say(T.linkCopied);
				render();
				setTimeout(() => {
					if (ui.copied === root.id) {
						ui.copied = '';
						render();
					}
				}, 1600);
			} catch {
				ui.error = { text: T.copyFailed, detail: '' };

				render();
			}
		};
		const ids = messages.map((m) => m.id).join(',');
		return h(
			'div',
			{
				class: 'popover',
				role: 'dialog',
				tabindex: '-1',
				'aria-label': T.thread(numbers.get(root.id) ?? 0),
				'data-for': placed.has(root.id) ? root.id : '',
			},
			h(
				'div',
				{ class: 'head' },
				tag(numbers.get(root.id), root),
				root.resolvedAt ? h('span', { class: 'chip' }, T.resolvedChip) : null,
				// A proposal's thread says so, which also tells it is for the team only.
				(root.proposal ?? null) !== null
					? h(
							'span',
							{ class: 'chip team', title: T.teamOnly },
							T.proposalN(/** @type {number} */ (root.proposal)),
						)
					: !onShow(root)
						? h('span', { class: 'chip', title: T.writtenOn(root.version) }, `v${root.version}`)
						: null,
				root.teamOnly && (root.proposal ?? null) === null
					? h('span', { class: 'chip team' }, T.teamOnly)
					: null,
				h('span', { class: 'grow' }),
				ui.copied === root.id ? h('span', { class: 'copied' }, T.linkCopied) : null,
				revoked || !root.canResolve
					? null
					: h(
							'button',
							{
								class: 'btn',
								onclick: () =>
									run(async () => {
										upsert(
											await request('PATCH', `/${root.id}`, {
												resolved: root.resolvedAt === null,
												name: load(NAME_KEY) ?? undefined,
											}),
										);
									}),
							},
							root.resolvedAt ? null : icon('check'),
							root.resolvedAt ? T.reopen : T.resolve,
						),
				iconButton('link', T.copyLink, copyLink),
				iconButton('close', T.close, close),
			),
			h(
				'div',
				{ class: 'body', 'data-thread': root.id, 'data-ids': ids },
				resolution && (resolution.version || resolution.by)
					? h(
							'div',
							{ class: 'resolved' },
							icon('check'),
							h('b', {}, T.resolvedHow(resolution)),
							resolution.note ? h('p', {}, resolution.note) : null,
						)
					: null,
				renderAnswers(root),
				...shown.map((i) =>
					'gap' in i
						? h(
								'div',
								{ class: 'gap' },
								h(
									'button',
									{
										class: 'btn quiet',
										'aria-expanded': 'false',
										onclick: () => ((ui.expanded = root.id), render()),
									},
									T.showReplies(i.gap, i.events),
								),
							)
						: 'event' in i
							? line(i.event)
							: message(i.message),
				),
				ui.incoming > 0
					? h(
							'button',
							{
								class: 'btn incoming',
								onclick: () => {
									for (const m of messages) ui.seen.ids.add(m.id);
									ui.incoming = 0;
									ui.toBottom = true;
									render();
								},
							},
							icon('down'),
							T.newReplies(ui.incoming),
						)
					: null,
			),
			h(
				'div',
				{ class: 'foot' },
				...(revoked
					? [h('p', { class: 'note' }, icon('lock'), h('span', {}, T.revokedReply))]
					: p.editing
						? []
						: [
								...(replyNeedsName ? nameField() : []),
								h(
									'div',
									{ class: 'reply' },
									bind(
										replyKey,
										/** @type {HTMLTextAreaElement} */ (
											h('textarea', {
												class: 'field',
												placeholder: T.reply,
												'aria-label': T.reply,
												maxLength: 4000,
												rows: 1,
												disabled: ui.sending === replyKey,
											})
										),
										sendReply,
									),
									sendButton(replyKey, T.send, sendReply),
								),
								sendFailure(replyKey, sendReply),
							]),
			),
		);
	}

	// The open proposals that answer a thread, for the team: each opens on the thread's page with
	// the thread open, so whoever decides sees the answer where the question was asked.
	/** @param {Comment} root */
	function renderAnswers(root) {
		const answering =
			root.number === null || root.resolvedAt !== null
				? []
				: proposals().filter((p) => p.resolves.includes(/** @type {number} */ (root.number)));
		if (answering.length === 0) return null;
		return h(
			'div',
			{ class: 'answers' },
			h('p', { class: 'ahead' }, T.answeredBy(answering.length)),
			...answering.map((p) =>
				h(
					'div',
					{ class: 'arow' },
					h('b', {}, cap(person(p.by))),
					h('span', { class: 'amsg', title: p.message ?? '' }, p.message ?? T.noMessage),

					p.n === shown
						? h('span', { class: 'chip prop' }, T.onScreen)
						: h(
								'a',
								{ class: 'btn', href: keep(`${proposalHref(p, root.page)}#c=${root.id}`) },
								T.openProposal,
							),
				),
			),
		);
	}

	/** The button that brings a deleted comment back. @param {string} id */
	const restoreButton = (id) =>
		h(
			'button',
			{
				class: 'btn quiet',
				onclick: () =>
					run(async () => {
						upsert(await request('PATCH', `/${id}`, { deleted: false }));
						data = await request('GET', '');
					}),
			},
			T.restore,
		);

	// The box sits by its pin: below the point when it fits, above the pin when that fits, and
	// otherwise on the roomier side, shortened to it so that only the conversation scrolls. It
	// never covers the pin, and stays left of the list when the list is open. On a phone it is a
	// sheet from the bottom (review.css). The frame reports where the point is as the mock scrolls.
	const PIN = 26;
	const phone = matchMedia('(max-width: 640px)');
	function position() {
		const pop = /** @type {HTMLElement | null} */ (chrome.querySelector('.popover'));
		if (!pop) return;
		pop.style.maxHeight = '';
		if (phone.matches) {
			pop.style.left = pop.style.top = '';
			return;
		}
		const offset = iframe.getBoundingClientRect();
		let x = (ui.at?.x ?? NaN) + offset.left;
		let y = (ui.at?.y ?? NaN) + offset.top;
		if (!Number.isFinite(x) || !Number.isFinite(y)) {
			x = innerWidth / 2 - 170;
			y = innerHeight / 3;
		}
		const w = pop.offsetWidth;
		const hgt = pop.offsetHeight;
		const panel = chrome.querySelector('.panel');
		const panelLeft = panel ? panel.getBoundingClientRect().left : innerWidth;
		const right = panelLeft - w - 16 >= 0 ? panelLeft : innerWidth;
		pop.style.left = `${Math.max(8, Math.min(x + 16, right - w - 8))}px`;
		// The room is the frame's: never over the bar.
		const top = offset.top + 8;
		const below = y + 8;
		const roomBelow = innerHeight - 8 - below;
		const roomAbove = y - PIN - 8 - top;
		if (hgt <= roomBelow) pop.style.top = `${below}px`;
		else if (hgt <= roomAbove) pop.style.top = `${y - PIN - 8 - hgt}px`;
		else if (roomBelow >= roomAbove) {
			pop.style.maxHeight = `${Math.max(roomBelow, 160)}px`;
			pop.style.top = `${below}px`;
		} else {
			pop.style.maxHeight = `${roomAbove}px`;
			pop.style.top = `${top}px`;
		}
	}
	phone.addEventListener('change', position);

	/**
	 * Where a thread of the list opens when the frame has not placed it here: its proposal, or
	 * the first of the version that resolved it and its own that is not on show, with the other
	 * to try next; null to open it where it is.
	 * @param {Comment} c @returns {{ href: string, version: number | null, then: string } | null}
	 */
	function whereTo(c) {
		if ((c.proposal ?? null) !== null) {
			if (c.proposal === shown && c.page === page) return null;
			const p = proposals().find((x) => x.n === c.proposal);
			return p ? { href: `${proposalHref(p, c.page)}#c=${c.id}`, version: null, then: '' } : null;
		}
		const here = shown === null && c.page === page ? version : null;
		if (here !== null && c.version === here) return null;
		/** @param {number} n */
		const at = (n) =>
			`/${mockId}/${n === data.latest ? '' : `@${n}/`}${pathHref(c.page)}#c=${c.id}`;
		const tries = [c.resolution?.version ?? null, c.version].filter(
			(n, i, all) =>
				n !== null &&
				n !== here &&
				all.indexOf(n) === i &&
				// Through a board's frame the other versions are out of reach: the thread opens here.
				data.versions.some((v) => v.n === n),
		);
		if (tries.length === 0) return null;
		const [first, second] = /** @type {number[]} */ (tries);
		return { href: at(first), version: first, then: second ? at(second) : '' };
	}

	/** Opens a thread of the list, on the version where it can be found. @param {Comment} c */
	function openFromList(c) {
		const goes = c.page === page && placed.has(c.id) ? null : whereTo(c);
		if (!goes) return openComment(c.id);
		saveSession(THEN_KEY, goes.then ? JSON.stringify({ id: c.id, then: goes.then }) : null);
		location.href = keep(goes.href);
	}

	/** @param {string} id */
	function openComment(id) {
		ui.popover = { kind: 'thread', id, editing: null, confirming: null };
		ui.at = null;
		ui.focusBox = true;
		// On a phone the thread is a sheet over the list: the list steps aside.
		if (phone.matches) ui.panel = false;
		setPlacing(false);
		const c = data.comments.find((x) => x.id === id);
		if (c && c.page === page) tell('focus', { id });
		render();
	}

	// Placing a comment: the frame turns the next click on the mock into an anchor.
	/** @param {boolean} on */
	function setPlacing(on) {
		// Only the proposal's frame takes comments: placing one brings it back on screen.
		if (on && ui.compare === 'latest') ui.compare = 'proposal';
		ui.placing = on;
		if (on) ui.popover = null;
		if (on) save(HINTED_KEY, '1');
		tell('placing', { on });
		render();
	}

	function closeAll() {
		ui.popover = null;
		ui.at = null;
		setPlacing(false);
	}

	// Esc closes the innermost thing open: an edit or a confirmation, then the box, then placing.
	function escape() {
		if (ui.versions) return closeVersions();
		if (ui.confirmAccept && !ui.deciding) {
			ui.confirmAccept = false;
			ui.focus = 'accept';
			render();
			return;
		}
		if (ui.discarding && !ui.deciding) {
			ui.discarding = false;
			delete ui.fields.discard;
			render();
			return;
		}
		if (ui.naming) {
			ui.naming = false;
			delete ui.fields.rename;
			render();
			return;
		}
		const p = ui.popover;
		if (p?.kind === 'thread' && (p.editing || p.confirming)) {
			p.editing = p.confirming = null;
			render();
			return;
		}
		if (embedded && !ui.placing && !p) return tellBoard('leave');
		closeAll();
	}

	function togglePlacing() {
		const revoked = data.me !== null && 'revoked' in data.me;
		if (!revoked) setPlacing(!ui.placing);
	}

	addEventListener('message', (e) => {
		if (e.origin !== frameOrigin) return;
		const m = e.data;
		if (!m || m.webshard !== 1) return;
		// The latest version's frame, beside a proposal, is only looked at: it says whether it found
		// the page, shows the pins of that version, opens a thread from its pin, and passes on the
		// keys like the other frame.
		if (latestFrame && e.source === latestFrame.contentWindow) {
			if (m.type === 'ready') {
				latestReady = true;
				latestPage = String(m.page);
				sentLatest = '';
				render();
			} else if (m.type === 'open' && typeof m.id === 'string') {
				ui.popover = { kind: 'thread', id: m.id, editing: null, confirming: null };
				ui.at = null;
				ui.focusBox = true;
				render();
			} else if (m.type === 'key') {
				if (m.key === 'Escape') escape();
				else togglePlacing();
			}
			return;
		}
		if (gated || e.source !== iframe.contentWindow) return;
		switch (m.type) {
			case 'ready': {
				version = Number(m.version);
				shown = typeof m.proposal === 'number' ? m.proposal : null;
				page = String(m.page);
				pageTitle = typeof m.title === 'string' ? m.title.trim() : '';
				if (pageTitle) document.title = pageTitle;
				// The address bar follows the frame, so a reload or a shared link opens the same page.
				if (typeof m.path === 'string' && m.path.startsWith(`/${mockId}/`)) {
					history.replaceState(history.state, '', keep(m.path));
					framePath = m.path;
					// The board follows a link to a page it shows in another frame.
					tellBoard('page', { path: m.path });
				}
				sent = '';
				placed = new Set();
				if (ui.popover?.kind === 'draft') ui.popover = null;
				if (ui.placing) tell('placing', { on: true });
				// Without comments the routes answer 404: nothing to read, no room to join.
				if (!ready && commentsOn) {
					ready = true;
					listen();
					refresh().then(() => {
						if (gated || !focusId || !data.comments.some((c) => c.id === focusId)) return;
						const then = loadSession(THEN_KEY);
						saveSession(THEN_KEY, null);
						try {
							const t = then ? JSON.parse(then) : null;
							if (t && t.id === focusId && typeof t.then === 'string') {
								lookFor = { id: focusId, then: t.then };
							}
						} catch {
							// A note from an older page: the thread opens here, found or not.
						}
						openComment(focusId);
					});
				} else render();
				break;
			}
			case 'placed':
				placed = new Set(m.ids);
				// The thread a list opened on this version: when the frame does not find it, the
				// next version to try opens instead.
				if (lookFor && m.active === lookFor.id) {
					const next = placed.has(lookFor.id) ? '' : lookFor.then;
					lookFor = null;
					if (next) {
						location.href = keep(next);
						break;
					}
				}
				renderChrome();
				position();
				break;
			case 'anchor':
				ui.placing = false;
				ui.popover = { kind: 'draft', anchor: m.anchor, x: m.x, y: m.y };
				ui.at = { x: m.x, y: m.y };
				ui.focus = reviewerKey() || load(NAME_KEY) ? 'draft' : 'name';
				render();
				break;
			case 'open':
				ui.popover = { kind: 'thread', id: m.id, editing: null, confirming: null };
				ui.at = { x: m.x, y: m.y };
				ui.focusBox = true;
				render();
				break;
			case 'moved':
				ui.at = m.visible ? { x: m.x, y: m.y } : null;
				position();
				break;
			case 'missing':
				ui.at = null;
				position();
				break;
			case 'key':
				if (m.key === 'Escape') escape();
				else togglePlacing();
				break;
			case 'element':
				tellBoard('element', { req: m.req, over: m.over ?? null });
				break;
		}
	});
	// The board asks what is under a point of this page, in this page's coordinates: the frame
	// of the mock answers in its own, below the bar.
	addEventListener('message', (e) => {
		if (!embedded || e.source !== window.parent || e.origin !== location.origin) return;
		const m = e.data;
		if (!m || m.webshard !== 1 || m.type !== 'elementAt') return;
		const r = iframe.getBoundingClientRect();
		const x = Number(m.x) - r.left;
		const y = Number(m.y) - r.top;
		if (gated || x < 0 || y < 0 || x > r.width || y > r.height) {
			return tellBoard('element', { req: m.req, over: null });
		}
		tell('elementAt', { req: m.req, x, y });
	});
	let ready = false;
	// The frame announces itself once, on load; when it loaded before this script ran, the
	// announcement was lost, and it is asked again. A frame still on its blank first document is
	// readable from here, and will announce itself when the mock arrives.
	try {
		void iframe.contentWindow?.location.href;
	} catch {
		tell('hello');
	}

	// A proposal's preview without a member key: the frame is hidden at once and, unless an
	// invite on its way brings a key, the note takes its place.
	if (proposalPath && !load(MEMBER_KEY)) {
		if (hash?.[1] === 'i') {
			iframe.style.visibility = 'hidden';
			joined.then(() => {
				if (load(MEMBER_KEY)) iframe.style.visibility = '';
				else gate();
			});
		} else gate();
	}

	document.addEventListener('keydown', (e) => {
		if (embedded && e.key === 'Escape') return escape();
		if (!commentsOn) return;
		const inField =
			e.target instanceof HTMLElement &&
			(e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
		if (
			e.key === 'Escape' &&
			(ui.placing || ui.popover || ui.versions || ui.naming || ui.discarding || ui.confirmAccept)
		) {
			escape();
		} else if (e.key?.toLowerCase() === 'c' && !inField && !e.metaKey && !e.ctrlKey && !e.altKey) {
			togglePlacing();
		}
	});

	// Live updates: the room of the mock says "changed" and the page reads again. A dropped
	// connection retries with a growing pause; a connection made and the tab coming back to the
	// foreground read anyway.
	let backoff = 1000;
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let soon;
	function listen() {
		const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/_c/${mockId}/live`);
		ws.addEventListener('open', () => {
			backoff = 1000;
			// What changed before the room was listening, or while the connection was down.
			refresh();
		});
		ws.addEventListener('message', () => {
			clearTimeout(soon);
			soon = setTimeout(refresh, 150);
		});
		ws.addEventListener('close', () => {
			setTimeout(listen, backoff);
			backoff = Math.min(backoff * 2, 30000);
		});
	}

	addEventListener('resize', position);
	document.addEventListener('visibilitychange', () => {
		if (commentsOn && ready && document.visibilityState === 'visible') refresh();
	});

	// The webshard mark: a tile with three round corners and a sharp one, the sharp corner in the
	// brand color.
	function MARK() {
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', '0 0 64 64');
		svg.setAttribute('aria-hidden', 'true');
		svg.innerHTML =
			'<path d="M8 56V22a14 14 0 0 1 14-14h20a14 14 0 0 1 14 14v20a14 14 0 0 1-14 14Z" fill="currentColor"/>' +
			'<path d="M8 56V38l18 18Z" fill="#2f6bff"/>';
		return svg;
	}

	// The icons of the page: Lucide 1.80.0 (ISC, assets/lucide-LICENSE.txt), drawn on its 24px grid
	// in the text color. Fixed markup, never user input.
	const ICONS = {
		check: '<path d="M20 6 9 17l-5-5"/>',
		close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
		edit: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
		trash:
			'<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
		alert:
			'<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
		lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
		reopen: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
		link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
		down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
		chevron: '<path d="m6 9 6 6 6-6"/>',
		verified:
			'<path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"/><path d="m16 9-5.5 5.5L8 12"/>',
		comment:
			'<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/>',
	};

	/** @param {keyof typeof ICONS} name */
	function icon(name) {
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', '0 0 24 24');
		svg.setAttribute('aria-hidden', 'true');
		svg.setAttribute('fill', 'none');
		svg.setAttribute('stroke', 'currentColor');
		svg.setAttribute('stroke-width', '2');
		svg.setAttribute('stroke-linecap', 'round');
		svg.setAttribute('stroke-linejoin', 'round');
		svg.innerHTML = ICONS[name];
		return svg;
	}

	// A text field grows with what is typed in it, up to a limit, then scrolls.
	/** @param {HTMLTextAreaElement} el */
	function fit(el) {
		el.style.height = 'auto';
		el.style.height = `${Math.min(el.scrollHeight + 2, 200)}px`;
	}

	/** @param {boolean} touch */
	function IT(touch) {
		/** "di Anna", "del proprietario". @param {string} who */
		const di = (who) => (who === 'il proprietario' ? 'del proprietario' : `di ${who}`);
		/** @param {number} n */
		const yours = (n) => (n === 1 ? '1 tuo commento' : `${n} tuoi commenti`);
		return {
			comment: 'Commenta',
			cancel: 'Annulla',
			send: 'Invia',
			save: 'Salva',
			edit: 'Modifica',
			delete: 'Elimina',
			resolve: 'Risolvi',
			reopen: 'Riapri',
			resolvedChip: 'Risolto',
			close: 'Chiudi',
			list: 'Elenco dei commenti',
			comments: 'Commenti',
			/** @param {number} n */
			commentsCount: (n) => `Commenti: ${n === 1 ? '1 aperto' : `${n} aperti`}`,
			open: 'Aperti',
			resolvedTab: 'Risolti',
			empty: 'Ancora nessun commento.',
			press: 'Premi',
			emptyHow: 'o Commenta, poi clicca un punto della pagina.',
			emptyTap: 'Tocca Commenta, poi tocca un punto della pagina.',
			noResolved: 'Nessun commento risolto.',
			placeHint: touch
				? 'Tocca un punto della pagina per commentarlo'
				: 'Clicca un punto della pagina per commentarlo (tasto C)',
			newComment: 'Nuovo commento',
			/** @param {number} n */
			thread: (n) => `Commento ${n}`,
			placeholder: 'Scrivi un commento',
			yourName: 'Il tuo nome',
			nameHelp: 'Lo vedono tutti accanto ai tuoi commenti.',
			nameNeeded: 'Scrivi il tuo nome per firmare il commento',
			toSend: 'per inviare',
			toSave: 'per salvare',
			as: 'Commenti come',
			noName: 'Non hai ancora un nome',
			setName: 'Scegli un nome',
			changeName: 'Cambia',
			verified: 'verificato',
			revoked: 'Il tuo link personale è stato revocato: puoi leggere ma non scrivere.',
			revokedReply: 'Il tuo link personale è stato revocato: puoi leggere, non rispondere.',
			otherPages: 'Altre pagine',
			version: 'Versione',
			goLatest: "Vai all'ultima",
			/** @param {number} v */
			opensOn: (v) => `si apre sulla v${v}`,
			confirmDelete: 'Eliminare?',
			teamOnly: 'Solo team',
			/** @param {{ by: string | null, version: number | null }} r */
			resolvedHow: (r) =>
				`Risolto${r.version ? ` nella v${r.version}` : ''}` +
				(r.by === 'owner' ? ' dal proprietario' : r.by ? ` da ${r.by}` : ''),
			joinFailed: 'Invito non accettato.',
			deleted: 'Commento eliminato',
			reply: 'Rispondi',
			/** @param {number} n */
			replies: (n) => (n === 1 ? '1 risposta' : `${n} risposte`),
			/** @param {number} v */
			writtenOn: (v) => `scritto sulla v${v}`,
			/** @param {number} v @param {number} l */
			olderVersion: (v, l) => `Stai guardando la versione ${v}, l'ultima è la ${l}.`,
			loadFailed: 'Commenti non caricati.',
			/** @param {number} n @param {number} l */
			versionOf: (n, l) => `v${n} di ${l}`,
			hintTitle: 'Commenta qualunque punto',
			hintBody: touch
				? 'Tocca Commenta, poi tocca il punto della pagina. Non serve un account.'
				: 'Premi Commenta, poi clicca il punto della pagina. Non serve un account.',
			hintStart: 'commenta',
			hintStop: 'esci',
			gotIt: 'Ho capito',
			restore: 'Ripristina',
			sending: 'Invio in corso…',
			notSent: 'Non inviato.',
			retry: 'Riprova',
			offline: 'la connessione è caduta',
			errOffline: 'La connessione è caduta: riprova.',
			errInvite: 'Questo invito è già stato usato o è scaduto: chiedine uno nuovo.',
			errTooMany: 'Troppe richieste in poco tempo: riprova fra un minuto.',
			errFull: 'Questo shard ha raggiunto il numero massimo di commenti.',
			errAccepted: 'La proposta è già stata accettata.',
			errDiscarded: 'La proposta è già stata scartata.',
			/** @param {number} v */
			errConflict: (v) =>
				`In conflitto con la v${v}: chi l'ha proposta deve aggiornarla prima che si possa accettare.`,
			errMarkers: 'Nei file ci sono ancora i segni di un conflitto: vanno risolti prima.',
			errBehind: 'Nel frattempo è uscita una versione nuova: ricarica la pagina e riprova.',
			errKey: 'La tua chiave del team non vale più: chiedi un nuovo invito.',
			errNotYours: 'Puoi cambiare solo i tuoi commenti.',
			errResolve: 'Lo risolve chi ha scritto il commento, o un nome verificato.',
			errDeleted: 'Il commento è stato eliminato.',
			errGone: 'Non si trova più: forse è stato rimosso.',
			errGeneric: 'Non è andato a buon fine: riprova.',
			edited: 'modificato',
			/** @param {string} t */
			before: (t) => `Prima della modifica (${t})`,
			showAll: 'Mostra tutto',
			/** @param {number} n @param {number} e */
			showReplies: (n, e) =>
				`Mostra ${n === 1 ? '1 risposta' : `${n} risposte`}` +
				(e ? ` e ${e === 1 ? '1 evento' : `${e} eventi`}` : ''),
			/** @param {number} n */
			newReplies: (n) => (n === 1 ? '1 nuova risposta' : `${n} nuove risposte`),
			copyLink: 'Copia il link al commento',
			linkCopied: 'Link copiato',
			copyFailed: 'Il link non si è copiato: il browser non lo permette.',
			yesterday: 'ieri',
			latestChip: 'Ultima',
			nameNext: 'Vale per i commenti che scriverai da ora.',
			owner: 'il proprietario',
			someone: 'Qualcuno',
			/** @param {HistoryEntry} e */
			event: (e) =>
				({
					write: e.reply ? 'ha risposto' : 'ha scritto il commento',
					edit: 'ha modificato un commento',
					delete: 'ha eliminato un commento',
					restore: 'ha ripristinato un commento',
					resolve: e.version
						? `ha risolto il commento nella v${e.version}`
						: 'ha risolto il commento',
					reopen: 'ha riaperto il commento',
				})[e.kind],
			/** @param {number} n */
			proposalN: (n) => `Proposta ${n}`,
			/** @param {number} n */
			proposalsCount: (n) => (n === 1 ? '1 proposta aperta' : `${n} proposte aperte`),
			/** @param {number} n */
			proposalsWord: (n) => (n === 1 ? 'proposta' : 'proposte'),
			proposalsGroup: 'Proposte, solo team',
			versionsGroup: 'Versioni',
			/** @param {number} v */
			fromV: (v) => `dalla v${v}`,
			conflictChip: 'In conflitto',
			proposalChip: 'Proposta',
			/** @param {number} n @param {string | null} who */
			fromProposal: (n, who) => `dalla proposta ${n}${who ? ` ${di(who)}` : ''}`,
			noMessage: 'Senza messaggio',
			/** @param {number[]} ns */
			answersList: (ns) => `risponde a ${ns.map((n) => `#${n}`).join(', ')}`,
			answersWord: 'risponde a',
			proposalGone: 'Questa proposta non è più aperta: è stata accettata o scartata.',
			/** @param {number} v @param {number} l */
			startsFrom: (v, l) => (v === l ? `parte dalla v${v}, l'ultima` : `parte dalla v${v}`),
			/** @param {number} v @param {string} who */
			conflictSentence: (v, who) =>
				`In conflitto con la v${v}: ${who} deve aggiornarla prima che si possa accettare.`,
			/** @param {string[]} files */
			conflictFiles: (files) => `File in conflitto: ${files.join(', ')}.`,
			compare: 'Confronto',
			sideBySide: 'Affiancate',
			discard: 'Scarta',
			discarding: 'Scarto in corso…',
			discardWhy: 'Perché la scarti? (facoltativo)',
			/** @param {number} n */
			acceptAs: (n) => `Accetta come v${n}`,
			accepting: 'Pubblicazione in corso…',
			/** @param {number} n @param {number} v */
			acceptAsk: (n, v) =>
				`Pubblicare la proposta ${n} come v${v}? La vedranno tutti, anche il cliente.`,
			confirm: 'Conferma',
			/** @param {number} n @param {number} v */
			acceptedAs: (n, v) => `Proposta ${n} pubblicata come v${v}.`,
			/** @param {number} n */
			discarded: (n) => `Proposta ${n} scartata.`,
			acceptFailed: 'Proposta non accettata.',
			discardFailed: 'Proposta non scartata.',
			proposalTeamOnly: "Questa è l'anteprima di una proposta: la vede solo il team.",
			openShard: 'Apri lo shard',
			/** @param {number} v @param {number} n */
			resolvedSince: (v, n) => `Dalla tua ultima visita la v${v} ha risolto ${yours(n)}.`,
			/** @param {number} n */
			resolvedSinceMany: (n) =>
				`Dalla tua ultima visita le nuove versioni hanno risolto ${yours(n)}.`,
			show: 'Mostra',
			/** @param {number} v */
			latestPane: (v) => `v${v}, l'ultima`,
			/** @param {string} who */
			proposalBy: (who) => di(who),
			latestFrame: "L'ultima versione dello shard",
			/** @param {number} n */
			proposalThreads: (n) => `Sulla proposta ${n}`,
			thisPage: 'Questa pagina',
			teamOnProposal: 'Il commento resta sulla proposta e lo vede solo il team.',
			/** @param {number} n */
			answeredBy: (n) =>
				n === 1
					? '1 proposta risponde a questo commento'
					: `${n} proposte rispondono a questo commento`,

			openProposal: 'Apri',
			onScreen: 'Questa',
		};
	}

	/** @param {boolean} touch */
	function EN(touch) {
		/**
 @param {number} n */
		const yours = (n) => (n === 1 ? '1 of your comments' : `${n} of your comments`);
		return {
			comment: 'Comment',
			cancel: 'Cancel',
			send: 'Send',
			save: 'Save',
			edit: 'Edit',
			delete: 'Delete',
			resolve: 'Resolve',
			reopen: 'Reopen',
			resolvedChip: 'Resolved',
			close: 'Close',
			list: 'List of comments',
			comments: 'Comments',
			/** @param {number} n */
			commentsCount: (n) => `Comments: ${n} open`,
			open: 'Open',
			resolvedTab: 'Resolved',
			empty: 'No comments yet.',
			press: 'Press',
			emptyHow: 'or Comment, then click a point of the page.',
			emptyTap: 'Tap Comment, then tap a point of the page.',
			noResolved: 'No resolved comments.',
			placeHint: touch
				? 'Tap a point of the page to comment on it'
				: 'Click a point of the page to comment on it (C key)',
			newComment: 'New comment',
			/** @param {number} n */
			thread: (n) => `Comment ${n}`,
			placeholder: 'Write a comment',
			yourName: 'Your name',
			nameHelp: 'Everyone sees it next to your comments.',
			nameNeeded: 'Type your name to sign the comment',
			toSend: 'to send',
			toSave: 'to save',
			as: 'Commenting as',
			noName: 'You have no name yet',
			setName: 'Pick a name',
			changeName: 'Change',
			verified: 'verified',
			revoked: 'Your personal link was revoked: you can read but not write.',
			revokedReply: 'Your personal link was revoked: you can read, not reply.',
			otherPages: 'Other pages',
			version: 'Version',
			goLatest: 'Go to the latest',
			/** @param {number} v */
			opensOn: (v) => `opens on v${v}`,
			confirmDelete: 'Delete it?',
			teamOnly: 'Team only',
			/** @param {{ by: string | null, version: number | null }} r */
			resolvedHow: (r) =>
				`Resolved${r.version ? ` in v${r.version}` : ''}` +
				(r.by === 'owner' ? ' by the owner' : r.by ? ` by ${r.by}` : ''),
			joinFailed: 'Invite not accepted.',
			deleted: 'Deleted comment',
			reply: 'Reply',
			/** @param {number} n */
			replies: (n) => (n === 1 ? '1 reply' : `${n} replies`),
			/** @param {number} v */
			writtenOn: (v) => `written on v${v}`,
			/** @param {number} v @param {number} l */
			olderVersion: (v, l) => `You are looking at version ${v}, the latest is ${l}.`,
			loadFailed: 'Comments not loaded.',
			/** @param {number} n @param {number} l */
			versionOf: (n, l) => `v${n} of ${l}`,
			hintTitle: 'Comment on any point',
			hintBody: touch
				? 'Tap Comment, then tap the spot on the page. No account needed.'
				: 'Press Comment, then click the spot on the page. No account needed.',
			hintStart: 'comment',
			hintStop: 'stop',
			gotIt: 'Got it',
			restore: 'Restore',
			sending: 'Sending…',
			notSent: 'Not sent.',
			retry: 'Try again',
			offline: 'the connection dropped',
			errOffline: 'The connection dropped: try again.',
			errInvite: 'This invite was already used or has expired: ask for a new one.',
			errTooMany: 'Too many requests in a short time: try again in a minute.',
			errFull: 'This shard has reached the most comments it can hold.',
			errAccepted: 'The proposal was already accepted.',
			errDiscarded: 'The proposal was already discarded.',
			/** @param {number} v */
			errConflict: (v) =>
				`Conflicts with v${v}: whoever proposed it has to update it before it can be accepted.`,
			errMarkers: 'The files still hold conflict markers: resolve them first.',
			errBehind: 'A newer version came out meanwhile: reload the page and try again.',
			errKey: 'Your team key is no longer valid: ask for a new invite.',
			errNotYours: 'You can only change your own comments.',
			errResolve: 'It is resolved by whoever wrote the comment, or by a verified name.',
			errDeleted: 'The comment was deleted.',
			errGone: 'It cannot be found: it may have been removed.',
			errGeneric: 'That did not work: try again.',
			edited: 'edited',
			/** @param {string} t */
			before: (t) => `Before the edit (${t})`,
			showAll: 'Show all',
			/** @param {number} n @param {number} e */
			showReplies: (n, e) =>
				`Show ${n === 1 ? '1 reply' : `${n} replies`}` +
				(e ? ` and ${e === 1 ? '1 event' : `${e} events`}` : ''),
			/** @param {number} n */
			newReplies: (n) => (n === 1 ? '1 new reply' : `${n} new replies`),
			copyLink: 'Copy the link to the comment',
			linkCopied: 'Link copied',
			copyFailed: 'The link was not copied: the browser does not allow it.',
			yesterday: 'yesterday',
			latestChip: 'Latest',
			nameNext: 'It applies to the comments you write from now on.',
			owner: 'the owner',
			someone: 'Someone',
			/** @param {HistoryEntry} e */
			event: (e) =>
				({
					write: e.reply ? 'replied' : 'wrote the comment',
					edit: 'edited a comment',
					delete: 'deleted a comment',
					restore: 'restored a comment',
					resolve: e.version ? `resolved the comment in v${e.version}` : 'resolved the comment',
					reopen: 'reopened the comment',
				})[e.kind],
			/** @param {number} n */
			proposalN: (n) => `Proposal ${n}`,
			/** @param {number} n */
			proposalsCount: (n) => (n === 1 ? '1 open proposal' : `${n} open proposals`),
			/** @param {number} n */
			proposalsWord: (n) => (n === 1 ? 'proposal' : 'proposals'),
			proposalsGroup: 'Proposals, team only',
			versionsGroup: 'Versions',
			/** @param {number} v */
			fromV: (v) => `from v${v}`,
			conflictChip: 'In conflict',
			proposalChip: 'Proposal',
			/** @param {number} n @param {string | null} who */
			fromProposal: (n, who) => `from proposal ${n}${who ? ` by ${who}` : ''}`,
			noMessage: 'No message',
			/** @param {number[]} ns */
			answersList: (ns) => `answers ${ns.map((n) => `#${n}`).join(', ')}`,
			answersWord: 'answers',
			proposalGone: 'This proposal is no longer open: it was accepted or discarded.',
			/** @param {number} v @param {number} l */
			startsFrom: (v, l) => (v === l ? `starts from v${v}, the latest` : `starts from v${v}`),
			/** @param {number} v @param {string} who */
			conflictSentence: (v, who) =>
				`Conflicts with v${v}: ${who} has to update it before it can be accepted.`,
			/** @param {string[]} files */
			conflictFiles: (files) =>
				`${files.length === 1 ? 'File in conflict' : 'Files in conflict'}: ${files.join(', ')}.`,
			compare: 'Compare',
			sideBySide: 'Side by side',
			discard: 'Discard',
			discarding: 'Discarding…',
			discardWhy: 'Why discard it? (optional)',
			/** @param {number} n */
			acceptAs: (n) => `Accept as v${n}`,
			accepting: 'Publishing…',
			/** @param {number} n @param {number} v */
			acceptAsk: (n, v) => `Publish proposal ${n} as v${v}? Everyone will see it, the client too.`,
			confirm: 'Confirm',
			/** @param {number} n @param {number} v */
			acceptedAs: (n, v) => `Proposal ${n} published as v${v}.`,
			/** @param {number} n */
			discarded: (n) => `Proposal ${n} discarded.`,
			acceptFailed: 'Proposal not accepted.',
			discardFailed: 'Proposal not discarded.',
			proposalTeamOnly: "This is a proposal's preview: only the team sees it.",
			openShard: 'Open the shard',
			/** @param {number} v @param {number} n */
			resolvedSince: (v, n) => `Since your last visit, v${v} resolved ${yours(n)}.`,
			/** @param {number} n */
			resolvedSinceMany: (n) => `Since your last visit, the new versions resolved ${yours(n)}.`,
			show: 'Show',
			/** @param {number} v */
			latestPane: (v) => `v${v}, the latest`,
			/** @param {string} who */
			proposalBy: (who) => `by ${who}`,
			latestFrame: 'The latest version of the shard',
			/** @param {number} n */
			proposalThreads: (n) => `On proposal ${n}`,
			thisPage: 'This page',
			teamOnProposal: 'The comment stays on the proposal, and only the team sees it.',
			/** @param {number} n */
			answeredBy: (n) =>
				n === 1 ? '1 proposal answers this comment' : `${n} proposals answer this comment`,

			openProposal: 'Open',
			onScreen: 'This one',
		};
	}
})();
