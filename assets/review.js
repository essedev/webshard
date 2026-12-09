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
	 * @typedef {{ me: Me, latest: number, versions: { n: number, createdAt: string }[],
	 *   comments: Comment[] }} Data
	 */

	const frameEl = /** @type {HTMLIFrameElement | null} */ (
		document.getElementById('webshard-frame')
	);
	if (!frameEl) return;
	const iframe = frameEl;
	const mockId = iframe.dataset.id ?? '';
	const frameOrigin = iframe.dataset.origin ?? '';
	const commentsOn = iframe.dataset.comments === '1';
	// The page and version on show, as the frame reports them on every load.
	let version = 0;
	let page = '';
	let pageTitle = '';

	const T = /^it\b/i.test(navigator.language) ? IT() : EN();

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
		// The history shown under the open thread: null while it loads.
		/** @type {{ id: string, entries: HistoryEntry[] | null } | null} */
		history: null,
	};

	// API.
	/** @param {string} method @param {string} path @param {object} [body] */
	async function request(method, path, body) {
		/** @type {Record<string, string>} */
		const headers = {};
		const key = method === 'GET' ? readKey() : writeKey();
		if (key) headers['X-Webshard-Key'] = key;
		if (body) headers['Content-Type'] = 'application/json';
		const res = await fetch(`/_c/${mockId}/comments${path}`, {
			method,
			headers,
			body: body ? JSON.stringify(body) : undefined,
		});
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

	async function refresh() {
		await joined;
		try {
			data = await request('GET', '');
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

	/** @param {string} id */
	function toggleHistory(id) {
		if (ui.history?.id === id) {
			ui.history = null;
			render();
			return;
		}
		ui.history = { id, entries: null };
		render();
		run(reloadHistory);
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

	// Pins, numbers and the list are about threads: the comments without a parent.
	function visible() {
		return data.comments.filter((c) => !c.parentId && (ui.showResolved || c.resolvedAt === null));
	}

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
				version: c.version,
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
		// The history belongs to the thread on show: it closes with it.
		if (ui.history && !(ui.popover?.kind === 'thread' && ui.popover.id === ui.history.id)) {
			ui.history = null;
		}
		const numbers = numbering();
		const open = data.comments.filter((c) => !c.parentId && c.resolvedAt === null);
		const revoked = data.me !== null && 'revoked' in data.me;

		/** @type {HTMLElement[]} */
		const parts = [renderBar(open.length, revoked)];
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
		for (const t of chrome.querySelectorAll('textarea')) fit(t);
		pointHint();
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
		const older = data.latest > version;
		const versions = [...data.versions].sort((a, b) => b.n - a.n);
		const select = /** @type {HTMLSelectElement} */ (
			h(
				'select',
				{
					class: 'version',
					'aria-label': T.version,
					onchange: (/** @type {Event} */ e) => {
						const n = Number(/** @type {HTMLSelectElement} */ (e.target).value);
						location.href = n === data.latest ? `/${mockId}/` : `/${mockId}/@${n}/`;
					},
				},
				...versions.map((v) =>
					h(
						'option',
						{ value: String(v.n), selected: v.n === version },
						T.versionOf(v.n, data.latest),
					),
				),
			)
		);
		return h(
			'div',
			{ class: 'bar' },
			h('span', { class: 'mark', title: 'webshard' }, MARK()),
			h(
				'div',
				{ class: 'where' },
				h('strong', {}, pageTitle || page),
				pageTitle && page ? h('span', { class: 'path' }, page) : null,
			),
			versions.length > 1 ? select : h('span', { class: 'version' }, T.versionOf(version, version)),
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

	// The first visit points at the gesture once, under the Comment button.
	/** @param {boolean} revoked */
	function showHint(revoked) {
		return !revoked && !ui.placing && !ui.popover && !ui.panel && load(HINTED_KEY) === null;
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
		const roots = data.comments.filter((c) => !c.parentId);
		const open = roots.filter((c) => c.resolvedAt === null);
		const resolved = roots.filter((c) => c.resolvedAt !== null);
		const shown = ui.showResolved ? resolved : open;
		const here = shown.filter((c) => c.page === page);
		const elsewhere = shown.filter((c) => c.page !== page);
		const active = ui.popover?.kind === 'thread' ? ui.popover.id : '';

		/** @param {Comment} c */
		const item = (c) => {
			const replies = repliesOf(c.id);
			const local = c.page === page && placed.has(c.id);
			const sameDoc = c.page === page && c.version === version;
			const href = `/${mockId}/@${c.version}/${c.page}#c=${c.id}`;
			const meta = [
				c.page === page ? `v${c.version}` : c.page,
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
							else location.href = href;
						},
					},
					tag(numbers.get(c.id), c),
					h(
						'span',
						{ class: 'line' },
						c.deleted ? h('em', { class: 'gone' }, T.deleted) : h('b', {}, c.author.name),
						!c.deleted && c.author.verified ? verifiedMark() : null,
						h('span', { class: 'meta' }, meta),
						c.teamOnly ? h('span', { class: 'chip team' }, T.teamOnly) : null,
					),
					h('span', { class: 'body' }, c.deleted ? (replies[0]?.body ?? '') : c.body),
				),
			);
		};

		const me = data.me;
		const name = load(NAME_KEY);
		const changeName = () => {
			const next = prompt(T.yourName, name ?? '');
			if (next && next.trim()) save(NAME_KEY, next.trim().slice(0, 60));
			render();
		};
		const footer = revoked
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
			shown.length === 0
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

	/** A date as a byline shows it: day and time, the year only when it is not this one. @param {string} iso */
	const when = (iso) => {
		const d = new Date(iso);
		return d.toLocaleString(undefined, {
			day: 'numeric',
			month: 'short',
			...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
			hour: '2-digit',
			minute: '2-digit',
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
			{ class: `tag${c.resolvedAt ? ' done' : ''}${c.version !== version ? ' other' : ''}` },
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

	/** @param {Map<string, number>} numbers @param {boolean} revoked */
	function renderPopover(numbers, revoked) {
		const p = ui.popover;
		if (!p) return null;
		if (p.kind === 'draft') {
			const needsName = !reviewerKey() && !load(NAME_KEY);
			const submit = () =>
				run(async () => {
					const body = take('draft');
					if (!body) {
						ui.focus = 'draft';
						return;
					}
					if (needsName && !takeName()) return;
					const c = await request('POST', '', {
						version,
						page,
						anchor: p.anchor,
						body,
						name: load(NAME_KEY) ?? undefined,
						teamOnly: onTeam() && ui.teamOnly ? true : undefined,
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
				{ class: 'popover', role: 'dialog', 'aria-label': T.newComment },
				!needsName && who ? h('p', { class: 'who' }, T.as, ' ', h('b', {}, who)) : null,
				...(needsName ? nameField() : []),
				bind(
					'draft',
					/** @type {HTMLTextAreaElement} */ (
						h('textarea', {
							class: 'field tall',
							placeholder: T.placeholder,
							maxLength: 4000,
							rows: 3,
						})
					),
					submit,
				),
				h(
					'div',
					{ class: 'row' },
					onTeam()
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
							onclick: () => (clear('draft'), (ui.invalid = ''), (ui.popover = null), render()),
						},
						T.cancel,
					),
					h('button', { class: 'btn primary', onclick: submit }, T.send),
				),
			);
		}

		const root = data.comments.find((x) => x.id === p.id);
		if (!root) return null;
		const messages = [root, ...repliesOf(root.id)];

		/** @param {Comment} m */
		const message = (m) => {
			if (m.deleted) return h('li', { class: 'msg' }, h('p', { class: 'gone' }, T.deleted));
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
			const byline = h(
				'div',
				{ class: 'by' },
				h('b', {}, m.author.name),
				m.author.verified ? verifiedMark() : null,
				h('span', { class: 'meta', title: fullDate(m.createdAt) }, when(m.createdAt)),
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
					'li',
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
			return h(
				'li',
				{ class: 'msg' },
				byline,
				h('p', { class: 'text' }, m.body),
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

		const replyKey = `reply:${root.id}`;
		const replyNeedsName = !reviewerKey() && !load(NAME_KEY);
		const sendReply = () =>
			run(async () => {
				const body = take(replyKey);
				if (!body) {
					ui.focus = replyKey;
					return;
				}
				if (replyNeedsName && !takeName()) return;
				upsert(
					await request('POST', '', { parent: root.id, body, name: load(NAME_KEY) ?? undefined }),
				);
				clear(replyKey);
				ui.focus = replyKey;
			});

		const resolution = root.resolution;
		const close = () => ((ui.popover = null), (ui.invalid = ''), (ui.history = null), render());
		return h(
			'div',
			{
				class: 'popover',
				role: 'dialog',
				'aria-label': T.thread(numbers.get(root.id) ?? 0),
				'data-for': placed.has(root.id) ? root.id : '',
			},
			h(
				'div',
				{ class: 'head' },
				tag(numbers.get(root.id), root),
				root.resolvedAt ? h('span', { class: 'chip done' }, T.resolvedChip) : null,
				root.teamOnly ? h('span', { class: 'chip team' }, T.teamOnly) : null,
				root.version !== version
					? h('span', { class: 'chip', title: T.writtenOn(root.version) }, `v${root.version}`)
					: null,
				h('span', { class: 'grow' }),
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
				historyButton(root.id),
				iconButton('close', T.close, close),
			),
			resolution && (resolution.version || resolution.by)
				? h(
						'div',
						{ class: 'resolved' },
						icon('check'),
						h('b', {}, T.resolvedHow(resolution)),
						resolution.note ? h('p', {}, resolution.note) : null,
					)
				: null,
			h('ol', { class: 'msgs' }, ...messages.map(message)),
			ui.history?.id === root.id ? renderHistory(ui.history.entries) : null,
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
											maxLength: 4000,
											rows: 1,
										})
									),
									sendReply,
								),
								h('button', { class: 'btn primary', onclick: sendReply }, T.send),
							),
						]),
		);
	}

	/** @param {string} id */
	function historyButton(id) {
		const on = ui.history?.id === id;
		const button = iconButton('history', T.history, () => toggleHistory(id));
		button.classList.toggle('on', on);
		button.setAttribute('aria-pressed', String(on));
		return button;
	}

	// What happened to the thread, oldest first: who wrote, edited, deleted, brought back,
	// resolved and reopened. The text an edit replaced or a deletion hid shows only to its author
	// and the team, who can also bring a deleted comment back from here.
	/** @param {HistoryEntry[] | null} entries */
	function renderHistory(entries) {
		if (!entries) return h('div', { class: 'history' }, h('p', { class: 'meta' }, T.loading));
		/** @param {HistoryEntry} e */
		const entry = (e) =>
			h(
				'li',
				{},
				h(
					'div',
					{ class: 'line' },
					h(
						'span',
						{ class: 'grow' },
						h('b', {}, e.actor === 'owner' ? T.theOwner : (e.actor ?? T.someone)),
						` ${T.event(e)}`,
					),
					h('span', { class: 'meta', title: fullDate(e.at) }, when(e.at)),
				),
				e.text ? h('p', { class: 'was' }, e.text) : null,
				e.kind === 'resolve' && e.note ? h('p', { class: 'was' }, e.note) : null,
				e.restorable
					? h(
							'div',
							{ class: 'restore' },
							h(
								'button',
								{
									class: 'btn quiet',
									onclick: () =>
										run(async () => {
											upsert(await request('PATCH', `/${e.commentId}`, { deleted: false }));
											data = await request('GET', '');
										}),
								},
								T.restore,
							),
						)
					: null,
			);
		return h(
			'div',
			{ class: 'history' },
			h('p', { class: 'history-title' }, T.history),
			h('ol', {}, ...entries.map(entry)),
		);
	}

	// The popover sits next to its pin, or the point clicked, clamped to the viewport; the frame
	// reports where that is as the mock scrolls.
	function position() {
		const pop = /** @type {HTMLElement | null} */ (chrome.querySelector('.popover'));
		if (!pop) return;
		const offset = iframe.getBoundingClientRect();
		let x = (ui.at?.x ?? NaN) + offset.left;
		let y = (ui.at?.y ?? NaN) + offset.top;
		if (!Number.isFinite(x) || !Number.isFinite(y)) {
			x = innerWidth / 2 - 160;
			y = innerHeight / 3;
		}
		const w = pop.offsetWidth;
		const hgt = pop.offsetHeight;
		// With the list open, the box stays left of it, unless the list leaves no room beside it.
		const panel = chrome.querySelector('.panel');
		const panelLeft = panel ? panel.getBoundingClientRect().left : innerWidth;
		const right = panelLeft - w - 16 >= 0 ? panelLeft : innerWidth;
		pop.style.left = `${Math.max(8, Math.min(x + 16, right - w - 8))}px`;
		// Never over the bar: the top of the room is the top of the frame.
		const top = offset.top + 8;
		pop.style.top = `${Math.max(top, Math.min(y + 8, innerHeight - hgt - 8))}px`;
	}

	/** @param {string} id */
	function openComment(id) {
		ui.popover = { kind: 'thread', id, editing: null, confirming: null };
		ui.at = null;
		setPlacing(false);
		const c = data.comments.find((x) => x.id === id);
		if (c && c.page === page) tell('focus', { id });
		render();
	}

	// Placing a comment: the frame turns the next click on the mock into an anchor.
	/** @param {boolean} on */
	function setPlacing(on) {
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

	function togglePlacing() {
		const revoked = data.me !== null && 'revoked' in data.me;
		if (!revoked) setPlacing(!ui.placing);
	}

	addEventListener('message', (e) => {
		if (e.source !== iframe.contentWindow || e.origin !== frameOrigin) return;
		const m = e.data;
		if (!m || m.webshard !== 1) return;
		switch (m.type) {
			case 'ready': {
				version = Number(m.version);
				page = String(m.page);
				pageTitle = typeof m.title === 'string' ? m.title.trim() : '';
				if (pageTitle) document.title = pageTitle;
				// The address bar follows the frame, so a reload or a shared link opens the same page.
				if (typeof m.path === 'string' && m.path.startsWith(`/${mockId}/`)) {
					history.replaceState(history.state, '', m.path);
				}
				sent = '';
				placed = new Set();
				if (ui.popover?.kind === 'draft') ui.popover = null;
				if (ui.placing) tell('placing', { on: true });
				if (!ready) {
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
				if (m.key === 'Escape') closeAll();
				else togglePlacing();
				break;
		}
	});
	let ready = false;

	document.addEventListener('keydown', (e) => {
		if (!commentsOn) return;
		const inField =
			e.target instanceof HTMLElement &&
			(e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
		if (e.key === 'Escape' && (ui.placing || ui.popover)) closeAll();
		else if (e.key?.toLowerCase() === 'c' && !inField && !e.metaKey && !e.ctrlKey && !e.altKey) {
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
		history:
			'<path d="M2.8 8a5.2 5.2 0 1 0 1.5-3.7"/><path d="M2.5 2.5v2.5H5"/><path d="M8 5.2V8l2 1.3"/>',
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
			history: 'Cronologia',
			loading: 'Carico…',
			restore: 'Ripristina',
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
			history: 'History',
			loading: 'Loading…',
			restore: 'Restore',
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
		};
	}
})();
