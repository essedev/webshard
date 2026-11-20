// @ts-check
// The comments overlay of mockbox: appended by the Worker to every HTML page of a mock with
// comments on. It lives in a Shadow DOM, so the mock's CSS does not reach it and its CSS does not
// reach the mock, and it intercepts clicks only while the reviewer is placing a comment.
// Comment text is always set through textContent: it is user input and never becomes markup.

(() => {
	/** @typedef {{ selector?: string, x?: number, y?: number, text?: string, tag?: string }} Anchor */
	/** @typedef {{ name: string, verified: boolean, role: 'owner' | 'reviewer' | null }} Author */
	/**
	 * @typedef {{ id: string, parentId: string | null, deleted: boolean, version: number,
	 *   page: string, anchor: Anchor, body: string,
	 *   author: Author, mine: boolean, resolvedAt: string | null, createdAt: string,
	 *   updatedAt: string }} Comment
	 */
	/** @typedef {{ name: string, verified: true, role: string } | { revoked: true } | null} Me */
	/**
	 * @typedef {{ me: Me, latest: number, versions: { n: number, createdAt: string }[],
	 *   comments: Comment[] }} Data
	 */

	const script = /** @type {HTMLScriptElement | null} */ (
		document.currentScript ?? document.querySelector('script[data-mockbox-id]')
	);
	if (!script || document.querySelector('mockbox-comments')) return;
	const mockId = script.dataset.mockboxId ?? '';
	const version = Number(script.dataset.mockboxVersion);
	const page = script.dataset.mockboxPage ?? 'index.html';

	const T = /^it\b/i.test(navigator.language) ? IT() : EN();

	// Identity. A personal link arrives as `#r=<key>`: the key moves to storage and leaves the
	// address bar, so it is not shared by copying the URL. Without one, the browser makes its own.
	const REVIEWER_KEY = `mockbox:r:${mockId}`;
	const BROWSER_KEY = 'mockbox:key';
	const NAME_KEY = 'mockbox:name';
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
	const hash = /^#(r|c)=([A-Za-z0-9_-]{1,64})$/.exec(location.hash);
	if (hash) {
		if (hash[1] === 'r') save(REVIEWER_KEY, hash[2]);
		else focusId = hash[2];
		history.replaceState(history.state, '', location.pathname + location.search);
	}

	const reviewerKey = () => load(REVIEWER_KEY);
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
	let data = { me: null, latest: version, versions: [], comments: [] };
	const ui = {
		placing: false,
		panel: false,
		showResolved: false,
		/** @type {null | { kind: 'draft', anchor: Anchor, x: number, y: number } | { kind: 'thread', id: string, editing: string | null, confirming: string | null }} */
		popover: null,
		error: '',
		/** @type {Record<string, string>} */
		fields: {},
		// The field to focus after the next render.
		focus: '',
	};

	// API.
	/** @param {string} method @param {string} path @param {object} [body] */
	async function request(method, path, body) {
		/** @type {Record<string, string>} */
		const headers = {};
		const key = method === 'GET' ? readKey() : writeKey();
		if (key) headers['X-Mockbox-Key'] = key;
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

	// Anchors. A comment points at an element (a CSS path, the offset inside its box, and the
	// start of its text). On its own version the path is enough, since the file is the same; on
	// another version the text must match too, or the comment stays in the list instead of being
	// pinned somewhere it does not belong.
	/** @param {Element} el */
	function textOf(el) {
		return (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
	}

	/** @param {Element} el */
	function cssPath(el) {
		/** @type {string[]} */
		const parts = [];
		/** @type {Element | null} */
		let node = el;
		while (node && node !== document.body && node !== document.documentElement) {
			if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) {
				const sel = `#${CSS.escape(node.id)}`;
				if (document.querySelectorAll(sel).length === 1) {
					parts.unshift(sel);
					return parts.join(' > ');
				}
			}
			const tag = node.tagName.toLowerCase();
			const parent = /** @type {Element | null} */ (node.parentElement);
			const same = parent ? [...parent.children].filter((c) => c.tagName === node?.tagName) : [];
			parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
			node = parent;
		}
		parts.unshift('body');
		return parts.join(' > ');
	}

	/** @param {Element} el @param {number} clientX @param {number} clientY @returns {Anchor} */
	function anchorFor(el, clientX, clientY) {
		const r = el.getBoundingClientRect();
		const clamp = (/** @type {number} */ v) =>
			Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0.5));
		return {
			selector: cssPath(el),
			x: Math.round(clamp((clientX - r.left) / r.width) * 1000) / 1000,
			y: Math.round(clamp((clientY - r.top) / r.height) * 1000) / 1000,
			text: textOf(el),
			tag: el.tagName.toLowerCase(),
		};
	}

	/** @param {Comment} c @returns {Element | null} */
	function resolve(c) {
		const a = c.anchor ?? {};
		/** @type {Element | null} */
		let el = null;
		try {
			el = a.selector ? document.querySelector(a.selector) : null;
		} catch {
			el = null;
		}
		if (el && host.contains(el)) el = null;
		if (c.version === version) return el;
		if (!a.text) return el;
		if (el && textOf(el) === a.text) return el;
		if (a.text.length < 3) return null;
		const tag = a.tag && /^[a-z][a-z0-9-]*$/.test(a.tag) ? a.tag : '*';
		for (const candidate of document.body.querySelectorAll(tag)) {
			if (!host.contains(candidate) && textOf(candidate) === a.text) return candidate;
		}
		return null;
	}

	// DOM of the overlay.
	const host = document.createElement('mockbox-comments');
	host.style.cssText =
		'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:block';
	const shadow = host.attachShadow({ mode: 'open' });
	shadow.innerHTML = `<style>${STYLE()}</style>`;
	(document.body ?? document.documentElement).appendChild(host);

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

	const layer = h('div', { class: 'layer' });
	const hover = h('div', { class: 'hover' });
	const chrome = h('div', { class: 'chrome' });
	shadow.append(layer, hover, chrome);

	const cursorStyle = document.createElement('style');
	cursorStyle.textContent = '*{cursor:crosshair !important}';

	// Rendering. The whole overlay is rebuilt from `data` and `ui` on every change: a mock holds
	// at most a few hundred comments, and one code path keeps pins, list and popover in step.
	/** @type {Map<string, { comment: Comment, el: Element }>} */
	let placed = new Map();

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
		placed = new Map();
		for (const c of visible()) {
			if (c.page !== page) continue;
			const el = resolve(c);
			if (el) placed.set(c.id, { comment: c, el });
		}
		renderChrome();
		position();
	}

	function numbering() {
		/** @type {Map<string, number>} */
		const n = new Map();
		data.comments.filter((c) => !c.parentId).forEach((c, i) => n.set(c.id, i + 1));
		return n;
	}

	function renderChrome() {
		const numbers = numbering();
		const open = data.comments.filter((c) => !c.parentId && c.resolvedAt === null);
		const revoked = data.me !== null && 'revoked' in data.me;

		layer.replaceChildren(
			...[...placed.values()].map(({ comment: c }) =>
				h(
					'button',
					{
						class: `pin${c.version !== version ? ' other' : ''}${c.resolvedAt ? ' done' : ''}${
							ui.popover?.kind === 'thread' && ui.popover.id === c.id ? ' active' : ''
						}`,
						'data-id': c.id,
						title: summary(c).slice(0, 100),
						onclick: (/** @type {Event} */ e) => {
							e.stopPropagation();
							openComment(c.id);
						},
					},
					String(numbers.get(c.id)),
				),
			),
		);

		/** @type {HTMLElement[]} */
		const parts = [];
		if (data.latest > version) {
			parts.push(
				h(
					'div',
					{ class: 'banner' },
					T.olderVersion(version, data.latest),
					' ',
					h('a', { href: `/${mockId}/` }, T.goLatest),
				),
			);
		}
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
		parts.push(
			h(
				'div',
				{ class: 'bar' },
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
				h(
					'button',
					{
						class: `count${ui.panel ? ' on' : ''}`,
						title: T.list,
						'aria-expanded': String(ui.panel),
						onclick: () => ((ui.panel = !ui.panel), render()),
					},
					String(open.length),
				),
			),
		);
		// The rebuilt field gets the focus back, with the caret where it was.
		const active = /** @type {HTMLInputElement | HTMLTextAreaElement | null} */ (
			shadow.activeElement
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
				data.versions.length > 1
					? h(
							'select',
							{
								'aria-label': T.version,
								onchange: (/** @type {Event} */ e) => {
									const n = Number(/** @type {HTMLSelectElement} */ (e.target).value);
									location.href = n === data.latest ? `/${mockId}/` : `/${mockId}/@${n}/`;
								},
							},
							...data.versions
								.slice()
								.reverse()
								.map((v) =>
									h(
										'option',
										{ value: String(v.n), selected: v.n === version },
										`${T.version} ${v.n}${v.n === data.latest ? ` (${T.latest})` : ''}`,
									),
								),
						)
					: null,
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
					});
					upsert(c);
					clear('draft', 'name');
					ui.popover = { kind: 'thread', id: c.id, editing: null, confirming: null };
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
									if (!data.comments.some((x) => x.id === root.id)) ui.popover = null;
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
											await request('PATCH', `/${root.id}`, { resolved: root.resolvedAt === null }),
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

	// Positions follow the page: pins sit on their element, the popover next to its pin or to the
	// point clicked, clamped to the viewport.
	let frame = 0;
	function schedule() {
		if (!frame) frame = requestAnimationFrame(() => ((frame = 0), position()));
	}

	function position() {
		for (const pin of /** @type {NodeListOf<HTMLElement>} */ (layer.querySelectorAll('.pin'))) {
			const entry = placed.get(pin.dataset.id ?? '');
			if (!entry) continue;
			const r = entry.el.getBoundingClientRect();
			const shown = r.width > 0 || r.height > 0;
			pin.style.display = shown ? '' : 'none';
			pin.style.left = `${r.left + (entry.comment.anchor.x ?? 0.5) * r.width}px`;
			pin.style.top = `${r.top + (entry.comment.anchor.y ?? 0.5) * r.height}px`;
		}
		const pop = /** @type {HTMLElement | null} */ (chrome.querySelector('.popover'));
		if (!pop) return;
		let x = Number(pop.dataset.x);
		let y = Number(pop.dataset.y);
		const forId = pop.dataset.for;
		if (forId) {
			const pin = /** @type {HTMLElement | null} */ (
				layer.querySelector(`.pin[data-id="${forId}"]`)
			);
			if (pin) {
				x = parseFloat(pin.style.left);
				y = parseFloat(pin.style.top);
			}
		}
		if (!Number.isFinite(x) || !Number.isFinite(y)) {
			x = innerWidth / 2 - 160;
			y = innerHeight / 3;
		}
		const w = pop.offsetWidth;
		const hgt = pop.offsetHeight;
		pop.style.left = `${Math.max(8, Math.min(x + 16, innerWidth - w - 8))}px`;
		pop.style.top = `${Math.max(8, Math.min(y + 8, innerHeight - hgt - 8))}px`;
	}

	/** @param {string} id */
	function openComment(id) {
		ui.popover = { kind: 'thread', id, editing: null, confirming: null };
		setPlacing(false);
		const entry = placed.get(id);
		if (entry) {
			const r = entry.el.getBoundingClientRect();
			if (r.top < 0 || r.bottom > innerHeight) {
				entry.el.scrollIntoView({ block: 'center' });
			}
		}
		render();
	}

	// Placing a comment: the next click on the page picks the element under the pointer instead of
	// reaching the mock.
	/** @param {boolean} on */
	function setPlacing(on) {
		ui.placing = on;
		if (on) {
			ui.popover = null;
			document.head.append(cursorStyle);
		} else {
			cursorStyle.remove();
			hover.style.display = 'none';
		}
		renderChrome();
		position();
	}

	/** @param {Event} e */
	const fromOverlay = (e) => e.composedPath().includes(host);

	/** @param {MouseEvent} e */
	function target(e) {
		const el = document.elementFromPoint(e.clientX, e.clientY);
		return el && el !== host && !host.contains(el) ? el : null;
	}

	document.addEventListener(
		'mousemove',
		(e) => {
			if (!ui.placing || fromOverlay(e)) return;
			const el = target(e);
			if (!el) return ((hover.style.display = 'none'), undefined);
			const r = el.getBoundingClientRect();
			Object.assign(hover.style, {
				display: 'block',
				left: `${r.left}px`,
				top: `${r.top}px`,
				width: `${r.width}px`,
				height: `${r.height}px`,
			});
		},
		true,
	);

	for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
		document.addEventListener(
			type,
			(e) => {
				if (!ui.placing || fromOverlay(e)) return;
				e.preventDefault();
				e.stopPropagation();
				if (type !== 'click') return;
				const m = /** @type {MouseEvent} */ (e);
				const el = target(m);
				if (!el) return;
				setPlacing(false);
				ui.popover = {
					kind: 'draft',
					anchor: anchorFor(el, m.clientX, m.clientY),
					x: m.clientX,
					y: m.clientY,
				};
				ui.focus = reviewerKey() || load(NAME_KEY) ? 'draft' : 'name';
				render();
			},
			true,
		);
	}

	document.addEventListener('keydown', (e) => {
		if (fromOverlay(e)) {
			if (e.key === 'Escape') ((ui.popover = null), render());
			return;
		}
		const inField =
			e.target instanceof HTMLElement &&
			(e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
		if (e.key === 'Escape' && (ui.placing || ui.popover)) {
			ui.popover = null;
			setPlacing(false);
			render();
		} else if (e.key?.toLowerCase() === 'c' && !inField && !e.metaKey && !e.ctrlKey && !e.altKey) {
			const revoked = data.me !== null && 'revoked' in data.me;
			if (!revoked) setPlacing(!ui.placing);
		}
	});

	addEventListener('scroll', schedule, { capture: true, passive: true });
	addEventListener('resize', schedule);
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible') refresh();
	});

	// The mock may build or change its DOM after load: anchors are resolved again when it does.
	let pending = 0;
	new MutationObserver(() => {
		clearTimeout(pending);
		pending = setTimeout(render, 300);
	}).observe(document.body ?? document.documentElement, {
		childList: true,
		subtree: true,
		characterData: true,
	});

	refresh().then(() => {
		if (focusId && data.comments.some((c) => c.id === focusId)) openComment(focusId);
	});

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
			latest: 'ultima',
			goLatest: "Vai all'ultima",
			notFound: 'non trovato su questa versione',
			confirmDelete: 'Eliminare il commento?',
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
			latest: 'latest',
			goLatest: 'Go to the latest',
			notFound: 'not found on this version',
			confirmDelete: 'Delete the comment?',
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
		};
	}

	function STYLE() {
		return `
:host { all: initial; }
* { box-sizing: border-box; font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1b1b1f; }
button, select, input, textarea { font: inherit; }
.layer, .chrome { position: fixed; inset: 0; pointer-events: none; }
.layer > *, .chrome > * { pointer-events: auto; }
.hover { position: fixed; display: none; pointer-events: none; outline: 2px solid #ff5a1f; outline-offset: 1px; background: rgb(255 90 31 / .06); border-radius: 2px; }
.pin { position: fixed; transform: translate(-50%, -100%); min-width: 26px; height: 26px; padding: 0 7px; border: 2px solid #fff; border-radius: 13px 13px 13px 2px; background: #ff5a1f; color: #fff; font-weight: 600; font-size: 12px; cursor: pointer; box-shadow: 0 2px 6px rgb(0 0 0 / .3); }
.pin.other { background: #fff; color: #ff5a1f; border-color: #ff5a1f; border-style: dashed; }
.pin.done { background: #8a8a93; }
.pin.active { outline: 3px solid rgb(255 90 31 / .35); }
.bar { position: fixed; right: 16px; bottom: 16px; display: flex; gap: 2px; padding: 4px; border-radius: 999px; background: #1b1b1f; box-shadow: 0 4px 16px rgb(0 0 0 / .25); }
.bar button { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 14px; border: 0; border-radius: 999px; background: transparent; color: #fff; cursor: pointer; }
.bar button:hover, .bar button.on { background: #3a3a42; }
.bar button.primary.on { background: #ff5a1f; }
.bar button:disabled { opacity: .5; cursor: default; }
.bar svg { width: 16px; height: 16px; color: #fff; }
.bar button * { color: #fff; }
.bar .count { min-width: 32px; justify-content: center; padding: 0 10px; font-weight: 600; }
.banner { position: fixed; left: 50%; top: 12px; transform: translateX(-50%); padding: 8px 14px; border-radius: 8px; background: #1b1b1f; color: #fff; box-shadow: 0 4px 16px rgb(0 0 0 / .2); max-width: calc(100vw - 32px); }
.banner, .banner * { color: #fff; }
.banner a { text-decoration: underline; }
.toast { position: fixed; left: 50%; bottom: 72px; transform: translateX(-50%); display: flex; gap: 12px; align-items: center; padding: 8px 14px; border-radius: 8px; background: #b42318; box-shadow: 0 4px 16px rgb(0 0 0 / .2); max-width: calc(100vw - 32px); }
.toast, .toast * { color: #fff; }
.panel { position: fixed; top: 0; right: 0; bottom: 0; width: min(360px, 100vw); display: flex; flex-direction: column; gap: 8px; padding: 16px 16px 72px; overflow-y: auto; background: #fff; border-left: 1px solid #e4e4e7; box-shadow: -8px 0 24px rgb(0 0 0 / .08); }
.panel header, .popover header { display: flex; align-items: center; gap: 6px; }
.panel header strong { flex: 1; font-size: 15px; }
.panel ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.panel h3 { margin: 8px 0 0; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: #6b6b75; }
.panel footer { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: auto; padding-top: 12px; border-top: 1px solid #e4e4e7; }
.item { display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; width: 100%; padding: 8px; border: 0; border-radius: 8px; background: transparent; text-align: left; cursor: pointer; }
.item:hover { background: #f4f4f5; }
.item .num { grid-row: span 2; }
.item .body { overflow: hidden; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; white-space: pre-wrap; }
li.done .item { opacity: .6; }
.num { display: inline-grid; place-items: center; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px; background: #ff5a1f; color: #fff; font-size: 11px; font-weight: 600; }
.badge { padding: 1px 6px; border-radius: 999px; background: #e7f6ec; color: #146c2e; font-size: 11px; }
.muted { color: #6b6b75; margin: 0; }
.popover { position: fixed; width: min(320px, calc(100vw - 16px)); display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: 10px; background: #fff; border: 1px solid #e4e4e7; box-shadow: 0 8px 28px rgb(0 0 0 / .18); }
.popover .grow { flex: 1; }
.thread { display: flex; flex-direction: column; gap: 10px; max-height: 50vh; overflow-y: auto; }
.message { display: flex; flex-direction: column; gap: 2px; }
.message + .message { padding-top: 10px; border-top: 1px solid #f0f0f2; }
.byline { display: flex; align-items: center; gap: 6px; }
.byline .muted { margin-left: auto; font-size: 12px; }
.gone { font-style: italic; }
.confirm { margin-right: auto; }
.reply { display: flex; gap: 6px; align-items: flex-end; }
.reply textarea { min-height: 34px; }
.reply .primary { height: 34px; padding: 0 12px; border: 0; border-radius: 6px; background: #1b1b1f; color: #fff; cursor: pointer; flex: none; }
.popover .text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.popover p { margin: 0; }
textarea, input.name { width: 100%; padding: 8px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; resize: vertical; }
textarea:focus, input.name:focus { outline: 2px solid rgb(255 90 31 / .4); border-color: #ff5a1f; }
.actions { display: flex; justify-content: flex-end; align-items: center; gap: 12px; margin-top: 4px; }
.actions .primary, .actions .danger { height: 30px; padding: 0 14px; border: 0; border-radius: 6px; background: #1b1b1f; color: #fff; cursor: pointer; }
.actions .danger { background: #b42318; }
.link { padding: 0; border: 0; background: none; color: #6b6b75; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
.link:hover { color: #1b1b1f; }
.close { text-decoration: none; font-size: 18px; line-height: 1; }
select { padding: 4px 6px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; }
@media (max-width: 480px) { .panel { width: 100vw; } }
`;
	}
})();
