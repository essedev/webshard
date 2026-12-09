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

	const T = /^it\b/i.test(navigator.language) ? IT() : EN();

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
	// arrives as `#i=<code>`), a guest's personal link for this mock (`#r=<key>`), or a key the
	// browser makes. Keys move to storage and leave the address bar, so copying the URL does not
	// share them.
	const MEMBER_KEY = 'webshard:member';
	const REVIEWER_KEY = `webshard:r:${mockId}`;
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
			ui.error = T.joinError(String(/** @type {Error} */ (e).message));
		}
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
		error: '',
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
		/** @type {{ key: string, message: string } | null} */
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
		// side; the reason field of a discard being open; the decision on its way; its failure.
		/** @type {'latest' | 'proposal' | 'split'} */
		compare: 'proposal',
		discarding: false,
		/** @type {'' | 'accept' | 'discard'} */
		deciding: '',
		decideError: '',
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

	// The revision of the proposal on show that the frame loaded: an update, by whoever made it or
	// by a merge onto a newer version, reloads the frame, so nobody accepts files they have not seen.
	/** @type {number | null} */
	let shownRev = null;
	let framePath = '';

	async function refresh() {
		await joined;
		try {
			data = await request('GET', '');
			const p = proposalOnShow();
			if (p) {
				if (shownRev !== null && p.rev !== shownRev && framePath) {
					iframe.src = `${frameOrigin}${framePath}`;
				}
				shownRev = p.rev;
			}
			await reloadHistory();
			ui.error = '';
		} catch (e) {
			ui.error = T.loadError(String(/** @type {Error} */ (e).message));
		}
		render();
	}

	/** @param {() => Promise<void>} action */
	async function run(action) {
		try {
			await action();
			await reloadHistory();
			ui.error = '';
		} catch (e) {
			ui.error = /** @type {Error} */ (e).message;
		}
		render();
	}

	// The open history follows every change, the reviewer's own and those the room signals.
	async function reloadHistory() {
		const open = ui.history;
		if (!open) return;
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
		ui.decideError = '';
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
			location.href = keep(`/${mockId}/`);
		} catch (e) {
			const message = /** @type {Error} */ (e).message;
			ui.decideError = kind === 'accept' ? T.acceptFailed(message) : T.discardFailed(message);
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

	// Pins, numbers and the list are about threads: the comments without a parent.
	function visible() {
		return data.comments.filter(
			(c) => !c.parentId && inScope(c) && (ui.showResolved || c.resolvedAt === null),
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
		return first ? `${first.author.name}: ${first.body}` : '';
	}

	function render() {
		if (!commentsOn || !page) return;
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
		position();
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
					h('span', {}, ui.error),
					iconButton('close', T.close, () => ((ui.error = ''), render())),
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
					'aria-expanded': String(ui.panel),
					onclick: () => ((ui.panel = !ui.panel), render()),
				},
				h('span', { class: 'label' }, T.threads),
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
				ICON(),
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
					h('b', {}, p.by),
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
					team && v.fromProposal ? T.fromProposal(v.fromProposal, v.proposedBy ?? null) : '';
				const msg = [v.message ?? '', from].filter(Boolean).join(' · ');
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
		[p.message ?? T.noMessage, p.resolves.length > 0 ? T.resolvesList(p.resolves) : '']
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
						T.resolvesWord,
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
		const actions = ui.discarding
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
								ui.decideError = '';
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
							disabled: busy || conflict,
							title: conflict ? T.acceptBlocked : undefined,
							onclick: () => decide('accept'),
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
						h('b', {}, p.by),
						` · ${conflict ? T.conflictWith(data.latest) : T.startsFrom(p.base, data.latest)}`,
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
							p.conflicts.length > 0 ? `${T.conflictFiles(p.conflicts)} ` : '',
							T.mustUpdate(p.by),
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
				? h('p', { class: 'err', role: 'alert' }, icon('alert'), h('span', {}, ui.decideError))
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
				p ? T.proposalBy(p.by) : '',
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
				h(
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
			const sameDoc = c.page === page && onShow(c);
			const mine = (c.proposal ?? null) !== null;
			const href =
				mine && p
					? `${proposalHref(p, c.page)}#c=${c.id}`
					: `/${mockId}/@${c.version}/${pathHref(c.page)}#c=${c.id}`;
			const meta = [
				c.page === page ? (mine ? '' : `v${c.version}`) : c.page,
				replies.length > 0 ? T.replies(replies.length) : '',
				!local && c.page === page ? T.notFound : '',
			]
				.filter(Boolean)
				.join(' · ');
			return h(
				'li',
				{},
				h(
					'button',
					{
						class: `item${c.resolvedAt ? ' done' : ''}${c.id === active ? ' on' : ''}`,
						onclick: () => {
							if (local || sameDoc) openComment(c.id);
							else location.href = keep(href);
						},
					},
					tag(numbers.get(c.id), c),
					h(
						'span',
						{ class: 'line' },
						c.deleted ? h('em', { class: 'gone' }, T.deleted) : h('b', {}, c.author.name),
						!c.deleted && c.author.verified ? verifiedMark() : null,
						h('span', { class: 'meta' }, meta),
						c.teamOnly && !mine ? h('span', { class: 'chip team' }, T.teamOnly) : null,
					),
					h('span', { class: 'body' }, c.deleted ? (replies[0]?.body ?? '') : c.body),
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
							h('span', {}, T.as, ' ', h('b', {}, me.name)),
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
							h('p', { class: 'keys' }, T.press, ' ', h('kbd', {}, 'C'), ' ', T.emptyHow),
						)
				: null;

		return h(
			'aside',
			{ class: 'panel', 'aria-label': T.list },
			h(
				'header',
				{},
				h('strong', { class: 'grow' }, T.threads),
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
		h('span', { class: 'keys' }, h('kbd', {}, MOD), ' ', h('kbd', {}, '↵'), ` ${what}`);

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
	const signedAs = () => (data.me && 'name' in data.me ? data.me.name : load(NAME_KEY));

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
			ui.sendError = { key, message };
			say(T.notSent(message));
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
					h('span', { class: 'grow' }, T.notSent(ui.sendError.message)),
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
				h('b', {}, m.author.name),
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
				h(
					'span',
					{ class: 'grow' },
					h('b', {}, e.actor === 'owner' ? T.theOwner : (e.actor ?? T.someone)),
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
				ui.error = T.copyFailed;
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
					h('b', {}, p.by),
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
		// the page, and passes on the keys like the other frame.
		if (latestFrame && e.source === latestFrame.contentWindow) {
			if (m.type === 'ready') latestReady = true;
			else if (m.type === 'key') {
				if (m.key === 'Escape') escape();
				else togglePlacing();
			}
			return;
		}
		if (e.source !== iframe.contentWindow) return;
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
						if (focusId && data.comments.some((c) => c.id === focusId)) openComment(focusId);
					});
				} else render();
				break;
			}
			case 'placed':
				placed = new Set(m.ids);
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
		}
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

	document.addEventListener('keydown', (e) => {
		if (embedded && e.key === 'Escape') return escape();
		if (!commentsOn) return;
		const inField =
			e.target instanceof HTMLElement &&
			(e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
		if (
			e.key === 'Escape' &&
			(ui.placing || ui.popover || ui.versions || ui.naming || ui.discarding)
		) {
			escape();
		} else if (e.key?.toLowerCase() === 'c' && !inField && !e.metaKey && !e.ctrlKey && !e.altKey) {
			togglePlacing();
		}
	});

	// Live updates: the room of the mock says "changed" and the page reads again. A dropped
	// connection retries with a growing pause; the tab coming back to the foreground reads anyway.
	let backoff = 1000;
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let soon;
	function listen() {
		const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/_c/${mockId}/live`);
		ws.addEventListener('open', () => (backoff = 1000));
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

	function ICON() {
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', '0 0 20 20');
		svg.setAttribute('aria-hidden', 'true');
		svg.innerHTML =
			'<path d="M4 4h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>';
		return svg;
	}

	// The icons of the boxes, on a 16px grid in the text color. Fixed markup, never user input.
	const ICONS = {
		check: '<path d="M3.5 8.5l3 3 6-7"/>',
		close: '<path d="M4 4l8 8M12 4l-8 8"/>',
		edit: '<path d="M10.5 3l2.5 2.5L6 12.5H3.5V10z"/>',
		trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
		alert: '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.8v3.7M8 11v.2"/>',
		lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7"/>',
		reopen: '<path d="M2.8 8a5.2 5.2 0 1 0 1.5-3.7"/><path d="M2.5 2.5v2.5H5"/>',
		link: '<path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-.6.6"/><path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l.6-.6"/>',
		down: '<path d="M8 3.5v9M4 8.5l4 4 4-4"/>',
		chevron: '<path d="M4.5 6.5L8 10l3.5-3.5"/>',
		verified:
			'<path d="M8 1.5l1.7 1.3 2.1-.1.6 2 1.7 1.3-.7 2 .7 2-1.7 1.3-.6 2-2.1-.1L8 14.5l-1.7-1.3-2.1.1-.6-2-1.7-1.3.7-2-.7-2 1.7-1.3.6-2 2.1.1z" fill="currentColor" stroke="none"/>' +
			'<path d="M5.6 8.2l1.6 1.6 3.2-3.4" stroke="#fff" stroke-width="1.5"/>',
	};

	/** @param {keyof typeof ICONS} name */
	function icon(name) {
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', '0 0 16 16');
		svg.setAttribute('aria-hidden', 'true');
		svg.setAttribute('fill', 'none');
		svg.setAttribute('stroke', 'currentColor');
		svg.setAttribute('stroke-width', '1.6');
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

	function IT() {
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
			list: 'Elenco dei thread',
			threads: 'Thread',
			open: 'Aperti',
			resolvedTab: 'Risolti',
			empty: 'Ancora nessun thread.',
			press: 'Premi',
			emptyHow: 'o Commenta, poi clicca un punto della pagina.',
			noResolved: 'Nessun thread risolto.',
			placeHint: 'Clicca un punto della pagina per commentarlo (tasto C)',
			newComment: 'Nuovo commento',
			/** @param {number} n */
			thread: (n) => `Thread ${n}`,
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
			notFound: 'non trovato su questa versione',
			confirmDelete: 'Eliminare?',
			teamOnly: 'Solo team',
			/** @param {{ by: string | null, version: number | null }} r */
			resolvedHow: (r) =>
				`Risolto${r.version ? ` nella v${r.version}` : ''}` +
				(r.by === 'owner' ? ' dal proprietario' : r.by ? ` da ${r.by}` : ''),
			/** @param {string} m */
			joinError: (m) => `Invito non valido (${m}).`,
			deleted: 'Commento eliminato',
			reply: 'Rispondi',
			/** @param {number} n */
			replies: (n) => (n === 1 ? '1 risposta' : `${n} risposte`),
			/** @param {number} v */
			writtenOn: (v) => `scritto sulla v${v}`,
			/** @param {number} v @param {number} l */
			olderVersion: (v, l) => `Stai guardando la versione ${v}, l'ultima è la ${l}.`,
			/** @param {string} m */
			loadError: (m) => `Commenti non caricati (${m}).`,
			/** @param {number} n @param {number} l */
			versionOf: (n, l) => `v${n} di ${l}`,
			hintTitle: 'Commenta qualunque punto',
			hintBody: 'Premi Commenta, poi clicca il punto della pagina. Non serve un account.',
			hintStart: 'commenta',
			hintStop: 'esci',
			gotIt: 'Ho capito',
			restore: 'Ripristina',
			sending: 'Invio…',
			/** @param {string} m */
			notSent: (m) => `Non inviato: ${m}.`,
			retry: 'Riprova',
			offline: 'la connessione è caduta',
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
			copyLink: 'Copia il link al thread',
			linkCopied: 'Link copiato',
			copyFailed: 'Il link non si è copiato: il browser non lo permette.',
			yesterday: 'ieri',
			latestChip: 'Ultima',
			nameNext: 'Vale per i commenti che scriverai da ora.',
			theOwner: 'Il proprietario',
			someone: 'Qualcuno',
			/** @param {HistoryEntry} e */
			event: (e) =>
				({
					write: e.reply ? 'ha risposto' : 'ha aperto il thread',
					edit: 'ha modificato un commento',
					delete: 'ha eliminato un commento',
					restore: 'ha ripristinato un commento',
					resolve: e.version ? `ha risolto il thread nella v${e.version}` : 'ha risolto il thread',
					reopen: 'ha riaperto il thread',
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
			fromProposal: (n, who) => `dalla proposta ${n}${who ? ` di ${who}` : ''}`,
			noMessage: 'Senza messaggio',
			/** @param {number[]} ns */
			resolvesList: (ns) => `risolve ${ns.map((n) => `#${n}`).join(', ')}`,
			resolvesWord: 'risolve',
			proposalGone: 'Questa proposta non è più aperta: è stata accettata o scartata.',
			/** @param {number} v @param {number} l */
			startsFrom: (v, l) => (v === l ? `parte dalla v${v}, l'ultima` : `parte dalla v${v}`),
			/** @param {number} v */
			conflictWith: (v) => `in conflitto con la v${v}`,
			/** @param {string[]} files */
			conflictFiles: (files) => `File in conflitto: ${files.join(', ')}.`,
			/** @param {string} who */
			mustUpdate: (who) => `${who} deve aggiornarla prima che si possa accettare.`,
			compare: 'Confronto',
			sideBySide: 'Affiancate',
			discard: 'Scarta',
			discarding: 'Scarto…',
			discardWhy: 'Perché la scarti? (facoltativo)',
			/** @param {number} n */
			acceptAs: (n) => `Accetta come v${n}`,
			accepting: 'Accetto…',
			acceptBlocked:
				"Non si può accettare finché è in conflitto con l'ultima versione: chi l'ha proposta deve aggiornarla.",
			/** @param {string} m */
			acceptFailed: (m) => `Proposta non accettata: ${m}.`,
			/** @param {string} m */
			discardFailed: (m) => `Proposta non scartata: ${m}.`,
			/** @param {number} v */
			latestPane: (v) => `v${v}, l'ultima`,
			/** @param {string} who */
			proposalBy: (who) => `di ${who}`,
			latestFrame: "L'ultima versione dello shard",
			/** @param {number} n */
			proposalThreads: (n) => `Sulla proposta ${n}`,
			thisPage: 'Questa pagina',
			teamOnProposal: 'Il commento resta sulla proposta e lo vede solo il team.',
			/** @param {number} n */
			answeredBy: (n) =>
				n === 1
					? '1 proposta risponde a questo thread'
					: `${n} proposte rispondono a questo thread`,
			openProposal: 'Apri',
			onScreen: 'Questa',
		};
	}

	function EN() {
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
			list: 'List of threads',
			threads: 'Threads',
			open: 'Open',
			resolvedTab: 'Resolved',
			empty: 'No threads yet.',
			press: 'Press',
			emptyHow: 'or Comment, then click a point of the page.',
			noResolved: 'No resolved threads.',
			placeHint: 'Click a point of the page to comment on it (C key)',
			newComment: 'New comment',
			/** @param {number} n */
			thread: (n) => `Thread ${n}`,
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
			notFound: 'not found on this version',
			confirmDelete: 'Delete it?',
			teamOnly: 'Team only',
			/** @param {{ by: string | null, version: number | null }} r */
			resolvedHow: (r) =>
				`Resolved${r.version ? ` in v${r.version}` : ''}` +
				(r.by === 'owner' ? ' by the owner' : r.by ? ` by ${r.by}` : ''),
			/** @param {string} m */
			joinError: (m) => `Invite not accepted (${m}).`,
			deleted: 'Deleted comment',
			reply: 'Reply',
			/** @param {number} n */
			replies: (n) => (n === 1 ? '1 reply' : `${n} replies`),
			/** @param {number} v */
			writtenOn: (v) => `written on v${v}`,
			/** @param {number} v @param {number} l */
			olderVersion: (v, l) => `You are looking at version ${v}, the latest is ${l}.`,
			/** @param {string} m */
			loadError: (m) => `Comments not loaded (${m}).`,
			/** @param {number} n @param {number} l */
			versionOf: (n, l) => `v${n} of ${l}`,
			hintTitle: 'Comment on any point',
			hintBody: 'Press Comment, then click the spot on the page. No account needed.',
			hintStart: 'comment',
			hintStop: 'stop',
			gotIt: 'Got it',
			restore: 'Restore',
			sending: 'Sending…',
			/** @param {string} m */
			notSent: (m) => `Not sent: ${m}.`,
			retry: 'Retry',
			offline: 'the connection dropped',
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
			copyLink: 'Copy the link to the thread',
			linkCopied: 'Link copied',
			copyFailed: 'The link was not copied: the browser does not allow it.',
			yesterday: 'yesterday',
			latestChip: 'Latest',
			nameNext: 'It applies to the comments you write from now on.',
			theOwner: 'The owner',
			someone: 'Someone',
			/** @param {HistoryEntry} e */
			event: (e) =>
				({
					write: e.reply ? 'replied' : 'opened the thread',
					edit: 'edited a comment',
					delete: 'deleted a comment',
					restore: 'restored a comment',
					resolve: e.version ? `resolved the thread in v${e.version}` : 'resolved the thread',
					reopen: 'reopened the thread',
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
			resolvesList: (ns) => `resolves ${ns.map((n) => `#${n}`).join(', ')}`,
			resolvesWord: 'resolves',
			proposalGone: 'This proposal is no longer open: it was accepted or discarded.',
			/** @param {number} v @param {number} l */
			startsFrom: (v, l) => (v === l ? `starts from v${v}, the latest` : `starts from v${v}`),
			/** @param {number} v */
			conflictWith: (v) => `in conflict with v${v}`,
			/** @param {string[]} files */
			conflictFiles: (files) =>
				`${files.length === 1 ? 'File in conflict' : 'Files in conflict'}: ${files.join(', ')}.`,
			/** @param {string} who */
			mustUpdate: (who) => `${who} has to update it before it can be accepted.`,
			compare: 'Compare',
			sideBySide: 'Side by side',
			discard: 'Discard',
			discarding: 'Discarding…',
			discardWhy: 'Why discard it? (optional)',
			/** @param {number} n */
			acceptAs: (n) => `Accept as v${n}`,
			accepting: 'Accepting…',
			acceptBlocked:
				'It cannot be accepted while it conflicts with the latest version: whoever proposed it has to update it.',
			/** @param {string} m */
			acceptFailed: (m) => `Proposal not accepted: ${m}.`,
			/** @param {string} m */
			discardFailed: (m) => `Proposal not discarded: ${m}.`,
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
				n === 1 ? '1 proposal answers this thread' : `${n} proposals answer this thread`,
			openProposal: 'Open',
			onScreen: 'This one',
		};
	}
})();
