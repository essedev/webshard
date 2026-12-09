// @ts-check
// The management page of webshard, at /_app/ on the app origin: the mocks with their open threads
// and expiry, one mock with its versions, link and guests, the team, the activity log, and
// publishing by dropping a file or a folder. It calls the same /_api routes as the CLI, with the
// member key this browser got from a one-time invite (`#i=<code>`). Text from the API is always
// set through textContent.

(() => {
	/**
	 * @typedef {{ id: string, url: string, label: string, version: number, open: number,
	 *   versions: { n: number, entry: string, files: string[], createdAt: string, message?: string }[],
	 *   comments: boolean, files: string[], createdAt: string, updatedAt: string,
	 *   expiresAt: string | null, deletedAt: string | null, live: boolean }} Mock
	 */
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
			let message = String(res.status);
			try {
				message = (await res.json()).error ?? message;
			} catch {
				// Not JSON: the status says it.
			}
			throw new Error(message);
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
		busy: false,
	};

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

	// Routes live in the hash: #/ (mocks), #/m/<id>, #/team, #/activity.
	function route() {
		const [, view = '', id = ''] = location.hash.replace(/^#/, '').split('/');
		return { view, id };
	}

	// An invite pasted into a tab that already shows the page changes only the hash.
	addEventListener('hashchange', () => {
		state.made = null;
		state.error = '';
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
			else if (view === 'team') body = await teamView();
			else if (view === 'activity') body = await activityView();
			else body = await listView();
		} catch (e) {
			body = banner('error', /** @type {Error} */ (e).message);
		}
		if (mine !== generation) return;
		root.replaceChildren(
			topBar(view),
			h(
				'main',
				{ class: 'main' },
				state.error ? banner('error', state.error) : null,
				state.notice ? banner('notice', state.notice) : null,
				state.made ? madeLink(state.made) : null,
				body,
			),
		);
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

	/** The bar on top, like the review page's: the mark, the three views, who is signed in. @param {string} view */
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

	/** Where a mock stands: removed, expired or live, as a chip. @param {Mock} m */
	const status = (m) =>
		m.deletedAt
			? h('span', { class: 'chip' }, T.removed)
			: !m.live
				? h('span', { class: 'chip warn' }, T.expired)
				: h('span', { class: 'chip ok' }, T.live);

	/** The head of a view: its title and what it says beside it, and its actions. @param {string} title @param {Node | string | null} sub @param {Node | null} actions */
	const pageHead = (title, sub, actions) =>
		h(
			'div',
			{ class: 'head' },
			h('div', { class: 'grow' }, h('h1', {}, title), sub ? h('p', { class: 'sub' }, sub) : null),
			actions,
		);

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
								{ class: m.open > 0 ? 'mopen' : 'mopen zero', role: 'cell' },
								m.open > 0
									? h('span', { class: 'count' }, String(m.open))
									: h('span', { class: 'muted' }, '0'),
								h('span', { class: 'only-narrow muted' }, ` ${T.openThreads.toLowerCase()}`),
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
				pages > 1
					? h(
							'div',
							{ class: 'pager' },
							h(
								'span',
								{ class: 'muted' },
								T.range(from + 1, Math.min(from + PAGE, shown.length), shown.length),
							),
							h(
								'button',
								{
									class: 'secondary icon',
									type: 'button',
									'aria-label': T.previous,
									title: T.previous,
									disabled: listState.page === 0,
									onclick: () => (listState.page--, draw()),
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
									disabled: listState.page >= pages - 1,
									onclick: () => (listState.page++, draw()),
								},
								svg(RIGHT),
							),
						)
					: '',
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
			all: mocks.length,
		};
		const seg = h('span', { class: 'seg', role: 'group', 'aria-label': T.filter });
		const segButtons = /** @type {[keyof typeof counts, string][]} */ ([
			['live', T.filterLive],
			['open', T.filterOpen],
			['all', T.filterAll],
		]).map(([key, label]) =>
			h(
				'button',
				{
					type: 'button',
					'aria-pressed': String(listState.filter === key),
					onclick: () => {
						listState.filter = key;
						listState.page = 0;
						for (const b of seg.children) b.setAttribute('aria-pressed', String(b === button(key)));
						draw();
					},
				},
				label,
				h('em', {}, String(counts[key])),
			),
		);
		/** @param {string} key */
		const button = (key) => segButtons[['live', 'open', 'all'].indexOf(key)];
		seg.append(...segButtons);
		draw();
		return h(
			'section',
			{},
			pageHead(T.mocks, T.mocksSub(counts.live, counts.open), uploadControls(null)),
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
		const [m, { reviewers }, { activity }] = await Promise.all([
			/** @type {Promise<Mock>} */ (api('GET', `/mocks/${id}`)),
			/** @type {Promise<{ reviewers: Person[] }>} */ (api('GET', `/mocks/${id}/reviewers`)),
			/** @type {Promise<{ activity: Activity[] }>} */ (
				api('GET', `/activity?mock=${id}&limit=20`)
			),
		]);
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
		/** @param {string} label @param {Node} control @param {string} [help] */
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
											h('span', {}, `${ago(v.createdAt)} · ${T.fileCount(v.files.length)}`),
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

	// The log of everything, by day, with the name of the mock each entry is about.
	/** @type {Activity[]} */
	let older = [];
	async function activityView() {
		const [{ activity }, { mocks }] = await Promise.all([
			/** @type {Promise<{ activity: Activity[] }>} */ (api('GET', '/activity?limit=50')),
			/** @type {Promise<{ mocks: Mock[] }>} */ (api('GET', '/mocks?all=1')),
		]);
		/** @type {Record<string, string>} */
		const names = Object.fromEntries(mocks.map((m) => [m.id, naming(m).name]));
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
									h(
										'a',
										{ href: `#/m/${a.mock_id}` },
										names[a.mock_id] ?? `${a.mock_id.slice(0, 8)}…`,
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
			const form = new FormData();
			for (const e of entries) form.append(`file:${e.path}`, e.file, e.path);
			// A new mock is named after what was dropped, as the CLI names it after the local path.
			if (!id)
				form.append('label', nested ? [...tops][0] : (pages[0]?.file.name ?? entries[0].path));
			state.notice = T.publishing;
			render();
			const m = /** @type {Mock} */ (
				await api(id ? 'PUT' : 'POST', id ? `/mocks/${id}` : '/mocks', form)
			);
			state.notice = T.published(m.version);
			if (!id) location.hash = `#/m/${m.id}`;
		});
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
			filterAll: 'Tutti',
			mocksSub: (/** @type {number} */ live, /** @type {number} */ open) =>
				`${live === 1 ? '1 pubblico' : `${live} pubblici`}, ${open === 1 ? '1 con thread aperti' : `${open} con thread aperti`}`,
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
			action: (/** @type {string} */ a, /** @type {Record<string, unknown>} */ d) =>
				({
					'mock.create': 'ha pubblicato uno shard',
					'mock.push': `ha pubblicato la versione ${d.version}`,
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
			filterAll: 'All',
			mocksSub: (/** @type {number} */ live, /** @type {number} */ open) =>
				`${live} live, ${open} with open threads`,
			range: (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ n) =>
				`${a}–${b} of ${n}`,
			previous: 'Previous page',
			next: 'Next page',
			link: 'Link',
			name: 'Name',
			threadsOpen: (/** @type {number} */ n) => (n === 1 ? '1 open thread' : `${n} open threads`),
			openVersion: (/** @type {number} */ n) => `Open version ${n}`,
			fileCount: (/** @type {number} */ n) => (n === 1 ? '1 file' : `${n} files`),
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
			action: (/** @type {string} */ a, /** @type {Record<string, unknown>} */ d) =>
				({
					'mock.create': 'published a shard',
					'mock.push': `published version ${d.version}`,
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
				})[a] ?? a,
		};
	}
})();
