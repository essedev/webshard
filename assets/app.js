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
	 *   comments: boolean, files: string[], createdAt: string, updatedAt: string,
	 *   expiresAt: string | null, deletedAt: string | null, live: boolean }} Mock
	 */
	/**
	 * @typedef {{ id: string, shard: string, version: number | null, proposal: number | null,
	 *   page: string | null, title: string | null, section: string | null, w: number }} BoardFrame
	 */
	/**
	 * @typedef {{ id: string, url: string, title: string,
	 *   sections: { id: string, title: string, note: string | null }[], frames: BoardFrame[],
	 *   notes: { id: string, text: string, by: string | null, near: string | null }[],
	 *   rev: number, by: string, createdAt: string, updatedAt: string, expiresAt: string | null,
	 *   deletedAt: string | null, live: boolean }} Board
	 */
	/** A version that came out after the one a push started from. @typedef {{ n: number, by: string | null, message: string | null, fromProposal: number | null }} Since */
	/** An API failure with its status and JSON body: a 409 says what to do next. @typedef {Error & { status?: number, body?: Record<string, any> }} ApiError */
	/** @typedef {{ id: string, name: string, role: string, created_at: string, revoked_at?: string | null, devices?: number }} Person */
	/** @typedef {{ at: string, actor: string, action: string, mock_id: string | null, detail: Record<string, unknown> | null }} Activity */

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
			throw new Error(T.signedOut);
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
		notice: '',
		/** The link just made (an invite), shown until the view changes. @type {{ label: string, url: string } | null} */
		made: null,
		/** Files dropped on a mock, waiting to be published or proposed. @type {Pending | null} */
		pending: null,
	};
	/**
	 * @typedef {{ id: string, entries: { path: string, file: File }[], base: number | null,
	 *   message: string, step: 'choose' | 'behind' | 'force' | 'conflict', sending: boolean,
	 *   since: Since[], latest: number, conflicts: string[] }} Pending
	 */
	// The latest version of each mock as this page last showed it: the base of what is dropped on
	// it, so a push from a stale page cannot silently replace what came out meanwhile.
	/** @type {Map<string, number>} */
	const loaded = new Map();

	/** @param {() => Promise<void>} action */
	// A notice stays until the next action, across the renders and the navigation it causes.
	async function run(action) {
		state.error = '';
		state.notice = '';
		try {
			await action();
		} catch (e) {
			state.error = /** @type {Error} */ (e).message;
		}
		render();
	}

	// Routes live in the hash: #/ (mocks), #/m/<id>, #/boards, #/b/<id>, #/team, #/activity.
	function route() {
		const [, view = '', id = ''] = location.hash.replace(/^#/, '').split('/');
		return { view, id };
	}

	// An invite pasted into a tab that already shows the page changes only the hash.
	addEventListener('hashchange', () => {
		state.made = null;
		state.error = '';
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
				state.error = T.inviteError(/** @type {Error} */ (e).message);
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

	// One render per change: the view asks the API for what it shows.
	let generation = 0;
	async function render() {
		const mine = ++generation;
		if (!state.me) {
			root.replaceChildren(gate());
			return;
		}
		const { view, id } = route();
		let body;
		try {
			if (view === 'm' && id) body = await mockView(id);
			else if (view === 'boards') body = await boardsView();
			else if (view === 'b' && id) body = await boardView(id);
			else if (view === 'team') body = await teamView();
			else if (view === 'activity') body = await activityView();
			else body = await listView();
		} catch (e) {
			body = banner('error', /** @type {Error} */ (e).message);
		}
		if (mine !== generation) return;
		const pending = state.pending && view === 'm' && id === state.pending.id ? state.pending : null;
		root.replaceChildren(
			topBar(view),
			h(
				'main',
				{ class: 'main' },
				state.error ? banner('error', state.error) : null,
				state.notice ? banner('notice', state.notice) : null,
				state.made ? madeLink(state.made) : null,
				pending ? pendingPanel(pending) : null,
				body,
			),
		);
		// A step of the publishing panel puts the focus where the next decision is.
		/** @type {HTMLElement | null} */ (root.querySelector('[data-autofocus]'))?.focus();
	}

	// Without a key the page has nothing to show but how to get one.
	function gate() {
		return h(
			'section',
			{ class: 'gate' },
			h(
				'div',
				{ class: 'card' },
				h('span', { class: 'brand' }, mark(), 'webshard'),
				h('h1', {}, T.gateTitle),
				h('p', { class: 'muted' }, T.needInvite),
				state.error ? banner('error', state.error) : null,
			),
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
				h('span', { class: 'av', 'aria-hidden': 'true' }, me.name.slice(0, 1).toUpperCase()),
				h('span', { class: 'who' }, me.name),
				h('span', { class: 'chip' }, me.role === 'owner' ? T.owner : T.member),
			),
		);
	}

	/** @param {'error' | 'notice'} kind @param {string} text */
	function banner(kind, text) {
		return h(
			'p',
			{ class: `banner ${kind}`, role: kind === 'error' ? 'alert' : 'status' },
			svg(kind === 'error' ? ALERT : CHECK),
			h('span', {}, text),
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
		el.setAttribute('viewBox', '0 0 16 16');
		el.setAttribute('aria-hidden', 'true');
		el.setAttribute('fill', 'none');
		el.setAttribute('stroke', 'currentColor');
		el.setAttribute('stroke-width', '1.6');
		el.setAttribute('stroke-linecap', 'round');
		el.setAttribute('stroke-linejoin', 'round');
		el.innerHTML = d;
		return el;
	};
	const CHEVRON = '<path d="M4.5 6.5L8 10l3.5-3.5"/>';
	const CHECK = '<path d="M3.5 8.5l3 3 6-7"/>';
	const ALERT = '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.8v3.7M8 11v.2"/>';
	const SEARCH = '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/>';
	const LEFT = '<path d="M10 3.5L5.5 8l4.5 4.5"/>';
	const RIGHT = '<path d="M6 3.5L10.5 8 6 12.5"/>';
	const OUT = '<path d="M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5"/>';
	const UPLOAD = '<path d="M8 10.5V3M4.5 6.5L8 3l3.5 3.5M3 13h10"/>';
	const BOARD =
		'<rect x="2" y="3" width="5" height="10" rx="1.5"/><rect x="9" y="3" width="5" height="6" rx="1.5"/>';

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
		if (!label.includes('/')) return { name: label, where: '' };
		const parts = label.split('/');
		let name = parts.pop() ?? label;
		if (/^index\.html?$/i.test(name) && parts.length > 0) name = parts.pop() ?? name;
		return { name, where: label };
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
						h('span', { role: 'columnheader' }, T.openThreads),
						h('span', { role: 'columnheader' }, T.expires),
						h('span', { role: 'columnheader' }, T.updated),
					),
					...slice.map((m) => {
						const { name, where } = naming(m);
						const proposals = m.openProposals ?? 0;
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
									h('span', { class: 'only-narrow muted' }, ` ${T.openThreads.toLowerCase()}`),
								),
								proposals > 0
									? h('span', { class: 'chip accent' }, T.proposalsCount(proposals))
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
		const [m, { reviewers }, { activity }, { boards }] = await Promise.all([
			/** @type {Promise<Mock>} */ (api('GET', `/mocks/${id}`)),
			/** @type {Promise<{ reviewers: Person[] }>} */ (api('GET', `/mocks/${id}/reviewers`)),
			/** @type {Promise<{ activity: Activity[] }>} */ (
				api('GET', `/activity?mock=${id}&limit=20`)
			),
			/** @type {Promise<{ boards: Board[] }>} */ (api('GET', '/boards')),
		]);
		loaded.set(id, m.version);
		const showing = boards.filter((b) => b.frames.some((f) => f.shard === id));
		const { name, where } = naming(m);
		const label = /** @type {HTMLInputElement} */ (
			h('input', { value: m.label, maxLength: 200, 'aria-label': T.name })
		);
		const guest = /** @type {HTMLInputElement} */ (
			h('input', { placeholder: T.guestName, maxLength: 60, 'aria-label': T.guestName })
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
		const guests = reviewers.filter((r) => r.role === 'reviewer');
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
													v.fromProposal ? T.versionFromProposal(v.fromProposal, v.by) : v.by,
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
					proposalsCard(id, m),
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
					h(
						'div',
						{ class: 'card' },
						h('h2', {}, T.guests),
						h('p', { class: 'muted' }, T.guestsHelp),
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
											const r = await api('POST', `/mocks/${id}/reviewers`, { name: guest.value });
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
											h(
												'span',
												{ class: 'av', 'aria-hidden': 'true' },
												r.name.slice(0, 1).toUpperCase(),
											),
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
											r.revoked_at
												? null
												: h(
														'button',
														{
															class: 'secondary',
															type: 'button',
															onclick: () =>
																run(
																	async () =>
																		void (await api('DELETE', `/mocks/${id}/reviewers/${r.id}`)),
																),
														},
														T.revoke,
													),
										),
									),
								)
							: null,
					),
					h('div', { class: 'card' }, h('h2', {}, T.newVersion), uploadControls(id)),
				),
			),
		);
	}

	// The proposals of a mock: the open ones to decide on, the decided ones quieter below. A proposal
	// in conflict cannot be accepted until whoever made it updates it, so its Accept says why.
	const DECIDED = 5;
	/** @param {string} id @param {Mock} m */
	function proposalsCard(id, m) {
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
				? h('ul', { class: 'rows' }, ...waiting.map((p) => proposalRow(id, m.version, p)))
				: h('p', { class: 'muted' }, all.length > 0 ? T.noOpenProposals : T.noProposals),
			decided.length > 0 ? h('h3', {}, T.decided) : null,
			decided.length > 0 ? past : null,
		);
	}

	/** @param {string} id @param {number} latest @param {Proposal} p */
	function proposalRow(id, latest, p) {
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
						type: 'button',
						disabled: conflict,
						title: conflict ? T.acceptBlocked(latest) : undefined,
						onclick: () =>
							run(async () => {
								try {
									const r = await api('POST', `/mocks/${id}/proposals/${p.n}/accept`);
									state.notice = T.accepted(p.n, r.version.n);
								} catch (e) {
									throw decideError(/** @type {ApiError} */ (e), p.n, latest);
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
						throw decideError(/** @type {ApiError} */ (e), p.n, latest);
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
					[p.by, ago(p.updatedAt), p.resolves.length > 0 ? T.resolvesThreads(p.resolves) : '']
						.filter(Boolean)
						.join(' · '),
				),
				conflict
					? h(
							'p',
							{ class: 'conflicts' },
							T.conflictOn(latest),
							' ',
							...p.conflicts.flatMap((c, i) => [i > 0 ? ', ' : '', h('code', {}, c)]),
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
							? T.acceptedAs(p.acceptedAs ?? 0, p.decidedBy ?? '')
							: T.discardedBy(p.decidedBy ?? ''),
					),
				),
				p.message ? h('p', { class: 'muted' }, `${p.by}: ${p.message}`) : null,
				!accepted && p.reason ? h('p', { class: 'muted' }, T.because(p.reason)) : null,
			),
			h('span', { class: 'time muted' }, p.decidedAt ? ago(p.decidedAt) : ''),
		);
	}

	// A refused decision in words: someone else decided first, or the proposal is in conflict.
	/** @param {ApiError} e @param {number} n @param {number} latest */
	function decideError(e, n, latest) {
		if (e.status !== 409) return e;
		if (e.body?.state === 'conflict') return new Error(T.acceptBlocked(e.body.latest ?? latest));
		return new Error(T.alreadyDecided(n));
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
				h('span', { class: 'who' }, b.by),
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
	// can be changed here. The layout itself is read only: it is composed by the CLI, the MCP
	// server or the API, which place the frames, and the page says so.
	/** @param {string} id */
	async function boardView(id) {
		const [b, { mocks }, { activity }] = await Promise.all([
			/** @type {Promise<Board>} */ (api('GET', `/boards/${id}`)),
			/** @type {Promise<{ mocks: Mock[] }>} */ (api('GET', '/mocks?all=1')),
			/** @type {Promise<{ activity: Activity[] }>} */ (
				api('GET', `/activity?mock=${id}&limit=20`)
			),
		]);
		const names = new Map(mocks.map((m) => [m.id, naming(m).name]));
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
		/** @param {Board['notes'][number]} n */
		const note = (n) =>
			h('p', { class: 'note' }, n.text, n.by ? h('span', { class: 'muted' }, ` · ${n.by}`) : null);
		/** @param {BoardFrame} f */
		const frameRow = (f) => {
			const name = names.get(f.shard);
			return h(
				'li',
				{},
				h(
					'div',
					{ class: 'grow' },
					h(
						'span',
						{ class: 'line' },
						name
							? h('a', { href: `#/m/${f.shard}` }, h('b', {}, name))
							: h('b', { class: 'muted' }, T.goneShard),
						f.title ? h('span', { class: 'muted' }, f.title) : null,
					),
					h(
						'p',
						{ class: 'muted' },
						[
							f.page ?? T.entryPage,
							f.proposal !== null
								? T.proposalOf(f.proposal)
								: f.version !== null
									? `v${f.version}`
									: T.latestVersion,
							`${f.w} px`,
						].join(' · '),
					),
					...b.notes.filter((n) => n.near === f.id).map(note),
				),
			);
		};
		const loose = b.notes.filter((n) => n.near === null);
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
						h('p', { class: 'muted help' }, ...withCode(T.layoutHelp)),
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
							h('span', { class: 'av', 'aria-hidden': 'true' }, m.name.slice(0, 1).toUpperCase()),
							h(
								'div',
								{ class: 'grow' },
								h(
									'span',
									{ class: 'line' },
									h('b', {}, m.name),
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
						state.error = /** @type {Error} */ (e).message;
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

	/** @param {Activity[]} entries @param {boolean} withMock @param {Record<string, string>} names */
	function activityList(entries, withMock, names) {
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
						h('b', {}, a.actor === 'owner' ? T.owner : a.actor),
						' ',
						T.action(a.action, a.detail ?? {}),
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
	// the page showed.
	/** @param {string | null} id @param {{ path: string, file: File }[]} picked */
	function publish(id, picked) {
		run(async () => {
			if (picked.length === 0) return;
			// A folder arrives with its own name in front of every path: the mock starts inside it.
			const tops = new Set(picked.map((p) => p.path.split('/')[0]));
			const nested = tops.size === 1 && picked.every((p) => p.path.includes('/'));
			let entries = picked.map((p) => ({
				path: nested ? p.path.split('/').slice(1).join('/') : p.path,
				file: p.file,
			}));
			entries = entries.filter((e) => !e.path.split('/').some((s) => s.startsWith('.')));
			const pages = entries.filter((e) => /\.html?$/i.test(e.path));
			if (!entries.some((e) => e.path === 'index.html')) {
				if (pages.length !== 1) throw new Error(T.needIndex);
				pages[0].path = pages[0].path.replace(/[^/]+$/, 'index.html');
			}
			if (id) {
				state.pending = {
					id,
					entries,
					base: loaded.get(id) ?? null,
					message: '',
					step: 'choose',
					sending: false,
					since: [],
					latest: 0,
					conflicts: [],
				};
				return;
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
		const shown = names.slice(0, 4).join(', ');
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
			body = [
				h(
					'p',
					{},
					T.conflictWith(p.latest),
					' ',
					...p.conflicts.flatMap((c, i) => [i > 0 ? ', ' : '', h('code', {}, c)]),
				),
				h('p', { class: 'muted' }, T.conflictHelp),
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
				h(
					'span',
					{},
					v.fromProposal ? T.versionFromProposal(v.fromProposal, v.by ?? undefined) : (v.by ?? ''),
				),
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
		return {
			mocks: 'Shard',
			mock: 'Shard',
			team: 'Team',
			activity: 'Attività',
			version: 'Versione',
			versions: 'Versioni',
			openThreads: 'Thread aperti',
			expires: 'Scadenza',
			updated: 'Aggiornato',
			removed: 'Rimosso',
			expired: 'Scaduto',
			live: 'Pubblico',
			gateTitle: 'Pagina di gestione',
			noMocks: 'Ancora nessuno shard. Trascina qui un file HTML o una cartella per pubblicarlo.',
			noMatch: 'Nessuno shard corrisponde.',
			needInvite:
				"Per entrare serve un invito: chiedi all'owner un link (shard team add) e aprilo qui.",
			inviteError: (/** @type {string} */ m) => `Invito non accettato (${m}).`,
			signedOut: 'La chiave di questo browser non vale più: serve un nuovo invito.',
			search: 'Cerca per nome o percorso',
			filter: 'Quali shard',
			filterLive: 'Pubblici',
			filterOpen: 'Con thread aperti',
			filterProposals: 'Con proposte aperte',
			filterAll: 'Tutti',
			mocksSub: (
				/** @type {number} */ live,
				/** @type {number} */ open,
				/** @type {number} */ proposals,
			) =>
				`${live === 1 ? '1 pubblico' : `${live} pubblici`}, ${open === 1 ? '1 con thread aperti' : `${open} con thread aperti`}${proposals > 0 ? `, ${proposals} con proposte aperte` : ''}`,
			range: (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ n) =>
				`${a}–${b} di ${n}`,
			previous: 'Pagina precedente',
			next: 'Pagina successiva',
			link: 'Link',
			name: 'Nome',
			threadsOpen: (/** @type {number} */ n) =>
				n === 1 ? '1 thread aperto' : `${n} thread aperti`,
			openVersion: (/** @type {number} */ n) => `Apri la versione ${n}`,
			fileCount: (/** @type {number} */ n) => (n === 1 ? '1 file' : `${n} file`),
			versionFromProposal: (/** @type {number} */ p, /** @type {string | undefined} */ by) =>
				by ? `dalla proposta ${p}, accettata da ${by}` : `dalla proposta ${p}`,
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
			conflictOn: (/** @type {number} */ v) => `In conflitto con la v${v} su`,
			resolvesThreads: (/** @type {number[]} */ t) => `risolve ${t.map((n) => `#${n}`).join(', ')}`,
			openProposal: (/** @type {number} */ n) => `Apri la proposta ${n}`,
			accept: 'Accetta',
			discard: 'Scarta',
			acceptBlocked: (/** @type {number} */ v) =>
				`Non si può accettare: è in conflitto con la v${v}, e chi l'ha proposta deve aggiornarla.`,
			discardQuestion: (/** @type {number} */ n) => `Scartare la proposta ${n}?`,
			reasonPlaceholder: 'Motivo, facoltativo',
			accepted: (/** @type {number} */ p, /** @type {number} */ v) =>
				`Proposta ${p} pubblicata come versione ${v}.`,
			discarded: (/** @type {number} */ p) => `Proposta ${p} scartata.`,
			alreadyDecided: (/** @type {number} */ p) =>
				`Qualcun altro ha già deciso sulla proposta ${p}.`,
			acceptedAs: (/** @type {number} */ v, /** @type {string} */ by) =>
				`accettata come v${v} da ${by}`,
			discardedBy: (/** @type {string} */ by) => `scartata da ${by}`,
			because: (/** @type {string} */ r) => `Motivo: ${r}`,
			boards: 'Board',
			board: 'Board',
			boardLive: 'Pubblica',
			boardRemoved: 'Rimossa',
			boardExpired: 'Scaduta',
			boardsSub: (/** @type {number} */ live, /** @type {number} */ off) =>
				`${live === 1 ? '1 pubblica' : `${live} pubbliche`}${off === 0 ? '' : off === 1 ? ', 1 rimossa o scaduta' : `, ${off} rimosse o scadute`}`,
			boardSearch: 'Cerca per titolo',
			boardFilter: 'Quali board',
			boardFilterLive: 'Pubbliche',
			boardFilterAll: 'Tutte',
			noBoards:
				'Ancora nessuna board: se ne compone una da terminale con `shard board add`, o dal server MCP.',
			noBoardMatch: 'Nessuna board corrisponde.',
			frames: 'Riquadri',
			sections: 'Sezioni',
			composedBy: 'Composta da',
			actions: 'Azioni',
			openBoard: 'Apri la board',
			frameCount: (/** @type {number} */ n) => (n === 1 ? '1 riquadro' : `${n} riquadri`),
			sectionCount: (/** @type {number} */ n) => (n === 1 ? '1 sezione' : `${n} sezioni`),
			composedByOn: (/** @type {string} */ who, /** @type {string} */ when) =>
				`composta da ${who}, ${when}`,
			boardUpdated: (/** @type {string} */ when) => `aggiornata ${when}`,
			sectionN: (/** @type {number} */ n) => `Sezione ${n}`,
			entryPage: 'pagina iniziale',
			latestVersion: 'ultima versione',
			proposalOf: (/** @type {number} */ n) => `proposta ${n}`,
			goneShard: 'Shard eliminato',
			notes: 'Note',
			layoutHelp:
				'La disposizione si cambia da terminale (`shard board add`, `shard board push`), dal server MCP o con le API, non da questa pagina.',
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
			newVersion: 'Nuova versione',
			teamSub: 'Chi commenta col nome verificato su ogni shard e usa questa pagina.',
			since: (/** @type {string} */ d) => `dal ${d}`,
			activitySub: 'Chi ha fatto cosa, dal più recente.',
			today: 'Oggi',
			copy: 'Copia',
			copied: 'Copiato',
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
			memberName: 'Nome del membro',
			addMember: 'Aggiungi',
			addDevice: 'Aggiungi un mio dispositivo',
			deviceLink: 'Invito monouso per un tuo dispositivo',
			memberLink: (/** @type {string} */ n) => `Invito monouso per ${n}`,
			owner: 'owner',
			member: 'membro',
			devices: (/** @type {number} */ n) => (n === 1 ? '1 dispositivo' : `${n} dispositivi`),
			newInvite: 'Nuovo invito',
			removeMember: 'Togli dal team',
			removeQuestion: (/** @type {string} */ n) => `Togliere ${n} dal team?`,
			removeConsequence: 'Le sue chiavi smettono di funzionare, i commenti restano.',
			more: 'Carica altre',
			noActivity: 'Ancora niente.',
			dropNew: 'o trascina qui un file o una cartella',
			dropVersion: 'o trascina qui i file della nuova versione',
			pickFiles: 'File…',
			pickFolder: 'Cartella…',
			needIndex: 'Serve un index.html, o una sola pagina HTML.',
			publishing: 'Pubblicazione in corso…',
			published: (/** @type {number} */ v) => `Pubblicata la versione ${v}.`,
			readyFiles: (/** @type {number} */ n) => (n === 1 ? '1 file pronto' : `${n} file pronti`),
			andMore: (/** @type {number} */ n) => `e altri ${n}`,
			messagePlaceholder: 'Cosa cambia, facoltativo',
			choiceHelp:
				'Pubblica mostra subito la versione nuova a chiunque abbia il link. Proponi la fa vedere solo al team, che decide se accettarla.',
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
			conflictWith: (/** @type {number} */ v) =>
				`La v${v} ha cambiato gli stessi punti di questi file:`,
			conflictHelp:
				'Il server non riesce a unirli da solo. Da terminale, shard pull porta le due versioni nel file con i segni del conflitto; sistemato quello, si propone di nuovo.',
			close: 'Chiudi',
			action: (/** @type {string} */ a, /** @type {Record<string, unknown>} */ d) =>
				({
					'mock.create': 'ha pubblicato uno shard',
					'mock.push':
						typeof d.forced === 'number'
							? `ha pubblicato la versione ${d.version} partendo dalla ${d.forced}, e ha sostituito ${
									d.forced + 1 === Number(d.version) - 1
										? `la ${d.forced + 1}`
										: `le versioni dalla ${d.forced + 1} alla ${Number(d.version) - 1}`
								}`
							: `ha pubblicato la versione ${d.version}`,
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
					'comment.delete': 'ha cancellato un commento',
					'comment.reply': `ha risposto al thread #${d.thread}`,
					'team.add': `ha aggiunto ${d.name} al team`,
					'team.remove': `ha tolto ${d.name} dal team`,
					'team.invite': `ha creato un invito per ${d.name === 'owner' ? "l'owner" : d.name}`,
					'team.join': `è entrato da ${d.device === 'cli' ? 'terminale' : 'browser'}`,
					'proposal.create': `ha aperto la proposta ${d.proposal}${
						d.mergedFrom ? `, partita dalla v${d.mergedFrom} e unita alla v${d.base}` : ''
					}`,
					'proposal.update': `ha aggiornato la proposta ${d.proposal}${
						d.mergedFrom ? `, partita dalla v${d.mergedFrom} e unita alla v${d.base}` : ''
					}`,
					'proposal.accept': `ha accettato la proposta ${d.proposal} come versione ${d.version}`,
					'proposal.discard': `ha scartato la proposta ${d.proposal}${d.reason ? `: «${d.reason}»` : ''}`,
					'board.create': `ha composto la board${typeof d.frames === 'number' ? ` con ${d.frames === 1 ? '1 riquadro' : `${d.frames} riquadri`}` : ''}`,
					'board.update': `ha cambiato la disposizione della board${typeof d.rev === 'number' ? ` (revisione ${d.rev}${typeof d.frames === 'number' ? `, ${d.frames === 1 ? '1 riquadro' : `${d.frames} riquadri`}` : ''})` : ''}`,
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
		return {
			mocks: 'Shards',
			mock: 'Shard',
			team: 'Team',
			activity: 'Activity',
			version: 'Version',
			versions: 'Versions',
			openThreads: 'Open threads',
			expires: 'Expiry',
			updated: 'Updated',
			removed: 'Removed',
			expired: 'Expired',
			live: 'Live',
			gateTitle: 'Management page',
			noMocks: 'No shards yet. Drop an HTML file or a folder here to publish it.',
			noMatch: 'No shard matches.',
			needInvite:
				'You need an invite to get in: ask the owner for a link (shard team add) and open it here.',
			inviteError: (/** @type {string} */ m) => `Invite not accepted (${m}).`,
			signedOut: 'The key of this browser is no longer valid: you need a new invite.',
			search: 'Search by name or path',
			filter: 'Which shards',
			filterLive: 'Live',
			filterOpen: 'With open threads',
			filterProposals: 'With open proposals',
			filterAll: 'All',
			mocksSub: (
				/** @type {number} */ live,
				/** @type {number} */ open,
				/** @type {number} */ proposals,
			) =>
				`${live} live, ${open} with open threads${proposals > 0 ? `, ${proposals} with open proposals` : ''}`,
			range: (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ n) =>
				`${a}–${b} of ${n}`,
			previous: 'Previous page',
			next: 'Next page',
			link: 'Link',
			name: 'Name',
			threadsOpen: (/** @type {number} */ n) => (n === 1 ? '1 open thread' : `${n} open threads`),
			openVersion: (/** @type {number} */ n) => `Open version ${n}`,
			fileCount: (/** @type {number} */ n) => (n === 1 ? '1 file' : `${n} files`),
			versionFromProposal: (/** @type {number} */ p, /** @type {string | undefined} */ by) =>
				by ? `from proposal ${p}, accepted by ${by}` : `from proposal ${p}`,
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
			conflictOn: (/** @type {number} */ v) => `In conflict with v${v} on`,
			resolvesThreads: (/** @type {number[]} */ t) =>
				`resolves ${t.map((n) => `#${n}`).join(', ')}`,
			openProposal: (/** @type {number} */ n) => `Open proposal ${n}`,
			accept: 'Accept',
			discard: 'Discard',
			acceptBlocked: (/** @type {number} */ v) =>
				`It cannot be accepted: it conflicts with v${v}, and whoever made it has to update it.`,
			discardQuestion: (/** @type {number} */ n) => `Discard proposal ${n}?`,
			reasonPlaceholder: 'Reason, optional',
			accepted: (/** @type {number} */ p, /** @type {number} */ v) =>
				`Proposal ${p} published as version ${v}.`,
			discarded: (/** @type {number} */ p) => `Proposal ${p} discarded.`,
			alreadyDecided: (/** @type {number} */ p) => `Someone else already decided on proposal ${p}.`,
			acceptedAs: (/** @type {number} */ v, /** @type {string} */ by) =>
				`accepted as v${v} by ${by}`,
			discardedBy: (/** @type {string} */ by) => `discarded by ${by}`,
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
				'No boards yet: compose one from a terminal with `shard board add`, or from the MCP server.',
			noBoardMatch: 'No board matches.',
			frames: 'Frames',
			sections: 'Sections',
			composedBy: 'Composed by',
			actions: 'Actions',
			openBoard: 'Open the board',
			frameCount: (/** @type {number} */ n) => (n === 1 ? '1 frame' : `${n} frames`),
			sectionCount: (/** @type {number} */ n) => (n === 1 ? '1 section' : `${n} sections`),
			composedByOn: (/** @type {string} */ who, /** @type {string} */ when) =>
				`composed by ${who}, ${when}`,
			boardUpdated: (/** @type {string} */ when) => `updated ${when}`,
			sectionN: (/** @type {number} */ n) => `Section ${n}`,
			entryPage: 'entry page',
			latestVersion: 'latest version',
			proposalOf: (/** @type {number} */ n) => `proposal ${n}`,
			goneShard: 'Deleted shard',
			notes: 'Notes',
			layoutHelp:
				'The layout changes from a terminal (`shard board add`, `shard board push`), the MCP server or the API, not from this page.',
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
			newVersion: 'New version',
			teamSub: 'Who comments with a verified name on every shard and uses this page.',
			since: (/** @type {string} */ d) => `since ${d}`,
			activitySub: 'Who did what, newest first.',
			today: 'Today',
			copy: 'Copy',
			copied: 'Copied',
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
			memberName: 'Member name',
			addMember: 'Add',
			addDevice: 'Add a device of mine',
			deviceLink: 'One-time invite for a device of yours',
			memberLink: (/** @type {string} */ n) => `One-time invite for ${n}`,
			owner: 'owner',
			member: 'member',
			devices: (/** @type {number} */ n) => (n === 1 ? '1 device' : `${n} devices`),
			newInvite: 'New invite',
			removeMember: 'Remove from team',
			removeQuestion: (/** @type {string} */ n) => `Remove ${n} from the team?`,
			removeConsequence: 'Their keys stop working, their comments stay.',
			more: 'Load more',
			noActivity: 'Nothing yet.',
			dropNew: 'or drop a file or a folder here',
			dropVersion: 'or drop the files of the new version here',
			pickFiles: 'Files…',
			pickFolder: 'Folder…',
			needIndex: 'An index.html is needed, or a single HTML page.',
			publishing: 'Publishing…',
			published: (/** @type {number} */ v) => `Published version ${v}.`,
			readyFiles: (/** @type {number} */ n) => (n === 1 ? '1 file ready' : `${n} files ready`),
			andMore: (/** @type {number} */ n) => `and ${n} more`,
			messagePlaceholder: 'What changes, optional',
			choiceHelp:
				'Publish shows the new version at once to whoever has the link. Propose shows it to the team only, who decide whether to accept it.',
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
			conflictWith: (/** @type {number} */ v) => `v${v} changed the same places in these files:`,
			conflictHelp:
				'The server cannot merge them by itself. From a terminal, shard pull brings both sides into the file with conflict markers; once that is fixed, propose again.',
			close: 'Close',
			action: (/** @type {string} */ a, /** @type {Record<string, unknown>} */ d) =>
				({
					'mock.create': 'published a shard',
					'mock.push':
						typeof d.forced === 'number'
							? `published version ${d.version} from version ${d.forced}, replacing ${
									d.forced + 1 === Number(d.version) - 1
										? `version ${d.forced + 1}`
										: `versions ${d.forced + 1} to ${Number(d.version) - 1}`
								}`
							: `published version ${d.version}`,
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
					'mock.purge': 'purged a shard',
					'guest.invite': `invited ${d.name}`,
					'guest.revoke': `revoked the link of ${d.name}`,
					'comment.delete': 'deleted a comment',
					'comment.reply': `replied to thread #${d.thread}`,
					'team.add': `added ${d.name} to the team`,
					'team.remove': `removed ${d.name} from the team`,
					'team.invite': `created an invite for ${d.name === 'owner' ? 'the owner' : d.name}`,
					'team.join': `joined from ${d.device === 'cli' ? 'a terminal' : 'a browser'}`,
					'proposal.create': `opened proposal ${d.proposal}${
						d.mergedFrom ? `, made from v${d.mergedFrom} and merged onto v${d.base}` : ''
					}`,
					'proposal.update': `updated proposal ${d.proposal}${
						d.mergedFrom ? `, made from v${d.mergedFrom} and merged onto v${d.base}` : ''
					}`,
					'proposal.accept': `accepted proposal ${d.proposal} as version ${d.version}`,
					'proposal.discard': `discarded proposal ${d.proposal}${d.reason ? `: "${d.reason}"` : ''}`,
					'board.create': `composed the board${typeof d.frames === 'number' ? ` with ${d.frames === 1 ? '1 frame' : `${d.frames} frames`}` : ''}`,
					'board.update': `changed the layout of the board${typeof d.rev === 'number' ? ` (revision ${d.rev}${typeof d.frames === 'number' ? `, ${d.frames === 1 ? '1 frame' : `${d.frames} frames`}` : ''})` : ''}`,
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
