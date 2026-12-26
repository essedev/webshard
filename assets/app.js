// @ts-check
// The management page of webshard, at /_app/ on the app origin: the mocks with their open threads
// and expiry, one mock with its versions, proposals, link and guests, the boards that lay mocks out
// side by side, the team, the activity log, and publishing or proposing by dropping a file or a
// folder. It calls the same /_api routes as the CLI, with the
// member key this browser got from a one-time invite (`#i=<code>`). Text from the API is always
// set through textContent.

(() => {
	/**
	 * @typedef {{ n: number, token: string, rev: number, base: number,
	 *   state: 'open' | 'conflict' | 'accepted' | 'discarded', conflicts: string[],
	 *   message: string | null, resolves: number[], by: string, entry: string, files: string[],
	 *   createdAt: string, updatedAt: string, decidedBy?: string, decidedAt?: string,
	 *   acceptedAs?: number, reason?: string | null, url: string }} Proposal
	 */
	/**
	 * @typedef {{ id: string, url: string, label: string, version: number, open: number,
	 *   versions: { n: number, entry: string, files: string[], createdAt: string, message?: string,
	 *     by?: string, fromProposal?: number }[],
	 *   proposals?: Proposal[], openProposals?: number,
	 *   comments: boolean, files: string[], entry: string, createdAt: string, updatedAt: string,
	 *   expiresAt: string | null, deletedAt: string | null, live: boolean }} Mock
	 */
	/**
	 * @typedef {{ id: string, shard: string, version: number | null, proposal: number | null,
	 *   page: string | null, title: string | null, section: string | null, w: number }} BoardFrame
	 */
	/**
	 * @typedef {{ id: string, url: string, title: string,
	 *   sections: { id: string, title: string, note: string | null }[], frames: BoardFrame[],
	 *   rev: number, by: string, createdAt: string, updatedAt: string, expiresAt: string | null,
	 *   deletedAt: string | null, live: boolean }} Board
	 */
	/** A version that came out after the one a push started from. @typedef {{ n: number, by: string | null, message: string | null, fromProposal: number | null, proposedBy?: string | null }} Since */
	/** An API failure with its status and JSON body: a 409 says what to do next. @typedef {Error & { status?: number, body?: Record<string, any> }} ApiError */
	/** @typedef {{ id: string, name: string, role: string, created_at: string, revoked_at?: string | null, devices?: number }} Person */
	/** @typedef {{ at: string, actor: string, action: string, mock_id: string | null, detail: Record<string, unknown> | null }} Activity */
	/** A note on a board, as /_api/boards/<id>/marks lists it. @typedef {{ id: string, kind: string, on: string | null, data: { text?: string }, author: { name: string } }} BoardNote */
	/** A comment as /_api/mocks/<id>/comments lists it: only what the links to a thread need. @typedef {{ id: string, number: number | null, parentId: string | null, version: number, proposal: number | null, page: string }} Comment */
	/** The latest version of a shard as this page last showed it. @typedef {{ version: number, files: string[], entry: string }} Shown */

	const root = /** @type {HTMLElement} */ (document.getElementById('app'));
	const T = /^it\b/i.test(navigator.language) ? IT() : EN();
	const KEY = 'webshard:member';

	/** @param {string} k */
	const load = (k) => {
		try {
			return localStorage.getItem(k);
		} catch {
			return null;
		}
	};
	/** @param {string} k @param {string | null} v */
	const save = (k, v) => {
		try {
			if (v === null) localStorage.removeItem(k);
			else localStorage.setItem(k, v);
		} catch {
			// Storage blocked: the page works until it is closed.
		}
	};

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
			else if (k in el) /** @type {any} */ (el)[k] = v;
			else el.setAttribute(k, v === true ? '' : String(v));
		}
		for (const c of children) {
			if (c === null || c === undefined || c === false) continue;
			el.append(typeof c === 'string' ? document.createTextNode(c) : c);
		}
		return el;
	}

	// The webshard mark: a tile with three round corners and a sharp one in the brand color.
	function mark() {
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', '0 0 64 64');
		svg.setAttribute('aria-hidden', 'true');
		svg.innerHTML =
			'<path d="M8 56V22a14 14 0 0 1 14-14h20a14 14 0 0 1 14 14v20a14 14 0 0 1-14 14Z" fill="currentColor"/>' +
			'<path d="M8 56V38l18 18Z" fill="#2f6bff"/>';
		return svg;
	}

	// API. A 401 means the key is gone (revoked, member removed): the page forgets it.
	/** @param {string} method @param {string} path @param {object | FormData} [body] */
	async function api(method, path, body) {
		/** @type {Record<string, string>} */
		const headers = { Authorization: `Bearer ${load(KEY) ?? ''}` };
		let payload;
		if (body instanceof FormData) payload = body;
		else if (body) {
			payload = JSON.stringify(body);
			headers['Content-Type'] = 'application/json';
		}
		const res = await fetch(`/_api${path}`, { method, headers, body: payload });
		if (res.status === 401) {
			save(KEY, null);
			state.me = null;
			render();
			throw said(T.signedOut);
		}
		if (!res.ok) {
			/** @type {Record<string, any>} */
			let body = {};
			try {
				body = await res.json();
			} catch {
				// Not JSON: the status says it.
			}
			throw Object.assign(new Error(body.error ?? String(res.status)), {
				status: res.status,
				body,
			});
		}
		return res.status === 204 ? null : res.json();
	}

	const state = {
		/** @type {{ name: string, role: string } | null} */
		me: null,
		error: '',
		/** The server's own words behind an error the dictionaries do not know. */
		detail: '',
		notice: '',
		/** The link just made (an invite), shown until the view changes. @type {{ label: string, url: string } | null} */
		made: null,
		/** Files dropped on a mock, waiting to be published or proposed. @type {Pending | null} */
		pending: null,
	};
	/**
	 * @typedef {{ id: string, entries: { path: string, file: File }[], base: number | null,
	 *   entry: string, message: string, step: 'choose' | 'behind' | 'force' | 'conflict',
	 *   sending: boolean, since: Since[], latest: number, conflicts: string[],
	 *   author: string | null }} Pending
	 */
	// The latest version of each mock as this page last showed it: the base of what is dropped on
	// it, so a push from a stale page cannot silently replace what came out meanwhile, and the
	// files it has, so a dropped page lands on the page it replaces.
	/** @type {Map<string, Shown>} */
	const loaded = new Map();

	/** @param {() => Promise<void>} action */
	// A notice stays until the next action, across the renders and the navigation it causes.
	async function run(action) {
		state.error = '';
		state.detail = '';
		state.notice = '';
		try {
			await action();
		} catch (e) {
			({ text: state.error, detail: state.detail } = explain(e));
		}
		render();
	}

	/** An error whose message is already a sentence of the dictionaries. @param {string} text */
	function said(text) {
		return Object.assign(new Error(text), { known: true });
	}

	// Errors from the server arrive in English. The ones a person can meet here become a sentence
	// of the dictionaries; any other one becomes the generic sentence, with the server's words
	// kept as a detail for whoever has to look into it.
	/** @param {unknown} e @returns {{ text: string, detail: string }} */
	function explain(e) {
		const err = /** @type {ApiError & { known?: boolean }} */ (e);
		if (err?.known) return { text: err.message, detail: '' };
		const m = String(err?.message ?? '');
		/** @type {[RegExp, (x: RegExpExecArray) => string][]} */
		const known = [
			[/invite was already used or has expired|^invalid invite$/, () => T.inviteUsed],
			[/^too many (writes|attempts)/, () => T.tooMany],
			[/^too many comments$/, () => T.tooManyComments],
			[/^proposal (\d+) was already/, (x) => T.alreadyDecided(Number(x[1]))],
			[/^proposal \d+ conflicts with version (\d+)/, (x) => T.conflictSentence(Number(x[1]), null)],
			[/^conflict markers are still in (.+?): /, (x) => T.markers(x[1])],
			[/^version (\d+) came out after version \d+/, (x) => T.behindError(Number(x[1]))],
			[
				/^(not found|deleted|no such shard|the shard was removed|no proposal \d+)$/,
				() => T.notFound,
			],
			[/^the board was removed$/, () => T.boardGone],
			[/^the board changed since revision/, () => T.boardChanged],
			[/^"(.+)" is already in the team$/, (x) => T.nameTaken(x[1])],
			[/^"(.+)" already has a personal link/, (x) => T.guestTaken(x[1])],
			[/^name must be/, () => T.nameNeeded],
			[/^title must be/, () => T.titleNeeded],
			[/^invalid label$/, () => T.labelTooLong],
			[/^only the owner can do this$/, () => T.ownerOnly],
			[/^the owner cannot be removed$/, () => T.ownerStays],
			[/^more than \d+ (files|bytes)$|^413$/, () => T.tooBig],
			[/^invalid path: (.+)$/, (x) => T.badPath(x[1])],
			[/^entry page is missing/, () => T.needIndex],
			[/^a shard holds at most (\d+) open proposals$/, (x) => T.tooManyProposals(Number(x[1]))],
			[/keeps changing: try again$/, () => T.busy],
			[/^Failed to fetch$|NetworkError|^Load failed$/, () => T.offline],
		];
		for (const [re, say] of known) {
			const x = re.exec(m);
			if (x) return { text: say(x), detail: '' };
		}
		return { text: T.failed, detail: m };
	}

	/** Whether a name is the owner's placeholder: the owner who never gave a name. @param {string | null | undefined} name */
	function unnamed(name) {
		return !name || name === 'owner';
	}
	/** A person's name inside a sentence: "il proprietario" for the owner without one. @param {string | null | undefined} name */
	const who = (name) => (unnamed(name) ? T.theOwner : /** @type {string} */ (name));
	/** The same at the start of a line. @param {string | null | undefined} name */
	const Who = (name) => (unnamed(name) ? T.TheOwner : /** @type {string} */ (name));

	// Routes live in the hash: #/ (mocks), #/m/<id>, #/boards, #/b/<id>, #/team, #/activity.
	function route() {
		const [, view = '', id = ''] = location.hash.replace(/^#/, '').split('/');
		return { view, id };
	}

	// An invite pasted into a tab that already shows the page changes only the hash.
	addEventListener('hashchange', () => {
		state.made = null;
		state.error = '';
		state.detail = '';
		state.pending = null;
		if (/^#i=/.test(location.hash)) start();
		else render();
	});

	async function join(/** @type {string} */ code) {
		const res = await fetch('/_c/join', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ code, device: 'browser', replace: load(KEY) ?? undefined }),
		});
		const body = await res.json();
		if (!res.ok) throw new Error(body.error ?? String(res.status));
		save(KEY, body.key);
	}

	async function start() {
		const invite = /^#i=([0-9A-Za-z]{22})$/.exec(location.hash);
		if (invite) {
			history.replaceState(null, '', '/_app/#/');
			try {
				await join(invite[1]);
			} catch (e) {
				({ text: state.error, detail: state.detail } = explain(e));
			}
		}
		if (load(KEY)) {
			try {
				state.me = await api('GET', '/me');
			} catch {
				state.me = null;
			}
		}
		render();
	}

	// One render per change: the view asks the API for what it shows. A view that is not on screen
	// yet says it is loading when the answer takes a moment, so a slow network is not a frozen
	// page; a render after an action keeps the view in place until the new one is ready.
	let generation = 0;
	let onScreen = '';
	async function render() {
		const mine = ++generation;
		if (!state.me) {
			onScreen = '';
			root.replaceChildren(gate());
			return;
		}
		const { view, id } = route();
		const where = `${view}/${id}`;
		const wait =
			where === onScreen
				? 0
				: setTimeout(() => {
						if (mine !== generation) return;
						root.replaceChildren(
							topBar(view),
							h(
								'main',
								{ class: 'main' },
								h('p', { class: 'loading muted', role: 'status' }, T.loading),
							),
						);
					}, 150);
		let body;
		try {
			if (view === 'm' && id) body = await mockView(id);
			else if (view === 'boards') body = await boardsView();
			else if (view === 'b' && id) body = await boardView(id);
			else if (view === 'team') body = await teamView();
			else if (view === 'activity') body = await activityView();
			else body = await listView();
		} catch (e) {
			body = loadError(e, view);
		}
		clearTimeout(wait);
		if (mine !== generation) return;
		onScreen = where;
		const pending = state.pending && view === 'm' && id === state.pending.id ? state.pending : null;
		root.replaceChildren(
			topBar(view),
			h(
				'main',
				{ class: 'main' },
				state.error ? banner('error', state.error, state.detail) : null,
				state.notice ? banner('notice', state.notice) : null,
				state.made ? madeLink(state.made) : null,
				pending ? pendingPanel(pending) : null,
				body,
			),
		);
		// A step of the publishing panel puts the focus where the next decision is.
		/** @type {HTMLElement | null} */ (root.querySelector('[data-autofocus]'))?.focus();
	}

	// Without a key the page has nothing to show but how to get one. An invite that did not work
	// says what to do instead, so the general sentence would only repeat it.
	function gate() {
		return h(
			'section',
			{ class: 'gate' },
			h(
				'div',
				{ class: 'card' },
				h('span', { class: 'brand' }, mark(), 'webshard'),
				h('h1', {}, T.gateTitle),
				state.error
					? banner('error', state.error, state.detail)
					: h('p', { class: 'muted' }, T.needInvite),
			),
		);
	}

	// A view that could not load: a shard or a board that is not there says so and leads back to
	// its list; anything else offers to try again, in place of the view.
	/** @param {unknown} e @param {string} view */
	function loadError(e, view) {
		const status = /** @type {ApiError} */ (e).status;
		const { text, detail } = explain(e);
		if ((status === 404 || status === 410) && (view === 'm' || view === 'b')) {
			return h(
				'div',
				{ class: 'empty card failed', role: 'alert' },
				svg(ALERT),
				h('p', {}, view === 'b' ? T.boardNotFound : T.shardNotFound),
				h(
					'a',
					{ class: 'button secondary', href: view === 'b' ? '#/boards' : '#/' },
					view === 'b' ? T.allBoards : T.allShards,
				),
			);
		}
		return h(
			'div',
			{ class: 'empty card failed', role: 'alert' },
			svg(ALERT),
			h('p', {}, text === T.failed ? T.loadFailed : text),
			detail ? h('p', { class: 'muted small detail' }, detail) : null,
			h('button', { class: 'secondary', type: 'button', onclick: () => render() }, T.retry),
		);
	}

	/** The bar on top, like the review page's: the mark, the four views, who is signed in. @param {string} view */
	function topBar(view) {
		/** @param {string} href @param {string} label @param {boolean} on */
		const tab = (href, label, on) =>
			h('a', { href, class: on ? 'on' : '', 'aria-current': on ? 'page' : undefined }, label);
		const me = /** @type {{ name: string, role: string }} */ (state.me);
		return h(
			'header',
			{ class: 'top' },
			h('a', { class: 'brand', href: '#/' }, mark(), 'webshard'),
			h(
				'nav',
				{ class: 'tabs' },
				tab('#/', T.mocks, view === '' || view === 'm'),
				tab('#/boards', T.boards, view === 'boards' || view === 'b'),
				tab('#/team', T.team, view === 'team'),
				tab('#/activity', T.activity, view === 'activity'),
			),
			h('span', { class: 'grow' }),
			h(
				'span',
				{ class: 'me' },
				h('span', { class: 'av', 'aria-hidden': 'true' }, Who(me.name).slice(0, 1).toUpperCase()),
				h('span', { class: 'who' }, Who(me.name)),
				// The owner without a name already reads "Il proprietario": the role would repeat it.
				unnamed(me.name)
					? null
					: h('span', { class: 'chip' }, me.role === 'owner' ? T.owner : T.member),
			),
		);
	}

	/** @param {'error' | 'notice'} kind @param {string} text @param {string} [detail] */
	function banner(kind, text, detail) {
		return h(
			'div',
			{ class: `banner ${kind}`, role: kind === 'error' ? 'alert' : 'status' },
			svg(kind === 'error' ? ALERT : CHECK),
			h('span', {}, text, detail ? h('small', { class: 'detail' }, T.detailOf(detail)) : null),
		);
	}

	/** @param {{ label: string, url: string }} made */
	function madeLink(made) {
		return h(
			'div',
			{ class: 'made' },
			h('b', {}, made.label),
			h(
				'div',
				{ class: 'row' },
				h('input', {
					readOnly: true,
					value: made.url,
					onfocus: (/** @type {Event} */ e) => /** @type {HTMLInputElement} */ (e.target).select(),
				}),
				copyButton(made.url),
			),
		);
	}

	/** @param {string} text @param {string} [label] */
	function copyButton(text, label = T.copy) {
		return h(
			'button',
			{
				class: 'secondary',
				type: 'button',
				onclick: async (/** @type {Event} */ e) => {
					const b = /** @type {HTMLButtonElement} */ (e.currentTarget);
					try {
						await navigator.clipboard.writeText(text);
						b.textContent = T.copied;
					} catch {
						b.textContent = T.copyFailed;
					}
					setTimeout(() => (b.textContent = label), 1600);
				},
			},
			label,
		);
	}

	const svg = (/** @type {string} */ d) => {
		const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		el.setAttribute('viewBox', '0 0 24 24');
		el.setAttribute('aria-hidden', 'true');
		el.setAttribute('fill', 'none');
		el.setAttribute('stroke', 'currentColor');
		el.setAttribute('stroke-width', '2');
		el.setAttribute('stroke-linecap', 'round');
		el.setAttribute('stroke-linejoin', 'round');
		el.innerHTML = d;
		return el;
	};
	// The icons of the page: Lucide 1.80.0 (ISC, assets/lucide-LICENSE.txt), on its 24px grid.
	const CHEVRON = '<path d="m6 9 6 6 6-6"/>';
	const CHECK = '<path d="M20 6 9 17l-5-5"/>';
	const ALERT =
		'<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>';
	const SEARCH = '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>';
	const LEFT = '<path d="m15 18-6-6 6-6"/>';
	const RIGHT = '<path d="m9 18 6-6-6-6"/>';
	const OUT =
		'<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>';
	const UPLOAD =
		'<path d="M12 3v12"/><path d="m17 8-5-5-5 5"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>';
	const BOARD =
		'<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>';

	// A button that opens a list of choices under it, in place of a native select: arrows move,
	// Enter picks, Esc or a click elsewhere closes, and the focus goes back to the button.
	/**
	 * @param {string} label @param {string} name
	 * @param {{ value: string, label: string, current?: boolean }[]} items
	 * @param {(value: string) => void} pick
	 */
	function menuButton(label, name, items, pick) {
		const list = h('div', { class: 'menu', role: 'listbox', 'aria-label': name, hidden: true });
		const button = /** @type {HTMLButtonElement} */ (
			h(
				'button',
				{
					class: 'pick',
					type: 'button',
					'aria-haspopup': 'listbox',
					'aria-expanded': 'false',
					'aria-label': `${name}: ${label}`,
					onclick: () => (list.hidden ? open() : close(true)),
				},
				label,
				svg(CHEVRON),
			)
		);
		/** @param {PointerEvent} e */
		const outside = (e) => {
			if (!(e.target instanceof Node) || !wrap.contains(e.target)) close(false);
		};
		const open = () => {
			list.hidden = false;
			button.setAttribute('aria-expanded', 'true');
			document.addEventListener('pointerdown', outside);
			/** @type {HTMLElement | null} */ (
				list.querySelector('[aria-selected="true"]') ?? list.firstElementChild
			)?.focus();
		};
		/** @param {boolean} refocus */
		const close = (refocus) => {
			list.hidden = true;
			button.setAttribute('aria-expanded', 'false');
			document.removeEventListener('pointerdown', outside);
			if (refocus) button.focus();
		};
		for (const it of items) {
			list.append(
				h(
					'button',
					{
						class: 'option',
						type: 'button',
						role: 'option',
						'aria-selected': String(Boolean(it.current)),
						onclick: () => (close(true), pick(it.value)),
					},
					h('span', {}, it.label),
					it.current ? svg(CHECK) : null,
				),
			);
		}
		list.addEventListener('keydown', (e) => {
			const options = /** @type {HTMLElement[]} */ ([...list.children]);
			const at = options.indexOf(/** @type {HTMLElement} */ (document.activeElement));
			const to = {
				ArrowDown: Math.min(at + 1, options.length - 1),
				ArrowUp: Math.max(at - 1, 0),
				Home: 0,
				End: options.length - 1,
			}[e.key];
			if (to !== undefined) {
				e.preventDefault();
				options[to].focus();
			} else if (e.key === 'Escape') {
				e.preventDefault();
				close(true);
			} else if (e.key === 'Tab') close(false);
		});
		const wrap = h('span', { class: 'menu-wrap' }, button, list);
		return wrap;
	}

	// An on/off setting as a switch: it answers at once and the change goes to the server.
	/** @param {string} label @param {boolean} on @param {(on: boolean) => void} change */
	function toggle(label, on, change) {
		const button = /** @type {HTMLButtonElement} */ (
			h(
				'button',
				{
					class: 'switch',
					type: 'button',
					role: 'switch',
					'aria-checked': String(on),
					'aria-label': label,
					onclick: () => {
						const next = button.getAttribute('aria-checked') !== 'true';
						button.setAttribute('aria-checked', String(next));
						change(next);
					},
				},
				h('i', { 'aria-hidden': 'true' }),
			)
		);
		return button;
	}

	// The CLI labels a mock with its local path: the name is the file, or its folder when the file
	// is an index, and the path stays beside it.
	/** @param {Mock} m */
	function naming(m) {
		const label = (m.label || '').replace(/\/+$/, '');
		if (!label) return { name: m.id, where: '' };
		if (!label.includes('/')) return { name: label.replace(/\.html?$/i, '') || label, where: '' };
		const parts = label.split('/');
		let name = parts.pop() ?? label;
		if (/^index\.html?$/i.test(name) && parts.length > 0) name = parts.pop() ?? name;
		// Without the extension, as the CLI and the boards name a shard.
		return { name: name.replace(/\.html?$/i, '') || name, where: label };
	}

	// A board names a frame as the server does for whoever opens the board: the last part of the
	// label without its extension, and the page when it is not the entry. The label is a local
	// path, so the folders above never show.
	/** @param {Mock} m @param {string | null} page */
	function frameName(m, page) {
		const parts = m.label.trim().split(/[\\/]/).filter(Boolean);
		let last = parts.pop() ?? '';
		if (/^index\.html?$/i.test(last) && parts.length > 0) last = parts.pop() ?? last;
		const name = last.replace(/\.html?$/i, '') || m.id;
		if (!page || page === m.entry) return name;
		const base = (page.split('/').pop() ?? page).replace(/\.html?$/i, '');
		return base === 'index' ? name : `${name} · ${base}`;
	}

	/** A file path as it goes in a link. @param {string} path */
	const pathHref = (path) => path.split('/').map(encodeURIComponent).join('/');

	// Where each thread of a shard opens: its page on the review page, at the version or the
	// proposal it was written on, with the thread open (`#c=`), as the review page links them.
	/** @param {Mock} m @param {Comment[]} comments @returns {Map<number, string>} */
	function threadLinks(m, comments) {
		/** @type {Map<number, string>} */
		const links = new Map();
		for (const c of comments) {
			if (c.number === null || c.parentId !== null) continue;
			const p = c.proposal === null ? null : m.proposals?.find((x) => x.n === c.proposal);
			const at = p
				? `${p.url}${p.files.includes(c.page) ? pathHref(c.page) : ''}`
				: `${m.url}@${c.version}/${pathHref(c.page)}`;
			links.set(c.number, `${at}#c=${c.id}`);
		}
		return links;
	}

	// Dates as people say them: the time today, "yesterday", the day; "in 3 days" for what is ahead.
	const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
	/** @param {Date} d */
	const dayOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
	/** @param {string} iso */
	const ago = (iso) => {
		const d = new Date(iso);
		const days = Math.round((dayOf(new Date()) - dayOf(d)) / 86400000);
		if (days === 0) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
		if (days === 1) return rtf.format(-1, 'day');
		return d.toLocaleDateString(undefined, {
			day: 'numeric',
			month: 'short',
			...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
		});
	};
	/** @param {string} iso */
	const ahead = (iso) =>
		rtf.format(Math.round((dayOf(new Date(iso)) - dayOf(new Date())) / 86400000), 'day');

	/**
	 * Where a mock or a board stands: removed, expired or live, as a chip. Italian says it of a
	 * board in the feminine.
	 * @param {{ deletedAt: string | null, live: boolean }} m @param {boolean} [board]
	 */
	const status = (m, board = false) =>
		m.deletedAt
			? h('span', { class: 'chip' }, board ? T.boardRemoved : T.removed)
			: !m.live
				? h('span', { class: 'chip warn' }, board ? T.boardExpired : T.expired)
				: h('span', { class: 'chip ok' }, board ? T.boardLive : T.live);

	/** The head of a view: its title and what it says beside it, and its actions. @param {string} title @param {Node | string | null} sub @param {Node | null} actions */
	const pageHead = (title, sub, actions) =>
		h(
			'div',
			{ class: 'head' },
			h('div', { class: 'grow' }, h('h1', {}, title), sub ? h('p', { class: 'sub' }, sub) : null),
			actions,
		);

	/**
	 * The filter of a list: buttons in one control, each with its count, the current one pressed.
	 * @param {string} label @param {[string, string, number][]} items
	 * @param {string} current @param {(key: string) => void} pick
	 */
	function segmented(label, items, current, pick) {
		const seg = h('span', { class: 'seg', role: 'group', 'aria-label': label });
		seg.append(
			...items.map(([key, text, count]) =>
				h(
					'button',
					{
						type: 'button',
						'aria-pressed': String(current === key),
						onclick: (/** @type {Event} */ e) => {
							for (const b of seg.children) {
								b.setAttribute('aria-pressed', String(b === e.currentTarget));
							}
							pick(key);
						},
					},
					text,
					h('em', {}, String(count)),
				),
			),
		);
		return seg;
	}

	/**
	 * Where a list is, and the buttons to the pages around it; nothing when it fits one page.
	 * @param {number} page @param {number} total @param {(page: number) => void} go
	 */
	function pager(page, total, go) {
		const pages = Math.max(1, Math.ceil(total / PAGE));
		if (pages === 1) return '';
		const from = page * PAGE;
		return h(
			'div',
			{ class: 'pager' },
			h('span', { class: 'muted' }, T.range(from + 1, Math.min(from + PAGE, total), total)),
			h(
				'button',
				{
					class: 'secondary icon',
					type: 'button',
					'aria-label': T.previous,
					title: T.previous,
					disabled: page === 0,
					onclick: () => go(page - 1),
				},
				svg(LEFT),
			),
			h(
				'button',
				{
					class: 'secondary icon',
					type: 'button',
					'aria-label': T.next,
					title: T.next,
					disabled: page >= pages - 1,
					onclick: () => go(page + 1),
				},
				svg(RIGHT),
			),
		);
	}

	// The list of mocks: a search, a filter, twenty at a time. Filtering and paging happen here,
	// on what the API gave, so typing in the search keeps its focus.
	const PAGE = 20;
	const listState = { query: '', filter: 'live', page: 0 };
	async function listView() {
		const { mocks } = /** @type {{ mocks: Mock[] }} */ (await api('GET', '/mocks?all=1'));
		/** @type {Record<string, (m: Mock) => boolean>} */
		const FILTERS = {
			live: (m) => m.live && !m.deletedAt,
			open: (m) => m.live && !m.deletedAt && m.open > 0,
			proposals: (m) => m.live && !m.deletedAt && (m.openProposals ?? 0) > 0,
			all: () => true,
		};
		const results = h('div', { class: 'results' });
		const draw = () => {
			const q = listState.query.trim().toLowerCase();
			const shown = mocks.filter(
				(m) =>
					FILTERS[listState.filter](m) && (!q || `${m.label} ${m.id}`.toLowerCase().includes(q)),
			);
			const pages = Math.max(1, Math.ceil(shown.length / PAGE));
			listState.page = Math.min(listState.page, pages - 1);
			const from = listState.page * PAGE;
			const slice = shown.slice(from, from + PAGE);
			if (mocks.length === 0) {
				results.replaceChildren(
					h('div', { class: 'empty card' }, svg(UPLOAD), h('p', {}, T.noMocks)),
				);
				return;
			}
			if (shown.length === 0) {
				results.replaceChildren(h('div', { class: 'empty card' }, h('p', {}, T.noMatch)));
				return;
			}
			results.replaceChildren(
				h(
					'div',
					{ class: 'mocks card', role: 'table', 'aria-label': T.mocks },
					h(
						'div',
						{ class: 'mrow headrow', role: 'row' },
						h('span', { role: 'columnheader' }, T.mock),
						h('span', { role: 'columnheader' }, T.version),
						h('span', { role: 'columnheader' }, T.commentsAndProposals),
						h('span', { role: 'columnheader' }, T.expires),
						h('span', { role: 'columnheader' }, T.updated),
					),
					...slice.map((m) => {
						const { name, where } = naming(m);
						const proposals = m.openProposals ?? 0;
						const conflicts = (m.proposals ?? []).filter((p) => p.state === 'conflict').length;
						return h(
							'a',
							{
								class: `mrow${m.live && !m.deletedAt ? '' : ' off'}`,
								href: `#/m/${m.id}`,
								role: 'row',
							},
							h(
								'span',
								{ class: 'mname', role: 'cell' },
								h('b', {}, name),
								where ? h('small', {}, where) : null,
							),
							h('span', { class: 'mv', role: 'cell' }, `v${m.version}`),
							h(
								'span',
								{ class: m.open > 0 || proposals > 0 ? 'mopen' : 'mopen zero', role: 'cell' },
								h(
									'span',
									{ class: m.open > 0 ? 'threads' : 'threads none' },
									m.open > 0
										? h('span', { class: 'count' }, String(m.open))
										: h('span', { class: 'muted' }, '0'),
									h('span', { class: 'only-narrow muted' }, ` ${T.openComments(m.open)}`),
								),
								proposals > 0
									? h('span', { class: 'chip accent' }, T.proposalsCount(proposals))
									: null,
								conflicts > 0
									? h(
											'span',
											{ class: 'chip warn', title: T.conflictsTitle(conflicts) },
											T.conflictMark,
										)
									: null,
							),
							h(
								'span',
								{
									class: m.deletedAt || !m.live || m.expiresAt ? 'mexp' : 'mexp never',
									role: 'cell',
								},
								m.deletedAt || !m.live ? status(m) : m.expiresAt ? ahead(m.expiresAt) : T.never,
							),
							h('span', { class: 'mup muted', role: 'cell' }, ago(m.updatedAt)),
						);
					}),
				),
				pager(listState.page, shown.length, (page) => ((listState.page = page), draw())),
			);
		};
		const search = /** @type {HTMLInputElement} */ (
			h('input', {
				type: 'search',
				placeholder: T.search,
				'aria-label': T.search,
				value: listState.query,
				oninput: (/** @type {Event} */ e) => {
					listState.query = /** @type {HTMLInputElement} */ (e.target).value;
					listState.page = 0;
					draw();
				},
			})
		);
		const counts = {
			live: mocks.filter((m) => m.live && !m.deletedAt).length,
			open: mocks.filter((m) => m.live && !m.deletedAt && m.open > 0).length,
			proposals: mocks.filter((m) => m.live && !m.deletedAt && (m.openProposals ?? 0) > 0).length,
			all: mocks.length,
		};
		const seg = segmented(
			T.filter,
			[
				['live', T.filterLive, counts.live],
				['open', T.filterOpen, counts.open],
				['proposals', T.filterProposals, counts.proposals],
				['all', T.filterAll, counts.all],
			],
			listState.filter,
			(key) => {
				listState.filter = key;
				listState.page = 0;
				draw();
			},
		);
		draw();
		return h(
			'section',
			{},
			pageHead(
				T.mocks,
				T.mocksSub(counts.live, counts.open, counts.proposals),
				uploadControls(null),
			),
			mocks.length > 0
				? h('div', { class: 'toolbar' }, h('label', { class: 'search' }, svg(SEARCH), search), seg)
				: null,
			results,
		);
	}

	// One mock: on the left what it is (link, versions, what happened), on the right what can be
	// changed (settings, guests, a new version). One column on a narrow screen.
	/** @param {string} id */
	async function mockView(id) {
		const [m, { reviewers }, { activity }, { boards }, { comments }] = await Promise.all([
			/** @type {Promise<Mock>} */ (api('GET', `/mocks/${id}`)),
			/** @type {Promise<{ reviewers: Person[] }>} */ (api('GET', `/mocks/${id}/reviewers`)),
			/** @type {Promise<{ activity: Activity[] }>} */ (
				api('GET', `/activity?mock=${id}&limit=20`)
			),
			/** @type {Promise<{ boards: Board[] }>} */ (api('GET', '/boards')),
			/** @type {Promise<{ comments: Comment[] }>} */ (api('GET', `/mocks/${id}/comments`)),
		]);
		loaded.set(id, { version: m.version, files: m.files, entry: m.entry });
		const threads = threadLinks(m, comments);
		const showing = boards.filter((b) => b.frames.some((f) => f.shard === id));
		const { name, where } = naming(m);
		const label = /** @type {HTMLInputElement} */ (
			h('input', { value: m.label, maxLength: 200, 'aria-label': T.name })
		);
		const ttl = menuButton(
			m.expiresAt ? T.expiresOn(ago(m.expiresAt)) : T.noExpiry,
			T.expires,
			[
				{ value: '7', label: T.days(7) },
				{ value: '30', label: T.days(30) },
				{ value: '90', label: T.days(90) },
				{ value: 'none', label: T.noExpiry, current: !m.expiresAt },
			],
			(v) =>
				run(async () => {
					await api('PATCH', `/mocks/${id}`, { ttl: v === 'none' ? null : Number(v) * 86400 });
					state.notice = T.saved;
				}),
		);
		return h(
			'section',
			{},
			h('a', { class: 'back', href: '#/' }, svg(LEFT), T.mocks),
			pageHead(
				name,
				h(
					'span',
					{ class: 'meta' },
					status(m),
					h('span', {}, `v${m.version}`),
					h('span', {}, T.threadsOpen(m.open)),
					(m.openProposals ?? 0) > 0 ? h('span', {}, T.proposalsOpen(m.openProposals ?? 0)) : null,
					h('span', {}, `${T.updated.toLowerCase()} ${ago(m.updatedAt)}`),
				),
				h(
					'a',
					{ class: 'button primary', href: m.url, target: '_blank', rel: 'noopener' },
					T.openIt,
					svg(OUT),
				),
			),
			where ? h('p', { class: 'path' }, where) : null,
			h(
				'div',
				{ class: 'columns' },
				h(
					'div',
					{ class: 'col' },
					h(
						'div',
						{ class: 'card' },
						h('h2', {}, T.link),
						h(
							'div',
							{ class: 'row' },
							h('input', {
								readOnly: true,
								value: m.url,
								'aria-label': T.link,
								onfocus: (/** @type {Event} */ e) =>
									/** @type {HTMLInputElement} */ (e.target).select(),
							}),
							copyButton(m.url),
						),
					),
					showing.length > 0
						? h(
								'div',
								{ class: 'card' },
								h('h2', {}, T.inBoards(showing.length)),
								h(
									'ul',
									{ class: 'rows' },
									...showing.map((b) =>
										h(
											'li',
											{},
											h('a', { class: 'grow', href: `#/b/${b.id}` }, b.title),
											h(
												'span',
												{ class: 'muted small' },
												T.frameCount(b.frames.filter((f) => f.shard === id).length),
											),
										),
									),
								),
							)
						: null,
					h(
						'div',
						{ class: 'card' },
						h('h2', {}, T.versions),
						h(
							'ul',
							{ class: 'rows' },
							...m.versions
								.slice()
								.reverse()
								.map((v) =>
									h(
										'li',
										{},
										h('span', { class: `vtag${v.n === m.version ? ' latest' : ''}` }, `v${v.n}`),
										h(
											'div',
											{ class: 'grow' },
											h(
												'span',
												{},
												[
													ago(v.createdAt),
													v.fromProposal ? T.versionFromProposal(v.fromProposal, v.by) : who(v.by),
													T.fileCount(v.files.length),
												]
													.filter(Boolean)
													.join(' · '),
											),
											v.message ? h('p', { class: 'muted' }, v.message) : null,
										),
										h(
											'a',
											{
												class: 'button secondary icon',
												href: v.n === m.version ? m.url : `${m.url}@${v.n}/`,
												target: '_blank',
												rel: 'noopener',
												title: T.openVersion(v.n),
												'aria-label': T.openVersion(v.n),
											},
											svg(OUT),
										),
									),
								),
						),
					),
					proposalsCard(id, m, threads),
					h(
						'div',
						{ class: 'card log' },
						h('h2', {}, T.activity),
						activityList(activity, false, {}, threads),
					),
				),
				h(
					'div',
					{ class: 'col side' },
					h(
						'div',
						{ class: 'card' },
						h('h2', {}, T.settings),
						h(
							'div',
							{ class: 'setting stack' },
							h('b', {}, T.name),
							h(
								'div',
								{ class: 'row' },
								label,
								h(
									'button',
									{
										class: 'secondary',
										type: 'button',
										onclick: () =>
											run(async () => {
												await api('PATCH', `/mocks/${id}`, { label: label.value });
												state.notice = T.saved;
											}),
									},
									T.save,
								),
							),
						),
						setting(
							T.commentsOn,
							toggle(T.commentsOn, m.comments, (on) =>
								run(async () => void (await api('PATCH', `/mocks/${id}`, { comments: on }))),
							),
							T.commentsHelp,
						),
						setting(T.expires, ttl),
						m.deletedAt
							? setting(
									T.removedTitle,
									h(
										'button',
										{
											class: 'secondary',
											type: 'button',
											onclick: () =>
												run(
													async () => void (await api('PATCH', `/mocks/${id}`, { restore: true })),
												),
										},
										T.restore,
									),
									T.removedHelp,
								)
							: setting(
									T.remove,
									h(
										'button',
										{
											class: 'secondary danger',
											type: 'button',
											onclick: () => run(async () => void (await api('DELETE', `/mocks/${id}`))),
										},
										T.remove,
									),
									T.removeHelp,
								),
					),
					guestsCard('mocks', id, reviewers),
					h('div', { class: 'card' }, h('h2', {}, T.newVersion), uploadControls(id)),
				),
			),
		);
	}

	// The guests of a shard or a board: inviting one gives their personal link.
	/** @param {'mocks' | 'boards'} kind @param {string} id @param {Person[]} reviewers */
	function guestsCard(kind, id, reviewers) {
		const path = `/${kind}/${id}/reviewers`;
		const guests = reviewers.filter((r) => r.role === 'reviewer');
		const guest = /** @type {HTMLInputElement} */ (
			h('input', { placeholder: T.guestName, maxLength: 60, 'aria-label': T.guestName })
		);
		return h(
			'div',
			{ class: 'card' },
			h('h2', {}, T.guests),
			h('p', { class: 'muted' }, kind === 'boards' ? T.boardGuestsHelp : T.guestsHelp),
			h(
				'div',
				{ class: 'row' },
				guest,
				h(
					'button',
					{
						class: 'secondary',
						type: 'button',
						onclick: () =>
							run(async () => {
								const r = await api('POST', path, { name: guest.value });
								state.made = { label: T.guestLink(r.name), url: r.url };
							}),
					},
					T.invite,
				),
			),
			guests.length > 0
				? h(
						'ul',
						{ class: 'rows' },
						...guests.map((r) =>
							h(
								'li',
								{ class: r.revoked_at ? 'off' : '' },
								h('span', { class: 'av', 'aria-hidden': 'true' }, r.name.slice(0, 1).toUpperCase()),
								h(
									'div',
									{ class: 'grow' },
									h('b', {}, r.name),
									h(
										'p',
										{ class: 'muted' },
										`${ago(r.created_at)}${r.revoked_at ? ` · ${T.revoked}` : ''}`,
									),
								),
								r.revoked_at ? null : guestActions(path, r),
							),
						),
					)
				: null,
		);
	}

	// Revoking a guest's personal link cannot be undone: it asks in the row, as removing a member
	// does, with Cancel focused so Enter does not revoke.
	/** @param {string} path @param {Person} r */
	function guestActions(path, r) {
		const actions = h('span', { class: 'actions' });
		const button = () => {
			const b = h('button', { class: 'secondary', type: 'button', onclick: ask }, T.revoke);
			actions.replaceChildren(b);
			return b;
		};
		const ask = () => {
			const cancel = h(
				'button',
				{ class: 'secondary', type: 'button', onclick: () => button().focus() },
				T.cancel,
			);
			actions.replaceChildren(
				h(
					'span',
					{ class: 'confirm', role: 'alert' },
					h('b', {}, T.revokeQuestion(r.name)),
					' ',
					h('span', { class: 'muted' }, T.revokeConsequence),
				),
				cancel,
				h(
					'button',
					{
						class: 'danger',
						type: 'button',
						onclick: () =>
							run(async () => {
								await api('DELETE', `${path}/${r.id}`);
								state.notice = T.revokedLink(r.name);
							}),
					},
					T.revoke,
				),
			);
			cancel.focus();
		};
		button();
		return actions;
	}

	// The proposals of a mock: the open ones to decide on, the decided ones quieter below. A proposal
	// in conflict cannot be accepted until whoever made it updates it, so it says so in the row.
	const DECIDED = 5;
	/** @param {string} id @param {Mock} m @param {Map<number, string>} threads */
	function proposalsCard(id, m, threads) {
		const all = (m.proposals ?? []).slice().sort((a, b) => b.n - a.n);
		const waiting = all.filter((p) => p.state === 'open' || p.state === 'conflict');
		const decided = all
			.filter((p) => p.state === 'accepted' || p.state === 'discarded')
			.sort((a, b) => (b.decidedAt ?? '').localeCompare(a.decidedAt ?? ''));
		const past = h('ul', { class: 'rows decided' });
		/** @param {boolean} every */
		const drawPast = (every) => {
			past.replaceChildren(...(every ? decided : decided.slice(0, DECIDED)).map(decidedRow));
			if (!every && decided.length > DECIDED) {
				past.append(
					h(
						'li',
						{},
						h(
							'button',
							{ class: 'secondary', type: 'button', onclick: () => drawPast(true) },
							T.showAll(decided.length),
						),
					),
				);
			}
		};
		drawPast(false);
		return h(
			'div',
			{ class: 'card proposals' },
			h('h2', {}, T.proposals),
			waiting.length > 0
				? h('ul', { class: 'rows' }, ...waiting.map((p) => proposalRow(id, m.version, p, threads)))
				: h('p', { class: 'muted' }, all.length > 0 ? T.noOpenProposals : T.noProposals),
			decided.length > 0 ? h('h3', {}, T.decided) : null,
			decided.length > 0 ? past : null,
		);
	}

	/** @param {string} id @param {number} latest @param {Proposal} p @param {Map<number, string>} threads */
	function proposalRow(id, latest, p, threads) {
		const conflict = p.state === 'conflict';
		const actions = h('span', { class: 'actions' });
		const buttons = () => {
			actions.classList.remove('asking');
			actions.replaceChildren(
				h(
					'a',
					{
						class: 'button secondary',
						href: p.url,
						target: '_blank',
						rel: 'noopener',
						'aria-label': T.openProposal(p.n),
					},
					T.openIt,
					svg(OUT),
				),
				h(
					'button',
					{
						class: 'primary',
						type: 'button',
						disabled: conflict,
						title: conflict ? T.conflictSentence(latest, p.by) : undefined,
						onclick: () =>
							run(async () => {
								try {
									const r = await api('POST', `/mocks/${id}/proposals/${p.n}/accept`);
									state.notice = T.accepted(p.n, r.version.n);
								} catch (e) {
									throw decideError(/** @type {ApiError} */ (e), p, latest);
								}
							}),
					},
					T.accept,
				),
				h('button', { class: 'secondary', type: 'button', onclick: ask }, T.discard),
			);
		};
		// Discarding asks in the row, with room for the reason: the threads it answered stay open,
		// and the reason is what their authors read.
		const ask = () => {
			const reason = /** @type {HTMLInputElement} */ (
				h('input', {
					placeholder: T.reasonPlaceholder,
					maxLength: 500,
					'aria-label': T.reasonPlaceholder,
					onkeydown: (/** @type {KeyboardEvent} */ e) => {
						if (e.key === 'Enter') go();
						else if (e.key === 'Escape') back();
					},
				})
			);
			const back = () => (
				buttons(),
				/** @type {HTMLElement | null} */ (actions.querySelector('button:last-child'))?.focus()
			);
			const go = () =>
				run(async () => {
					try {
						await api('POST', `/mocks/${id}/proposals/${p.n}/discard`, {
							reason: reason.value.trim() || undefined,
						});
						state.notice = T.discarded(p.n);
					} catch (e) {
						throw decideError(/** @type {ApiError} */ (e), p, latest);
					}
				});
			actions.replaceChildren(
				h('b', { class: 'ask' }, T.discardQuestion(p.n)),
				reason,
				h('button', { class: 'secondary', type: 'button', onclick: back }, T.cancel),
				h('button', { class: 'danger', type: 'button', onclick: go }, T.discard),
			);
			actions.classList.add('asking');
			reason.focus();
		};
		buttons();
		return h(
			'li',
			{ class: 'proposal' },
			h(
				'div',
				{ class: 'grow' },
				h(
					'span',
					{ class: 'line' },
					h('b', {}, T.proposal(p.n)),
					conflict
						? h('span', { class: 'chip warn' }, T.inConflict)
						: h('span', { class: 'chip' }, T.fromVersion(p.base)),
				),
				p.message ? h('p', { class: 'msg' }, p.message) : null,
				h(
					'p',
					{ class: 'muted' },
					`${who(p.by)} · ${ago(p.updatedAt)}`,
					...(p.resolves.length > 0 ? [' · ', ...answers(p.resolves, threads)] : []),
				),
				conflict
					? h(
							'p',
							{ class: 'conflicts' },
							T.conflictSentence(latest, p.by),
							p.conflicts.length > 0 ? ` ${T.conflictPages(p.conflicts)}` : '',
						)
					: null,
			),
			actions,
		);
	}

	/** @param {Proposal} p */
	function decidedRow(p) {
		const accepted = p.state === 'accepted';
		return h(
			'li',
			{ class: 'off' },
			h(
				'div',
				{ class: 'grow' },
				h(
					'span',
					{ class: 'line' },
					h('b', {}, T.proposal(p.n)),
					h(
						'span',
						{},
						accepted
							? T.acceptedAs(p.acceptedAs ?? 0, p.decidedBy ?? null)
							: T.discardedBy(p.decidedBy ?? null),
					),
				),
				p.message ? h('p', { class: 'muted' }, `${Who(p.by)}: ${p.message}`) : null,
				!accepted && p.reason ? h('p', { class: 'muted' }, T.because(p.reason)) : null,
			),
			h('span', { class: 'time muted' }, p.decidedAt ? ago(p.decidedAt) : ''),
		);
	}

	// A refused decision in words: someone else decided first, or the proposal is in conflict.
	/** @param {ApiError} e @param {Proposal} p @param {number} latest */
	function decideError(e, p, latest) {
		if (e.status !== 409) return e;
		if (e.body?.state === 'conflict') {
			return said(T.conflictSentence(Number(e.body.latest ?? latest), p.by));
		}
		return said(T.alreadyDecided(p.n));
	}

	// The threads a proposal answers, each a link to the thread open on the review page when the
	// shard still lists it.
	/** @param {number[]} numbers @param {Map<number, string>} threads */
	function answers(numbers, threads) {
		return [
			`${T.answers} `,
			...numbers.flatMap((n, i) => {
				const href = threads.get(n);
				const label = `#${n}`;
				return [
					i > 0 ? ', ' : '',
					href ? h('a', { href, target: '_blank', rel: 'noopener' }, label) : label,
				];
			}),
		];
	}

	/** A row of settings: what it is, what it does, and its control. @param {string} label @param {Node} control @param {string} [help] */
	const setting = (label, control, help) =>
		h(
			'div',
			{ class: 'setting' },
			h(
				'div',
				{ class: 'grow' },
				h('b', {}, label),
				help ? h('p', { class: 'muted' }, help) : null,
			),
			control,
		);

	/** A sentence of the dictionaries with commands between backticks, the commands as code. @param {string} text */
	const withCode = (text) => text.split('`').map((part, i) => (i % 2 ? h('code', {}, part) : part));

	// The list of boards, like the list of mocks: a search, live or all, twenty at a time. The title
	// opens the board here; the buttons beside it open the board's own link or copy it, so the row
	// is not one link as a mock's is.
	const boardsState = { query: '', filter: 'live', page: 0 };
	async function boardsView() {
		const { boards } = /** @type {{ boards: Board[] }} */ (await api('GET', '/boards?all=1'));
		const live = boards.filter((b) => b.live);
		const results = h('div', { class: 'results' });
		const draw = () => {
			if (boards.length === 0) {
				results.replaceChildren(
					h('div', { class: 'empty card' }, svg(BOARD), h('p', {}, ...withCode(T.noBoards))),
				);
				return;
			}
			const q = boardsState.query.trim().toLowerCase();
			const shown = (boardsState.filter === 'live' ? live : boards).filter(
				(b) => !q || `${b.title} ${b.id}`.toLowerCase().includes(q),
			);
			if (shown.length === 0) {
				results.replaceChildren(h('div', { class: 'empty card' }, h('p', {}, T.noBoardMatch)));
				return;
			}
			boardsState.page = Math.min(boardsState.page, Math.ceil(shown.length / PAGE) - 1);
			const from = boardsState.page * PAGE;
			results.replaceChildren(
				h(
					'div',
					{ class: 'mocks card', role: 'table', 'aria-label': T.boards },
					h(
						'div',
						{ class: 'mrow brow headrow', role: 'row' },
						h('span', { role: 'columnheader' }, T.board),
						h('span', { role: 'columnheader' }, T.frames),
						h('span', { role: 'columnheader' }, T.sections),
						h('span', { role: 'columnheader' }, T.composedBy),
						h('span', { role: 'columnheader' }, T.expires),
						h('span', { role: 'columnheader', 'aria-label': T.actions }),
					),
					...shown.slice(from, from + PAGE).map(boardRow),
				),
				pager(boardsState.page, shown.length, (page) => ((boardsState.page = page), draw())),
			);
		};
		const search = h('input', {
			type: 'search',
			placeholder: T.boardSearch,
			'aria-label': T.boardSearch,
			value: boardsState.query,
			oninput: (/** @type {Event} */ e) => {
				boardsState.query = /** @type {HTMLInputElement} */ (e.target).value;
				boardsState.page = 0;
				draw();
			},
		});
		const seg = segmented(
			T.boardFilter,
			[
				['live', T.boardFilterLive, live.length],
				['all', T.boardFilterAll, boards.length],
			],
			boardsState.filter,
			(key) => {
				boardsState.filter = key;
				boardsState.page = 0;
				draw();
			},
		);
		draw();
		return h(
			'section',
			{},
			pageHead(
				T.boards,
				boards.length > 0 ? T.boardsSub(live.length, boards.length - live.length) : null,
				null,
			),
			boards.length > 0
				? h('div', { class: 'toolbar' }, h('label', { class: 'search' }, svg(SEARCH), search), seg)
				: null,
			results,
		);
	}

	/** @param {Board} b */
	function boardRow(b) {
		return h(
			'div',
			{ class: `mrow brow${b.live ? '' : ' off'}`, role: 'row' },
			h(
				'span',
				{ class: 'mname', role: 'cell' },
				h('a', { class: 'stretch', href: `#/b/${b.id}` }, h('b', {}, b.title)),
			),
			h(
				'span',
				{ class: 'bframes', role: 'cell' },
				h('span', { class: 'only-wide' }, String(b.frames.length)),
				h('span', { class: 'only-narrow' }, T.frameCount(b.frames.length)),
			),
			h(
				'span',
				{ class: 'bsections muted', role: 'cell' },
				h('span', { class: 'only-wide' }, String(b.sections.length)),
				h('span', { class: 'only-narrow' }, T.sectionCount(b.sections.length)),
			),
			h(
				'span',
				{ class: 'bby', role: 'cell' },
				h('span', { class: 'who' }, Who(b.by)),
				h('span', { class: 'muted' }, ago(b.createdAt)),
			),
			h(
				'span',
				{ class: !b.live || b.expiresAt ? 'mexp' : 'mexp never', role: 'cell' },
				!b.live ? status(b, true) : b.expiresAt ? ahead(b.expiresAt) : T.never,
			),
			h(
				'span',
				{ class: 'bact', role: 'cell' },
				h(
					'a',
					{
						class: 'button secondary icon',
						href: b.url,
						target: '_blank',
						rel: 'noopener',
						title: T.openBoard,
						'aria-label': T.openBoard,
					},
					svg(OUT),
				),
				copyButton(b.url),
			),
		);
	}

	// One board: on the left its link, what it shows and what happened to it, on the right what
	// can be changed here. The layout is changed on the board itself (or by the CLI, the MCP
	// server, the API), and the page says so. Each frame leads to its shard here and opens what
	// it shows.
	/** @param {string} id */
	async function boardView(id) {
		const [b, { mocks }, { activity }, { marks }, { reviewers }] = await Promise.all([
			/** @type {Promise<Board>} */ (api('GET', `/boards/${id}`)),
			/** @type {Promise<{ mocks: Mock[] }>} */ (api('GET', '/mocks?all=1')),
			/** @type {Promise<{ activity: Activity[] }>} */ (
				api('GET', `/activity?mock=${id}&limit=20`)
			),
			/** @type {Promise<{ marks: BoardNote[] }>} */ (api('GET', `/boards/${id}/marks`)),
			/** @type {Promise<{ reviewers: Person[] }>} */ (api('GET', `/boards/${id}/reviewers`)),
		]);
		const notes = marks.filter((m) => m.kind === 'note');
		const shards = new Map(mocks.map((m) => [m.id, m]));
		const title = /** @type {HTMLInputElement} */ (
			h('input', {
				value: b.title,
				maxLength: 200,
				'aria-label': T.title,
				onkeydown: (/** @type {KeyboardEvent} */ e) => e.key === 'Enter' && saveTitle(),
			})
		);
		const saveTitle = () =>
			run(async () => {
				await api('PATCH', `/boards/${id}`, { title: title.value });
				state.notice = T.saved;
			});
		const ttl = menuButton(
			b.expiresAt ? T.expiresOn(ago(b.expiresAt)) : T.noExpiry,
			T.expires,
			[
				{ value: '7', label: T.days(7) },
				{ value: '30', label: T.days(30) },
				{ value: '90', label: T.days(90) },
				{ value: 'none', label: T.noExpiry, current: !b.expiresAt },
			],
			(v) =>
				run(async () => {
					await api('PATCH', `/boards/${id}`, { ttl: v === 'none' ? null : Number(v) * 86400 });
					state.notice = T.saved;
				}),
		);
		/** @param {BoardNote} n */
		const note = (n) =>
			h(
				'p',
				{ class: 'note' },
				n.data.text ?? '',
				h('span', { class: 'muted' }, ` · ${who(n.author.name)}`),
			);
		/** @param {BoardFrame} f */
		const frameRow = (f) => {
			const m = shards.get(f.shard);
			const p = m && f.proposal !== null ? m.proposals?.find((x) => x.n === f.proposal) : null;
			const page = f.page ? pathHref(f.page) : '';
			// What the frame shows, on its own: the proposal, the pinned version or the latest.
			const href = !m
				? null
				: p
					? `${p.url}${f.page && p.files.includes(f.page) ? page : ''}`
					: f.version !== null
						? `${m.url}@${f.version}/${page}`
						: `${m.url}${page}`;
			return h(
				'li',
				{},
				h(
					'div',
					{ class: 'grow' },
					h(
						'span',
						{ class: 'line' },
						m
							? h('a', { href: `#/m/${f.shard}` }, h('b', {}, f.title ?? frameName(m, f.page)))
							: h('b', { class: 'muted' }, f.title ?? T.goneShard),
					),
					h(
						'p',
						{ class: 'muted' },
						[
							f.proposal !== null
								? T.proposalOf(f.proposal)
								: f.version !== null
									? `v${f.version}`
									: T.latestVersion,
							`${f.w} px`,
						].join(' · '),
					),
					...notes.filter((n) => n.on === f.id).map(note),
				),
				href
					? h(
							'a',
							{
								class: 'button secondary icon',
								href,
								target: '_blank',
								rel: 'noopener',
								title: T.openFrame,
								'aria-label': T.openFrame,
							},
							svg(OUT),
						)
					: null,
			);
		};
		const loose = notes.filter((n) => !b.frames.some((f) => f.id === n.on));
		const owner = state.me?.role === 'owner';

		return h(
			'section',
			{},
			h('a', { class: 'back', href: '#/boards' }, svg(LEFT), T.boards),
			pageHead(
				b.title,
				h(
					'span',
					{ class: 'meta' },
					status(b, true),
					h('span', {}, T.frameCount(b.frames.length)),
					h('span', {}, T.sectionCount(b.sections.length)),
					h('span', {}, T.composedByOn(b.by, ago(b.createdAt))),
					b.updatedAt !== b.createdAt ? h('span', {}, T.boardUpdated(ago(b.updatedAt))) : null,
				),
				h(
					'a',
					{ class: 'button primary', href: b.url, target: '_blank', rel: 'noopener' },
					T.openIt,
					svg(OUT),
				),
			),
			h(
				'div',
				{ class: 'columns' },
				h(
					'div',
					{ class: 'col' },
					h(
						'div',
						{ class: 'card' },
						h('h2', {}, T.link),
						h(
							'div',
							{ class: 'row' },
							h('input', {
								readOnly: true,
								value: b.url,
								'aria-label': T.link,
								onfocus: (/** @type {Event} */ e) =>
									/** @type {HTMLInputElement} */ (e.target).select(),
							}),
							copyButton(b.url),
						),
					),
					h(
						'div',
						{ class: 'card layout' },
						h('h2', {}, T.sections),
						...b.sections.map((s, i) =>
							h(
								'div',
								{ class: 'bsection' },
								h('h3', {}, s.title || T.sectionN(i + 1)),
								s.note ? h('p', { class: 'muted' }, s.note) : null,
								h(
									'ul',
									{ class: 'rows' },
									...b.frames.filter((f) => f.section === s.id).map(frameRow),
								),
							),
						),
						loose.length > 0
							? h('div', { class: 'bsection' }, h('h3', {}, T.notes), ...loose.map(note))
							: null,
						h('p', { class: 'muted help' }, T.layoutHelp),
					),
					h(
						'div',
						{ class: 'card log' },
						h('h2', {}, T.activity),
						activityList(activity, false, {}),
					),
				),
				h(
					'div',
					{ class: 'col side' },
					h(
						'div',
						{ class: 'card' },
						h('h2', {}, T.settings),
						h(
							'div',
							{ class: 'setting stack' },
							h('b', {}, T.title),
							h(
								'div',
								{ class: 'row' },
								title,
								h('button', { class: 'secondary', type: 'button', onclick: saveTitle }, T.save),
							),
						),
						setting(T.expires, ttl),
						b.deletedAt
							? setting(
									T.boardRemoved,
									h(
										'button',
										{
											class: 'secondary',
											type: 'button',
											onclick: () =>
												run(
													async () => void (await api('PATCH', `/boards/${id}`, { restore: true })),
												),
										},
										T.restore,
									),
									T.boardRemovedHelp,
								)
							: setting(
									T.remove,
									h(
										'button',
										{
											class: 'secondary danger',
											type: 'button',
											onclick: () => run(async () => void (await api('DELETE', `/boards/${id}`))),
										},
										T.remove,
									),
									T.boardRemoveHelp,
								),
						owner ? purgeSetting(b) : null,
					),
					b.deletedAt ? null : guestsCard('boards', id, reviewers),
				),
			),
		);
	}

	// Deleting a board for good asks in place, as removing a member does: the question, Cancel and
	// Delete take the place of the button, and Cancel has the focus, so Enter does not delete.
	/** @param {Board} b */
	function purgeSetting(b) {
		const row = setting(T.purge, h('span'), T.purgeHelp);
		/** @param {HTMLElement} control */
		const swap = (control) => /** @type {Element} */ (row.lastElementChild).replaceWith(control);
		const button = () => {
			row.classList.remove('asking');
			const ask = h(
				'button',
				{ class: 'secondary danger', type: 'button', onclick: confirm },
				T.purge,
			);
			swap(ask);
			return ask;
		};
		const confirm = () => {
			const cancel = h(
				'button',
				{ class: 'secondary', type: 'button', onclick: () => button().focus() },
				T.cancel,
			);
			const asking = h(
				'span',
				{ class: 'actions' },
				h(
					'span',
					{ class: 'confirm', role: 'alert' },
					h('b', {}, T.purgeQuestion(b.title)),
					' ',
					h('span', { class: 'muted' }, T.purgeConsequence),
				),
				cancel,
				h(
					'button',
					{
						class: 'danger',
						type: 'button',
						onclick: () =>
							run(async () => {
								await api('DELETE', `/boards/${b.id}?purge=1`);
								state.notice = T.boardPurged(b.title);
								location.hash = '#/boards';
							}),
					},
					T.purge,
				),
			);
			swap(asking);
			row.classList.add('asking');
			cancel.focus();
		};
		button();
		return row;
	}

	async function teamView() {
		const { members } = /** @type {{ members: Person[] }} */ (await api('GET', '/team'));
		const owner = state.me?.role === 'owner';
		const name = /** @type {HTMLInputElement} */ (
			h('input', { placeholder: T.memberName, maxLength: 60, 'aria-label': T.memberName })
		);
		return h(
			'section',
			{},
			pageHead(
				T.team,
				T.teamSub,
				h(
					'button',
					{
						class: 'secondary',
						type: 'button',
						onclick: () =>
							run(async () => {
								const r = await api('POST', '/team/me/invites', {});
								state.made = { label: T.deviceLink, url: r.url };
							}),
					},
					T.addDevice,
				),
			),
			h(
				'div',
				{ class: 'card' },
				owner
					? h(
							'div',
							{ class: 'row' },
							name,
							h(
								'button',
								{
									class: 'primary',
									type: 'button',
									onclick: () =>
										run(async () => {
											const r = await api('POST', '/team', { name: name.value });
											state.made = { label: T.memberLink(r.member.name), url: r.url };
										}),
								},
								T.addMember,
							),
						)
					: null,
				h(
					'ul',
					{ class: 'rows' },
					...members.map((m) =>
						h(
							'li',
							{},
							h(
								'span',
								{ class: 'av', 'aria-hidden': 'true' },
								Who(m.name).slice(0, 1).toUpperCase(),
							),
							h(
								'div',
								{ class: 'grow' },
								h(
									'span',
									{ class: 'line' },
									h('b', {}, Who(m.name)),
									h('span', { class: 'chip' }, m.role === 'owner' ? T.owner : T.member),
								),
								h(
									'p',
									{ class: 'muted' },
									`${T.devices(m.devices ?? 0)} · ${T.since(ago(m.created_at))}`,
								),
							),
							owner && m.role !== 'owner' ? memberActions(m) : null,
						),
					),
				),
			),
		);
	}

	// Removing a member asks in the row itself: the question, Cancel and Remove take the place of
	// the buttons, and Cancel has the focus, so Enter does not remove by accident.
	/** @param {Person} m */
	function memberActions(m) {
		const actions = h('span', { class: 'actions' });
		const buttons = () =>
			actions.replaceChildren(
				h(
					'button',
					{
						class: 'secondary',
						type: 'button',
						onclick: () =>
							run(async () => {
								const r = await api('POST', `/team/${m.id}/invites`, {});
								state.made = { label: T.memberLink(m.name), url: r.url };
							}),
					},
					T.newInvite,
				),
				h('button', { class: 'secondary danger', type: 'button', onclick: ask }, T.removeMember),
			);
		const ask = () => {
			const cancel = h(
				'button',
				{
					class: 'secondary',
					type: 'button',
					onclick: () => (
						buttons(),
						/** @type {HTMLElement | null} */ (actions.querySelector('.danger'))?.focus()
					),
				},
				T.cancel,
			);
			actions.replaceChildren(
				h(
					'span',
					{ class: 'confirm', role: 'alert' },
					h('b', {}, T.removeQuestion(m.name)),
					' ',
					h('span', { class: 'muted' }, T.removeConsequence),
				),
				cancel,
				h(
					'button',
					{
						class: 'danger',
						type: 'button',
						onclick: () => run(async () => void (await api('DELETE', `/team/${m.id}`))),
					},
					T.removeMember,
				),
			);
			cancel.focus();
		};
		buttons();
		return actions;
	}

	// The log of everything, by day, with the name of the mock or the board each entry is about.
	/** @type {Activity[]} */
	let older = [];
	async function activityView() {
		const [{ activity }, { mocks }, { boards }] = await Promise.all([
			/** @type {Promise<{ activity: Activity[] }>} */ (api('GET', '/activity?limit=50')),
			/** @type {Promise<{ mocks: Mock[] }>} */ (api('GET', '/mocks?all=1')),
			/** @type {Promise<{ boards: Board[] }>} */ (api('GET', '/boards?all=1')),
		]);
		/** @type {Record<string, string>} */
		const names = Object.fromEntries([
			...mocks.map((m) => [m.id, naming(m).name]),
			...boards.map((b) => [b.id, b.title]),
		]);
		older = activity;
		const list = activityList(activity, true, names);
		const more = h(
			'button',
			{
				class: 'secondary',
				type: 'button',
				onclick: async () => {
					const last = older[older.length - 1];
					if (!last) return;
					try {
						const next = /** @type {{ activity: Activity[] }} */ (
							await api('GET', `/activity?limit=50&before=${encodeURIComponent(last.at)}`)
						).activity;
						older = older.concat(next);
						list.replaceWith(activityList(older, true, names));
						if (next.length < 50) more.remove();
					} catch (e) {
						({ text: state.error, detail: state.detail } = explain(e));
						render();
					}
				},
			},
			T.more,
		);
		return h(
			'section',
			{},
			pageHead(T.activity, T.activitySub, null),
			h('div', { class: 'card log' }, list),
			activity.length === 50 ? h('div', { class: 'pager' }, more) : null,
		);
	}

	/**
	 * @param {Activity[]} entries @param {boolean} withMock @param {Record<string, string>} names
	 * @param {Map<number, string>} [threads] where each thread of the shard opens, to link the
	 *   entries about one
	 */
	function activityList(entries, withMock, names, threads) {
		if (entries.length === 0) return h('p', { class: 'muted' }, T.noActivity);
		const wrap = h('div', { class: 'days' });
		let day = '';
		/** @type {HTMLElement | null} */
		let ul = null;
		for (const a of entries) {
			const d = new Date(a.at);
			const label =
				dayOf(d) === dayOf(new Date())
					? T.today
					: d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
			if (label !== day || !ul) {
				day = label;
				ul = h('ul', { class: 'rows' });
				wrap.append(h('h3', {}, label), ul);
			}
			ul.append(
				h(
					'li',
					{},
					h(
						'span',
						{ class: 'time muted' },
						d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
					),
					h(
						'span',
						{ class: 'grow' },
						h('b', {}, Who(a.actor)),
						' ',
						threadLink(a, threads),
						withMock && a.mock_id
							? h(
									'span',
									{},
									' · ',
									// Board entries carry the board's id where a mock's go; a purged
									// board is named by the title its entry kept.
									h(
										'a',
										{ href: `#/${a.action.startsWith('board.') ? 'b' : 'm'}/${a.mock_id}` },
										names[a.mock_id] ??
											(typeof a.detail?.title === 'string' ? a.detail.title : null) ??
											`${a.mock_id.slice(0, 8)}…`,
									),
								)
							: null,
					),
				),
			);
		}
		return wrap;
	}

	// An entry about a thread links to it when the shard still lists it.
	/** @param {Activity} a @param {Map<number, string>} [threads] */
	function threadLink(a, threads) {
		const text = T.action(a.action, a.detail ?? {});
		const n = a.action === 'comment.reply' ? Number(a.detail?.thread) : NaN;
		const href = threads?.get(n);
		return href ? h('a', { href, target: '_blank', rel: 'noopener' }, text) : text;
	}

	// Publishing. A folder is taken whole and needs an index.html; a single HTML file becomes the
	// page the link opens. Pages that load files from elsewhere are for the CLI, which finds them.
	/** @param {string | null} id */
	function uploadControls(id) {
		const files = /** @type {HTMLInputElement} */ (
			h('input', { type: 'file', multiple: true, hidden: true })
		);
		const folder = /** @type {HTMLInputElement} */ (h('input', { type: 'file', hidden: true }));
		folder.setAttribute('webkitdirectory', '');
		/** @param {HTMLInputElement} input */
		const picked = (input) => {
			const list = [...(input.files ?? [])].map((f) => ({
				path: f.webkitRelativePath || f.name,
				file: f,
			}));
			publish(id, list);
			input.value = '';
		};
		files.addEventListener('change', () => picked(files));
		folder.addEventListener('change', () => picked(folder));
		return h(
			'div',
			{ class: 'upload' },
			h(
				'button',
				{ class: id ? 'secondary' : 'primary', type: 'button', onclick: () => files.click() },
				svg(UPLOAD),
				T.pickFiles,
			),
			h(
				'button',
				{ class: 'secondary', type: 'button', onclick: () => folder.click() },
				T.pickFolder,
			),
			h('span', { class: 'muted hint' }, id ? T.dropVersion : T.dropNew),
			files,
			folder,
		);
	}

	// Files dropped on the list make a new mock at once. Dropped on a mock they wait for a choice:
	// publish (the link changes for everyone) or propose (the team decides), both from the version
	// the page showed. On a mock the drop changes only what it brings: the pages not dropped stay
	// as the latest version has them (`inherit`), so one page fixed is not every other page gone.
	/** @param {string | null} id @param {{ path: string, file: File }[]} picked */
	function publish(id, picked) {
		run(async () => {
			if (picked.length === 0) return;
			// A folder arrives with its own name in front of every path: the mock starts inside it.
			const tops = new Set(picked.map((p) => p.path.split('/')[0]));
			const nested = tops.size === 1 && picked.every((p) => p.path.includes('/'));
			/** @param {boolean} strip */
			const entriesOf = (strip) =>
				picked
					.map((p) => ({
						path: strip ? p.path.split('/').slice(1).join('/') : p.path,
						file: p.file,
					}))
					.filter((e) => !e.path.split('/').some((s) => s.startsWith('.')));
			const html = (/** @type {{ path: string }} */ e) => /\.html?$/i.test(e.path);
			if (id) {
				const shown = loaded.get(id);
				const has = new Set(shown?.files ?? []);
				/** @param {{ path: string }[]} list */
				const matches = (list) => list.filter((e) => has.has(e.path)).length;
				// A folder dropped on a shard is its root, or a folder of it when its own name
				// makes the paths match more of the shard's files.
				let entries = entriesOf(nested);
				if (nested && matches(entriesOf(false)) > matches(entries)) entries = entriesOf(false);
				const pages = entries.filter(html);
				const shardPages = [...has].filter((path) => /\.html?$/i.test(path));
				// One new page on a shard of one page replaces it, as a single page names the
				// entry of a new shard; on a shard of several pages it is a page more.
				if (
					shown &&
					entries.length > 0 &&
					pages.length === 1 &&
					!has.has(pages[0].path) &&
					shardPages.length === 1
				) {
					pages[0].path = shown.entry;
				}
				if (entries.length === 0) throw said(T.nothingToSend);
				state.pending = {
					id,
					entries,
					base: shown?.version ?? null,
					entry: shown?.entry ?? 'index.html',
					message: '',
					step: 'choose',
					sending: false,
					since: [],
					latest: 0,
					conflicts: [],
					author: null,
				};
				return;
			}
			const entries = entriesOf(nested);
			const pages = entries.filter(html);
			if (!entries.some((e) => e.path === 'index.html')) {
				if (pages.length !== 1) throw said(T.needIndex);
				pages[0].path = pages[0].path.replace(/[^/]+$/, 'index.html');
			}
			const form = formOf(entries);
			// A new mock is named after what was dropped, as the CLI names it after the local path.
			form.append('label', nested ? [...tops][0] : (pages[0]?.file.name ?? entries[0].path));
			state.notice = T.publishing;
			render();
			const m = /** @type {Mock} */ (await api('POST', '/mocks', form));
			state.notice = T.published(m.version);
			location.hash = `#/m/${m.id}`;
		});
	}

	/** @param {{ path: string, file: File }[]} entries */
	function formOf(entries) {
		const form = new FormData();
		for (const e of entries) form.append(`file:${e.path}`, e.file, e.path);
		return form;
	}

	// Sends what is waiting. A push behind the latest version comes back with what came out
	// meanwhile, and goes out only forced; a proposal the server cannot merge comes back with the
	// conflicting paths. Both stay in the panel, with the files, for the next step.
	/** @param {Pending} p @param {'push' | 'propose'} kind @param {boolean} [force] */
	function send(p, kind, force = false) {
		run(async () => {
			const form = formOf(p.entries);
			form.append('inherit', '1');
			form.append('entry', p.entry);
			if (p.base !== null) form.append('base', String(p.base));
			if (p.message.trim()) form.append('message', p.message.trim());
			if (force) form.append('force', '1');
			p.sending = true;
			state.notice = kind === 'push' ? T.publishing : T.proposing;
			render();
			try {
				if (kind === 'push') {
					const m = /** @type {Mock} */ (await api('PUT', `/mocks/${p.id}`, form));
					state.notice = T.published(m.version);
				} else {
					const r = /** @type {Proposal} */ (await api('POST', `/mocks/${p.id}/proposals`, form));
					state.notice = T.proposed(r.n);
				}
				state.pending = null;
			} catch (e) {
				const err = /** @type {ApiError} */ (e);
				p.sending = false;
				state.notice = '';
				const body = err.status === 409 ? (err.body ?? {}) : {};
				if (kind === 'push' && Array.isArray(body.since)) {
					p.step = 'behind';
					p.since = body.since;
					p.latest = Number(body.latest);
				} else if (kind === 'propose' && Array.isArray(body.conflicts)) {
					p.step = 'conflict';
					p.conflicts = body.conflicts.map(String);
					p.latest = Number(body.latest);
					// Whoever wrote the lines that clash: the author of a version accepted from a
					// proposal is who proposed it.
					const top = Array.isArray(body.since)
						? body.since.find((/** @type {any} */ v) => v.n === p.latest)
						: null;
					p.author = top ? (top.proposedBy ?? top.by ?? null) : null;
				} else throw e;
			}
		});
	}

	/** The files waiting on a mock and the next decision about them. @param {Pending} p */
	function pendingPanel(p) {
		/** @param {Pending['step']} step */
		const go = (step) => () => {
			p.step = step;
			render();
		};
		const cancel = () => {
			state.pending = null;
			render();
		};
		const names = p.entries.map((e) => e.path).sort();
		// A file the shard does not have yet says so: the others replace the ones they name.
		const has = new Set(loaded.get(p.id)?.files ?? []);
		const shown = names
			.slice(0, 4)
			.map((n) => (has.size > 0 && !has.has(n) ? `${n} (${T.newFile})` : n))
			.join(', ');
		const files = h(
			'p',
			{ class: 'muted files' },
			names.length > 4 ? `${shown} ${T.andMore(names.length - 4)}` : shown,
		);
		/** @param {string} label @param {() => void} onclick @param {Record<string, any>} [more] */
		const button = (label, onclick, more = {}) =>
			h('button', { type: 'button', disabled: p.sending, onclick, ...more }, label);
		let body;
		if (p.step === 'choose') {
			const message = h('input', {
				value: p.message,
				placeholder: T.messagePlaceholder,
				'aria-label': T.messagePlaceholder,
				maxLength: 500,
				disabled: p.sending,
				oninput: (/** @type {Event} */ e) =>
					(p.message = /** @type {HTMLInputElement} */ (e.target).value),
			});
			body = [
				h('div', { class: 'row' }, message),
				h('p', { class: 'muted' }, T.choiceHelp),
				h('p', { class: 'muted' }, T.keepOthers),
				h(
					'div',
					{ class: 'actions' },
					button(T.publish, () => send(p, 'push'), { class: 'primary', 'data-autofocus': true }),
					button(T.propose, () => send(p, 'propose'), { class: 'secondary' }),
					button(T.cancel, cancel, { class: 'secondary' }),
				),
			];
		} else if (p.step === 'behind') {
			body = [
				h('p', {}, T.behind(p.since.length)),
				h('ul', { class: 'rows since' }, ...p.since.map(sinceRow)),
				h('p', { class: 'muted' }, T.behindHelp(p.base ?? 0)),
				h(
					'div',
					{ class: 'actions' },
					button(T.proposeInstead, () => send(p, 'propose'), {
						class: 'primary',
						'data-autofocus': true,
					}),
					button(T.replaceAnyway, go('force'), { class: 'secondary danger' }),
					button(T.cancel, cancel, { class: 'secondary' }),
				),
			];
		} else if (p.step === 'force') {
			// The explicit step before a forced push: Cancel has the focus, so Enter does not replace.
			body = [
				h(
					'p',
					{ class: 'confirm', role: 'alert' },
					h('b', {}, T.forceQuestion(p.latest)),
					' ',
					h('span', { class: 'muted' }, T.forceConsequence(p.base ?? 0)),
				),
				h(
					'div',
					{ class: 'actions' },
					button(T.cancel, go('behind'), { class: 'secondary', 'data-autofocus': true }),
					button(T.replace, () => send(p, 'push', true), { class: 'danger' }),
				),
			];
		} else {
			// A member who works only in the browser cannot merge two versions here: the panel
			// says who can, and on which pages.
			body = [
				h('p', {}, T.conflictAsk(p.latest, p.author)),
				h(
					'p',
					{ class: 'muted' },
					T.conflictPagesLabel(p.conflicts.length),
					' ',
					...p.conflicts.flatMap((c, i) => [i > 0 ? ', ' : '', h('b', {}, c)]),
				),
				h(
					'div',
					{ class: 'actions' },
					button(T.close, cancel, { class: 'secondary', 'data-autofocus': true }),
				),
			];
		}
		return h(
			'div',
			{ class: 'card pending', role: 'region', 'aria-label': T.readyFiles(names.length) },
			h('h2', {}, T.readyFiles(names.length)),
			files,
			...body,
		);
	}

	/** @param {Since} v */
	function sinceRow(v) {
		return h(
			'li',
			{},
			h('span', { class: 'vtag' }, `v${v.n}`),
			h(
				'div',
				{ class: 'grow' },
				h('span', {}, v.fromProposal ? T.versionFromProposal(v.fromProposal, v.by) : who(v.by)),
				v.message ? h('p', { class: 'muted' }, v.message) : null,
			),
		);
	}

	// Dropping anywhere on the page publishes: a new mock from the list, a new version from a mock.
	addEventListener('dragover', (e) => {
		if (!state.me) return;
		e.preventDefault();
		document.body.classList.add('dropping');
	});
	addEventListener('dragleave', (e) => {
		if (e.target === document.documentElement || !e.relatedTarget)
			document.body.classList.remove('dropping');
	});
	addEventListener('drop', async (e) => {
		if (!state.me) return;
		e.preventDefault();
		document.body.classList.remove('dropping');
		const items = [...(e.dataTransfer?.items ?? [])]
			.map((i) => i.webkitGetAsEntry())
			.filter((x) => x !== null);
		/** @type {{ path: string, file: File }[]} */
		const picked = [];
		/** @param {FileSystemEntry} entry @param {string} prefix */
		const walk = async (entry, prefix) => {
			if (entry.isFile) {
				const file = await new Promise((ok, fail) =>
					/** @type {FileSystemFileEntry} */ (entry).file(ok, fail),
				);
				picked.push({ path: prefix + entry.name, file: /** @type {File} */ (file) });
			} else if (entry.isDirectory) {
				const reader = /** @type {FileSystemDirectoryEntry} */ (entry).createReader();
				// readEntries returns a batch at a time, until an empty one.
				for (;;) {
					const batch = await new Promise((ok, fail) => reader.readEntries(ok, fail));
					if (batch.length === 0) break;
					for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
				}
			}
		};
		for (const item of items) await walk(item, '');
		const { view, id } = route();
		publish(view === 'm' ? id : null, picked);
	});

	start();

	function IT() {
		/** Who did something, after "da": "dal proprietario" for the owner without a name. @param {string | null | undefined} by */
		const da = (by) => (unnamed(by) ? 'dal proprietario' : `da ${by}`);
		/** @param {number} n */
		const frames = (n) => (n === 1 ? '1 riquadro' : `${n} riquadri`);
		return {
			mocks: 'Shard',
			mock: 'Shard',
			team: 'Team',
			activity: 'Attività',
			version: 'Versione',
			versions: 'Versioni',
			commentsAndProposals: 'Commenti e proposte',
			openComments: (/** @type {number} */ n) => (n === 1 ? 'commento aperto' : 'commenti aperti'),
			conflictMark: 'in conflitto',
			conflictsTitle: (/** @type {number} */ n) =>
				n === 1 ? '1 proposta in conflitto' : `${n} proposte in conflitto`,
			expires: 'Scadenza',
			updated: 'Aggiornato',
			removed: 'Rimosso',
			expired: 'Scaduto',
			live: 'Attivo',
			gateTitle: 'Pagina di gestione',
			noMocks: 'Ancora nessuno shard. Trascina qui un file HTML o una cartella per pubblicarlo.',
			noMatch: 'Nessuno shard corrisponde.',
			needInvite:
				'Per entrare serve un invito: chiedine uno al proprietario del team e aprilo in questo browser.',
			signedOut: 'La chiave di questo browser non vale più: serve un nuovo invito.',
			search: 'Cerca per nome o percorso',
			filter: 'Quali shard',
			filterLive: 'Attivi',
			filterOpen: 'Con commenti aperti',
			filterProposals: 'Con proposte aperte',
			filterAll: 'Tutti',
			mocksSub: (
				/** @type {number} */ live,
				/** @type {number} */ open,
				/** @type {number} */ proposals,
			) =>
				`${live === 1 ? '1 attivo' : `${live} attivi`}, ${open} con commenti aperti${proposals > 0 ? `, ${proposals} con proposte aperte` : ''}`,
			range: (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ n) =>
				`${a}–${b} di ${n}`,
			previous: 'Pagina precedente',
			next: 'Pagina successiva',
			link: 'Link',
			name: 'Nome',
			threadsOpen: (/** @type {number} */ n) =>
				n === 1 ? '1 commento aperto' : `${n} commenti aperti`,
			openVersion: (/** @type {number} */ n) => `Apri la v${n}`,
			fileCount: (/** @type {number} */ n) => (n === 1 ? '1 file' : `${n} file`),
			versionFromProposal: (/** @type {number} */ p, /** @type {string | null | undefined} */ by) =>
				`dalla proposta ${p}, accettata ${da(by)}`,
			proposals: 'Proposte',
			proposal: (/** @type {number} */ n) => `Proposta ${n}`,
			proposalsCount: (/** @type {number} */ n) => (n === 1 ? '1 proposta' : `${n} proposte`),
			proposalsOpen: (/** @type {number} */ n) =>
				n === 1 ? '1 proposta aperta' : `${n} proposte aperte`,
			noProposals:
				'Nessuna proposta. Una proposta mostra al team dei file nuovi senza cambiare quello che il link fa vedere.',
			noOpenProposals: 'Nessuna proposta aperta.',
			decided: 'Decise',
			showAll: (/** @type {number} */ n) => `Mostra tutte (${n})`,
			fromVersion: (/** @type {number} */ n) => `dalla v${n}`,
			inConflict: 'In conflitto',
			conflictSentence: (/** @type {number} */ v, /** @type {string | null} */ by) =>
				`In conflitto con la v${v}: ${by === null ? "chi l'ha proposta" : unnamed(by) ? 'il proprietario' : by} deve aggiornarla prima che si possa accettare.`,
			conflictPages: (/** @type {string[]} */ pages) =>
				`${pages.length === 1 ? 'Pagina' : 'Pagine'}: ${pages.join(', ')}.`,
			answers: 'risponde a',
			openProposal: (/** @type {number} */ n) => `Apri la proposta ${n}`,
			accept: 'Accetta',
			discard: 'Scarta',
			discardQuestion: (/** @type {number} */ n) => `Scartare la proposta ${n}?`,
			reasonPlaceholder: 'Motivo, facoltativo',
			accepted: (/** @type {number} */ p, /** @type {number} */ v) =>
				`Proposta ${p} pubblicata come v${v}.`,
			discarded: (/** @type {number} */ p) => `Proposta ${p} scartata.`,
			alreadyDecided: (/** @type {number} */ p) =>
				`Qualcun altro ha già deciso sulla proposta ${p}.`,
			acceptedAs: (/** @type {number} */ v, /** @type {string | null} */ by) =>
				`accettata come v${v} ${da(by)}`,
			discardedBy: (/** @type {string | null} */ by) => `scartata ${da(by)}`,
			because: (/** @type {string} */ r) => `Motivo: ${r}`,
			boards: 'Board',
			board: 'Board',
			boardLive: 'Attiva',
			boardRemoved: 'Rimossa',
			boardExpired: 'Scaduta',
			boardsSub: (/** @type {number} */ live, /** @type {number} */ off) =>
				`${live === 1 ? '1 attiva' : `${live} attive`}${off === 0 ? '' : off === 1 ? ', 1 rimossa o scaduta' : `, ${off} rimosse o scadute`}`,
			boardSearch: 'Cerca per titolo',
			boardFilter: 'Quali board',
			boardFilterLive: 'Attive',
			boardFilterAll: 'Tutte',
			noBoards:
				'Ancora nessuna board: se ne compone una con Claude, o dal terminale con `shard board new`.',
			noBoardMatch: 'Nessuna board corrisponde.',
			frames: 'Riquadri',
			sections: 'Sezioni',
			composedBy: 'Composta da',
			actions: 'Azioni',
			openBoard: 'Apri la board',
			openFrame: 'Apri quello che mostra il riquadro',
			frameCount: frames,
			sectionCount: (/** @type {number} */ n) => (n === 1 ? '1 sezione' : `${n} sezioni`),
			composedByOn: (/** @type {string} */ by, /** @type {string} */ when) =>
				`composta ${da(by)}, ${when}`,
			boardUpdated: (/** @type {string} */ when) => `aggiornata ${when}`,
			sectionN: (/** @type {number} */ n) => `Sezione ${n}`,
			latestVersion: 'ultima versione',
			proposalOf: (/** @type {number} */ n) => `proposta ${n}`,
			goneShard: 'Shard eliminato',
			notes: 'Note',
			layoutHelp:
				'Per spostare le pagine, aggiungerne o scriverci accanto, apri la board: chi è del team la modifica lì, anche con Claude o dal terminale.',
			title: 'Titolo',
			boardRemoveHelp:
				'Il link della board smette di funzionare, gli shard restano; si può ripristinare.',
			boardRemovedHelp: 'Il link della board risponde come se non esistesse; si può ripristinare.',
			purge: 'Elimina per sempre',
			purgeHelp: 'La board e il suo link spariscono senza ritorno; gli shard non cambiano.',
			purgeQuestion: (/** @type {string} */ t) => `Eliminare per sempre «${t}»?`,
			purgeConsequence: 'Il link smette di funzionare e non si può più ripristinare.',
			boardPurged: (/** @type {string} */ t) => `Board «${t}» eliminata per sempre.`,
			inBoards: (/** @type {number} */ n) => `In ${n} board`,
			settings: 'Impostazioni',
			commentsHelp: 'Chi ha il link può commentare.',
			removedTitle: 'Rimosso',
			removedHelp: 'Il link risponde come se non esistesse; i file e i commenti restano.',
			removeHelp: 'Il link smette di funzionare; si può ripristinare.',
			guestsHelp: 'Un link personale commenta con il nome che scegli tu, verificato.',
			boardGuestsHelp:
				'Un link personale fa commentare la board e le sue pagine con il nome che scegli tu, verificato.',
			newVersion: 'Nuova versione',
			teamSub: 'Chi commenta col nome verificato su ogni shard e usa questa pagina.',
			since: (/** @type {string} */ d) => `dal ${d}`,
			activitySub: 'Chi ha fatto cosa, dal più recente.',
			today: 'Oggi',
			copy: 'Copia link',
			copied: 'Link copiato',
			copyFailed: 'Copia non riuscita',
			openIt: 'Apri',
			save: 'Salva',
			saved: 'Salvato.',
			commentsOn: 'Commenti',
			expiresOn: (/** @type {string} */ d) => `Scade ${d}`,
			noExpiry: 'Senza scadenza',
			cancel: 'Annulla',
			days: (/** @type {number} */ n) => `Fra ${n} giorni`,
			never: 'mai',
			remove: 'Rimuovi',
			restore: 'Ripristina',
			guests: 'Ospiti',
			guestName: "Nome dell'ospite",
			invite: 'Invita',
			guestLink: (/** @type {string} */ n) => `Link personale di ${n}`,
			revoked: 'revocato',
			revoke: 'Revoca',
			revokeQuestion: (/** @type {string} */ n) => `Revocare il link di ${n}?`,
			revokeConsequence: 'Non potrà più scrivere; i commenti restano.',
			revokedLink: (/** @type {string} */ n) => `Link di ${n} revocato.`,
			memberName: 'Nome del membro',
			addMember: 'Aggiungi',
			addDevice: 'Aggiungi un mio dispositivo',
			deviceLink: 'Invito monouso per un tuo dispositivo',
			memberLink: (/** @type {string} */ n) =>
				`Invito monouso per ${unnamed(n) ? 'il proprietario' : n}`,
			owner: 'proprietario',
			theOwner: 'il proprietario',
			TheOwner: 'Il proprietario',
			member: 'membro',
			devices: (/** @type {number} */ n) => (n === 1 ? '1 dispositivo' : `${n} dispositivi`),
			newInvite: 'Nuovo invito',
			removeMember: 'Togli dal team',
			removeQuestion: (/** @type {string} */ n) => `Togliere ${n} dal team?`,
			removeConsequence: 'Le sue chiavi smettono di funzionare, i commenti restano.',
			more: 'Carica altre',
			noActivity: 'Ancora niente.',
			loading: 'Caricamento…',
			retry: 'Riprova',
			loadFailed: 'Non è stato possibile caricare questa pagina: riprova.',
			shardNotFound: "Questo shard non c'è: è stato eliminato, o il link è sbagliato.",
			boardNotFound: "Questa board non c'è: è stata eliminata, o il link è sbagliato.",
			allShards: 'Tutti gli shard',
			allBoards: 'Tutte le board',
			failed: 'Non è andato a buon fine: riprova.',
			detailOf: (/** @type {string} */ d) => `Dettaglio: ${d}`,
			inviteUsed:
				'Questo invito è già stato usato o è scaduto: chiedine uno nuovo a chi ti ha invitato.',
			tooMany: 'Troppe modifiche in poco tempo: riprova fra un minuto.',
			tooManyComments: 'Questo shard ha raggiunto il numero massimo di commenti.',
			markers: (/** @type {string} */ path) =>
				`${path} contiene ancora i segni di un conflitto: va sistemato prima di inviarlo.`,
			behindError: (/** @type {number} */ v) =>
				`Nel frattempo è uscita la v${v}: ricarica la pagina e riprova.`,
			notFound: "Non c'è più: forse è stato rimosso nel frattempo.",
			boardGone: 'La board è stata rimossa: ripristinala prima di cambiarla.',
			boardChanged: 'La board è cambiata nel frattempo: ricarica la pagina e riprova.',
			nameTaken: (/** @type {string} */ n) => `Nel team c'è già ${n}: scegli un altro nome.`,
			guestTaken: (/** @type {string} */ n) =>
				`${n} ha già un link personale per questo shard: revocalo prima di crearne uno nuovo.`,
			nameNeeded: 'Serve un nome, di al massimo 60 caratteri.',
			titleNeeded: 'Serve un titolo, di al massimo 200 caratteri.',
			labelTooLong: 'Il nome è troppo lungo.',
			ownerOnly: 'Questo lo può fare solo il proprietario.',
			ownerStays: 'Il proprietario non si può togliere dal team.',
			tooBig: 'Troppi file, o file troppo grandi, per una versione sola.',
			badPath: (/** @type {string} */ p) =>
				`Il nome del file ${p} non va bene: rinominalo e riprova.`,
			tooManyProposals: (/** @type {number} */ n) =>
				`Questo shard ha già ${n} proposte aperte: prima ne va accettata o scartata qualcuna.`,
			busy: 'Lo shard sta cambiando proprio ora: riprova.',
			offline: 'Il server non risponde: controlla la connessione e riprova.',
			nothingToSend: "Non c'è nessun file da inviare.",
			dropNew: 'o trascina qui un file o una cartella',
			dropVersion: 'o trascina qui i file della nuova versione',
			pickFiles: 'File…',
			pickFolder: 'Cartella…',
			needIndex: 'Serve un index.html, o una sola pagina HTML.',
			publishing: 'Pubblicazione in corso…',
			published: (/** @type {number} */ v) => `Pubblicata la v${v}.`,
			readyFiles: (/** @type {number} */ n) => (n === 1 ? '1 file pronto' : `${n} file pronti`),
			andMore: (/** @type {number} */ n) => `e altri ${n}`,
			newFile: 'nuovo',
			messagePlaceholder: 'Cosa cambia, facoltativo',
			choiceHelp:
				'Pubblica mostra subito la versione nuova a chiunque abbia il link. Proponi la fa vedere solo al team, che decide se accettarla.',
			keepOthers: 'Le pagine che non trascini restano come sono.',
			publish: 'Pubblica',
			propose: 'Proponi',
			proposeInstead: 'Proponi invece',
			proposing: 'Invio della proposta…',
			proposed: (/** @type {number} */ n) =>
				`Proposta ${n} creata: il link mostra l'ultima versione finché qualcuno non la accetta.`,
			behind: (/** @type {number} */ n) =>
				n === 1
					? 'Nel frattempo è uscita una versione nuova:'
					: `Nel frattempo sono uscite ${n} versioni nuove:`,
			behindHelp: (/** @type {number} */ base) =>
				`Questi file partono dalla v${base}. Pubblicarli sostituisce quello che è uscito dopo; se li proponi, il server li unisce all'ultima versione e il team decide.`,
			replaceAnyway: 'Sostituisci comunque',
			forceQuestion: (/** @type {number} */ v) => `Sostituire la v${v} con questi file?`,
			forceConsequence: (/** @type {number} */ base) =>
				`Quello che è cambiato dopo la v${base} sparisce dal link; le versioni restano nell'elenco.`,
			replace: 'Sostituisci',
			conflictAsk: (/** @type {number} */ v, /** @type {string | null} */ by) =>
				by === null
					? `Le stesse righe sono cambiate nella v${v}: chiedi a chi gestisce lo shard di unire le due versioni.`
					: unnamed(by)
						? `Le stesse righe sono cambiate nella v${v} del proprietario: chiedi al proprietario di unire le due versioni.`
						: `Le stesse righe sono cambiate nella v${v} di ${by}: chiedi ${/^a/i.test(by) ? 'ad' : 'a'} ${by} o a chi gestisce lo shard di unire le due versioni.`,
			conflictPagesLabel: (/** @type {number} */ n) =>
				n === 1 ? 'Pagina in conflitto:' : 'Pagine in conflitto:',
			close: 'Chiudi',
			action: (/** @type {string} */ a, /** @type {Record<string, unknown>} */ d) =>
				({
					'mock.create': 'ha pubblicato uno shard',
					'mock.push':
						typeof d.forced === 'number'
							? `ha pubblicato la v${d.version} partendo dalla v${d.forced}, e ha sostituito ${
									d.forced + 1 === Number(d.version) - 1
										? `la v${d.forced + 1}`
										: `le versioni dalla v${d.forced + 1} alla v${Number(d.version) - 1}`
								}`
							: `ha pubblicato la v${d.version}`,
					'mock.update': Object.keys(d)
						.map((k) =>
							k === 'label'
								? `ha rinominato lo shard in «${d.label}»`
								: k === 'ttl'
									? d.ttl
										? 'ha cambiato la scadenza'
										: 'ha tolto la scadenza'
									: k === 'comments'
										? d.comments
											? 'ha acceso i commenti'
											: 'ha spento i commenti'
										: k === 'restore'
											? 'ha ripristinato lo shard'
											: `ha cambiato ${k}`,
						)
						.join(', '),
					'mock.remove': 'ha rimosso lo shard',
					'mock.purge': 'ha eliminato per sempre uno shard',
					'guest.invite': `ha invitato ${d.name}`,
					'guest.revoke': `ha revocato il link di ${d.name}`,
					'comment.delete': 'ha eliminato un commento',
					'comment.reply': `ha risposto al commento #${d.thread}`,
					'team.add': `ha aggiunto ${d.name} al team`,
					'team.remove': `ha tolto ${d.name} dal team`,
					'team.invite': `ha creato un invito per ${unnamed(/** @type {string} */ (d.name)) ? 'il proprietario' : d.name}`,
					'team.join': `ha collegato ${d.device === 'cli' ? 'il terminale' : 'un browser'}`,
					'proposal.create': `ha aperto la proposta ${d.proposal}${
						d.mergedFrom ? `, partita dalla v${d.mergedFrom} e unita alla v${d.base}` : ''
					}`,
					'proposal.update': `ha aggiornato la proposta ${d.proposal}${
						d.mergedFrom ? `, partita dalla v${d.mergedFrom} e unita alla v${d.base}` : ''
					}`,
					'proposal.accept': `ha accettato la proposta ${d.proposal} come v${d.version}`,
					'proposal.discard': `ha scartato la proposta ${d.proposal}${d.reason ? `: «${d.reason}»` : ''}`,
					'board.create': `ha composto la board${typeof d.frames === 'number' ? ` con ${frames(d.frames)}` : ''}`,
					'board.update': `ha cambiato la disposizione della board${typeof d.rev === 'number' ? ` (revisione ${d.rev}${typeof d.frames === 'number' ? `, ${frames(d.frames)}` : ''})` : ''}`,
					'board.edit':
						Object.keys(d)
							.map((k) =>
								k === 'title'
									? `ha rinominato la board in «${d.title}»`
									: k === 'ttl'
										? d.ttl
											? 'ha cambiato la scadenza della board'
											: 'ha tolto la scadenza della board'
										: '',
							)
							.filter(Boolean)
							.join(', ') || 'ha modificato la board',
					'board.remove': 'ha rimosso la board',
					'board.restore': 'ha ripristinato la board',
					'board.purge': 'ha eliminato per sempre la board',
				})[a] ?? a,
		};
	}

	function EN() {
		/** Who did something, after "by": "the owner" for the owner without a name. @param {string | null | undefined} by */
		const byWhom = (by) => (unnamed(by) ? 'by the owner' : `by ${by}`);
		/** @param {number} n */
		const frames = (n) => (n === 1 ? '1 frame' : `${n} frames`);
		return {
			mocks: 'Shards',
			mock: 'Shard',
			team: 'Team',
			activity: 'Activity',
			version: 'Version',
			versions: 'Versions',
			commentsAndProposals: 'Comments and proposals',
			openComments: (/** @type {number} */ n) => (n === 1 ? 'open comment' : 'open comments'),
			conflictMark: 'in conflict',
			conflictsTitle: (/** @type {number} */ n) =>
				n === 1 ? '1 proposal in conflict' : `${n} proposals in conflict`,
			expires: 'Expiry',
			updated: 'Updated',
			removed: 'Removed',
			expired: 'Expired',
			live: 'Live',
			gateTitle: 'Management page',
			noMocks: 'No shards yet. Drop an HTML file or a folder here to publish it.',
			noMatch: 'No shard matches.',
			needInvite:
				'You need an invite to get in: ask the owner of the team for one and open it in this browser.',
			signedOut: 'The key of this browser is no longer valid: you need a new invite.',
			search: 'Search by name or path',
			filter: 'Which shards',
			filterLive: 'Live',
			filterOpen: 'With open comments',
			filterProposals: 'With open proposals',
			filterAll: 'All',
			mocksSub: (
				/** @type {number} */ live,
				/** @type {number} */ open,
				/** @type {number} */ proposals,
			) =>
				`${live} live, ${open} with open comments${proposals > 0 ? `, ${proposals} with open proposals` : ''}`,
			range: (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ n) =>
				`${a}–${b} of ${n}`,
			previous: 'Previous page',
			next: 'Next page',
			link: 'Link',
			name: 'Name',
			threadsOpen: (/** @type {number} */ n) => (n === 1 ? '1 open comment' : `${n} open comments`),
			openVersion: (/** @type {number} */ n) => `Open v${n}`,
			fileCount: (/** @type {number} */ n) => (n === 1 ? '1 file' : `${n} files`),
			versionFromProposal: (/** @type {number} */ p, /** @type {string | null | undefined} */ by) =>
				`from proposal ${p}, accepted ${byWhom(by)}`,
			proposals: 'Proposals',
			proposal: (/** @type {number} */ n) => `Proposal ${n}`,
			proposalsCount: (/** @type {number} */ n) => (n === 1 ? '1 proposal' : `${n} proposals`),
			proposalsOpen: (/** @type {number} */ n) =>
				n === 1 ? '1 open proposal' : `${n} open proposals`,
			noProposals:
				'No proposals. A proposal shows new files to the team without changing what the link shows.',
			noOpenProposals: 'No open proposals.',
			decided: 'Decided',
			showAll: (/** @type {number} */ n) => `Show all (${n})`,
			fromVersion: (/** @type {number} */ n) => `from v${n}`,
			inConflict: 'In conflict',
			conflictSentence: (/** @type {number} */ v, /** @type {string | null} */ by) =>
				`Conflicts with v${v}: ${by === null ? 'whoever made it' : unnamed(by) ? 'the owner' : by} has to update it before it can be accepted.`,
			conflictPages: (/** @type {string[]} */ pages) =>
				`${pages.length === 1 ? 'Page' : 'Pages'}: ${pages.join(', ')}.`,
			answers: 'answers',
			openProposal: (/** @type {number} */ n) => `Open proposal ${n}`,
			accept: 'Accept',
			discard: 'Discard',
			discardQuestion: (/** @type {number} */ n) => `Discard proposal ${n}?`,
			reasonPlaceholder: 'Reason, optional',
			accepted: (/** @type {number} */ p, /** @type {number} */ v) =>
				`Proposal ${p} published as v${v}.`,
			discarded: (/** @type {number} */ p) => `Proposal ${p} discarded.`,
			alreadyDecided: (/** @type {number} */ p) => `Someone else already decided on proposal ${p}.`,
			acceptedAs: (/** @type {number} */ v, /** @type {string | null} */ by) =>
				`accepted as v${v} ${byWhom(by)}`,
			discardedBy: (/** @type {string | null} */ by) => `discarded ${byWhom(by)}`,
			because: (/** @type {string} */ r) => `Reason: ${r}`,
			boards: 'Boards',
			board: 'Board',
			boardLive: 'Live',
			boardRemoved: 'Removed',
			boardExpired: 'Expired',
			boardsSub: (/** @type {number} */ live, /** @type {number} */ off) =>
				`${live} live${off > 0 ? `, ${off} removed or expired` : ''}`,
			boardSearch: 'Search by title',
			boardFilter: 'Which boards',
			boardFilterLive: 'Live',
			boardFilterAll: 'All',
			noBoards:
				'No boards yet: compose one with Claude, or from a terminal with `shard board new`.',
			noBoardMatch: 'No board matches.',
			frames: 'Frames',
			sections: 'Sections',
			composedBy: 'Composed by',
			actions: 'Actions',
			openBoard: 'Open the board',
			openFrame: 'Open what the frame shows',
			frameCount: frames,
			sectionCount: (/** @type {number} */ n) => (n === 1 ? '1 section' : `${n} sections`),
			composedByOn: (/** @type {string} */ by, /** @type {string} */ when) =>
				`composed ${byWhom(by)}, ${when}`,
			boardUpdated: (/** @type {string} */ when) => `updated ${when}`,
			sectionN: (/** @type {number} */ n) => `Section ${n}`,
			latestVersion: 'latest version',
			proposalOf: (/** @type {number} */ n) => `proposal ${n}`,
			goneShard: 'Deleted shard',
			notes: 'Notes',
			layoutHelp:
				'To move pages, add some or write next to them, open the board: the team changes it there, or with Claude or from a terminal.',
			title: 'Title',
			boardRemoveHelp: 'The link of the board stops working, the shards stay; it can be restored.',
			boardRemovedHelp: 'The link of the board answers as if it never existed; it can be restored.',
			purge: 'Delete for good',
			purgeHelp: 'The board and its link are gone for good; the shards do not change.',
			purgeQuestion: (/** @type {string} */ t) => `Delete "${t}" for good?`,
			purgeConsequence: 'The link stops working and cannot be restored.',
			boardPurged: (/** @type {string} */ t) => `Board "${t}" deleted for good.`,
			inBoards: (/** @type {number} */ n) => (n === 1 ? 'In 1 board' : `In ${n} boards`),
			settings: 'Settings',
			commentsHelp: 'Whoever has the link can comment.',
			removedTitle: 'Removed',
			removedHelp: 'The link answers as if it never existed; files and comments are kept.',
			removeHelp: 'The link stops working; it can be restored.',
			guestsHelp: 'A personal link comments under the name you choose, verified.',
			boardGuestsHelp:
				'A personal link comments on the board and its pages under the name you choose, verified.',
			newVersion: 'New version',
			teamSub: 'Who comments with a verified name on every shard and uses this page.',
			since: (/** @type {string} */ d) => `since ${d}`,
			activitySub: 'Who did what, newest first.',
			today: 'Today',
			copy: 'Copy link',
			copied: 'Link copied',
			copyFailed: 'Copy failed',
			openIt: 'Open',
			save: 'Save',
			saved: 'Saved.',
			commentsOn: 'Comments',
			expiresOn: (/** @type {string} */ d) => `Expires ${d}`,
			noExpiry: 'No expiry',
			cancel: 'Cancel',
			days: (/** @type {number} */ n) => `In ${n} days`,
			never: 'never',
			remove: 'Remove',
			restore: 'Restore',
			guests: 'Guests',
			guestName: 'Guest name',
			invite: 'Invite',
			guestLink: (/** @type {string} */ n) => `Personal link of ${n}`,
			revoked: 'revoked',
			revoke: 'Revoke',
			revokeQuestion: (/** @type {string} */ n) => `Revoke the link of ${n}?`,
			revokeConsequence: 'They can no longer write; their comments stay.',
			revokedLink: (/** @type {string} */ n) => `Link of ${n} revoked.`,
			memberName: 'Member name',
			addMember: 'Add',
			addDevice: 'Add a device of mine',
			deviceLink: 'One-time invite for a device of yours',
			memberLink: (/** @type {string} */ n) =>
				`One-time invite for ${unnamed(n) ? 'the owner' : n}`,
			owner: 'owner',
			theOwner: 'the owner',
			TheOwner: 'The owner',
			member: 'member',
			devices: (/** @type {number} */ n) => (n === 1 ? '1 device' : `${n} devices`),
			newInvite: 'New invite',
			removeMember: 'Remove from team',
			removeQuestion: (/** @type {string} */ n) => `Remove ${n} from the team?`,
			removeConsequence: 'Their keys stop working, their comments stay.',
			more: 'Load more',
			noActivity: 'Nothing yet.',
			loading: 'Loading…',
			retry: 'Try again',
			loadFailed: 'This page could not be loaded: try again.',
			shardNotFound: 'This shard is not here: it was deleted, or the link is wrong.',
			boardNotFound: 'This board is not here: it was deleted, or the link is wrong.',
			allShards: 'All shards',
			allBoards: 'All boards',
			failed: 'That did not work: try again.',
			detailOf: (/** @type {string} */ d) => `Detail: ${d}`,
			inviteUsed:
				'This invite was already used or has expired: ask whoever invited you for a new one.',
			tooMany: 'Too many changes in a short time: try again in a minute.',
			tooManyComments: 'This shard has reached the most comments it can hold.',
			markers: (/** @type {string} */ path) =>
				`${path} still holds the marks of a conflict: fix it before sending it.`,
			behindError: (/** @type {number} */ v) =>
				`v${v} came out meanwhile: reload the page and try again.`,
			notFound: 'It is no longer here: it may have been removed meanwhile.',
			boardGone: 'The board was removed: restore it before changing it.',
			boardChanged: 'The board changed meanwhile: reload the page and try again.',
			nameTaken: (/** @type {string} */ n) => `${n} is already on the team: pick another name.`,
			guestTaken: (/** @type {string} */ n) =>
				`${n} already has a personal link to this shard: revoke it before making a new one.`,
			nameNeeded: 'A name is needed, of at most 60 characters.',
			titleNeeded: 'A title is needed, of at most 200 characters.',
			labelTooLong: 'The name is too long.',
			ownerOnly: 'Only the owner can do this.',
			ownerStays: 'The owner cannot be removed from the team.',
			tooBig: 'Too many files, or files too large, for one version.',
			badPath: (/** @type {string} */ p) =>
				`The file name ${p} does not work: rename it and try again.`,
			tooManyProposals: (/** @type {number} */ n) =>
				`This shard already has ${n} open proposals: accept or discard some first.`,
			busy: 'The shard is changing right now: try again.',
			offline: 'The server does not answer: check the connection and try again.',
			nothingToSend: 'There is no file to send.',
			dropNew: 'or drop a file or a folder here',
			dropVersion: 'or drop the files of the new version here',
			pickFiles: 'Files…',
			pickFolder: 'Folder…',
			needIndex: 'An index.html is needed, or a single HTML page.',
			publishing: 'Publishing…',
			published: (/** @type {number} */ v) => `Published v${v}.`,
			readyFiles: (/** @type {number} */ n) => (n === 1 ? '1 file ready' : `${n} files ready`),
			andMore: (/** @type {number} */ n) => `and ${n} more`,
			newFile: 'new',
			messagePlaceholder: 'What changes, optional',
			choiceHelp:
				'Publish shows the new version at once to whoever has the link. Propose shows it to the team only, who decide whether to accept it.',
			keepOthers: 'Pages you do not drop stay as they are.',
			publish: 'Publish',
			propose: 'Propose',
			proposeInstead: 'Propose instead',
			proposing: 'Sending the proposal…',
			proposed: (/** @type {number} */ n) =>
				`Proposal ${n} created: the link shows the latest version until someone accepts it.`,
			behind: (/** @type {number} */ n) =>
				n === 1 ? 'A new version came out meanwhile:' : `${n} new versions came out meanwhile:`,
			behindHelp: (/** @type {number} */ base) =>
				`These files start from v${base}. Publishing them replaces what came out after it; if you propose them, the server merges them onto the latest version and the team decides.`,
			replaceAnyway: 'Replace anyway',
			forceQuestion: (/** @type {number} */ v) => `Replace v${v} with these files?`,
			forceConsequence: (/** @type {number} */ base) =>
				`What changed after v${base} disappears from the link; the versions stay in the list.`,
			replace: 'Replace',
			conflictAsk: (/** @type {number} */ v, /** @type {string | null} */ by) =>
				by === null
					? `The same lines changed in v${v}: ask whoever manages the shard to merge the two versions.`
					: unnamed(by)
						? `The same lines changed in v${v} by the owner: ask the owner to merge the two versions.`
						: `The same lines changed in v${v} by ${by}: ask ${by} or whoever manages the shard to merge the two versions.`,
			conflictPagesLabel: (/** @type {number} */ n) =>
				n === 1 ? 'Page in conflict:' : 'Pages in conflict:',
			close: 'Close',
			action: (/** @type {string} */ a, /** @type {Record<string, unknown>} */ d) =>
				({
					'mock.create': 'published a shard',
					'mock.push':
						typeof d.forced === 'number'
							? `published v${d.version} from v${d.forced}, replacing ${
									d.forced + 1 === Number(d.version) - 1
										? `v${d.forced + 1}`
										: `versions v${d.forced + 1} to v${Number(d.version) - 1}`
								}`
							: `published v${d.version}`,
					'mock.update': Object.keys(d)
						.map((k) =>
							k === 'label'
								? `renamed the shard to "${d.label}"`
								: k === 'ttl'
									? d.ttl
										? 'changed the expiry'
										: 'removed the expiry'
									: k === 'comments'
										? d.comments
											? 'turned comments on'
											: 'turned comments off'
										: k === 'restore'
											? 'restored the shard'
											: `changed ${k}`,
						)
						.join(', '),
					'mock.remove': 'removed the shard',
					'mock.purge': 'deleted a shard for good',
					'guest.invite': `invited ${d.name}`,
					'guest.revoke': `revoked the link of ${d.name}`,
					'comment.delete': 'deleted a comment',
					'comment.reply': `replied to comment #${d.thread}`,
					'team.add': `added ${d.name} to the team`,
					'team.remove': `removed ${d.name} from the team`,
					'team.invite': `created an invite for ${unnamed(/** @type {string} */ (d.name)) ? 'the owner' : d.name}`,
					'team.join': `connected ${d.device === 'cli' ? 'a terminal' : 'a browser'}`,
					'proposal.create': `opened proposal ${d.proposal}${
						d.mergedFrom ? `, made from v${d.mergedFrom} and merged onto v${d.base}` : ''
					}`,
					'proposal.update': `updated proposal ${d.proposal}${
						d.mergedFrom ? `, made from v${d.mergedFrom} and merged onto v${d.base}` : ''
					}`,
					'proposal.accept': `accepted proposal ${d.proposal} as v${d.version}`,
					'proposal.discard': `discarded proposal ${d.proposal}${d.reason ? `: "${d.reason}"` : ''}`,
					'board.create': `composed the board${typeof d.frames === 'number' ? ` with ${frames(d.frames)}` : ''}`,
					'board.update': `changed the layout of the board${typeof d.rev === 'number' ? ` (revision ${d.rev}${typeof d.frames === 'number' ? `, ${frames(d.frames)}` : ''})` : ''}`,
					'board.edit':
						Object.keys(d)
							.map((k) =>
								k === 'title'
									? `renamed the board to "${d.title}"`
									: k === 'ttl'
										? d.ttl
											? 'changed the expiry of the board'
											: 'removed the expiry of the board'
										: '',
							)
							.filter(Boolean)
							.join(', ') || 'edited the board',
					'board.remove': 'removed the board',
					'board.restore': 'restored the board',
					'board.purge': 'deleted the board for good',
				})[a] ?? a,
		};
	}
})();
