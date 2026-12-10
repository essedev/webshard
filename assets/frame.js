// @ts-check
// The frame script of webshard: appended by the Worker to every HTML page of a mock, on the mock's
// own origin. It tells the review page around it which page and version are showing and, when
// comments are on, does the part that needs the mock's DOM: resolving anchors, drawing the pins,
// and picking the element a new comment points at. It never sees a key or the text of a comment:
// those stay in the review page, on another origin, out of reach of the mock's JavaScript.

(() => {
	/** @typedef {{ selector?: string, x?: number, y?: number, text?: string, tag?: string }} Anchor */
	// `same`: the thread was written on the files on show, so its CSS path alone finds the element.
	/** @typedef {{ id: string, n: number, anchor: Anchor, same: boolean, done: boolean }} Thread */

	const script = /** @type {HTMLScriptElement | null} */ (
		document.currentScript ?? document.querySelector('script[data-webshard-id]')
	);
	// Opened on its own, outside the review page, a mock is just a page.
	if (!script || window.parent === window) return;
	// On a proposal, the version is the one its files were made from.
	const version = Number(script.dataset.webshardVersion);
	const proposal = script.dataset.webshardProposal ? Number(script.dataset.webshardProposal) : null;
	const page = script.dataset.webshardPage ?? 'index.html';
	const app = script.dataset.webshardApp ?? '';
	const comments = script.dataset.webshardComments === '1';

	/** @param {string} type @param {Record<string, unknown>} [data] */
	const send = (type, data = {}) => window.parent.postMessage({ webshard: 1, type, ...data }, app);

	const announce = () =>
		send('ready', {
			version,
			proposal,
			page,
			path: location.pathname + location.search,
			title: document.title,
		});
	announce();
	// The review page's script can arrive after this page, when many load at once (a board): it
	// asks, and the page announces itself again.
	addEventListener('message', (e) => {
		if (e.source === window.parent && e.origin === app && e.data?.webshard === 1) {
			if (e.data.type === 'hello') announce();
		}
	});

	// With the focus inside the frame the review page does not see the keyboard: its two keys are
	// passed on, unless the reviewer is typing into the mock. Esc goes even with comments off: in a
	// board it is how the reviewer leaves the frame.
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') return send('key', { key: 'Escape' });
		const t = e.target;
		const typing =
			t instanceof HTMLElement &&
			(t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
		if (
			comments &&
			!typing &&
			e.key?.toLowerCase() === 'c' &&
			!e.metaKey &&
			!e.ctrlKey &&
			!e.altKey
		) {
			send('key', { key: 'c' });
		}
	});
	// A board asks, through the review page, what element of the page is under a point where
	// someone drew or commented: the selector and the text of the nearest element with words,
	// so an agent reads "on the Family card" instead of a circle. Comments on or off alike.
	addEventListener('message', (e) => {
		if (e.source !== window.parent || e.origin !== app || e.data?.webshard !== 1) return;
		if (e.data.type !== 'elementAt') return;
		/** @type {Element | null} */
		let el = document.elementFromPoint(Number(e.data.x), Number(e.data.y));
		if (el && el.tagName.toLowerCase() === 'webshard-pins') el = null;
		// Up to the nearest element that says something, never the whole page.
		for (let i = 0; el && i < 4 && !textOf(el); i++) el = el.parentElement;
		const page = !el || el === document.body || el === document.documentElement;
		send('element', {
			req: e.data.req,
			over: page || !el ? null : { selector: cssPath(el), text: textOf(el) },
		});
	});
	if (!comments) return;

	// State pushed by the review page.
	/** @type {Thread[]} */
	let threads = [];
	let placing = false;
	let active = '';
	/** @type {{ el: Element, anchor: Anchor } | null} */
	let draft = null;

	addEventListener('message', (e) => {
		if (e.source !== window.parent || e.origin !== app) return;
		const m = e.data;
		if (!m || m.webshard !== 1) return;
		if (m.type === 'threads') {
			threads = m.threads;
			active = m.active ?? '';
			if (!m.draft) draft = null;
			render();
		} else if (m.type === 'placing') {
			setPlacing(Boolean(m.on));
		} else if (m.type === 'focus') {
			const el = placed.get(m.id);
			if (!el) return send('missing', { id: m.id });
			const r = el.getBoundingClientRect();
			if (r.top < 0 || r.bottom > innerHeight) el.scrollIntoView({ block: 'center' });
			const at = pinPoint(m.id);
			if (at) send('open', { id: m.id, ...at });
		}
	});

	// Anchors. A comment points at an element (a CSS path, the offset inside its box, and the
	// start of its text). On the files it was written on the path is enough; on another version,
	// or on a proposal, the text must match too, or the comment stays in the list instead of being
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

	/** @param {Thread} t @returns {Element | null} */
	function resolve(t) {
		const a = t.anchor ?? {};
		/** @type {Element | null} */
		let el = null;
		try {
			el = a.selector ? document.querySelector(a.selector) : null;
		} catch {
			el = null;
		}
		if (el && host.contains(el)) el = null;
		if (t.same) return el;
		if (!a.text) return el;
		if (el && textOf(el) === a.text) return el;
		if (a.text.length < 3) return null;
		const tag = a.tag && /^[a-z][a-z0-9-]*$/.test(a.tag) ? a.tag : '*';
		for (const candidate of document.body.querySelectorAll(tag)) {
			if (!host.contains(candidate) && textOf(candidate) === a.text) return candidate;
		}
		return null;
	}

	// A pin has the shape of the mark: three round corners and a sharp one, bottom left, which sits
	// exactly on the point that was clicked; the rest of the pin grows up and to the right of it.
	// The pins live in a Shadow DOM, so the mock's CSS does not reach them and theirs does not
	// reach the mock.
	const host = document.createElement('webshard-pins');
	host.style.cssText =
		'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:block';
	const shadow = host.attachShadow({ mode: 'open' });
	const style = document.createElement('style');
	style.textContent = `
.pin { position: fixed; box-sizing: border-box; transform: translate(0, -100%); min-width: 26px; height: 26px; padding: 0 5px; border: 2px solid #fff; border-radius: 8px 8px 8px 0; background: #2f6bff; color: #fff; font: 600 12px/22px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; text-align: center; cursor: pointer; box-shadow: 0 2px 6px rgb(0 0 0 / .3); pointer-events: auto; }
.pin.other { background: #fff; color: #2f6bff; border-color: #2f6bff; border-style: dashed; }
.pin.done { background: #5a6577; }
.pin.active { outline: 3px solid rgb(47 107 255 / .35); }
.pin.draft { background: #0e1726; }
.hover { position: fixed; display: none; outline: 2px solid #2f6bff; outline-offset: 1px; background: rgb(47 107 255 / .06); border-radius: 2px; }`;
	const layer = document.createElement('div');
	const hover = document.createElement('div');
	hover.className = 'hover';
	shadow.append(style, layer, hover);
	(document.body ?? document.documentElement).appendChild(host);

	const cursor = document.createElement('style');
	cursor.textContent = '*{cursor:crosshair !important}';

	/** @type {Map<string, Element>} */
	let placed = new Map();

	function render() {
		placed = new Map();
		for (const t of threads) {
			const el = resolve(t);
			if (el) placed.set(t.id, el);
		}
		// The open thread goes with the answer, so the review page knows which request it answers.
		send('placed', { ids: [...placed.keys()], active });

		layer.replaceChildren(
			...threads
				.filter((t) => placed.has(t.id))
				.map((t) => {
					const pin = document.createElement('button');
					pin.className = `pin${t.same ? '' : ' other'}${t.done ? ' done' : ''}${
						t.id === active ? ' active' : ''
					}`;
					pin.dataset.id = t.id;
					pin.textContent = String(t.n);
					pin.addEventListener('click', (e) => {
						e.stopPropagation();
						const at = pinPoint(t.id);
						if (at) send('open', { id: t.id, ...at });
					});
					return pin;
				}),
			...(draft
				? [
						Object.assign(document.createElement('div'), {
							className: 'pin draft',
							textContent: '+',
						}),
					]
				: []),
		);
		position();
	}

	/** @param {string} id */
	function pinPoint(id) {
		const el = placed.get(id);
		const t = threads.find((x) => x.id === id);
		if (!el || !t) return null;
		return pointOn(el, t.anchor);
	}

	/** @param {Element} el @param {Anchor} anchor */
	function pointOn(el, anchor) {
		const r = el.getBoundingClientRect();
		return {
			x: r.left + (anchor.x ?? 0.5) * r.width,
			y: r.top + (anchor.y ?? 0.5) * r.height,
			visible: r.width > 0 || r.height > 0,
		};
	}

	// Pins follow their element; the review page is told where the open thread's pin went, so its
	// popover follows too.
	function position() {
		for (const pin of /** @type {NodeListOf<HTMLElement>} */ (layer.querySelectorAll('.pin'))) {
			const at = pin.dataset.id
				? pinPoint(pin.dataset.id)
				: draft && pointOn(draft.el, draft.anchor);
			if (!at) continue;
			pin.style.display = at.visible ? '' : 'none';
			pin.style.left = `${at.x}px`;
			pin.style.top = `${at.y}px`;
		}
		const at = active ? pinPoint(active) : draft && pointOn(draft.el, draft.anchor);
		if (at) send('moved', at);
	}

	let frame = 0;
	const schedule = () => {
		if (!frame) frame = requestAnimationFrame(() => ((frame = 0), position()));
	};
	addEventListener('scroll', schedule, { capture: true, passive: true });
	addEventListener('resize', schedule);

	// The mock may build or change its DOM after load: anchors are resolved again when it does.
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let pending;
	new MutationObserver(() => {
		clearTimeout(pending);
		pending = setTimeout(render, 300);
	}).observe(document.body ?? document.documentElement, {
		childList: true,
		subtree: true,
		characterData: true,
	});

	// Placing a comment: the next click on the page picks the element under the pointer instead of
	// reaching the mock.
	/** @param {boolean} on */
	function setPlacing(on) {
		placing = on;
		if (on) document.head.append(cursor);
		else {
			cursor.remove();
			hover.style.display = 'none';
		}
	}

	/** @param {Event} e */
	const fromPins = (e) => e.composedPath().includes(host);

	/** @param {MouseEvent} e */
	function target(e) {
		const el = document.elementFromPoint(e.clientX, e.clientY);
		return el && el !== host && !host.contains(el) ? el : null;
	}

	document.addEventListener(
		'mousemove',
		(e) => {
			if (!placing || fromPins(e)) return;
			const el = target(e);
			if (!el) {
				hover.style.display = 'none';
				return;
			}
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
				if (!placing || fromPins(e)) return;
				e.preventDefault();
				e.stopPropagation();
				if (type !== 'click') return;
				const m = /** @type {MouseEvent} */ (e);
				const el = target(m);
				if (!el) return;
				setPlacing(false);
				const anchor = anchorFor(el, m.clientX, m.clientY);
				draft = { el, anchor };
				render();
				send('anchor', { anchor, x: m.clientX, y: m.clientY });
			},
			true,
		);
	}
})();
