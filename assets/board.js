// @ts-check
// The board page of webshard, on the app origin: pages of shards laid out on one plane, read from
// `/_c/<id>/board`. Each frame is the shard's review page embedded (`?embed=1`, same origin), so
// comments, pins and proposals work inside it as on the shard's own link. The layout is composed
// through the API; here it is looked at, panned and zoomed, played in order, and used one frame at
// a time. Everything the API returns is set through textContent: titles and notes are user input.

(() => {
	/** @typedef {{ id: string, title: string, note: string | null, x: number, y: number, w: number, h: number }} Section */
	/**
	 * A frame as the server shows it to this reader. `title` is the composer's, or the shard's
	 * name with the page when it is not the entry. `proposal` is there only for the team: a guest
	 * never gets a proposal's frame. `src` is the embedded review page, absent for a removed shard
	 * (`gone`) or a discarded proposal; an accepted proposal shows the version it became.
	 * @typedef {{ id: string, title: string | null, name: string | null, page: string | null,
	 *   section: string | null, x: number, y: number, w: number, h: number,
	 *   proposal: { n: number, by: string, message: string | null, conflict: boolean } | null,
	 *   version: number | null, latest: number | null, pinned: boolean, src: string | null,
	 *   state: 'ok' | 'gone' | 'accepted' | 'discarded', link: string | null }} Frame
	 */
	/** @typedef {{ id: string, text: string, by: string | null, near: string | null, x: number, y: number, w: number }} Note */
	/** @typedef {{ from: string, to: string, kind: 'link' | 'fork' }} Arrow */
	/**
	 * @typedef {{ id: string, title: string, rev: number, by: string, updatedAt: string,
	 *   sections: Section[], frames: Frame[], notes: Note[], arrows: Arrow[], order: string[],
	 *   me: { name: string, team: boolean } | null }} Board
	 */
	/** @typedef {{ x0: number, y0: number, x1: number, y1: number }} Rect */
	/** Room kept free around a fitted rectangle, in screen pixels. @typedef {{ t: number, r: number, b: number, l: number }} Pads */
	/**
	 * A frame on the plane. Its element stays while the frame exists, because moving or rebuilding
	 * an iframe reloads the page inside it.
	 * @typedef {{ el: HTMLElement, head: HTMLElement, body: HTMLElement, ph: HTMLElement,
	 *   shield: HTMLElement, iframe: HTMLIFrameElement | null, src: string | null }} FrameView
	 */

	const main = document.getElementById('board');
	if (!main) return;
	const boardId = main.dataset.id ?? '';
	const italian = /^it\b/i.test(navigator.language);
	const T = italian ? IT() : EN();
	document.documentElement.lang = italian ? 'it' : 'en';

	// The limits of the plane (docs/features/BOARDS.md): zoom from 10% to 200%, frames as previews
	// under 35%, at most 8 review pages loaded at once, and a press that moves less than 6 px is a
	// click.
	const MIN_Z = 0.1;
	const MAX_Z = 2;
	const PREVIEW_BELOW = 0.35;
	const LIVE_MAX = 8;
	const SLOP = 6;
	const STEP_MS = 2000;
	// A fit never enlarges past 100%: a small board or a phone frame stays at its own size.
	const FIT_MAX = 1;
	/** @type {Pads} */
	const BOARD_PADS = { t: 72, r: 32, b: 32, l: 32 };
	/** @type {Pads} */
	const FRAME_PADS = { t: 64, r: 24, b: 24, l: 24 };
	// In use, the line under the bar sits above the frame's own head.
	/** @type {Pads} */
	const USE_PADS = { t: 104, r: 24, b: 24, l: 24 };
	// A frame that would fit the screen under 50% cannot be used in place: a desktop page on a phone
	// fits at a quarter, where its buttons are a few pixels wide. It opens full screen instead.
	const USABLE = 0.5;
	// On a narrow screen the first view shows the first section across the width, never under 25%,
	// where the labels of the frames still read.
	const FIRST_MIN = 0.25;
	const narrow = matchMedia('(max-width: 640px)');
	// "Esc" means something only where there is a keyboard to press it.
	const keyboard = matchMedia('(hover: hover) and (pointer: fine)');
	const touch = matchMedia('(pointer: coarse)');
	const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

	/** The member's key, set by an invite on the review or management page, if this browser has one. */
	const memberKey = () => {
		try {
			return localStorage.getItem('webshard:member');
		} catch {
			return null;
		}
	};

	/** @type {Board | null} */
	let board = null;
	/** @type {'loading' | 'ready' | 'gone' | 'missing' | 'error'} */
	let status = 'loading';
	const view = { x: 0, y: 0, z: 1 };
	const ui = {
		// The frame whose page receives input (in place or full screen), and the frame the playback
		// is on.
		using: '',
		sheet: '',
		step: '',
		playing: false,
		/** @type {ReturnType<typeof setTimeout> | undefined} */
		timer: undefined,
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

	/** Replaces an element's children, skipping the empty ones. @param {Element} el @param {(Node | string | null | false | undefined)[]} children */
	function fill(el, ...children) {
		el.replaceChildren(...children.filter((c) => c !== null && c !== undefined && c !== false));
	}

	const SVG = 'http://www.w3.org/2000/svg';
	/** @param {string} tag @param {Record<string, string>} [attrs] */
	function svg(tag, attrs = {}) {
		const el = document.createElementNS(SVG, tag);
		for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
		return el;
	}

	/** An icon from fixed markup, never user input. @param {string} paths */
	function icon(paths) {
		const el = svg('svg', {
			viewBox: '0 0 24 24',
			'aria-hidden': 'true',
			fill: 'none',
			stroke: 'currentColor',
			'stroke-width': '2',
			'stroke-linecap': 'round',
			'stroke-linejoin': 'round',
		});
		el.innerHTML = paths;
		return el;
	}
	// The icons of the board: Lucide 1.80.0 (ISC, assets/lucide-LICENSE.txt), on its 24px grid.
	// Play and stop are filled: an empty square next to "Ferma" reads as an unticked checkbox.
	const PLAY =
		'<path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z" fill="currentColor"/>';
	const STOP = '<rect width="18" height="18" x="3" y="3" rx="2" fill="currentColor"/>';
	const OPEN =
		'<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>';
	const MANAGE =
		'<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>';
	const MINUS = '<path d="M5 12h14"/>';
	const PLUS = '<path d="M5 12h14"/><path d="M12 5v14"/>';

	// The webshard mark: a tile with three round corners and a sharp one in the brand color.
	function MARK() {
		const el = svg('svg', { viewBox: '0 0 64 64', 'aria-hidden': 'true' });
		el.innerHTML =
			'<path d="M8 56V22a14 14 0 0 1 14-14h20a14 14 0 0 1 14 14v20a14 14 0 0 1-14 14Z" fill="currentColor"/>' +
			'<path d="M8 56V38l18 18Z" fill="#2f6bff"/>';
		return el;
	}

	// The page. The bar and the overlays live in `.chrome`, review.css's layer over the page; the
	// plane is underneath, a viewport that clips and a world moved and scaled as one.
	const titleEl = h('strong', {});
	const composedEl = h('span', { class: 'composed' });
	const playIcon = icon(PLAY);
	const playLabel = h('span', { class: 'label' }, T.play);
	const playButton = h(
		'button',
		{
			type: 'button',
			class: 'play',
			hidden: true,
			onclick: () => (ui.playing ? stopPlay() : play()),
		},
		playIcon,
		playLabel,
	);
	const zoomLabel = h('output', { class: 'pct' });
	const bar = h(
		'div',
		{ class: 'bar' },
		h('span', { class: 'mark', title: 'webshard' }, MARK()),
		h('div', { class: 'where' }, titleEl, h('span', { class: 'chip kind' }, T.board), composedEl),
		h('span', { class: 'grow' }),
		playButton,
		h(
			'span',
			{ class: 'zoom', role: 'group', 'aria-label': T.zoom },
			h(
				'button',
				{ type: 'button', 'aria-label': T.zoomOut, onclick: () => zoomStep(0.8) },
				icon(MINUS),
			),
			zoomLabel,
			h(
				'button',
				{ type: 'button', 'aria-label': T.zoomIn, onclick: () => zoomStep(1.25) },
				icon(PLUS),
			),
		),
		h(
			'button',
			{
				type: 'button',
				class: 'fit',
				title: T.fitHint,
				onclick: () => {
					stopPlay();
					leave();
					fitBoard(true);
				},
			},
			T.fit,
		),
		// The team manages the board on the management page; a guest has nothing there.
		h(
			'a',
			{
				class: 'manage',
				href: `/_app/#/b/${encodeURIComponent(boardId)}`,
				hidden: true,
				title: T.manageHint,
				'aria-label': T.manage,
			},
			icon(MANAGE),
			h('span', { class: 'label' }, T.manage),
		),
	);
	const manageLink = /** @type {HTMLElement} */ (bar.querySelector('.manage'));
	const usingTitle = h('b', {});
	const usingEsc = h('span', { class: 'esc' }, T.usingAfter);
	const usingLine = h(
		'div',
		{ class: 'inuse', hidden: true, role: 'status' },
		h('span', { class: 'txt' }, T.usingBefore, usingTitle, usingEsc),
		h('button', { type: 'button', class: 'btn', onclick: () => leave() }, T.leave),
	);
	const mapBoxes = h('div', {});
	const mapView = h('div', { class: 'mapview' });
	const minimap = h('div', { class: 'minimap', hidden: true, title: T.minimap }, mapBoxes, mapView);
	const message = h('div', { class: 'message', role: 'status' });
	const toast = h('div', { class: 'toast', role: 'alert', hidden: true });
	const hint = h('div', { class: 'gesture', hidden: true, 'aria-hidden': 'true' }, T.hint);
	// A frame too wide for this screen, full screen: its review page at the screen's width.
	const sheetTitle = h('strong', {});
	const sheetBody = h('div', { class: 'sbody' });
	const sheet = h(
		'div',
		{ class: 'sheet', hidden: true, role: 'dialog', 'aria-modal': 'true' },
		h(
			'div',
			{ class: 'sbar' },
			h('span', { class: 'where' }, sheetTitle),
			h('button', { type: 'button', class: 'btn', onclick: () => closeSheet() }, T.close),
		),
		sheetBody,
	);
	const chrome = h(
		'div',
		{ class: 'chrome board' },
		bar,
		usingLine,
		minimap,
		message,
		toast,
		hint,
		sheet,
	);

	const plane = h('div', { class: 'plane', tabindex: '-1' });
	const world = h('div', { class: 'world' });
	const sectionLayer = h('div', { class: 'layer' });
	const arrowLayer = svg('svg', {
		class: 'arrows',
		width: '1',
		height: '1',
		'aria-hidden': 'true',
	});
	const frameLayer = h('div', { class: 'layer' });
	const noteLayer = h('div', { class: 'layer' });
	world.append(sectionLayer, arrowLayer, frameLayer, noteLayer);
	plane.append(world);
	main.append(plane, chrome);

	// Reading the board. A member's key shows the proposals it holds; anyone else gets none. A
	// board that changes is read again whole; the view stays where it was.
	async function load() {
		/** @type {Record<string, string>} */
		const headers = {};
		const key = memberKey();
		if (key) headers['X-Webshard-Key'] = key;
		/** @type {Response} */
		let res;
		try {
			res = await fetch(`/_c/${boardId}/board`, { headers, cache: 'no-store' });
		} catch {
			return failed(T.offline, '');
		}
		if (res.status === 404) {
			// A board removed while open keeps its room: restoring it says "changed" there, and the
			// page comes back without a reload.
			status = board || status === 'gone' ? 'gone' : 'missing';
			board = null;
			return renderAll();
		}
		/** @type {any} */
		let next = null;
		try {
			next = await res.json();
		} catch {
			next = null;
		}
		if (!res.ok || !next) {
			const raw = next && typeof next.error === 'string' ? next.error : `HTTP ${res.status}`;
			return failed(explain(raw), raw);
		}
		const fresh = board === null;
		board = /** @type {Board} */ (next);
		status = 'ready';
		toast.hidden = true;
		renderAll();
		if (fresh) {
			firstView();
			syncLive();
		}
		if (!socket) listen();
	}

	/**
	 * A server error in words a reader understands. The server writes in English for the CLI and
	 * agents; the page shows its own sentence and keeps the original for a details line.
	 * @param {string} raw
	 */
	function explain(raw) {
		const s = raw.toLowerCase();
		/** @type {[RegExp, string][]} */
		const known = [
			[/invite.*(used|expired)|(used|expired).*invite/, T.errInvite],
			[/too many/, T.errTooMany],
			[/already (accepted|discarded|decided)/, T.errDecided],
			[/conflict markers/, T.errMarkers],
			[/conflicts? with version/, T.errConflict],
			[/behind/, T.errBehind],
			[/not found|removed|no such/, T.errMissing],
		];
		return known.find(([re]) => re.test(s))?.[1] ?? T.errGeneric;
	}

	// Why the first read failed, in the words shown under the error, and the server's own text.
	let errorWhy = '';
	let errorRaw = '';
	/** @param {string} why @param {string} raw */
	function failed(why, raw) {
		// With a board on screen a failed read is a note, not a page of error: what is shown stays.
		if (board) {
			toast.replaceChildren(h('span', { title: raw || null }, T.refreshFailed(why)));
			toast.hidden = false;
			return;
		}
		status = 'error';
		errorWhy = why;
		errorRaw = raw;
		renderAll();
	}

	// Live updates: the board's room says "changed" and the page reads again, also after the board
	// was removed, so a restore shows it again. A dropped connection retries with a growing pause;
	// the tab coming back to the foreground reads anyway.
	let backoff = 1000;
	/** @type {WebSocket | null} */
	let socket = null;
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let soon;
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let retry;
	function listen() {
		clearTimeout(retry);
		if (socket || (status !== 'ready' && status !== 'gone')) return;
		const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/_c/${boardId}/live`);
		socket = ws;
		ws.addEventListener('open', () => (backoff = 1000));
		ws.addEventListener('message', () => {
			clearTimeout(soon);
			soon = setTimeout(load, 150);
		});
		ws.addEventListener('close', () => {
			if (socket !== ws) return;
			socket = null;
			retry = setTimeout(listen, backoff);
			backoff = Math.min(backoff * 2, 30000);
		});
	}
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible' && (status === 'ready' || status === 'gone')) {
			load();
		}
	});

	// Rendering. Sections, arrows and notes are rebuilt on every read; frames are kept by id.
	function renderAll() {
		chrome.classList.toggle('idle', status !== 'ready');
		renderMessage();
		if (!board || status !== 'ready') {
			stopPlay();
			leave();
			closeSheet();
			for (const v of views.values()) v.el.remove();
			views.clear();
			sectionLayer.replaceChildren();
			arrowLayer.replaceChildren();
			noteLayer.replaceChildren();
			minimap.hidden = true;
			playButton.hidden = true;
			manageLink.hidden = true;
			titleEl.textContent = '';
			composedEl.textContent = '';
			return;
		}
		renderBar();
		renderSections();
		renderFrames();
		renderArrows();
		renderNotes();
		renderMinimap();
		applyView();
	}

	function renderMessage() {
		const texts = {
			loading: [T.loading],
			missing: [T.missingTitle, T.missingBody],
			gone: [T.goneTitle, T.goneBody],
			error: [T.errorTitle, errorWhy],
			ready: board && board.frames.length === 0 ? [T.emptyTitle, T.emptyBody] : [],
		}[status];
		message.hidden = texts.length === 0;
		fill(
			message,
			texts[0] ? h('strong', {}, texts[0]) : null,
			texts[1] ? h('p', {}, texts[1]) : null,
			// The server's own words only when no sentence of ours says what happened.
			status === 'error' && errorRaw && errorWhy === T.errGeneric
				? h('small', { class: 'raw' }, errorRaw)
				: null,
			status === 'error'
				? h(
						'button',
						{
							type: 'button',
							class: 'btn',
							onclick: () => {
								status = 'loading';
								renderAll();
								load();
							},
						},
						T.retry,
					)
				: null,
		);
	}

	function renderBar() {
		if (!board) return;
		titleEl.textContent = board.title;
		titleEl.title = board.title;
		document.title = board.title;
		composedEl.textContent = T.composedBy(person(board.by), ago(board.updatedAt));
		composedEl.title = new Date(board.updatedAt).toLocaleString(undefined, {
			dateStyle: 'full',
			timeStyle: 'short',
		});
		playButton.hidden = board.order.length === 0;
		manageLink.hidden = !board.me?.team;
		renderPlay();
	}

	/**
	 * Who did something, for a sentence: the owner without a name is "the owner", never the raw
	 * "owner" the server keeps.
	 * @param {string} by
	 * @returns {{ name: string, owner: boolean }}
	 */
	const person = (by) => ({ name: by === 'owner' ? T.owner : by, owner: by === 'owner' });
	// "2 hours ago" stays true while the page is open.
	setInterval(() => status === 'ready' && renderBar(), 60000);

	function renderPlay() {
		playIcon.innerHTML = ui.playing ? STOP : PLAY;
		playLabel.textContent = ui.playing ? T.stop : T.play;
		// The label is hidden on a phone, where the button is the icon alone.
		playButton.setAttribute('aria-label', ui.playing ? T.stop : T.play);
		playButton.setAttribute('aria-pressed', String(ui.playing));
	}

	const rtf = new Intl.RelativeTimeFormat(italian ? 'it' : 'en', { numeric: 'auto' });
	/** @param {string} iso */
	function ago(iso) {
		const s = (Date.parse(iso) - Date.now()) / 1000;
		if (!Number.isFinite(s)) return '';
		if (Math.abs(s) < 45) return T.justNow;
		/** @type {[Intl.RelativeTimeFormatUnit, number][]} */
		const units = [
			['minute', 60],
			['hour', 3600],
			['day', 86400],
			['month', 2592000],
			['year', 31536000],
		];
		let unit = units[0];
		for (const u of units) if (Math.abs(s) >= u[1]) unit = u;
		return rtf.format(Math.round(s / unit[1]), unit[0]);
	}

	/** @param {HTMLElement | SVGElement} el @param {number} x @param {number} y @param {number} [w] @param {number} [hgt] */
	function place(el, x, y, w, hgt) {
		el.style.left = `${x}px`;
		el.style.top = `${y}px`;
		if (w !== undefined) el.style.width = `${w}px`;
		if (hgt !== undefined) el.style.height = `${hgt}px`;
	}

	function renderSections() {
		if (!board) return;
		sectionLayer.replaceChildren(
			...board.sections.map((s) => {
				const el = h(
					'section',
					{ class: 'sec' },
					s.title || s.note
						? h('h2', {}, h('span', {}, s.title), s.note ? h('small', {}, s.note) : null)
						: null,
				);
				place(el, s.x, s.y, s.w, s.h);
				return el;
			}),
		);
	}

	function renderNotes() {
		if (!board) return;
		noteLayer.replaceChildren(
			...(board.notes ?? []).map((n) => {
				const el = h(
					'aside',
					{ class: 'sticky' },
					n.by ? h('b', {}, n.by === 'owner' ? T.ownerLabel : n.by) : null,
					h('p', {}, n.text),
				);
				place(el, n.x, n.y, n.w);
				return el;
			}),
		);
	}

	/** @param {string} id */
	const frameById = (id) => board?.frames.find((f) => f.id === id) ?? null;

	/**
	 * A frame's title before it is told apart from the others. Without a composer's title the
	 * server names a proposal's frame after the shard; the team knows it as somebody's proposal.
	 * @param {Frame} f
	 */
	function baseTitle(f) {
		const p = f.proposal;
		const t = f.title;
		if (p && (t === null || (f.name !== null && (t === f.name || t.startsWith(`${f.name} · `))))) {
			const page = t !== null && f.name !== null && t !== f.name ? t.slice(f.name.length) : '';
			return T.proposalTitle(p.n, person(p.by)) + page;
		}
		return t ?? (f.state === 'gone' ? T.goneFrameTitle : T.untitled);
	}

	// The name each frame goes by in the line under the bar, the full screen view and the labels
	// for assistive technology: two frames with the same title (one page at two widths, two
	// versions) add what differs, so "You are using" always says which one.
	/** @type {Map<string, string>} */
	let labels = new Map();
	function nameFrames() {
		labels = new Map();
		if (!board) return;
		/** @type {Map<string, Frame[]>} */
		const groups = new Map();
		for (const f of board.frames) {
			const t = baseTitle(f);
			groups.set(t, [...(groups.get(t) ?? []), f]);
		}
		for (const [t, group] of groups) {
			if (group.length === 1) {
				labels.set(group[0].id, t);
				continue;
			}
			/** @param {(f: Frame) => string} key */
			const differ = (key) => new Set(group.map(key)).size > 1;
			/** @param {Frame} f */
			const version = (f) => (f.pinned && f.version !== null ? `v${f.version}` : T.latest);
			const byWidth = differ((f) => String(f.w));
			const byVersion = differ(version);
			const named = group.map((f) => {
				const parts = [byWidth ? T.px(f.w) : '', byVersion ? version(f) : ''].filter(Boolean);
				return parts.length ? `${t} (${parts.join(', ')})` : t;
			});
			// Still the same: the place on the board is all that tells them apart.
			const twice = named.filter((n, i) => named.indexOf(n) !== i);
			group.forEach((f, i) => {
				const n = named[i];
				labels.set(
					f.id,
					twice.includes(n) ? `${n} ${named.slice(0, i + 1).filter((x) => x === n).length}` : n,
				);
			});
		}
	}
	/** @param {Frame} f */
	const frameTitle = (f) => labels.get(f.id) ?? baseTitle(f);

	/**
	 * Why a proposal cannot be accepted yet, for its chip and its placeholder. The review page in
	 * the frame says it in full, with the version, once it is loaded.
	 * @param {Frame} f
	 */
	const conflictText = (f) =>
		f.proposal?.conflict ? T.conflict(person(f.proposal.by), f.latest) : '';

	/** @type {Map<string, FrameView>} */
	const views = new Map();

	function renderFrames() {
		if (!board) return;
		nameFrames();
		const ids = new Set(board.frames.map((f) => f.id));
		for (const [id, v] of views) {
			if (!ids.has(id)) {
				v.el.remove();
				views.delete(id);
			}
		}
		for (const f of board.frames) {
			let v = views.get(f.id);
			if (!v) {
				v = makeFrame(f.id);
				views.set(f.id, v);
				frameLayer.append(v.el);
			}
			updateFrame(v, f);
		}
		const using = ui.using ? frameById(ui.using) : null;
		if (ui.using && !using?.src) leave();
		else if (using) showUsing(using);
		const shown = ui.sheet ? frameById(ui.sheet) : null;
		if (ui.sheet && !shown?.src) closeSheet();
		else if (shown) sheetTitle.textContent = frameTitle(shown);
	}

	/** @param {string} id @returns {FrameView} */
	function makeFrame(id) {
		const head = h('div', { class: 'fhead' });
		const ph = h('div', { class: 'ph' });
		const shield = h('button', { type: 'button', class: 'shield' });
		const body = h('div', { class: 'fbody' }, ph, shield);
		const el = h('div', { class: 'frm' }, head, body);
		el.dataset.frame = id;
		return { el, head, body, ph, shield, iframe: null, src: null };
	}

	/** The chips after a frame's title: what it shows and, for a proposal, where it stands. @param {Frame} f */
	function chips(f) {
		const p = f.proposal;
		if (p) {
			if (f.state === 'accepted') {
				return [h('span', { class: 'chip ok' }, T.acceptedAs(f.version))];
			}
			if (f.state === 'discarded') return [h('span', { class: 'chip' }, T.discarded)];
			const why = conflictText(f);
			return [
				h('span', { class: 'chip prop' }, T.proposal),
				why ? h('span', { class: 'chip conflict', title: why }, T.conflictChip) : null,
			];
		}
		if (f.pinned && f.version !== null) return [h('span', { class: 'chip' }, `v${f.version}`)];
		return f.state === 'ok' ? [h('span', { class: 'fmeta' }, T.latest)] : [];
	}

	/** @param {FrameView} v @param {Frame} f */
	function updateFrame(v, f) {
		place(v.el, f.x, f.y, f.w, f.h);
		const step = board ? board.order.indexOf(f.id) : -1;
		const title = baseTitle(f);
		const label = frameTitle(f);
		v.el.classList.toggle('using', ui.using === f.id);
		v.el.classList.toggle('off', !f.src);
		fill(
			v.head,
			step >= 0
				? h('span', { class: `step${ui.step === f.id ? ' on' : ''}` }, String(step + 1))
				: null,
			h('b', { class: 'ftitle', title: label }, title),
			...chips(f),
			h('span', { class: 'fmeta' }, T.px(f.w)),
			h('span', { class: 'pv' }, T.preview),
			f.link
				? h(
						'a',
						{
							class: 'open',
							href: f.link,
							target: '_blank',
							rel: 'noopener',
							title: T.openHint,
							'aria-label': T.openLabel(label),
						},
						h('span', {}, T.open),
						icon(OPEN),
					)
				: null,
		);
		const why =
			f.state === 'gone'
				? T.goneFrameBody
				: f.state === 'discarded'
					? T.discardedBody
					: conflictText(f);
		fill(v.ph, h('strong', {}, title), why ? h('p', {}, why) : null);
		v.shield.setAttribute('aria-label', f.src ? T.useLabel(label) : T.nearLabel(label));
		v.shield.dataset.near = T.clickNear;
		v.shield.dataset.use = f.src ? T.clickUse : T.clickNear;
		if (v.src !== f.src) {
			unmount(v);
			v.src = f.src;
		}
		if (v.iframe) v.iframe.title = label;
	}

	/** @param {FrameView} v */
	function mount(v) {
		if (v.iframe || !v.src) return;
		const iframe = document.createElement('iframe');
		iframe.title = v.head.querySelector('.ftitle')?.getAttribute('title') ?? '';
		iframe.setAttribute('allow', 'clipboard-write; fullscreen');
		iframe.src = v.src;
		v.body.prepend(iframe);
		v.iframe = iframe;
		v.el.classList.add('live');
	}

	/** @param {FrameView} v */
	function unmount(v) {
		v.iframe?.remove();
		v.iframe = null;
		v.el.classList.remove('live');
	}

	// Which review pages are loaded: the frame in use, then the frames in or near the view by
	// their distance from its middle, at most eight. A frame panned a little out of sight keeps its
	// page until the room is needed for a nearer one; a placeholder with its title stays meanwhile.
	function syncLive() {
		if (!board || status !== 'ready') return;
		const r = visibleRect();
		const mx = (r.x1 - r.x0) / 2;
		const my = (r.y1 - r.y0) / 2;
		/** @type {Rect} */
		const near = { x0: r.x0 - mx, y0: r.y0 - my, x1: r.x1 + mx, y1: r.y1 + my };
		const cx = r.x0 + mx;
		const cy = r.y0 + my;
		const ranked = [];
		for (const f of board.frames) {
			const v = views.get(f.id);
			if (!v || !f.src) continue;
			const using = f.id === ui.using;
			const wanted = using || (view.z >= MIN_Z && overlaps(frameRect(f), near));
			if (!wanted && !v.iframe) continue;
			const dx = Math.max(f.x - cx, 0, cx - (f.x + f.w));
			const dy = Math.max(f.y - cy, 0, cy - (f.y + f.h));
			ranked.push({ v, wanted, rank: using ? 0 : wanted ? 1 : 2, d: Math.hypot(dx, dy) });
		}
		ranked.sort((a, b) => a.rank - b.rank || a.d - b.d);
		ranked.forEach((x, i) => {
			if (i >= LIVE_MAX) unmount(x.v);
			else if (x.wanted) mount(x.v);
		});
	}
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let syncTimer;
	const scheduleSync = () => {
		clearTimeout(syncTimer);
		syncTimer = setTimeout(syncLive, 150);
	};

	/** @param {Rect} a @param {Rect} b */
	const overlaps = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
	/** @param {Frame} f @returns {Rect} */
	const frameRect = (f) => ({ x0: f.x, y0: f.y, x1: f.x + f.w, y1: f.y + f.h });

	// Arrows: a link from one page to another, solid; a proposal of a version, dashed and blue.
	// Their stroke, and the heads that follow it, keep a readable width when zoomed out.
	function renderArrows() {
		if (!board) return;
		const marker = (/** @type {string} */ kind) => {
			const m = svg('marker', {
				id: `arrow-${kind}`,
				viewBox: '0 0 10 10',
				refX: '6',
				refY: '5',
				markerWidth: '4',
				markerHeight: '4',
				markerUnits: 'strokeWidth',
				orient: 'auto',
			});
			m.append(svg('path', { d: 'M0 0L10 5L0 10z', class: `tip ${kind}` }));
			return m;
		};
		const defs = svg('defs');
		defs.append(marker('link'), marker('fork'));
		/** @type {Element[]} */
		const paths = [];
		for (const a of board.arrows) {
			const from = frameById(a.from);
			const to = frameById(a.to);
			if (!from || !to) continue;
			const kind = a.kind === 'fork' ? 'fork' : 'link';
			paths.push(
				svg('path', {
					d: arrowPath(from, to),
					class: `line ${kind}`,
					'marker-end': `url(#arrow-${kind})`,
				}),
			);
		}
		arrowLayer.replaceChildren(defs, ...paths);
	}

	/** @param {Frame} f @param {Frame} t */
	function arrowPath(f, t) {
		const gap = 20;
		if (t.x >= f.x + f.w || t.x + t.w <= f.x) {
			const right = t.x >= f.x + f.w;
			// A link back, from the second page to the first, runs lower: two arrows, not one line.
			const mid = Math.min(f.h, t.h) * (right ? 0.42 : 0.58);
			const sx = right ? f.x + f.w + gap : f.x - gap;
			const ex = right ? t.x - gap : t.x + t.w + gap;
			const sy = f.y + mid;
			const ey = t.y + mid;
			const c = Math.max(40, Math.abs(ex - sx) / 2) * (right ? 1 : -1);
			return `M${sx} ${sy}C${sx + c} ${sy} ${ex - c} ${ey} ${ex} ${ey}`;
		}
		const down = t.y >= f.y + f.h;
		const sx = f.x + f.w / 2;
		const ex = t.x + t.w / 2;
		const sy = down ? f.y + f.h + gap : f.y - gap;
		const ey = down ? t.y - gap : t.y + t.h + gap;
		const c = Math.max(40, Math.abs(ey - sy) / 2) * (down ? 1 : -1);
		return `M${sx} ${sy}C${sx} ${sy + c} ${ex} ${ey - c} ${ex} ${ey}`;
	}

	// The view. World coordinates are the server's pixels; the plane shows them translated and
	// scaled. Labels scale against the world, capped, so they stay readable from far away.
	function applyView() {
		world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
		const inv = clamp(0.7 / view.z, 1, 4);
		world.style.setProperty('--inv', String(inv));
		// Under 17.5% the labels stop growing against the world; the head's link grows on, so a
		// finger can still hit it.
		world.style.setProperty('--tap', String(Math.max(1, 0.7 / (inv * view.z))));
		world.style.setProperty('--unz', String(1 / view.z));
		plane.classList.toggle('preview', view.z < PREVIEW_BELOW);
		zoomLabel.textContent = `${Math.round(view.z * 100)}%`;
		placeMapView();
		scheduleSync();
	}

	/** @param {number} v @param {number} lo @param {number} hi */
	const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

	/** The part of the world on screen. @returns {Rect} */
	function visibleRect() {
		const x0 = -view.x / view.z;
		const y0 = -view.y / view.z;
		return { x0, y0, x1: x0 + plane.clientWidth / view.z, y1: y0 + plane.clientHeight / view.z };
	}

	/** Everything on the board, notes as tall as they are drawn. @returns {Rect} */
	function boardBounds() {
		/** @type {Rect[]} */
		const rects = [];
		if (board) {
			for (const s of board.sections)
				rects.push({ x0: s.x, y0: s.y, x1: s.x + s.w, y1: s.y + s.h });
			for (const f of board.frames) rects.push(frameRect(f));
			const drawn = noteLayer.children;
			(board.notes ?? []).forEach((n, i) => {
				const hgt = /** @type {HTMLElement | undefined} */ (drawn[i])?.offsetHeight ?? 160;
				rects.push({ x0: n.x, y0: n.y, x1: n.x + n.w, y1: n.y + hgt });
			});
		}
		if (rects.length === 0) return { x0: 0, y0: 0, x1: 1000, y1: 600 };
		return {
			x0: Math.min(...rects.map((r) => r.x0)),
			y0: Math.min(...rects.map((r) => r.y0)),
			x1: Math.max(...rects.map((r) => r.x1)),
			y1: Math.max(...rects.map((r) => r.y1)),
		};
	}

	/** The zoom that fits a rectangle in the plane. @param {Rect} r @param {Pads} pads */
	function fitZoom(r, pads) {
		const aw = Math.max(40, plane.clientWidth - pads.l - pads.r);
		const ah = Math.max(40, plane.clientHeight - pads.t - pads.b);
		const w = Math.max(1, r.x1 - r.x0);
		const hgt = Math.max(1, r.y1 - r.y0);
		return { aw, ah, w, hgt, z: clamp(Math.min(aw / w, ah / hgt, FIT_MAX), MIN_Z, MAX_Z) };
	}

	/** @param {Rect} r @param {Pads} pads @param {boolean} animate */
	function fitRect(r, pads, animate) {
		const { aw, ah, w, hgt, z } = fitZoom(r, pads);
		go(
			{
				z,
				x: pads.l + (aw - w * z) / 2 - r.x0 * z,
				y: pads.t + (ah - hgt * z) / 2 - r.y0 * z,
			},
			animate,
		);
	}

	/** @param {boolean} animate */
	const fitBoard = (animate) => fitRect(boardBounds(), BOARD_PADS, animate);

	// The first view. A wide screen sees the whole board; a phone would see it at 10%, so it gets
	// the first section across its width instead, from the section's left edge when even that
	// would be too small to read, and a word on how to move.
	function firstView() {
		const s = board?.sections[0];
		if (!narrow.matches || !s) fitBoard(false);
		else {
			const pads = { t: 56, r: 16, b: 16, l: 16 };
			const aw = Math.max(40, plane.clientWidth - pads.l - pads.r);
			const z = clamp(aw / s.w, FIRST_MIN, FIT_MAX);
			const x = s.w * z <= aw ? pads.l + (aw - s.w * z) / 2 - s.x * z : pads.l - s.x * z;
			go({ z, x, y: pads.t - s.y * z }, false);
		}
		showHint();
	}

	// The hint on a touch screen, once per browser: it fades by itself or at the first touch.
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let hintTimer;
	function showHint() {
		if (!touch.matches) return;
		try {
			if (localStorage.getItem('webshard:board-hint')) return;
			localStorage.setItem('webshard:board-hint', '1');
		} catch {
			// Without storage the hint shows on every visit, which is better than never.
		}
		hint.hidden = false;
		requestAnimationFrame(() => hint.classList.add('on'));
		hintTimer = setTimeout(hideHint, 4000);
	}
	function hideHint() {
		clearTimeout(hintTimer);
		if (hint.hidden) return;
		hint.classList.remove('on');
		setTimeout(() => (hint.hidden = true), reducedMotion.matches ? 0 : 400);
	}

	let anim = 0;
	/** @param {{ x: number, y: number, z: number }} target @param {boolean} animate */
	function go(target, animate) {
		cancelAnimationFrame(anim);
		if (!animate || reducedMotion.matches) {
			Object.assign(view, target);
			return applyView();
		}
		const from = { ...view };
		const start = performance.now();
		/** @param {number} now */
		const tick = (now) => {
			const t = Math.min(1, (now - start) / 420);
			const e = 1 - Math.pow(1 - t, 3);
			view.x = from.x + (target.x - from.x) * e;
			view.y = from.y + (target.y - from.y) * e;
			view.z = from.z + (target.z - from.z) * e;
			applyView();
			if (t < 1) anim = requestAnimationFrame(tick);
		};
		anim = requestAnimationFrame(tick);
	}

	/** Zooms by a factor around a point of the plane. @param {number} factor @param {number} px @param {number} py */
	function zoomAt(factor, px, py) {
		cancelAnimationFrame(anim);
		const z = clamp(view.z * factor, MIN_Z, MAX_Z);
		const k = z / view.z;
		view.x = px - (px - view.x) * k;
		view.y = py - (py - view.y) * k;
		view.z = z;
		applyView();
	}

	/** @param {number} factor */
	function zoomStep(factor) {
		stopPlay();
		zoomAt(factor, plane.clientWidth / 2, plane.clientHeight / 2);
	}

	/** @param {number} dx @param {number} dy */
	function panBy(dx, dy) {
		cancelAnimationFrame(anim);
		view.x += dx;
		view.y += dy;
		applyView();
	}

	/**
	 * A frame this screen can show only below 50%: a desktop page on a phone. Using it in place
	 * would mean buttons a few pixels wide, so it opens full screen instead.
	 * @param {Frame} f
	 */
	const cramped = (f) => fitZoom(frameRect(f), USE_PADS).z < USABLE;

	// Using a frame: the view fits it and its page receives input, until Esc, Esci or a click on
	// the background. A frame with nothing to show is only looked at from closer.
	/** @param {string} id */
	function use(id) {
		const f = frameById(id);
		const v = views.get(id);
		if (!f || !v) return;
		if (!f.src) return zoomTo(f);
		if (cramped(f)) return openSheet(id);
		if (ui.using && ui.using !== id) views.get(ui.using)?.el.classList.remove('using');
		ui.using = id;
		v.el.classList.add('using');
		showUsing(f);
		usingLine.hidden = false;
		// The frame in use has the screen: the minimap would sit over its corner.
		chrome.classList.add('using');
		fitRect(frameRect(f), USE_PADS, true);
		syncLive();
		v.iframe?.focus();
	}

	function leave() {
		if (!ui.using) return;
		views.get(ui.using)?.el.classList.remove('using');
		ui.using = '';
		usingLine.hidden = true;
		chrome.classList.remove('using');
		// The keyboard comes back to the board from the page that had it.
		plane.focus({ preventScroll: true });
	}

	/** The line under the bar for the frame in use. @param {Frame} f */
	function showUsing(f) {
		usingTitle.textContent = frameTitle(f);
		usingEsc.hidden = !keyboard.matches;
	}

	// Full screen: a frame too wide for this screen, its review page at the screen's width, so the
	// page reflows as it would on a phone. Chiudi, Esc or the back button close it.
	/** @type {HTMLIFrameElement | null} */
	let sheetFrame = null;
	/** @param {string} id */
	function openSheet(id) {
		const f = frameById(id);
		if (!f?.src) return;
		stopPlay();
		leave();
		hideHint();
		const iframe = document.createElement('iframe');
		iframe.title = frameTitle(f);
		iframe.setAttribute('allow', 'clipboard-write; fullscreen');
		iframe.src = f.src;
		sheetBody.replaceChildren(iframe);
		sheetFrame = iframe;
		const again = ui.sheet !== '';
		ui.sheet = id;
		sheetTitle.textContent = frameTitle(f);
		sheet.hidden = false;
		chrome.classList.add('sheeted');
		// The back button closes the full screen view rather than leaving the board.
		if (!again) {
			try {
				history.pushState({ webshardSheet: id }, '');
			} catch {
				// Without history the back button leaves the board; Chiudi still works.
			}
		}
		iframe.focus();
	}

	/** @param {boolean} [fromHistory] */
	function closeSheet(fromHistory = false) {
		if (!ui.sheet) return;
		ui.sheet = '';
		sheet.hidden = true;
		sheetBody.replaceChildren();
		sheetFrame = null;
		chrome.classList.remove('sheeted');
		if (!fromHistory && history.state?.webshardSheet) history.back();
		plane.focus({ preventScroll: true });
	}
	addEventListener('popstate', () => closeSheet(true));

	/** @param {Frame} f */
	const zoomTo = (f) => fitRect(frameRect(f), FRAME_PADS, true);

	/** A click on a frame, or on the background when `id` is empty. @param {string} id */
	function activate(id) {
		if (!id) return leave();
		if (id === ui.using) return;
		const f = frameById(id);
		if (!f) return;
		// A frame this screen cannot show at a usable size opens full screen at the first tap:
		// zooming to it first would only reach the same unusable size.
		if (f.src && cramped(f)) return openSheet(id);
		if (view.z < PREVIEW_BELOW || !f.src) {
			leave();
			zoomTo(f);
		} else use(id);
	}

	// Playing the order: the view fits each frame in turn, its step lit, for two seconds. Any
	// input on the plane, a key or a button of the bar stops it.
	function play() {
		if (!board || board.order.length === 0) return;
		leave();
		const steps = board.order.map(frameById).filter((f) => f !== null);
		let i = 0;
		ui.playing = true;
		renderPlay();
		const next = () => {
			if (!ui.playing) return;
			const f = steps[i++];
			if (!f) return stopPlay();
			ui.step = f.id;
			renderFrames();
			fitRect(frameRect(f), FRAME_PADS, true);
			ui.timer = setTimeout(next, STEP_MS);
		};
		next();
	}

	function stopPlay() {
		if (!ui.playing && !ui.step) return;
		clearTimeout(ui.timer);
		ui.playing = false;
		ui.step = '';
		renderPlay();
		renderFrames();
	}

	// The minimap: the whole board in a corner, the view as a rectangle; a press moves the view.
	let map = { s: 1, x0: 0, y0: 0 };
	function renderMinimap() {
		// Under 640 px the minimap would cover a frame; pinching and dragging are enough there.
		if (!board || board.frames.length === 0 || narrow.matches) {
			minimap.hidden = true;
			return;
		}
		minimap.hidden = false;
		const r = boardBounds();
		const w = minimap.clientWidth;
		const hgt = minimap.clientHeight;
		const s = Math.min(w / (r.x1 - r.x0), hgt / (r.y1 - r.y0));
		map = {
			s,
			x0: r.x0 - (w - (r.x1 - r.x0) * s) / 2 / s,
			y0: r.y0 - (hgt - (r.y1 - r.y0) * s) / 2 / s,
		};
		/** @param {Rect} b @param {string} cls */
		const box = (b, cls) => {
			const el = h('i', { class: cls });
			place(el, (b.x0 - map.x0) * s, (b.y0 - map.y0) * s, (b.x1 - b.x0) * s, (b.y1 - b.y0) * s);
			return el;
		};
		mapBoxes.replaceChildren(
			...board.sections.map((x) => box({ x0: x.x, y0: x.y, x1: x.x + x.w, y1: x.y + x.h }, 'sec')),
			...board.frames.map((f) => box(frameRect(f), f.src ? 'fr' : 'fr off')),
		);
		placeMapView();
	}

	function placeMapView() {
		if (minimap.hidden) return;
		const r = visibleRect();
		place(
			mapView,
			(r.x0 - map.x0) * map.s,
			(r.y0 - map.y0) * map.s,
			(r.x1 - r.x0) * map.s,
			(r.y1 - r.y0) * map.s,
		);
	}

	/** @param {PointerEvent} e */
	function mapMove(e) {
		const b = minimap.getBoundingClientRect();
		const wx = map.x0 + (e.clientX - b.left) / map.s;
		const wy = map.y0 + (e.clientY - b.top) / map.s;
		cancelAnimationFrame(anim);
		view.x = plane.clientWidth / 2 - wx * view.z;
		view.y = plane.clientHeight / 2 - wy * view.z;
		applyView();
	}
	minimap.addEventListener('pointerdown', (e) => {
		if (e.pointerType === 'mouse' && e.button !== 0) return;
		e.preventDefault();
		stopPlay();
		minimap.setPointerCapture(e.pointerId);
		mapMove(e);
	});
	minimap.addEventListener('pointermove', (e) => {
		if (minimap.hasPointerCapture(e.pointerId)) mapMove(e);
	});

	// The plane's gestures. One pointer pans (a press that moves less than 6 px is a click), two
	// pinch; the plain wheel pans and ctrl or cmd with the wheel zooms, which is also what a
	// trackpad pinch sends. The plane handles every press itself, so nothing on it is ever
	// selected: on macOS a drag would otherwise select frames and tint them.
	/** @type {Map<number, { x: number, y: number }>} */
	const pointers = new Map();
	/** @type {{ sx: number, sy: number, vx: number, vy: number, moved: boolean, frame: string } | null} */
	let press = null;
	/** @type {{ d: number, mx: number, my: number, z: number, vx: number, vy: number } | null} */
	let pinch = null;

	/** @param {number} clientX @param {number} clientY */
	const local = (clientX, clientY) => {
		const r = plane.getBoundingClientRect();
		return { x: clientX - r.left, y: clientY - r.top };
	};

	function startPinch() {
		const [a, b] = [...pointers.values()];
		const m = local((a.x + b.x) / 2, (a.y + b.y) / 2);
		pinch = {
			d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
			mx: m.x,
			my: m.y,
			z: view.z,
			vx: view.x,
			vy: view.y,
		};
	}

	plane.addEventListener('pointerdown', (e) => {
		if (e.pointerType === 'mouse' && e.button !== 0) return;
		hideHint();
		const target = e.target instanceof Element ? e.target : null;
		// The head's link opens the shard on its own; it is not a press on the plane.
		if (target?.closest('a')) return;
		e.preventDefault();
		stopPlay();
		cancelAnimationFrame(anim);
		plane.setPointerCapture(e.pointerId);
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pointers.size === 2) {
			if (press) press.moved = true;
			startPinch();
		} else if (pointers.size === 1) {
			const frame = /** @type {HTMLElement | null} */ (target?.closest('[data-frame]') ?? null);
			press = {
				sx: e.clientX,
				sy: e.clientY,
				vx: view.x,
				vy: view.y,
				moved: false,
				frame: frame?.dataset.frame ?? '',
			};
			plane.classList.add('panning');
		}
	});

	plane.addEventListener('pointermove', (e) => {
		if (!pointers.has(e.pointerId)) return;
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pinch && pointers.size >= 2) {
			const [a, b] = [...pointers.values()];
			const m = local((a.x + b.x) / 2, (a.y + b.y) / 2);
			const z = clamp((pinch.z * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.d, MIN_Z, MAX_Z);
			// The point of the world under the fingers when they landed stays under them.
			const wx = (pinch.mx - pinch.vx) / pinch.z;
			const wy = (pinch.my - pinch.vy) / pinch.z;
			view.z = z;
			view.x = m.x - wx * z;
			view.y = m.y - wy * z;
			applyView();
			return;
		}
		if (!press) return;
		const dx = e.clientX - press.sx;
		const dy = e.clientY - press.sy;
		if (!press.moved && Math.hypot(dx, dy) < SLOP) return;
		press.moved = true;
		view.x = press.vx + dx;
		view.y = press.vy + dy;
		applyView();
	});

	/** @param {PointerEvent} e */
	function release(e) {
		if (!pointers.delete(e.pointerId)) return;
		if (pinch) {
			if (pointers.size < 2) pinch = null;
			// The finger left on the glass pans on from where it is, without a click at the end.
			const rest = [...pointers.values()][0];
			press = rest
				? { sx: rest.x, sy: rest.y, vx: view.x, vy: view.y, moved: true, frame: '' }
				: null;
			if (!rest) plane.classList.remove('panning');
			return;
		}
		if (pointers.size > 0) return;
		plane.classList.remove('panning');
		const p = press;
		press = null;
		if (p && !p.moved && e.type === 'pointerup') activate(p.frame);
	}
	plane.addEventListener('pointerup', release);
	plane.addEventListener('pointercancel', release);

	// A frame reached with the keyboard is a button: Enter or Space acts as a click. Clicks of a
	// pointer were already handled on its release.
	plane.addEventListener('click', (e) => {
		if (e.detail !== 0 || !(e.target instanceof Element)) return;
		const frame = /** @type {HTMLElement | null} */ (e.target.closest('[data-frame]'));
		if (frame?.dataset.frame) activate(frame.dataset.frame);
	});

	let gesturing = false;
	plane.addEventListener(
		'wheel',
		(e) => {
			e.preventDefault();
			stopPlay();
			const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? plane.clientHeight : 1;
			const dx = e.deltaX * unit;
			const dy = e.deltaY * unit;
			if (e.ctrlKey || e.metaKey) {
				if (gesturing) return;
				const p = local(e.clientX, e.clientY);
				// A mouse wheel notch is a hundred pixels: one notch zooms by about a third.
				zoomAt(Math.exp(-clamp(dy, -40, 40) * 0.01), p.x, p.y);
			} else if (e.shiftKey && dx === 0) panBy(-dy, 0);
			else panBy(-dx, -dy);
		},
		{ passive: false },
	);

	// Safari reports a trackpad pinch as gesture events rather than a wheel with ctrl. On touch
	// screens the pointers already pinch, so the gesture is left to them.
	/** @type {number} */
	let gestureZ = 1;
	plane.addEventListener('gesturestart', (e) => {
		e.preventDefault();
		if (pointers.size > 0) return;
		gesturing = true;
		gestureZ = view.z;
	});
	plane.addEventListener('gesturechange', (e) => {
		e.preventDefault();
		if (!gesturing) return;
		const g = /** @type {any} */ (e);
		const p = local(g.clientX, g.clientY);
		zoomAt((gestureZ * g.scale) / view.z, p.x, p.y);
	});
	plane.addEventListener('gestureend', (e) => {
		e.preventDefault();
		gesturing = false;
	});

	// Keys: 0 fits the board, 1 is 100%, + and - zoom, Esc stops the playback or leaves a frame.
	// With a frame in use its page has the keyboard; Esc there comes back as a message.
	addEventListener('keydown', (e) => {
		if (e.metaKey || e.ctrlKey || e.altKey || status !== 'ready') return;
		const t = e.target;
		if (
			t instanceof HTMLElement &&
			(t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
		) {
			return;
		}
		if (e.key === 'Escape') {
			if (ui.sheet) closeSheet();
			else if (ui.playing) stopPlay();
			else leave();
			return;
		}
		if (ui.sheet) return;
		// A key on a button of the bar is that button's: Space on Ferma must not play again.
		const onBar = t instanceof Element && t.closest('.chrome');
		const cx = plane.clientWidth / 2;
		const cy = plane.clientHeight / 2;
		/** @type {Record<string, () => void>} */
		const keys = {
			0: () => (leave(), fitBoard(true)),
			1: () => zoomAt(1 / view.z, cx, cy),
			'+': () => zoomAt(1.25, cx, cy),
			'=': () => zoomAt(1.25, cx, cy),
			'-': () => zoomAt(0.8, cx, cy),
			_: () => zoomAt(0.8, cx, cy),
		};
		const act = keys[e.key];
		if (!onBar) stopPlay();
		if (act) {
			e.preventDefault();
			stopPlay();
			act();
		}
	});

	// The embedded review pages talk to the board: Esc with nothing open inside leaves the frame,
	// and a link followed to a page another frame shows moves the view to that frame, which
	// takes the input, while the first frame goes back to the page it was composed with. Full
	// screen, the page stays where it is and only the title follows it.
	addEventListener('message', (e) => {
		if (e.origin !== location.origin) return;
		const m = e.data;
		if (!m || m.webshard !== 1 || !board) return;
		if (sheetFrame && sheetFrame.contentWindow === e.source) {
			if (m.type === 'leave') closeSheet();
			else if (m.type === 'page' && typeof m.path === 'string') retitleSheet(m.path);
			return;
		}
		let id = '';
		for (const [fid, v] of views) if (v.iframe && v.iframe.contentWindow === e.source) id = fid;
		if (!id || id !== ui.using) return;
		if (m.type === 'leave') leave();
		else if (m.type === 'page' && typeof m.path === 'string') follow(id, m.path);
	});

	/** @param {string | null} src */
	const pathOf = (src) => (src ? new URL(src, location.href).pathname : '');

	/** The full screen view followed a link: it now shows the frame of that page, if any. @param {string} path */
	function retitleSheet(path) {
		const from = frameById(ui.sheet);
		if (!board || !from) return;
		const now = pathOf(path);
		if (pathOf(from.src) === now) return;
		const showing = board.frames.filter((f) => f.src && pathOf(f.src) === now);
		const to = showing.find((f) => f.w === from.w) ?? showing[0];
		if (!to) return;
		ui.sheet = to.id;
		sheetTitle.textContent = frameTitle(to);
		if (sheetFrame) sheetFrame.title = frameTitle(to);
	}

	/** @param {string} from @param {string} path */
	function follow(from, path) {
		if (!board) return;
		const now = pathOf(path);
		const source = frameById(from);
		if (!source || pathOf(source.src) === now) return;
		const showing = board.frames.filter((f) => f.id !== from && f.src && pathOf(f.src) === now);
		if (showing.length === 0) return;
		// The arrow the composer laid out decides between two frames of the same page.
		const linked = board.arrows.filter((a) => a.from === from).map((a) => a.to);
		const to =
			showing.find((f) => linked.includes(f.id)) ??
			showing.find((f) => f.section === source.section) ??
			showing[0];
		const v = views.get(from);
		if (v?.iframe && v.src) v.iframe.src = v.src;
		use(to.id);
	}

	addEventListener('resize', () => {
		if (status !== 'ready') return;
		renderMinimap();
		applyView();
	});

	renderAll();
	load();

	function IT() {
		return {
			board: 'Board',
			play: 'Riproduci',
			stop: 'Ferma',
			zoom: 'Zoom',
			zoomIn: 'Ingrandisci',
			zoomOut: 'Riduci',
			fit: 'Adatta',
			fitHint: 'Mostra tutta la board (0)',
			manage: 'Gestisci',
			manageHint: 'Gestisci la board nella pagina di gestione',
			minimap: 'Clicca per spostare la vista',
			hint: 'Trascina per muoverti, due dita per lo zoom',
			usingBefore: 'Stai usando ',
			usingAfter: ' · Esc per uscire',
			leave: 'Esci',
			close: 'Chiudi',
			owner: 'il proprietario',
			ownerLabel: 'Il proprietario',
			/** @param {{ name: string, owner: boolean }} by @param {string} when */
			composedBy: (by, when) =>
				`composta ${by.owner ? 'dal proprietario' : `da ${by.name}`}, ${when}`,
			justNow: 'adesso',
			latest: 'ultima versione',
			proposal: 'Proposta',
			/** @param {number} n @param {{ name: string, owner: boolean }} by */
			proposalTitle: (n, by) => `Proposta ${n} ${by.owner ? 'del proprietario' : `di ${by.name}`}`,
			/** @param {number | null} v */
			acceptedAs: (v) => (v === null ? 'Accettata' : `Accettata come v${v}`),
			discarded: 'Scartata',
			discardedBody: 'Proposta scartata.',
			conflictChip: 'In conflitto',
			/** @param {{ name: string, owner: boolean }} by @param {number | null} v */
			conflict: (by, v) =>
				`In conflitto con ${v ? `la v${v}` : "l'ultima versione"}: ${by.name} deve aggiornarla prima che si possa accettare.`,
			/** @param {number} w */
			px: (w) => `${w} px`,
			preview: 'anteprima',
			open: 'Apri',
			openHint: 'Apri lo shard da solo, in una nuova scheda',
			/** @param {string} t */
			openLabel: (t) => `Apri ${t} in una nuova scheda`,
			untitled: 'Senza titolo',
			goneFrameTitle: 'Shard rimosso',
			goneFrameBody: 'Questo shard è stato rimosso o è scaduto.',
			clickNear: 'Clic per avvicinarti',
			clickUse: 'Clic per usare il riquadro',
			/** @param {string} t */
			useLabel: (t) => `Usa ${t}`,
			/** @param {string} t */
			nearLabel: (t) => `Avvicinati a ${t}`,
			loading: 'Caricamento della board…',
			missingTitle: 'Questa board non c’è',
			missingBody: 'Il link è sbagliato, oppure la board è stata rimossa o è scaduta.',
			goneTitle: 'Questa board non c’è più',
			goneBody: 'È stata rimossa o è scaduta mentre la guardavi.',
			errorTitle: 'Non è stato possibile leggere la board',
			emptyTitle: 'Questa board è vuota',
			emptyBody: 'Non ha ancora nessun riquadro.',
			retry: 'Riprova',
			offline: 'Sei offline o il server non risponde.',
			errInvite: 'Questo invito è già stato usato o è scaduto.',
			errTooMany: 'Troppe richieste in poco tempo: riprova tra un minuto.',
			errDecided: 'Questa proposta è già stata accettata o scartata.',
			errConflict: 'La proposta è in conflitto con l’ultima versione: va aggiornata prima.',
			errMarkers: 'Nei file ci sono ancora i segni di un conflitto: vanno risolti prima.',
			errBehind: 'Nel frattempo è uscita una versione più nuova: ricarica e riprova.',
			errMissing: 'Non c’è più: è stato rimosso, oppure il link è sbagliato.',
			errGeneric: 'Non è andato a buon fine: riprova.',
			/** @param {string} why */
			refreshFailed: (why) => `La board non si è aggiornata. ${why}`,
		};
	}

	/** @returns {ReturnType<typeof IT>} */
	function EN() {
		return {
			board: 'Board',
			play: 'Play',
			stop: 'Stop',
			zoom: 'Zoom',
			zoomIn: 'Zoom in',
			zoomOut: 'Zoom out',
			fit: 'Fit',
			fitHint: 'Show the whole board (0)',
			manage: 'Manage',
			manageHint: 'Manage the board on the management page',
			minimap: 'Click to move the view',
			hint: 'Drag to move, pinch to zoom',
			usingBefore: 'You are using ',
			usingAfter: ' · Esc to leave',
			leave: 'Leave',
			close: 'Close',
			owner: 'the owner',
			ownerLabel: 'The owner',
			composedBy: (by, when) => `composed by ${by.name}, ${when}`,
			justNow: 'just now',
			latest: 'latest version',
			proposal: 'Proposal',
			proposalTitle: (n, by) => `Proposal ${n} by ${by.name}`,
			acceptedAs: (v) => (v === null ? 'Accepted' : `Accepted as v${v}`),
			discarded: 'Discarded',
			discardedBody: 'Proposal discarded.',
			conflictChip: 'In conflict',
			/** @param {{ name: string, owner: boolean }} by @param {number | null} v */
			conflict: (by, v) =>
				`Conflicts with ${v ? `v${v}` : 'the latest version'}: ${by.name} has to update it before it can be accepted.`,
			px: (w) => `${w} px`,
			preview: 'preview',
			open: 'Open',
			openHint: 'Open the shard on its own, in a new tab',
			openLabel: (t) => `Open ${t} in a new tab`,
			untitled: 'Untitled',
			goneFrameTitle: 'Shard removed',
			goneFrameBody: 'This shard was removed or has expired.',
			clickNear: 'Click to get closer',
			clickUse: 'Click to use this frame',
			useLabel: (t) => `Use ${t}`,
			nearLabel: (t) => `Get closer to ${t}`,
			loading: 'Loading the board…',
			missingTitle: 'There is no such board',
			missingBody: 'The link is wrong, or the board was removed or has expired.',
			goneTitle: 'This board is gone',
			goneBody: 'It was removed or expired while you were looking at it.',
			errorTitle: 'The board could not be read',
			emptyTitle: 'This board is empty',
			emptyBody: 'It has no frames yet.',
			retry: 'Try again',
			offline: 'You are offline or the server does not answer.',
			errInvite: 'This invite was already used or has expired.',
			errTooMany: 'Too many requests in a short time: try again in a minute.',
			errDecided: 'This proposal was already accepted or discarded.',
			errConflict: 'The proposal conflicts with the latest version: it has to be updated first.',
			errMarkers: 'The files still hold the marks of a conflict: resolve them first.',
			errBehind: 'A newer version came out meanwhile: reload and try again.',
			errMissing: 'It is not there anymore: it was removed, or the link is wrong.',
			errGeneric: 'That did not work: try again.',
			refreshFailed: (why) => `The board could not be updated. ${why}`,
		};
	}
})();
