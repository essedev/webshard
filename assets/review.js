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
	 *   author: Author, mine: boolean, teamOnly: boolean, number: number | null,
	 *   resolution: { by: string | null, version: number | null, note: string | null } | null,
	 *   resolvedAt: string | null, createdAt: string,
	 *   updatedAt: string }} Comment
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
			ui.error = '';
		} catch (e) {
			ui.error = /** @type {Error} */ (e).message;
		}
		render();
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
					ui.error,
					h('button', { class: 'link', onclick: () => ((ui.error = ''), render()) }, T.close),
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
				{ class: 'hint-row' },
				h('span', { class: 'kbd' }, T.hintKeys),
				h('button', { class: 'ghost', onclick: () => (save(HINTED_KEY, '1'), render()) }, T.gotIt),
			),
		);
	}

	/** @param {Map<string, number>} numbers @param {boolean} revoked */
	function renderPanel(numbers, revoked) {
		const here = visible().filter((c) => c.page === page);
		const elsewhere = visible().filter((c) => c.page !== page);
		const me = data.me;
		const name = load(NAME_KEY);
		const identity = revoked
			? h('p', { class: 'muted' }, T.revoked)
			: me && 'name' in me
				? h(
						'p',
						{ class: 'muted' },
						T.as,
						' ',
						h('strong', {}, me.name),
						' ',
						h('span', { class: 'badge' }, T.verified),
					)
				: h(
						'p',
						{ class: 'muted' },
						name ? [T.as, ' ', name, ' '].join('') : T.noName + ' ',
						h(
							'button',
							{
								class: 'link',
								onclick: () => {
									const next = prompt(T.yourName, name ?? '');
									if (next && next.trim()) save(NAME_KEY, next.trim().slice(0, 60));
									render();
								},
							},
							name ? T.changeName : T.setName,
						),
					);

		/** @param {Comment} c */
		const item = (c) => {
			const replies = repliesOf(c.id);
			const local = c.page === page && placed.has(c.id);
			const sameDoc = c.page === page && c.version === version;
			const href = `/${mockId}/@${c.version}/${c.page}#c=${c.id}`;
			return h(
				'li',
				{ class: c.resolvedAt ? 'done' : '' },
				h(
					'button',
					{
						class: 'item',
						onclick: () => {
							if (local || sameDoc) openComment(c.id);
							else location.href = href;
						},
					},
					h('span', { class: 'num' }, String(numbers.get(c.id))),
					h(
						'span',
						{ class: 'meta' },
						c.deleted ? h('em', { class: 'muted' }, T.deleted) : h('strong', {}, c.author.name),
						c.author.verified ? h('span', { class: 'badge' }, T.verified) : null,
						h('span', { class: 'muted' }, ` v${c.version}`),
						c.page !== page ? h('span', { class: 'muted' }, ` · ${c.page}`) : null,
						c.resolvedAt ? h('span', { class: 'muted' }, ` · ${T.resolved}`) : null,
						c.teamOnly ? h('span', { class: 'badge team' }, T.team) : null,
						!local && c.page === page ? h('span', { class: 'muted' }, ` · ${T.notFound}`) : null,
						replies.length > 0
							? h('span', { class: 'muted' }, ` · ${T.replies(replies.length)}`)
							: null,
					),
					h('span', { class: 'body' }, c.deleted ? (replies[0]?.body ?? '') : c.body),
				),
			);
		};

		return h(
			'aside',
			{ class: 'panel' },
			h(
				'header',
				{},
				h('strong', {}, T.title),
				h('button', { class: 'link', onclick: () => ((ui.panel = false), render()) }, T.close),
			),
			identity,
			here.length === 0 && elsewhere.length === 0 ? h('p', { class: 'muted' }, T.empty) : null,
			here.length > 0 ? h('ol', {}, ...here.map(item)) : null,
			elsewhere.length > 0 ? h('h3', {}, T.otherPages) : null,
			elsewhere.length > 0 ? h('ol', {}, ...elsewhere.map(item)) : null,
			h(
				'footer',
				{},
				h(
					'label',
					{},
					h('input', {
						type: 'checkbox',
						checked: ui.showResolved,
						onchange: (/** @type {Event} */ e) => {
							ui.showResolved = /** @type {HTMLInputElement} */ (e.target).checked;
							render();
						},
					}),
					' ',
					T.showResolved,
				),
			),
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
		el.addEventListener('input', () => (ui.fields[key] = el.value));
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

	/** @param {string} iso */
	const when = (iso) =>
		new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

	/** @param {Map<string, number>} numbers @param {boolean} revoked */
	function renderPopover(numbers, revoked) {
		const p = ui.popover;
		if (!p) return null;
		if (p.kind === 'draft') {
			const needsName = !reviewerKey() && !load(NAME_KEY);
			const submit = () =>
				run(async () => {
					const body = take('draft');
					if (!body) return;
					if (needsName) {
						const name = take('name');
						if (!name) {
							ui.focus = 'name';
							throw new Error(T.nameNeeded);
						}
						save(NAME_KEY, name.slice(0, 60));
					}
					const c = await request('POST', '', {
						version,
						page,
						anchor: p.anchor,
						body,
						name: load(NAME_KEY) ?? undefined,
						teamOnly: onTeam() && ui.teamOnly ? true : undefined,
					});
					upsert(c);
					clear('draft', 'name');
					// The reviewer may have moved on while the request was out: only the draft that
					// was sent turns into its thread.
					if (ui.popover === p) {
						ui.popover = { kind: 'thread', id: c.id, editing: null, confirming: null };
					}
				});
			return h(
				'div',
				{ class: 'popover', 'data-x': p.x, 'data-y': p.y },
				needsName
					? bind(
							'name',
							/** @type {HTMLInputElement} */ (
								h('input', { class: 'name', placeholder: T.yourName, maxLength: 60 })
							),
						)
					: null,
				bind(
					'draft',
					/** @type {HTMLTextAreaElement} */ (
						h('textarea', { placeholder: T.placeholder, maxLength: 4000, rows: 3 })
					),
					submit,
				),
				h(
					'div',
					{ class: 'actions' },
					onTeam()
						? h(
								'label',
								{ class: 'team-only' },
								h('input', {
									type: 'checkbox',
									checked: ui.teamOnly,
									onchange: (/** @type {Event} */ e) => {
										ui.teamOnly = /** @type {HTMLInputElement} */ (e.target).checked;
									},
								}),
								' ',
								T.teamOnly,
							)
						: null,
					h(
						'button',
						{ class: 'link', onclick: () => (clear('draft'), (ui.popover = null), render()) },
						T.cancel,
					),
					h('button', { class: 'primary', onclick: submit }, T.send),
				),
			);
		}

		const root = data.comments.find((x) => x.id === p.id);
		if (!root) return null;
		const messages = [root, ...repliesOf(root.id)];

		/** @param {Comment} m */
		const message = (m) => {
			if (m.deleted)
				return h('div', { class: 'message' }, h('p', { class: 'muted gone' }, T.deleted));
			/** @type {HTMLElement} */
			let content;
			if (p.editing === m.id) {
				const key = `edit:${m.id}`;
				const saveEdit = () =>
					run(async () => {
						upsert(await request('PATCH', `/${m.id}`, { body: take(key) }));
						clear(key);
						p.editing = null;
					});
				content = h(
					'div',
					{},
					bind(
						key,
						/** @type {HTMLTextAreaElement} */ (h('textarea', { maxLength: 4000, rows: 3 })),
						saveEdit,
					),
					h(
						'div',
						{ class: 'actions' },
						h(
							'button',
							{ class: 'link', onclick: () => (clear(key), (p.editing = null), render()) },
							T.cancel,
						),
						h('button', { class: 'primary', onclick: saveEdit }, T.save),
					),
				);
			} else if (p.confirming === m.id) {
				content = h(
					'div',
					{ class: 'actions' },
					h('span', { class: 'confirm' }, T.confirmDelete),
					h(
						'button',
						{ class: 'link', onclick: () => ((p.confirming = null), render()) },
						T.cancel,
					),
					h(
						'button',
						{
							class: 'danger',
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
				);
			} else {
				content = h(
					'div',
					{},
					h('p', { class: 'text' }, m.body),
					m.mine
						? h(
								'div',
								{ class: 'actions' },
								h(
									'button',
									{
										class: 'link',
										onclick: () => {
											ui.fields[`edit:${m.id}`] = m.body;
											p.editing = m.id;
											ui.focus = `edit:${m.id}`;
											render();
										},
									},
									T.edit,
								),
								h(
									'button',
									{ class: 'link', onclick: () => ((p.confirming = m.id), render()) },
									T.delete,
								),
							)
						: null,
				);
			}
			return h(
				'div',
				{ class: 'message' },
				h(
					'div',
					{ class: 'byline' },
					h('strong', {}, m.author.name),
					m.author.verified ? h('span', { class: 'badge' }, T.verified) : null,
					h('span', { class: 'muted' }, when(m.createdAt)),
				),
				content,
			);
		};

		const replyKey = `reply:${root.id}`;
		const replyNeedsName = !reviewerKey() && !load(NAME_KEY);
		const sendReply = () =>
			run(async () => {
				const body = take(replyKey);
				if (!body) return;
				if (replyNeedsName) {
					const name = take('name');
					if (!name) {
						ui.focus = 'name';
						throw new Error(T.nameNeeded);
					}
					save(NAME_KEY, name.slice(0, 60));
					clear('name');
				}
				upsert(
					await request('POST', '', { parent: root.id, body, name: load(NAME_KEY) ?? undefined }),
				);
				clear(replyKey);
				ui.focus = replyKey;
			});

		return h(
			'div',
			{ class: 'popover', 'data-for': placed.has(root.id) ? root.id : '' },
			h(
				'header',
				{},
				h('span', { class: 'num' }, String(numbers.get(root.id))),
				h(
					'span',
					{ class: 'muted grow' },
					root.version !== version ? T.writtenOn(root.version) : '',
					root.resolvedAt ? `${root.version !== version ? ' · ' : ''}${T.resolved}` : '',
					root.teamOnly ? ' ' : '',
					root.teamOnly ? h('span', { class: 'badge team' }, T.team) : null,
				),
				revoked
					? null
					: h(
							'button',
							{
								class: 'link',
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
							root.resolvedAt ? T.reopen : T.resolve,
						),
				h(
					'button',
					{
						class: 'link close',
						'aria-label': T.close,
						onclick: () => ((ui.popover = null), render()),
					},
					'×',
				),
			),
			root.resolution && (root.resolution.version || root.resolution.by)
				? h('p', { class: 'resolution' }, T.resolvedHow(root.resolution))
				: null,
			h('div', { class: 'thread' }, ...messages.map(message)),
			!revoked && replyNeedsName && !p.editing
				? bind(
						'name',
						/** @type {HTMLInputElement} */ (
							h('input', { class: 'name', placeholder: T.yourName, maxLength: 60 })
						),
					)
				: null,
			revoked || p.editing
				? null
				: h(
						'div',
						{ class: 'reply' },
						bind(
							replyKey,
							/** @type {HTMLTextAreaElement} */ (
								h('textarea', { placeholder: T.reply, maxLength: 4000, rows: 1 })
							),
							sendReply,
						),
						h('button', { class: 'primary', onclick: sendReply }, T.send),
					),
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
		pop.style.left = `${Math.max(8, Math.min(x + 16, innerWidth - w - 8))}px`;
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
			resolved: 'risolto',
			close: 'Chiudi',
			title: 'Commenti',
			list: 'Elenco dei commenti',
			empty:
				'Ancora nessun commento. Premi Commenta, o il tasto C, e clicca un punto della pagina.',
			placeHint: 'Clicca un punto della pagina per commentarlo (tasto C)',
			placeholder: 'Scrivi un commento',
			yourName: 'Il tuo nome',
			nameNeeded: 'Scrivi il tuo nome per firmare il commento',
			as: 'Commenti come',
			noName: 'Non hai ancora un nome.',
			setName: 'Scegli un nome',
			changeName: 'cambia',
			verified: 'verificato',
			revoked: 'Il tuo link personale è stato revocato: puoi leggere ma non scrivere.',
			otherPages: 'Altre pagine',
			showResolved: 'Mostra risolti',
			version: 'Versione',
			goLatest: "Vai all'ultima",
			notFound: 'non trovato su questa versione',
			confirmDelete: 'Eliminare il commento?',
			teamOnly: 'Solo team',
			/** @param {{ by: string | null, version: number | null, note: string | null }} r */
			resolvedHow: (r) =>
				`Risolto${r.version ? ` nella versione ${r.version}` : ''}${r.by ? ` da ${r.by}` : ''}` +
				(r.note ? `: ${r.note}` : ''),
			team: 'team',
			/** @param {string} m */
			joinError: (m) => `Invito non valido (${m}).`,
			deleted: 'Commento eliminato',
			reply: 'Rispondi',
			/** @param {number} n */
			replies: (n) => (n === 1 ? '1 risposta' : `${n} risposte`),
			/** @param {number} v */
			writtenOn: (v) => `scritto sulla versione ${v}`,
			/** @param {number} v @param {number} l */
			olderVersion: (v, l) => `Stai guardando la versione ${v}, l'ultima è la ${l}.`,
			/** @param {string} m */
			loadError: (m) => `Commenti non caricati (${m}).`,
			threads: 'Thread',
			/** @param {number} n @param {number} l */
			versionOf: (n, l) => `v${n} di ${l}`,
			hintTitle: 'Commenta qualunque punto',
			hintBody: 'Premi Commenta, poi clicca il punto della pagina. Non serve un account.',
			hintKeys: 'C per iniziare · Esc per uscire',
			gotIt: 'Ho capito',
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
			resolved: 'resolved',
			close: 'Close',
			title: 'Comments',
			list: 'List of comments',
			empty: 'No comments yet. Press Comment, or the C key, and click a point of the page.',
			placeHint: 'Click a point of the page to comment on it (C key)',
			placeholder: 'Write a comment',
			yourName: 'Your name',
			nameNeeded: 'Type your name to sign the comment',
			as: 'Commenting as',
			noName: 'You have no name yet.',
			setName: 'Pick a name',
			changeName: 'change',
			verified: 'verified',
			revoked: 'Your personal link was revoked: you can read but not write.',
			otherPages: 'Other pages',
			showResolved: 'Show resolved',
			version: 'Version',
			goLatest: 'Go to the latest',
			notFound: 'not found on this version',
			confirmDelete: 'Delete the comment?',
			teamOnly: 'Team only',
			/** @param {{ by: string | null, version: number | null, note: string | null }} r */
			resolvedHow: (r) =>
				`Resolved${r.version ? ` in version ${r.version}` : ''}${r.by ? ` by ${r.by}` : ''}` +
				(r.note ? `: ${r.note}` : ''),
			team: 'team',
			/** @param {string} m */
			joinError: (m) => `Invite not accepted (${m}).`,
			deleted: 'Deleted comment',
			reply: 'Reply',
			/** @param {number} n */
			replies: (n) => (n === 1 ? '1 reply' : `${n} replies`),
			/** @param {number} v */
			writtenOn: (v) => `written on version ${v}`,
			/** @param {number} v @param {number} l */
			olderVersion: (v, l) => `You are looking at version ${v}, the latest is ${l}.`,
			/** @param {string} m */
			loadError: (m) => `Comments not loaded (${m}).`,
			threads: 'Threads',
			/** @param {number} n @param {number} l */
			versionOf: (n, l) => `v${n} of ${l}`,
			hintTitle: 'Comment on any point',
			hintBody: 'Press Comment, then click the spot on the page. No account needed.',
			hintKeys: 'C to start · Esc to stop',
			gotIt: 'Got it',
		};
	}
})();
