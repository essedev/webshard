// @ts-check
// The board page of webshard, on the app origin: pages of shards laid out on one plane, read from
// `/_c/<id>/board`, and the workspace around them (docs/features/BOARDS.md). Each frame is the
// shard's review page embedded (`?embed=1`, same origin), so comments, pins and proposals work
// inside it as on the shard's own link. The team arranges the layout here through operations,
// applied on screen at once and reconciled with the server's answer; anyone with the link leaves
// notes, strokes, arrows and comment threads on the plane. Everything the API returns is set
// through textContent: titles, names and notes are user input.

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
	 *   state: 'ok' | 'gone' | 'accepted' | 'discarded', link: string | null,
	 *   same?: string }} Frame `same` is the first frame showing the same version.
	 */
	/** @typedef {{ from: string, to: string, kind: 'link' | 'fork' }} Arrow */
	/**
	 * The layout as the server draws it for this reader, or the layout of a past revision.
	 * @typedef {{ id: string, title: string, rev: number, by: string, updatedAt: string,
	 *   lastBy?: string, sections: Section[], frames: Frame[], arrows: Arrow[], order: string[] }} Layout
	 */
	/** A point of the plane, or of the frame or note named by `on`. @typedef {{ x: number, y: number, on: string | null }} End */
	/**
	 * What a mark holds: a note's text, color and width; a stroke's points (relative to the mark's
	 * origin), color and width; an arrow's ends and color. `over` is the element of the page it was
	 * drawn on, as the frame named it.
	 * @typedef {{ text?: string, color: number, w?: number, points?: number[][], width?: number,
	 *   from?: End, to?: End, over?: unknown }} MarkData
	 */
	/**
	 * A note, a stroke or an arrow. `canEdit`: its author and the team may move, change or delete
	 * it. A mark still on its way to the server has `pending`.
	 * @typedef {{ id: string, kind: 'note' | 'ink' | 'arrow', data: MarkData, x: number, y: number,
	 *   on: string | null, author: { name: string, verified: boolean, team: boolean }, mine: boolean,
	 *   canEdit: boolean, teamOnly: boolean, createdAt: string, updatedAt: string,
	 *   pending?: boolean }} Mark
	 */
	/**
	 * A comment of the board: a thread when `parentId` is null. Its anchor is `{ board: { x, y,
	 * on, was? }, element? }`.
	 * @typedef {{ id: string, number: number | null, parentId: string | null, deleted: boolean,
	 *   anchor: any, body: string, author: { name: string, verified: boolean, role: string | null },
	 *   mine: boolean, canResolve: boolean, teamOnly: boolean, resolvedAt: string | null,
	 *   createdAt: string, updatedAt: string }} Comment
	 */
	/** @typedef {{ x0: number, y0: number, x1: number, y1: number }} Rect */
	/** Room kept free around a fitted rectangle, in screen pixels. @typedef {{ t: number, r: number, b: number, l: number }} Pads */
	/**
	 * A frame on the plane. Its element stays while the frame exists, because moving or rebuilding
	 * an iframe reloads the page inside it; so does its head's button, which may hold the focus.
	 * @typedef {{ el: HTMLElement, head: HTMLElement, grab: HTMLElement, open: HTMLAnchorElement,
	 *   body: HTMLElement, ph: HTMLElement, shield: HTMLElement, iframe: HTMLIFrameElement | null,
	 *   src: string | null }} FrameView
	 */
	/** Something selected on the plane. @typedef {{ t: 'frame' | 'section' | 'mark', id: string }} Sel */
	/** One step of the undo history: both directions, each false when it was skipped and null when it could not be sent. @typedef {{ label: string, undo: () => Promise<boolean | null>, redo: () => Promise<boolean | null> }} Step */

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
	const BOARD_PADS = { t: 72, r: 32, b: 96, l: 32 };
	/** @type {Pads} */
	const FRAME_PADS = { t: 64, r: 24, b: 96, l: 24 };
	// In use, the line under the bar sits above the frame's own head.
	/** @type {Pads} */
	const USE_PADS = { t: 104, r: 24, b: 24, l: 24 };
	// A frame that would fit the screen under 50% cannot be used in place: a desktop page on a phone
	// fits at a quarter, where its buttons are a few pixels wide. It opens full screen instead.
	const USABLE = 0.5;
	// On a narrow screen the first view shows the first section across the width, never under 25%,
	// where the labels of the frames still read.
	const FIRST_MIN = 0.25;
	// The server's geometry of a section around its frames: 80 of margin, 110 above for the heads,
	// 120 between two frames of a row. The browser draws a section it changed the same way.
	const PAD = 80;
	const HEAD = 110;
	const GAP = 120;
	const SECTION_GAP = 220;
	const NUDGE_MS = 300;
	const NOTE_W = 440;
	// Moves and sizes snap to a grid of 8, and to the edges and middles of the other frames within
	// 6 screen pixels; Alt turns snapping off.
	const GRID = 8;
	const SNAP_PX = 6;
	// The widths a frame snaps to while resized, and the ones a new page is added at.
	/** @type {[key: 'phone' | 'tablet' | 'desktop', w: number, h: number][]} */
	const SIZES = [
		['phone', 390, 844],
		['tablet', 834, 1112],
		['desktop', 1440, 900],
	];
	// What the server refuses past (docs/features/BOARDS.md): the tools say so before.
	const LIMITS = { frames: 24, sections: 12, marks: 600, guest: 150, points: 2000 };
	// A frame has this long to say what element is under a point before the mark goes without it.
	const ELEMENT_MS = 300;
	const INVITE_MS = 6000;
	const LONG_PRESS = 300;
	const narrow = matchMedia('(max-width: 640px)');
	const phone = matchMedia('(max-width: 480px)');
	// "Esc" means something only where there is a keyboard to press it.
	const keyboard = matchMedia('(hover: hover) and (pointer: fine)');
	const touch = matchMedia('(pointer: coarse)');
	const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
	const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

	// Storage, as the review page keeps it: a key lasts as long as the page when storage is blocked.
	/** @type {Map<string, string>} */
	const memory = new Map();
	/** @param {string} k @returns {string | null} */
	const stored = (k) => {
		try {
			return localStorage.getItem(k) ?? memory.get(k) ?? null;
		} catch {
			return memory.get(k) ?? null;
		}
	};
	/** @param {string} k @param {string} v */
	const store = (k, v) => {
		memory.set(k, v);
		try {
			localStorage.setItem(k, v);
		} catch {
			// Storage blocked (private mode, policies): it lasts as long as the page.
		}
	};

	// Identity, strongest first, as on the review page: a member's key, a guest's personal link for
	// this board, or a key the browser makes on its first write, with the name typed once.
	const MEMBER_KEY = 'webshard:member';
	const REVIEWER_KEY = `webshard:r:${boardId}`;
	const BROWSER_KEY = 'webshard:key';
	const NAME_KEY = 'webshard:name';
	const HIDE_KEY = 'webshard:board-hide-resolved';
	/** @param {number} bytes */
	const randomId = (bytes) =>
		btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))))
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=+$/, '');
	const memberKey = () => stored(MEMBER_KEY);
	const readKey = () => memberKey() ?? stored(REVIEWER_KEY) ?? stored(BROWSER_KEY);
	const writeKey = () => {
		const k = memberKey() ?? stored(REVIEWER_KEY);
		if (k) return k;
		let b = stored(BROWSER_KEY);
		if (!b) {
			b = randomId(24);
			store(BROWSER_KEY, b);
		}
		return b;
	};
	const newRequestId = () => randomId(12);

	// A guest's personal link (`#r=<key>`) and a member's one-time invite (`#i=<code>`) arrive in the
	// fragment, as on a shard: the key moves to storage and leaves the address bar, so copying the
	// address does not hand it on. The board is read once an invite has become a key.
	/** @type {Promise<void>} */
	let joined = Promise.resolve();
	const hash = /^#(r|i)=([A-Za-z0-9_-]{1,64})$/.exec(location.hash);
	if (hash) {
		if (hash[1] === 'r') store(REVIEWER_KEY, hash[2]);
		else joined = joinTeam(hash[2]);
		history.replaceState(history.state, '', location.pathname + location.search);
	}
	/** @param {string} code */
	async function joinTeam(code) {
		try {
			const res = await fetch('/_c/join', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ code, device: 'browser', replace: memberKey() ?? undefined }),
			});
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? String(res.status));
			store(MEMBER_KEY, body.key);
		} catch {
			toast(T.inviteFailed);
		}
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
	/** @param {string} tag @param {Record<string, string | number>} [attrs] */
	function svg(tag, attrs = {}) {
		const el = document.createElementNS(SVG, tag);
		for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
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
	const I = {
		play: '<path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z" fill="currentColor"/>',
		stop: '<rect width="18" height="18" x="3" y="3" rx="2" fill="currentColor"/>',
		open: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
		manage:
			'<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>',
		minus: '<path d="M5 12h14"/>',
		plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
		select:
			'<path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"/>',
		note: '<path d="M21 9a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 15 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2z"/><path d="M15 3v5a1 1 0 0 0 1 1h5"/>',
		pen: '<path d="M13 21h8"/><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>',
		arrow: '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
		comment:
			'<path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/>',
		history:
			'<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
		undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
		redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/>',
		trash:
			'<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
		x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
		more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
		phone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
		tablet:
			'<rect width="16" height="20" x="4" y="2" rx="2" ry="2"/><line x1="12" x2="12.01" y1="18" y2="18"/>',
		desktop:
			'<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
		offline:
			'<path d="M12 20h.01"/><path d="M8.5 16.429a5 5 0 0 1 7 0"/><path d="M5 12.859a10 10 0 0 1 5.17-2.69"/><path d="M19 12.859a10 10 0 0 0-2.007-1.523"/><path d="M2 8.82a15 15 0 0 1 4.177-2.643"/><path d="M22 8.82a15 15 0 0 0-11.288-3.764"/><path d="m2 2 20 20"/>',
		use: '<path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/><path d="M9 21H3v-6"/>',
		check: '<path d="M20 6 9 17l-5-5"/>',
		section: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/>',
		order:
			'<path d="M11 5h10"/><path d="M11 12h10"/><path d="M11 19h10"/><path d="M4 4h1v5"/><path d="M4 9h2"/><path d="M6.5 20H3.4c0-1 2.6-1.925 2.6-3.5a1.5 1.5 0 0 0-2.6-1.02"/>',
		up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
		down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
		users:
			'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><path d="M16 3.128a4 4 0 0 1 0 7.744"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/>',
		eyeOff:
			'<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
		keyboard:
			'<path d="M10 8h.01"/><path d="M12 12h.01"/><path d="M14 8h.01"/><path d="M16 12h.01"/><path d="M18 8h.01"/><path d="M6 8h.01"/><path d="M7 16h10"/><path d="M8 12h.01"/><rect width="20" height="16" x="2" y="4" rx="2"/>',
		pencil:
			'<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
	};

	// The webshard mark: a tile with three round corners and a sharp one in the brand color.
	function MARK() {
		const el = svg('svg', { viewBox: '0 0 64 64', 'aria-hidden': 'true' });
		el.innerHTML =
			'<path d="M8 56V22a14 14 0 0 1 14-14h20a14 14 0 0 1 14 14v20a14 14 0 0 1-14 14Z" fill="currentColor"/>' +
			'<path d="M8 56V38l18 18Z" fill="#2f6bff"/>';
		return el;
	}

	// The state of the page. `board` is the layout as the server last gave it, with this browser's
	// changes applied on top while they travel; `preview` is a past revision shown read-only.
	/** @type {Layout | null} */
	let board = null;
	/** @type {{ rev: number, at: string, by: string, view: Layout } | null} */
	let preview = null;
	/** @type {{ name?: string, team?: boolean, revoked?: boolean } | null} */
	let me = null;
	/** @type {Mark[]} */
	let marks = [];
	/** @type {Comment[]} */
	let comments = [];
	// Open threads on the page each frame shows: the server's count, then what each review page
	// says once it is loaded.
	/** @type {Record<string, number>} */
	let threads = {};
	/** @type {Map<string, number>} */
	const openCounts = new Map();
	// What kind each mark was, remembered for the threads left on one that was deleted since.
	/** @type {Map<string, 'note' | 'ink' | 'arrow'>} */
	const kinds = new Map();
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
		/** @type {'select' | 'note' | 'pen' | 'arrow' | 'comment'} */
		tool: 'select',
		color: { pen: 2, arrow: 2 },
		/** @type {Sel[]} */
		sel: [],
		/** @type {'' | 'comments' | 'history'} */
		side: '',
		/** @type {'board' | 'pages'} */
		tab: 'board',
		// The thread in the box, or 'draft' for a new one.
		thread: '',
		/** @type {{ x: number, y: number, on: string | null, element: Promise<unknown> } | null} */
		draft: null,
		// The note being written: an existing one by id, or a new one not sent yet.
		editing: '',
		/** @type {Mark | null} */
		newNote: null,
		newNoteTeam: false,
		// The drawing just made, whose invite to comment shows for a few seconds.
		invite: '',
		hideResolved: stored(HIDE_KEY) === '1',
		offline: !navigator.onLine,
		resizing: '',
		// The section the frames being dragged would land in.
		drop: '',
		// Why the server refused the last mark: the tools say it until the next read.
		markLimit: '',
	};
	/** @type {Step[]} */
	const undoStack = [];
	/** @type {Step[]} */
	const redoStack = [];
	// The revisions this page wrote: their echo on the live channel is not news.
	/** @type {Set<number>} */
	const myRevs = new Set();
	const team = () => me?.team === true && memberKey() !== null;
	const readOnly = () => preview !== null;
	/** The layout on screen: a past revision in preview, the board otherwise. @returns {Layout | null} */
	const cur = () => preview?.view ?? board;

	// The page. The bar and the overlays live in `.chrome`, review.css's layer over the page; the
	// plane is underneath, a viewport that clips and a world moved and scaled as one.
	const titleEl = h('strong', {});
	const composedEl = h('span', { class: 'composed' });
	const offlineEl = h(
		'span',
		{ class: 'offline', hidden: true, role: 'status' },
		icon(I.offline),
		h('span', { class: 'label' }, T.offline),
	);
	const playIcon = icon(I.play);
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
	const commentsCount = h('span', { class: 'count', hidden: true });
	const commentsButton = h(
		'button',
		{
			type: 'button',
			class: 'cmts',
			'aria-pressed': 'false',
			onclick: () => toggleSide('comments'),
		},
		icon(I.comment),
		h('span', { class: 'label' }, T.comments),
		commentsCount,
	);
	const moreButton = h(
		'button',
		{
			type: 'button',
			class: 'more',
			'aria-label': T.more,
			'aria-haspopup': 'menu',
			onclick: () => openBarMenu(),
		},
		icon(I.more),
	);
	const bar = h(
		'div',
		{ class: 'bar' },
		h('span', { class: 'mark', title: 'webshard' }, MARK()),
		h('div', { class: 'where' }, titleEl, h('span', { class: 'chip kind' }, T.board), composedEl),
		offlineEl,
		h('span', { class: 'grow' }),
		playButton,
		h(
			'span',
			{ class: 'zoom', role: 'group', 'aria-label': T.zoom },
			h(
				'button',
				{ type: 'button', 'aria-label': T.zoomOut, onclick: () => zoomStep(0.8) },
				icon(I.minus),
			),
			zoomLabel,
			h(
				'button',
				{ type: 'button', 'aria-label': T.zoomIn, onclick: () => zoomStep(1.25) },
				icon(I.plus),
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
		commentsButton,
		moreButton,
	);
	const bannerText = h('p', {});
	const bannerRestore = h(
		'button',
		{ type: 'button', class: 'btn primary', onclick: () => restorePreview() },
		T.restoreThis,
	);
	const banner = h(
		'div',
		{ class: 'banner', hidden: true, role: 'status' },
		bannerText,
		bannerRestore,
		h('button', { type: 'button', class: 'btn', onclick: () => closePreview() }, T.close),
	);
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
	const toasts = h('div', { class: 'btoasts', 'aria-live': 'assertive' });
	const polite = h('div', { class: 'sr', 'aria-live': 'polite' });
	const hint = h('div', { class: 'gesture', hidden: true, 'aria-hidden': 'true' }, T.hint);
	const hintBox = h('div', { class: 'hintbox', hidden: true, role: 'dialog' });
	const tools = h('nav', { class: 'tools', hidden: true, 'aria-label': T.toolsLabel });
	const swatches = h('div', { class: 'swatches', hidden: true, role: 'group' });
	const ctx = h('div', { class: 'ctx', hidden: true, role: 'toolbar', 'aria-label': T.ctxLabel });
	const invite = h(
		'button',
		{ type: 'button', class: 'invite', hidden: true, onclick: () => commentOn(ui.invite) },
		icon(I.comment),
		T.addComment,
	);
	const side = h('aside', { class: 'panel bside', hidden: true });
	const threadBox = h('section', { class: 'popover bthread', hidden: true, tabindex: '-1' });
	const tip = h('div', { class: 'btip', hidden: true, role: 'tooltip' });
	const menus = h('div', { class: 'menus' });
	const dialog = /** @type {HTMLDialogElement} */ (h('dialog', { class: 'bdlg' }));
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
		banner,
		usingLine,
		minimap,
		message,
		tools,
		swatches,
		ctx,
		invite,
		side,
		threadBox,
		hint,
		hintBox,
		toasts,
		polite,
		tip,
		menus,
		dialog,
		sheet,
	);

	// The plane's layers, in the order the keyboard walks them: sections, frames, notes, drawings,
	// threads. Strokes and arrows draw over the notes; the pins over everything.
	const plane = h('div', { class: 'plane', tabindex: '-1', 'aria-label': T.board });
	const world = h('div', { class: 'world' });
	const sectionLayer = h('div', { class: 'layer secs' });
	const arrowLayer = svg('svg', {
		class: 'arrows',
		width: '1',
		height: '1',
		'aria-hidden': 'true',
	});
	const frameLayer = h('div', { class: 'layer frames' });
	const noteLayer = h('div', { class: 'layer notes' });
	const inkLayer = svg('svg', { class: 'ink', width: '1', height: '1', 'aria-hidden': 'true' });
	const inkMarks = svg('g');
	const overlay = svg('g');
	inkLayer.append(inkDefs(), inkMarks, overlay);
	const markButtons = h('div', { class: 'layer mkbs' });
	const pinLayer = h('div', { class: 'layer pins' });
	world.append(
		sectionLayer,
		arrowLayer,
		frameLayer,
		noteLayer,
		/** @type {any} */ (inkLayer),
		markButtons,
		pinLayer,
	);
	plane.append(world);
	main.append(plane, chrome);
	document.documentElement.classList.toggle('touch', touch.matches);
	touch.addEventListener('change', () => {
		document.documentElement.classList.toggle('touch', touch.matches);
		renderTools();
	});

	/** The arrowheads of drawn arrows, one per color and a grey one for a spent drawing. */
	function inkDefs() {
		const defs = svg('defs');
		for (const c of [0, 1, 2, 3, 4]) {
			const m = svg('marker', {
				id: `bh${c}`,
				viewBox: '0 0 10 10',
				refX: '7',
				refY: '5',
				markerWidth: '4',
				markerHeight: '4',
				orient: 'auto-start-reverse',
			});
			m.append(svg('path', { d: 'M0 0L10 5L0 10z', class: `head c${c}` }));
			defs.append(m);
		}
		return defs;
	}

	// Talking to the server. `/_c/<id>/…` takes the reader's key, like a shard's comments; the
	// layout and the history live under `/_api/boards/<id>/…`, behind the member's key as bearer.
	// A failure carries the server's words, its status, and whether the network failed instead.
	/** @typedef {{ ok: true, status: number, body: any } | { ok: false, status: number, error: string, body: any }} Answer */
	/**
	 * @param {string} method @param {string} path @param {unknown} [body]
	 * @returns {Promise<Answer>}
	 */
	async function call(method, path, body) {
		/** @type {Record<string, string>} */
		const headers = {};
		if (path.startsWith('/_api/')) {
			const k = memberKey();
			if (k) headers.Authorization = `Bearer ${k}`;
		} else {
			const k = method === 'GET' ? readKey() : writeKey();
			if (k) headers['X-Webshard-Key'] = k;
		}
		if (body !== undefined) headers['Content-Type'] = 'application/json';
		const sent = body === undefined ? undefined : JSON.stringify(body);
		/** @type {Response} */
		let res;
		try {
			res = await fetch(path, {
				method,
				headers,
				cache: 'no-store',
				body: sent,
				// A small write outlives the page that sent it, closed or reloaded meanwhile.
				keepalive: method !== 'GET' && (sent?.length ?? 0) < 16000,
				// The writes wait for each other: one that hangs must not hold the rest for good.
				signal: AbortSignal.timeout(30000),
			});
		} catch {
			goOffline();
			return { ok: false, status: 0, error: '', body: null };
		}
		if (ui.offline) goOnline(false);
		/** @type {any} */
		let json = null;
		if (res.status !== 204) {
			try {
				json = await res.json();
			} catch {
				json = null;
			}
		}
		if (res.ok) return { ok: true, status: res.status, body: json };
		const error = json && typeof json.error === 'string' ? json.error : `HTTP ${res.status}`;
		return { ok: false, status: res.status, error, body: json };
	}

	// Offline: the bar says so and the tools that write switch off, with the reason; reading what
	// is on screen and using the frames already loaded go on. The browser says "online" only when it
	// had said "offline": after a request that failed on its own, the page tries again by itself.
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let probe;
	let probeIn = 3000;
	function goOffline() {
		if (ui.offline) return;
		ui.offline = true;
		say(T.youAreOffline);
		renderChrome();
		probeSoon();
	}
	function probeSoon() {
		clearTimeout(probe);
		probe = setTimeout(async () => {
			if (!ui.offline) return;
			const res = await call('GET', `/_c/${boardId}/marks`);
			if (res.status !== 0) return void load();
			probeIn = Math.min(probeIn * 2, 30000);
			probeSoon();
		}, probeIn);
	}
	/** @param {boolean} reload */
	function goOnline(reload) {
		if (!ui.offline) return;
		clearTimeout(probe);
		probeIn = 3000;
		ui.offline = false;
		renderChrome();
		if (reload && (status === 'ready' || status === 'gone')) load();
		else setTimeout(readQueued);
	}
	addEventListener('offline', goOffline);
	addEventListener('online', () => goOnline(true));

	// Writes go out one at a time, in the order they were made, so the last one is the one that
	// stays. A read of the board waits for them, and one that a write overtook is made again, so
	// the answer to an older read never takes back a change this page has just made.
	let pending = 0;
	let reloadQueued = false;
	let closing = false;
	// Counts the writes begun and ended, for a read to know that one went by meanwhile.
	let writes = 0;
	/** @type {Promise<unknown>} */
	let line = Promise.resolve();
	/** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
	function writing(fn) {
		pending++;
		writes++;
		// A page on its way out has no time to wait for its turn.
		const run = closing ? fn() : line.then(fn);
		line = run.catch(() => {});
		return run.finally(() => {
			pending--;
			writes++;
			readQueued();
		});
	}
	function readQueued() {
		if (pending > 0 || !reloadQueued || ui.offline || closing) return;
		reloadQueued = false;
		load(true);
	}
	// After a write that failed, what the screen went back to may be older than what the server has:
	// a change made after it may have passed.
	function reread() {
		reloadQueued = true;
		readQueued();
	}

	// Reading the board. A member's key shows the proposals it holds; anyone else gets none. A
	// board that changes is read again whole; the view stays where it was.
	/** @param {boolean} [quiet] Whether a failure is left unsaid: the next read makes up for it. */
	async function load(quiet = false) {
		/** @param {string} why @param {string} raw */
		const miss = (why, raw) => {
			if (quiet && board) reloadQueued = true;
			else failed(why, raw);
		};
		if (pending > 0) {
			reloadQueued = true;
			return;
		}
		const at = writes;
		const res = await call('GET', `/_c/${boardId}/board`);
		if (res.status === 0) return miss(T.offlineBody, '');
		if (res.status === 404) {
			// A board removed while open keeps its room: restoring it says "changed" there, and the
			// page comes back without a reload.
			status = board || status === 'gone' ? 'gone' : 'missing';
			board = null;
			preview = null;
			return renderAll();
		}
		if (!res.ok || !res.body) {
			const raw = res.ok ? 'empty answer' : res.error;
			return miss(explain(raw), raw);
		}
		if (pending > 0) {
			reloadQueued = true;
			return;
		}
		if (at !== writes) return load(quiet);
		reloadQueued = false;
		const next = res.body;
		const fresh = board === null;
		const before = board;
		board = /** @type {Layout} */ ({
			id: next.id,
			title: next.title,
			rev: next.rev,
			by: next.by,
			updatedAt: next.updatedAt,
			lastBy: next.lastBy,
			sections: next.sections ?? [],
			frames: next.frames ?? [],
			arrows: next.arrows ?? [],
			order: next.order ?? [],
		});
		me = next.me ?? null;
		setMarks(next.marks ?? []);
		comments = next.comments ?? [];
		threads = next.threads ?? {};
		ui.markLimit = '';
		status = 'ready';
		keepGesture();
		if (before && !fresh) noticeMoves(before, board);
		pruneSelection();
		renderAll();
		if (fresh) {
			firstView();
			syncLive();
		}
		if (!socket) listen();
		if (ui.side === 'history') loadHistory();
	}

	/** @param {Mark[]} list */
	function setMarks(list) {
		// A mark still on its way stays on screen until the server answers for it.
		const travelling = marks.filter((m) => m.pending);
		marks = [...list, ...travelling];
		for (const m of marks) kinds.set(m.id, m.kind);
		for (const m of list) stamp(m, false);
	}

	// Who changed a mark last, for Annulla: a mark whose stamp moved without a write of this page
	// was changed by someone else, and each such change is counted.
	/** @type {Map<string, string>} */
	const stamps = new Map();
	/** @type {Map<string, number>} */
	const foreign = new Map();
	/** @param {Mark} m @param {boolean} own */
	function stamp(m, own) {
		const was = stamps.get(m.id);
		if (!own && was !== undefined && was !== m.updatedAt)
			foreign.set(m.id, (foreign.get(m.id) ?? 0) + 1);
		stamps.set(m.id, m.updatedAt);
	}

	async function loadMarks() {
		if (pending > 0) return void (reloadQueued = true);
		const at = writes;
		const res = await call('GET', `/_c/${boardId}/marks`);
		if (!res.ok) return;
		if (pending > 0) return void (reloadQueued = true);
		if (at !== writes) return loadMarks();
		setMarks(res.body?.marks ?? []);
		keepGesture();
		pruneSelection();
		renderPlane();
		renderChrome();
		if (ui.side === 'history') loadHistory();
	}

	async function loadComments() {
		const res = await call('GET', `/_c/${boardId}/comments`);
		if (!res.ok) return;
		comments = res.body?.comments ?? [];
		if (ui.thread && ui.thread !== 'draft' && !comments.some((c) => c.id === ui.thread)) {
			ui.thread = '';
		}
		renderPins();
		renderInk();
		renderMarkButtons();
		renderChrome();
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
			[/too many/, T.errTooMany],
			[/at most \d+ notes and drawings/, s.includes('one person') ? T.limitGuest : T.limitMarks],
			[/at most \d+ frames/, T.limitFrames],
			[/at most \d+ sections/, T.limitSections],
			[/only members/, T.errTeamOnly],
			[/removed|expired/, T.errBoardGone],
			[/not found|no such/, T.errMissing],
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
			toast(T.refreshFailed(why));
			return;
		}
		status = 'error';
		errorWhy = why;
		errorRaw = raw;
		renderAll();
	}

	// Live updates: the board's room says what changed (the layout, the marks, the comments, or the
	// board as a whole), and the page reads that part again with its own key, also after the board
	// was removed, so a restore shows it again. Its own changes come back as an echo and are
	// skipped. A dropped connection retries with a growing pause, and reads the board once it is
	// back; the tab coming back to the foreground reads anyway.
	let backoff = 1000;
	/** @type {WebSocket | null} */
	let socket = null;
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let soon;
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let retry;
	/** @type {Set<string>} */
	const news = new Set();
	function listen() {
		clearTimeout(retry);
		if (socket || (status !== 'ready' && status !== 'gone')) return;
		const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/_c/${boardId}/live`);
		socket = ws;
		ws.addEventListener('open', () => {
			backoff = 1000;
			// What changed before the room was listening, or while the connection was down.
			load(true);
		});
		ws.addEventListener('message', (e) => {
			let kind = 'board';
			try {
				const m = JSON.parse(String(e.data));
				if (m && typeof m.kind === 'string') {
					kind = m.kind;
					if (kind === 'layout' && myRevs.has(Number(m.rev))) return;
				}
			} catch {
				// A plain "changed": read the whole board.
			}
			news.add(kind);
			clearTimeout(soon);
			soon = setTimeout(catchUp, 150);
		});
		ws.addEventListener('close', () => {
			if (socket !== ws) return;
			socket = null;
			retry = setTimeout(listen, backoff);
			backoff = Math.min(backoff * 2, 30000);
		});
	}
	function catchUp() {
		const kinds = new Set(news);
		news.clear();
		if (kinds.has('board') || kinds.has('layout') || status !== 'ready') return load();
		if (kinds.has('marks')) loadMarks();
		if (kinds.has('comments')) loadComments();
	}
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible' && (status === 'ready' || status === 'gone')) {
			load();
		}
	});

	// Changes by someone else: the frames that moved or changed size slide there in 200 ms with the
	// name of who did it for two seconds, and a screen reader hears it, at most every five seconds.
	// A frame this page is dragging is not touched (keepGesture puts it back under the pointer).
	let lastSaid = 0;
	/** @param {Layout} before @param {Layout} after */
	function noticeMoves(before, after) {
		if (myRevs.has(after.rev) || after.rev === before.rev) return;
		const dragging = draggedIds();
		/** @type {string[]} */
		const moved = [];
		for (const f of after.frames) {
			const was = before.frames.find((x) => x.id === f.id);
			if (!was || dragging.has(f.id)) continue;
			if (was.x !== f.x || was.y !== f.y || was.w !== f.w || was.h !== f.h) moved.push(f.id);
		}
		if (moved.length === 0) return;
		const who = person(after.lastBy ?? after.by).name;
		for (const id of moved) {
			const v = views.get(id);
			if (!v) continue;
			v.el.classList.add('remote');
			if (!reducedMotion.matches) v.el.classList.add('flash');
			v.el.querySelector('.who')?.remove();
			const tag = h('div', { class: 'who' }, who);
			v.el.append(tag);
			setTimeout(() => {
				v.el.classList.remove('remote', 'flash');
				tag.remove();
			}, 2000);
		}
		if (Date.now() - lastSaid > 5000) {
			lastSaid = Date.now();
			const f = after.frames.find((x) => x.id === moved[0]);
			say(moved.length === 1 && f ? T.movedBy(who, frameTitle(f)) : T.movedMany(who, moved.length));
		}
	}

	/** @param {string} text */
	function say(text) {
		polite.textContent = '';
		setTimeout(() => (polite.textContent = text), 30);
	}

	/**
	 * A note at the bottom of the screen: a failure with what to do about it, or what just
	 * happened with a way back. It goes by itself, later when it has a button; with `stays`, when
	 * something written would go with it, only by hand.
	 * @param {string} text @param {string} [label] @param {() => void} [action] @param {boolean} [stays]
	 */
	function toast(text, label, action, stays = false) {
		const el = h('div', { class: `btoast${stays ? ' stays' : ''}` }, h('span', {}, text));
		if (label && action) {
			el.append(
				h(
					'button',
					{
						type: 'button',
						class: 'btn',
						onclick: () => {
							el.remove();
							action();
						},
					},
					label,
				),
			);
		}
		if (stays) {
			el.append(
				h(
					'button',
					{
						type: 'button',
						class: 'btn quiet icon',
						'aria-label': T.close,
						onclick: () => el.remove(),
					},
					icon(I.x),
				),
			);
		}
		toasts.append(el);
		while (toasts.children.length > 3)
			(toasts.querySelector('.btoast:not(.stays)') ?? toasts.firstElementChild)?.remove();
		if (!stays) setTimeout(() => el.remove(), label ? 8000 : 4500);
	}

	// Geometry. World coordinates are the server's pixels. A mark sits on the plane or on a frame
	// or a note (`on`), relative to it, so it follows what it is attached to; so does a thread.
	/** @param {string} id */
	const frameById = (id) => cur()?.frames.find((f) => f.id === id) ?? null;
	/** @param {string} id */
	const sectionById = (id) => cur()?.sections.find((s) => s.id === id) ?? null;
	/** @param {string} id */
	const markById = (id) => marks.find((m) => m.id === id) ?? null;
	/** @param {Frame} f @returns {Rect} */
	const frameRect = (f) => ({ x0: f.x, y0: f.y, x1: f.x + f.w, y1: f.y + f.h });
	/** @param {Section} s @returns {Rect} */
	const sectionRect = (s) => ({ x0: s.x, y0: s.y, x1: s.x + s.w, y1: s.y + s.h });
	/** @param {Rect} a @param {Rect} b */
	const overlaps = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
	/** @param {number} v @param {number} lo @param {number} hi */
	const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
	/** @param {number} v */
	const round = (v) => Math.round(v * 100) / 100;

	/**
	 * Where the thing named by `on` has its origin on the plane: a frame's corner, a note's corner
	 * (following what the note is on), or null when there is no such thing on screen.
	 * @param {string | null} on @param {number} [depth]
	 * @returns {{ x: number, y: number } | null}
	 */
	function originOf(on, depth = 0) {
		if (!on) return { x: 0, y: 0 };
		const f = frameById(on);
		if (f) return { x: f.x, y: f.y };
		const n = depth < 4 ? markById(on) : null;
		if (n && n.kind === 'note') {
			const o = originOf(n.on, depth + 1) ?? { x: 0, y: 0 };
			return { x: o.x + n.x, y: o.y + n.y };
		}
		return null;
	}
	/** The origin of a note or a stroke on the plane. @param {Mark} m */
	function absOf(m) {
		const o = originOf(m.on) ?? { x: 0, y: 0 };
		return { x: o.x + m.x, y: o.y + m.y };
	}
	/** @param {End} e */
	function endAbs(e) {
		const o = originOf(e.on) ?? { x: 0, y: 0 };
		return { x: o.x + e.x, y: o.y + e.y };
	}
	/** @param {Mark} m @returns {number[][]} */
	const pointsOf = (m) => {
		const a = absOf(m);
		return (m.data.points ?? []).map(([x, y]) => [x + a.x, y + a.y]);
	};
	/** @param {Mark} m @returns {[End, End]} */
	const endsOf = (m) => [
		m.data.from ?? { x: 0, y: 0, on: null },
		m.data.to ?? { x: 0, y: 0, on: null },
	];
	const noteW = (/** @type {Mark} */ m) => m.data.w ?? NOTE_W;
	/** A note's height as drawn; 140 before it is. @param {Mark} m */
	function noteH(m) {
		const el = noteEls.get(m.id);
		return el && el.offsetHeight > 0 ? el.offsetHeight : 140;
	}
	/** The box a mark covers on the plane. @param {Mark} m @returns {Rect} */
	function markRect(m) {
		if (m.kind === 'note') {
			const a = absOf(m);
			return { x0: a.x, y0: a.y, x1: a.x + noteW(m), y1: a.y + noteH(m) };
		}
		const pts =
			m.kind === 'ink'
				? pointsOf(m)
				: endsOf(m)
						.map(endAbs)
						.map((p) => [p.x, p.y]);
		const xs = pts.map((p) => p[0]);
		const ys = pts.map((p) => p[1]);
		const pad = (m.data.width ?? 6) / 2;
		return {
			x0: Math.min(...xs) - pad,
			y0: Math.min(...ys) - pad,
			x1: Math.max(...xs) + pad,
			y1: Math.max(...ys) + pad,
		};
	}
	/**
	 * Where a thread on a mark stands: a note's top right corner, a stroke's last point, an
	 * arrow's tip, as the server computes it.
	 * @param {Mark} m
	 */
	function markTip(m) {
		if (m.kind === 'arrow') return endAbs(endsOf(m)[1]);
		if (m.kind === 'ink') {
			const p = pointsOf(m);
			const l = p[p.length - 1] ?? [0, 0];
			return { x: l[0], y: l[1] };
		}
		const a = absOf(m);
		return { x: a.x + noteW(m), y: a.y };
	}

	// Whether something attached to `on` is drawn now: in the preview of a past revision, what hangs
	// on a page that was not there then is not.
	/** @param {string | null | undefined} on */
	const placed = (on) => !on || originOf(on) !== null || (!preview && !frameIdsEver.has(on));
	// The frames of the live board: a mark on one of them is hidden in a preview without it, while
	// a mark on something this page never saw (a note it has not read yet) stays at its own place.
	/** @type {Set<string>} */
	let frameIdsEver = new Set();

	/** The threads of the board as this reader sees them. */
	const roots = () =>
		comments.filter(
			(c) => c.parentId === null && (!c.deleted || comments.some((r) => r.parentId === c.id)),
		);
	/** @param {string} id */
	const repliesOf = (id) => comments.filter((c) => c.parentId === id && !c.deleted);
	/** @param {Comment} c @returns {string | null} */
	const anchorOn = (c) => c.anchor?.board?.on ?? null;
	/** @param {string} id */
	const threadsOn = (id) => roots().filter((c) => anchorOn(c) === id);
	/**
	 * A stroke or an arrow is spent once every thread on it is resolved: it was feedback, and it
	 * was dealt with. A note is content and never is.
	 * @param {Mark} m
	 */
	const spent = (m) => {
		if (m.kind === 'note') return false;
		const ts = threadsOn(m.id);
		return ts.length > 0 && ts.every((c) => c.resolvedAt !== null);
	};
	/** @param {Mark} m */
	const openOn = (m) => threadsOn(m.id).filter((c) => c.resolvedAt === null).length;
	/** The marks drawn now: in a preview, today's marks in grey, those on missing pages hidden. */
	const visibleMarks = () =>
		marks.filter(
			(m) =>
				(m.kind === 'arrow'
					? endsOf(m).every((e) => placed(e.on))
					: placed(m.on) && (m.on === null || originOf(m.on) !== null || !preview)) &&
				!(ui.hideResolved && spent(m)),
		);
	/** Where a thread's pin stands, following the frame or the mark it is on. @param {Comment} c */
	function pinPoint(c) {
		const b = c.anchor?.board ?? { x: 0, y: 0, on: null };
		const m = b.on ? markById(b.on) : null;
		if (m && !m.pending) return markTip(m);
		const f = b.on ? frameById(b.on) : null;
		if (f) return { x: f.x + b.x, y: f.y + b.y };
		return { x: Number(b.x) || 0, y: Number(b.y) || 0 };
	}
	/** The threads with a pin on screen. */
	const visibleThreads = () =>
		roots().filter((c) => {
			if (ui.hideResolved && c.resolvedAt !== null) return false;
			const on = anchorOn(c);
			if (!on || markById(on)) return true;
			return !preview || frameById(on) !== null || !frameIdsEver.has(on);
		});
	/**
	 * What a thread is on, for its box and the list: a page, a note or drawing and whose, or
	 * what was there and is gone (DESIGN #32).
	 * @param {Comment} c
	 */
	function onLabel(c) {
		const b = c.anchor?.board ?? {};
		if (b.was === 'frame') return T.onRemovedPage;
		const on = b.on ?? null;
		if (!on) return null;
		const m = markById(on);
		if (m) return T.onMark(m.kind, m.author.name);
		const f = frameById(on);
		if (f) return T.onPage(frameTitle(f));
		const k = kinds.get(on);
		return k ? T.onDeleted(k) : T.onDeleted('ink');
	}

	// What is under a point: the note on top, the frame on top.
	/** @param {number} wx @param {number} wy @param {string} [except] */
	function frameAt(wx, wy, except) {
		const fs = cur()?.frames ?? [];
		for (let i = fs.length - 1; i >= 0; i--) {
			const f = fs[i];
			if (f.id !== except && wx >= f.x && wx <= f.x + f.w && wy >= f.y && wy <= f.y + f.h) return f;
		}
		return null;
	}
	/** @param {number} wx @param {number} wy @param {string} [except] */
	function noteAt(wx, wy, except) {
		const ns = visibleMarks().filter((m) => m.kind === 'note' && m.id !== except && !m.pending);
		for (let i = ns.length - 1; i >= 0; i--) {
			const r = markRect(ns[i]);
			if (wx >= r.x0 && wx <= r.x1 && wy >= r.y0 && wy <= r.y1) return ns[i];
		}
		return null;
	}
	/**
	 * A point attached to the note or the frame under it, in coordinates relative to it; a point of
	 * the plane otherwise. A note never attaches to itself, nor to a note attached to it.
	 * @param {number} wx @param {number} wy @param {string} [self]
	 * @returns {End}
	 */
	function attach(wx, wy, self) {
		const n = noteAt(wx, wy, self);
		if (n && !(self && dependsOn(n, self))) {
			const o = absOf(n);
			return { on: n.id, x: Math.round(wx - o.x), y: Math.round(wy - o.y) };
		}
		const f = frameAt(wx, wy);
		if (f) return { on: f.id, x: Math.round(wx - f.x), y: Math.round(wy - f.y) };
		return { on: null, x: Math.round(wx), y: Math.round(wy) };
	}
	/** Whether `m` hangs, directly or through notes, on the mark `id`. @param {Mark} m @param {string} id */
	function dependsOn(m, id) {
		let on = m.on;
		for (let i = 0; on && i < 5; i++) {
			if (on === id) return true;
			on = markById(on)?.on ?? null;
		}
		return false;
	}
	/** @param {number} px @param {number} py @param {number} ax @param {number} ay @param {number} bx @param {number} by */
	function segDist(px, py, ax, ay, bx, by) {
		const dx = bx - ax;
		const dy = by - ay;
		const l = dx * dx + dy * dy;
		const t = l ? clamp(((px - ax) * dx + (py - ay) * dy) / l, 0, 1) : 0;
		return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
	}
	/**
	 * The stroke or arrow under a point, the last drawn first, within 10 screen pixels of its
	 * line: they lie over pages and sections, and win over what is under them.
	 * @param {number} wx @param {number} wy
	 */
	function markAt(wx, wy) {
		const drawn = visibleMarks().filter((m) => m.kind !== 'note' && !m.pending);
		const ordered = [...drawn.filter(spent), ...drawn.filter((m) => !spent(m))].reverse();
		for (const m of ordered) {
			const tol = Math.max((m.data.width ?? 6) / 2, 10 / view.z);
			const pts =
				m.kind === 'ink'
					? pointsOf(m)
					: endsOf(m)
							.map(endAbs)
							.map((p) => [p.x, p.y]);
			if (pts.length === 1 && Math.hypot(wx - pts[0][0], wy - pts[0][1]) <= tol) return m;
			for (let i = 1; i < pts.length; i++) {
				if (segDist(wx, wy, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= tol) return m;
			}
		}
		return null;
	}

	// Rendering. Sections, arrows and strokes are drawn again on every change; frames, notes, the
	// buttons of drawings and pins are kept by id, so the focus stays where it is.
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
			noteEls.clear();
			inkMarks.replaceChildren();
			overlay.replaceChildren();
			markButtons.replaceChildren();
			markEls.clear();
			pinLayer.replaceChildren();
			pinEls.clear();
			minimap.hidden = true;
			playButton.hidden = true;
			titleEl.textContent = '';
			composedEl.textContent = '';
			ui.sel = [];
			ui.thread = '';
			ui.side = '';
			renderChrome();
			return;
		}
		frameIdsEver = new Set([...frameIdsEver, ...board.frames.map((f) => f.id)]);
		renderPlane();
		renderMinimap();
		renderChrome();
		applyView();
	}

	function renderPlane() {
		if (!cur()) return;
		plane.dataset.mode = readOnly() ? 'select' : ui.tool;
		plane.classList.toggle('team', team() && !readOnly());
		plane.classList.toggle('past', readOnly());
		renderSections();
		renderFrames();
		renderArrows();
		renderNotes();
		renderInk();
		renderMarkButtons();
		renderPins();
	}

	// The bars and panels are built again when something changes: while a control of theirs is held
	// down that waits for its release, or a change arriving from someone else in between would take
	// the control away and lose the click.
	let pressed = false;
	let drawAfter = false;
	document.addEventListener(
		'pointerdown',
		(e) => {
			pressed = e.target instanceof Element && e.target.closest('.chrome button') !== null;
		},
		true,
	);
	function released() {
		pressed = false;
		if (!drawAfter) return;
		drawAfter = false;
		renderChrome();
	}
	for (const type of ['pointerup', 'pointercancel']) {
		// The click comes right after the release, and finds the control still there.
		document.addEventListener(type, () => setTimeout(released), true);
	}
	document.addEventListener('click', () => (pressed = false), true);

	function renderChrome() {
		if (pressed) return void (drawAfter = true);
		renderBar();
		renderBanner();
		renderTools();
		renderCtx();
		renderSide();
		renderThread();
		renderMessage();
		placeFloating();
	}

	function renderMessage() {
		const l = cur();
		const empty = status === 'ready' && l !== null && l.frames.length === 0;
		/** @type {Record<typeof status, string[]>} */
		const texts = {
			loading: [T.loading],
			missing: [T.missingTitle, T.missingBody],
			gone: [T.goneTitle, T.goneBody],
			error: [T.errorTitle, errorWhy],
			ready: empty ? [T.emptyTitle, team() ? T.emptyTeam : T.emptyGuest] : [],
		};
		const t = texts[status];
		message.hidden = t.length === 0;
		message.classList.toggle('full', status === 'gone' || status === 'missing');
		const blocked = addBlocked();
		fill(
			message,
			t[0] ? h('strong', {}, t[0]) : null,
			t[1] ? h('p', {}, t[1]) : null,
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
			empty && team() && !readOnly()
				? h(
						'button',
						{
							type: 'button',
							class: 'btn primary',
							disabled: blocked !== null,
							title: blocked ?? undefined,
							onclick: () => addPage(),
						},
						icon(I.plus),
						T.addPage,
					)
				: null,
		);
	}

	function renderBar() {
		const l = cur();
		offlineEl.hidden = !ui.offline;
		if (!l || status !== 'ready') {
			commentsButton.hidden = true;
			moreButton.hidden = status !== 'ready';
			return;
		}
		commentsButton.hidden = false;
		moreButton.hidden = false;
		titleEl.textContent = l.title;
		titleEl.title = l.title;
		document.title = l.title;
		const by = l.lastBy ?? l.by;
		composedEl.textContent = T.changedBy(person(by), ago(l.updatedAt));
		composedEl.title = new Date(l.updatedAt).toLocaleString(undefined, {
			dateStyle: 'full',
			timeStyle: 'short',
		});
		playButton.hidden = l.order.length === 0;
		const open = roots().filter((c) => c.resolvedAt === null).length;
		commentsCount.textContent = String(open);
		commentsCount.hidden = open === 0;
		commentsButton.setAttribute('aria-label', T.commentsLabel(open));
		commentsButton.setAttribute('aria-pressed', String(ui.side === 'comments'));
		commentsButton.classList.toggle('on', ui.side === 'comments');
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
		playIcon.innerHTML = ui.playing ? I.stop : I.play;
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
	/** A moment as a reader says it: the time today, the day and time otherwise. @param {string} iso */
	function when(iso) {
		const d = new Date(iso);
		const today = new Date().toDateString() === d.toDateString();
		return d.toLocaleString(italian ? 'it-IT' : 'en-GB', {
			...(today ? {} : { day: 'numeric', month: 'short' }),
			hour: '2-digit',
			minute: '2-digit',
		});
	}

	/**
	 * A moment in a sentence: the time today, the day and the time otherwise.
	 * @param {string} iso
	 */
	function moment(iso) {
		const d = new Date(iso);
		const locale = italian ? 'it-IT' : 'en-GB';
		const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
		if (new Date().toDateString() === d.toDateString()) return T.todayAt(time);
		return T.dayAt(d.toLocaleDateString(locale, { day: 'numeric', month: 'short' }), time);
	}

	function renderBanner() {
		banner.hidden = !preview;
		if (preview) {
			bannerText.textContent = T.previewing(moment(preview.at), person(preview.by));
			bannerRestore.hidden = !team() || preview.rev === board?.rev;
		}
		// The plane and the side panel start under the bar, and under the banner when it shows.
		const top = 48 + (preview ? banner.offsetHeight : 0);
		document.documentElement.style.setProperty('--top', `${top}px`);
	}

	/** @param {HTMLElement | SVGElement} el @param {number} x @param {number} y @param {number} [w] @param {number} [hgt] */
	function place(el, x, y, w, hgt) {
		el.style.left = `${x}px`;
		el.style.top = `${y}px`;
		if (w !== undefined) el.style.width = `${w}px`;
		if (hgt !== undefined) el.style.height = `${hgt}px`;
	}

	/**
	 * Keeps the children of a layer in step with a list, by key: an element stays while its item
	 * does, so the focus on it survives a change of the data.
	 * @template T
	 * @param {HTMLElement} layer @param {Map<string, HTMLElement>} els @param {T[]} items
	 * @param {(item: T) => string} key @param {(item: T) => HTMLElement} make
	 * @param {(el: HTMLElement, item: T) => void} update
	 */
	function sync(layer, els, items, key, make, update) {
		const keep = new Set(items.map(key));
		for (const [k, el] of els) {
			if (!keep.has(k)) {
				el.remove();
				els.delete(k);
			}
		}
		let prev = /** @type {Element | null} */ (null);
		for (const item of items) {
			const k = key(item);
			let el = els.get(k);
			if (!el) {
				el = make(item);
				els.set(k, el);
			}
			update(el, item);
			const at = prev ? prev.nextElementSibling : layer.firstElementChild;
			if (at !== el) layer.insertBefore(el, at);
			prev = el;
		}
	}

	/** @type {Map<string, HTMLElement>} */
	const sectionEls = new Map();
	function renderSections() {
		const l = cur();
		if (!l) return;
		sync(
			sectionLayer,
			sectionEls,
			l.sections,
			(s) => s.id,
			(s) => {
				const el = h(
					'section',
					{ class: 'sec' },
					h('button', { type: 'button', class: 'stitle' }, h('span', {}), h('small', {})),
				);
				el.dataset.section = s.id;
				return el;
			},
			(el, s) => {
				place(el, s.x, s.y, s.w, s.h);
				const empty = !l.frames.some((f) => f.section === s.id);
				el.classList.toggle('empty', empty);
				el.classList.toggle('selected', isSel('section', s.id));
				el.classList.toggle('target', ui.drop === s.id);
				const b = /** @type {HTMLElement} */ (el.querySelector('.stitle'));
				b.hidden = !s.title && !s.note && !team();
				const [span, small] = /** @type {HTMLElement[]} */ ([...b.children]);
				span.textContent = s.title || (team() ? T.untitledSection : '');
				small.textContent = s.note ?? '';
				small.hidden = !s.note;
				b.setAttribute('aria-label', T.sectionLabel(s.title || T.untitledSection));
				b.setAttribute('aria-pressed', String(isSel('section', s.id)));
			},
		);
	}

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
		const l = cur();
		if (!l) return;
		/** @type {Map<string, Frame[]>} */
		const groups = new Map();
		for (const f of l.frames) {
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
	/** Open threads on the page a frame shows. @param {string} id */
	const openIn = (id) => openCounts.get(id) ?? threads[id] ?? 0;

	function renderFrames() {
		const l = cur();
		if (!l) return;
		nameFrames();
		const ids = new Set(l.frames.map((f) => f.id));
		for (const [id, v] of views) {
			if (!ids.has(id)) {
				v.el.remove();
				views.delete(id);
				openCounts.delete(id);
			}
		}
		for (const f of l.frames) {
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
		const grab = h('button', { type: 'button', class: 'grab' });
		grab.dataset.kind = 'head';
		const open = /** @type {HTMLAnchorElement} */ (
			h(
				'a',
				{ class: 'open', target: '_blank', rel: 'noopener', title: T.openHint },
				h('span', {}, T.open),
				icon(I.open),
			)
		);
		const head = h('div', { class: 'fhead' }, grab, open);
		const ph = h('div', { class: 'ph' });
		// The body is not a stop of its own on the keyboard path: the head's button is the frame's.
		const shield = h('button', { type: 'button', class: 'shield', tabindex: '-1' });
		shield.dataset.kind = 'body';
		const body = h('div', { class: 'fbody' }, ph, shield);
		const handle = h('div', { class: 'handle', 'aria-hidden': 'true' });
		handle.dataset.kind = 'handle';
		const el = h('div', { class: 'frm' }, head, body, handle);
		el.dataset.frame = id;
		return { el, head, grab, open, body, ph, shield, iframe: null, src: null };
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
		if (f.pinned && f.version !== null) return [h('span', { class: 'chip ver' }, `v${f.version}`)];
		return [];
	}

	/** @param {FrameView} v @param {Frame} f */
	function updateFrame(v, f) {
		place(v.el, f.x, f.y, f.w, f.h);
		const l = cur();
		const step = l ? l.order.indexOf(f.id) : -1;
		const title = baseTitle(f);
		const label = frameTitle(f);
		const open = openIn(f.id);
		const sel = isSel('frame', f.id);
		v.el.classList.toggle('using', ui.using === f.id);
		v.el.classList.toggle('off', !f.src);
		v.el.classList.toggle('selected', sel);
		v.el.classList.toggle('only', sel && ui.sel.length === 1);
		fill(
			v.grab,
			step >= 0
				? h('span', { class: `step${ui.step === f.id ? ' on' : ''}` }, String(step + 1))
				: null,
			h('span', { class: 'ftitle', title: label }, title),
			...chips(f),
			open > 0
				? h(
						'span',
						{ class: 'chip threads', title: T.openThreads(open) },
						icon(I.comment),
						String(open),
					)
				: null,
			h('span', { class: 'pv' }, T.preview),
		);
		const version = f.proposal
			? T.proposal
			: f.pinned && f.version !== null
				? T.versionN(f.version)
				: T.latestVersion;
		v.grab.setAttribute(
			'aria-label',
			T.frameLabel(step >= 0 ? step + 1 : null, label, version, f.w, f.h, open),
		);
		v.grab.setAttribute('aria-pressed', String(sel));
		v.open.hidden = !f.link;
		if (f.link) {
			v.open.href = f.link;
			v.open.setAttribute('aria-label', T.openLabel(label));
		}
		const why =
			f.state === 'gone'
				? T.goneFrameBody
				: f.state === 'discarded'
					? T.discardedBody
					: f.src === null && f.state === 'ok'
						? T.addingFrame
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
		let tag = /** @type {HTMLElement | null} */ (v.el.querySelector('.size-tag'));
		if (ui.resizing === f.id) {
			if (!tag) {
				tag = h('div', { class: 'size-tag' });
				v.el.append(tag);
			}
			const preset = SIZES.find((s) => s[1] === f.w);
			tag.textContent = `${f.w} × ${f.h}${preset ? ` · ${T.size[preset[0]]}` : ''}`;
		} else tag?.remove();
	}

	/** @param {FrameView} v */
	function mount(v) {
		if (v.iframe || !v.src) return;
		const iframe = document.createElement('iframe');
		iframe.title = v.grab.querySelector('.ftitle')?.getAttribute('title') ?? '';
		iframe.setAttribute('allow', 'clipboard-write; fullscreen');
		iframe.tabIndex = -1;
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
		const l = cur();
		if (!l || status !== 'ready') return;
		const r = visibleRect();
		const mx = (r.x1 - r.x0) / 2;
		const my = (r.y1 - r.y0) / 2;
		/** @type {Rect} */
		const near = { x0: r.x0 - mx, y0: r.y0 - my, x1: r.x1 + mx, y1: r.y1 + my };
		const cx = r.x0 + mx;
		const cy = r.y0 + my;
		const ranked = [];
		for (const f of l.frames) {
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

	// Arrows from the layout: a link from one page to another, solid; a proposal of a version,
	// dashed and blue. Their stroke, and the heads that follow it, keep a readable width when
	// zoomed out. Drawn arrows are marks, full and colored, in the ink layer.
	function renderArrows() {
		const l = cur();
		if (!l) return;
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
		for (const a of l.arrows) {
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

	// Notes: content of the board, scaled with it, 440 wide by default and as tall as their text,
	// with who wrote them and when. The one being written holds a field instead of its text.
	/** @type {Map<string, HTMLElement>} */
	const noteEls = new Map();
	/** @type {HTMLTextAreaElement | null} */
	let noteField = null;
	function renderNotes() {
		const list = visibleMarks().filter((m) => m.kind === 'note');
		if (ui.newNote) list.push(ui.newNote);
		sync(
			noteLayer,
			noteEls,
			list,
			(m) => m.id,
			(m) => {
				const el = h('div', { class: 'bnote', tabindex: '0', role: 'button' });
				el.dataset.note = m.id;
				return el;
			},
			(el, m) => {
				const a = absOf(m);
				place(el, a.x, a.y, noteW(m));
				const editing = ui.editing === m.id;
				el.className = `bnote nc${m.data.color}`;
				el.classList.toggle('mine', m.canEdit && !readOnly());
				el.classList.toggle('selected', isSel('mark', m.id));
				el.classList.toggle('past', readOnly());
				el.classList.toggle('editing', editing);
				el.setAttribute(
					'aria-label',
					T.noteLabel(m.author.name, m.teamOnly, m.data.text ?? '', threadsOn(m.id).length),
				);
				el.setAttribute('aria-pressed', String(isSel('mark', m.id)));
				const foot = h(
					'div',
					{ class: 'nby' },
					h('span', {}, `${m.author.name} · ${when(m.createdAt)}`),
					m.teamOnly ? h('span', { class: 'chip team' }, T.teamOnly) : null,
				);
				if (editing) {
					if (!noteField || !el.contains(noteField)) {
						noteField = makeNoteField(m);
						const isNew = ui.newNote?.id === m.id;
						fill(
							el,
							noteField,
							isNew ? null : foot,
							isNew && team()
								? h(
										'label',
										{ class: 'ncheck' },
										h('input', {
											type: 'checkbox',
											checked: ui.newNoteTeam,
											onchange: (/** @type {Event} */ e) =>
												(ui.newNoteTeam = /** @type {HTMLInputElement} */ (e.target).checked),
										}),
										T.teamOnly,
									)
								: null,
						);
						const field = noteField;
						requestAnimationFrame(() => {
							if (!field.isConnected) return;
							field.focus({ preventScroll: true });
							field.setSelectionRange(field.value.length, field.value.length);
							grow(field);
						});
					}
					return;
				}
				fill(el, h('div', { class: 'ntext' }, m.data.text ?? ''), foot);
			},
		);
	}
	/** @param {HTMLTextAreaElement} ta */
	const grow = (ta) => {
		ta.style.height = 'auto';
		ta.style.height = `${ta.scrollHeight}px`;
	};
	/** @param {Mark} m */
	function makeNoteField(m) {
		const ta = /** @type {HTMLTextAreaElement} */ (
			h('textarea', {
				class: 'nfield',
				maxLength: 4000,
				placeholder: T.notePlaceholder,
				'aria-label': T.noteField,
				value: m.data.text ?? '',
			})
		);
		ta.addEventListener('input', () => grow(ta));
		ta.addEventListener('keydown', (e) => {
			e.stopPropagation();
			if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
				e.preventDefault();
				endEdit();
			}
		});
		ta.addEventListener('blur', () =>
			setTimeout(() => {
				const t = /** @type {Element | null} */ (document.activeElement);
				if (ui.editing === m.id && ta.isConnected && t !== ta && !t?.closest('.ncheck')) endEdit();
			}, 0),
		);
		return ta;
	}

	// Strokes and arrows, one SVG over the world. Spent ones first and grey, so the live ones are
	// drawn over them; the selected ones with a halo. The gesture under way goes in the overlay.
	function renderInk() {
		const drawn = visibleMarks().filter((m) => m.kind !== 'note');
		const ordered = [...drawn.filter(spent), ...drawn.filter((m) => !spent(m))];
		/** @type {Element[]} */
		const out = [];
		for (const m of ordered) {
			const off = spent(m);
			const g = svg('g', {
				class: `mk${off ? ' spent' : ''}${isSel('mark', m.id) ? ' selected' : ''}${readOnly() ? ' past' : ''}`,
			});
			const w = m.data.width ?? 6;
			const color = off ? 0 : m.data.color;
			const d =
				m.kind === 'ink'
					? smooth(pointsOf(m))
					: (() => {
							const [a, b] = endsOf(m).map(endAbs);
							return `M${a.x} ${a.y}L${b.x} ${b.y}`;
						})();
			g.append(svg('path', { class: 'halo', d, 'stroke-width': w + 16 / view.z }));
			const line = svg('path', {
				class: `stroke c${color}`,
				d,
				'stroke-width': w,
			});
			if (m.kind === 'arrow') line.setAttribute('marker-end', `url(#bh${color})`);
			g.append(line);
			out.push(g);
		}
		inkMarks.replaceChildren(...out);
	}

	/** A line through the points, smoothed into quadratic curves. @param {number[][]} pts */
	function smooth(pts) {
		if (pts.length === 0) return '';
		if (pts.length < 3) return `M${pts.map((p) => p.join(' ')).join('L')}`;
		let d = `M${pts[0][0]} ${pts[0][1]}`;
		for (let i = 1; i < pts.length - 1; i++) {
			const mx = (pts[i][0] + pts[i + 1][0]) / 2;
			const my = (pts[i][1] + pts[i + 1][1]) / 2;
			d += `Q${pts[i][0]} ${pts[i][1]} ${mx} ${my}`;
		}
		const l = pts[pts.length - 1];
		return `${d}L${l[0]} ${l[1]}`;
	}

	// The keyboard's way to a stroke or an arrow: a button over its box, in the Tab order after
	// the frames and the notes, named for who drew it, on what, and its threads, so it can be
	// selected, commented on and deleted without a pointer.
	/** @type {Map<string, HTMLElement>} */
	const markEls = new Map();
	function renderMarkButtons() {
		const list = readOnly() ? [] : visibleMarks().filter((m) => m.kind !== 'note' && !m.pending);
		sync(
			markButtons,
			markEls,
			list,
			(m) => m.id,
			(m) => {
				const b = h('button', { type: 'button', class: 'mkb' });
				b.dataset.mark = m.id;
				return b;
			},
			(el, m) => {
				const r = markRect(m);
				place(el, r.x0, r.y0, Math.max(1, r.x1 - r.x0), Math.max(1, r.y1 - r.y0));
				el.setAttribute('aria-label', drawingLabel(m));
				el.setAttribute('aria-pressed', String(isSel('mark', m.id)));
			},
		);
	}
	/** @param {Mark} m */
	function drawingLabel(m) {
		const on = m.kind === 'arrow' ? endsOf(m)[1].on : m.on;
		const f = on ? frameById(on) : null;
		const n = !f && on ? markById(on) : null;
		const where = f ? frameTitle(f) : n ? T.aNote : '';
		return T.drawingLabel(m.kind, m.author.name, where, spent(m), openOn(m));
	}

	// Pins: the threads of the board, at a constant size on screen, numbered, with the draft's
	// pin while a new one is written.
	/** @type {Map<string, HTMLElement>} */
	const pinEls = new Map();
	function renderPins() {
		/** @type {{ id: string, at: { x: number, y: number }, c: Comment | null }[]} */
		const list = visibleThreads().map((c) => ({ id: c.id, at: pinPoint(c), c }));
		if (ui.draft) {
			const d = ui.draft;
			const m = d.on ? markById(d.on) : null;
			list.push({ id: 'draft', at: m ? markTip(m) : endAbs(d), c: null });
		}
		sync(
			pinLayer,
			pinEls,
			list,
			(p) => p.id,
			(p) => {
				const b = h('button', { type: 'button', class: 'bpin' });
				b.dataset.pin = p.id;
				return b;
			},
			(el, p) => {
				const c = p.c;
				place(el, p.at.x, p.at.y);
				el.className = `bpin${!c ? ' draft' : c.resolvedAt ? ' done' : c.teamOnly ? ' team' : ''}${ui.thread === p.id ? ' active' : ''}${readOnly() ? ' past' : ''}`;
				el.textContent = c ? String(c.number ?? '') : '+';
				el.setAttribute(
					'aria-label',
					c ? T.pinLabel(c.number, c.resolvedAt !== null, c.teamOnly, c.body) : T.newComment,
				);
			},
		);
	}

	// The tools, at the bottom in the middle: Select, Note, Pen, Arrow, Comment, then Undo and Redo,
	// then Add page for the team. A tool that writes is off, with the reason, when the page is
	// offline or a limit is reached; the whole bar steps back while a frame is in use.
	/** @type {['select' | 'note' | 'pen' | 'arrow' | 'comment', string, string][]} */
	const TOOLS = [
		['select', 'select', 'V'],
		['note', 'note', 'N'],
		['pen', 'pen', 'P'],
		['arrow', 'arrow', 'A'],
		['comment', 'comment', 'C'],
	];
	/** Why nothing can be written now, or null. */
	const writeBlocked = () => (ui.offline ? T.backOnline : me?.revoked ? T.linkRevoked : null);
	/** Why no note or drawing can be added now, or null. */
	function markBlocked() {
		const w = writeBlocked();
		if (w) return w;
		if (ui.markLimit) return ui.markLimit;
		if (marks.length >= LIMITS.marks) return T.limitMarks;
		if (!team() && marks.filter((m) => m.mine).length >= LIMITS.guest) return T.limitGuest;
		return null;
	}
	/** Why no page can be added now, or null. */
	function addBlocked() {
		const w = writeBlocked();
		if (w) return w;
		if ((board?.frames.length ?? 0) >= LIMITS.frames) return T.limitFrames;
		return null;
	}
	/** @param {string} tool */
	const toolBlocked = (tool) =>
		tool === 'select' ? null : tool === 'comment' ? writeBlocked() : markBlocked();

	function renderTools() {
		const show = status === 'ready' && !readOnly() && !ui.playing && cur() !== null;
		tools.hidden = !show;
		swatches.hidden = true;
		if (!show) return;
		tools.classList.toggle('dim', ui.using !== '');
		const small = phone.matches;
		/** @type {(Node | null)[]} */
		const items = TOOLS.map(([id, ic, key]) => {
			const off = toolBlocked(id);
			return h(
				'button',
				{
					type: 'button',
					class: 't',
					'aria-pressed': String(ui.tool === id),
					'aria-label': T.tool[id],
					'aria-description': off ?? undefined,
					'data-tip': off ?? T.tool[id],
					'data-key': key,
					disabled: off !== null,
					onclick: () => setTool(id),
				},
				icon(I[/** @type {keyof typeof I} */ (ic)]),
			);
		});
		if (!small) {
			items.push(
				h('span', { class: 'sep' }),
				h(
					'button',
					{
						type: 'button',
						class: 't',
						'aria-label': T.undo,
						'data-tip': T.undo,
						'data-key': `${MOD}Z`,
						disabled: undoStack.length === 0 || writeBlocked() !== null,
						onclick: () => undo(),
					},
					icon(I.undo),
				),
				h(
					'button',
					{
						type: 'button',
						class: 't',
						'aria-label': T.redo,
						'data-tip': T.redo,
						'data-key': `⇧${MOD}Z`,
						disabled: redoStack.length === 0 || writeBlocked() !== null,
						onclick: () => redo(),
					},
					icon(I.redo),
				),
			);
		}
		if (team()) {
			const off = addBlocked();
			items.push(
				h('span', { class: 'sep' }),
				small
					? h(
							'button',
							{
								type: 'button',
								class: 't',
								'aria-label': T.addPage,
								'aria-description': off ?? undefined,
								'data-tip': off ?? T.addPage,
								disabled: off !== null,
								onclick: () => addPage(),
							},
							icon(I.plus),
						)
					: h(
							'button',
							{
								type: 'button',
								class: 'btn primary add',
								'aria-description': off ?? undefined,
								'data-tip': off ?? T.addPageHint,
								disabled: off !== null,
								onclick: () => addPage(),
							},
							icon(I.plus),
							T.page,
						),
			);
		}
		keepFocus(tools, () => tools.replaceChildren(...items.filter((x) => x !== null)));
		const kind = ui.tool === 'pen' || ui.tool === 'arrow' ? ui.tool : null;
		if (kind && !ui.using) {
			swatches.hidden = false;
			swatches.setAttribute('aria-label', T.color);
			keepFocus(swatches, () =>
				swatches.replaceChildren(
					...[1, 2, 3, 4].map((c) =>
						h('button', {
							type: 'button',
							class: `sw c${c}`,
							'aria-label': T.inkColors[c - 1],
							'aria-pressed': String(ui.color[kind] === c),
							onclick: () => {
								ui.color[kind] = c;
								renderTools();
							},
						}),
					),
				),
			);
		}
	}

	// The bar over the selection: only the actions of what is selected, at most four and ⋯.
	function renderCtx() {
		const one = ui.sel.length === 1 ? ui.sel[0] : null;
		if (ui.sel.length === 0 || readOnly() || ui.editing || ui.using || (gesture && gesture.moved)) {
			ctx.hidden = true;
			return;
		}
		const off = writeBlocked();
		const del = h(
			'button',
			{
				type: 'button',
				class: 'btn quiet icon danger',
				'aria-label': T.del,
				'data-tip': off ?? T.del,
				'data-key': T.delKey,
				disabled: off !== null,
				onclick: () => deleteSelection(),
			},
			icon(I.trash),
		);
		const sep = () => h('span', { class: 'sep' });
		/** @type {(Node | null)[]} */
		let items = [];
		if (!one) {
			const allowed = ui.sel.every((s) => mayDelete(s));
			items = [
				h('span', { class: 'n' }, T.selectedN(ui.sel.length)),
				allowed ? sep() : null,
				allowed ? del : null,
			];
		} else if (one.t === 'frame') {
			const f = frameById(one.id);
			if (!f) return void (ctx.hidden = true);
			items = [
				h(
					'button',
					{ type: 'button', class: 'btn quiet', onclick: () => activate(f.id, true) },
					icon(I.use),
					T.use,
				),
				!off
					? h(
							'button',
							{ type: 'button', class: 'btn quiet', onclick: () => commentOnFrame(f) },
							icon(I.comment),
							T.commentVerb,
						)
					: null,
			];
			if (team()) {
				items.push(
					sep(),
					...SIZES.map(([k, w, hh]) =>
						h(
							'button',
							{
								type: 'button',
								class: 'btn quiet icon',
								'aria-pressed': String(f.w === w),
								'aria-label': `${T.size[k]}, ${w}`,
								'data-tip': `${T.size[k]} · ${w}`,
								disabled: off !== null,
								onclick: () => resizeTo(f, w, hh),
							},
							icon(I[k]),
						),
					),
					sep(),
					h(
						'button',
						{
							type: 'button',
							class: 'btn quiet icon',
							'aria-label': T.moreOnPage,
							'aria-haspopup': 'menu',
							onclick: (/** @type {Event} */ e) =>
								frameMenu(/** @type {HTMLElement} */ (e.currentTarget), f),
						},
						icon(I.more),
					),
					del,
				);
			}
		} else if (one.t === 'section') {
			const s = sectionById(one.id);
			if (!s || !team()) return void (ctx.hidden = true);
			items = [
				h(
					'button',
					{
						type: 'button',
						class: 'btn quiet',
						disabled: off !== null,
						onclick: () => renameSection(s),
					},
					T.rename,
				),
				sep(),
				del,
			];
		} else {
			const m = markById(one.id);
			if (!m || m.pending) return void (ctx.hidden = true);
			const comment = off
				? null
				: h(
						'button',
						{ type: 'button', class: 'btn quiet', onclick: () => commentOn(m.id) },
						icon(I.comment),
						T.commentVerb,
					);
			if (!m.canEdit) {
				items = [
					h('span', { class: 'n' }, T.markOf(m.kind, m.author.name)),
					comment ? sep() : null,
					comment,
				];
			} else {
				const pal = m.kind === 'note' ? 'nc' : 'c';
				const names = m.kind === 'note' ? T.noteColors : T.inkColors;
				items = [
					comment,
					comment ? sep() : null,
					...[1, 2, 3, 4].map((c) =>
						h('button', {
							type: 'button',
							class: `sw ${pal}${c}`,
							'aria-label': names[c - 1],
							'aria-pressed': String(m.data.color === c),
							disabled: off !== null,
							onclick: () => recolor(m, c),
						}),
					),
					m.kind === 'note' ? sep() : null,
					m.kind === 'note'
						? h(
								'button',
								{
									type: 'button',
									class: 'btn quiet',
									disabled: off !== null,
									onclick: () => startEdit(m.id),
								},
								icon(I.pencil),
								T.edit,
							)
						: null,
					sep(),
					del,
				];
			}
		}
		const kept = items.filter((x) => x !== null);
		if (kept.length === 0) return void (ctx.hidden = true);
		keepFocus(ctx, () => ctx.replaceChildren(...kept));
		ctx.hidden = false;
	}

	/** The box around the selection, on the plane. @returns {Rect | null} */
	function selBox() {
		let x0 = Infinity;
		let y0 = Infinity;
		let x1 = -Infinity;
		let y1 = -Infinity;
		const head = 50 * clamp(0.7 / view.z, 1, 4);
		for (const s of ui.sel) {
			/** @type {Rect | null} */
			let r = null;
			if (s.t === 'frame') {
				const f = frameById(s.id);
				if (f) r = { ...frameRect(f), y0: f.y - head };
			} else if (s.t === 'section') {
				const sec = sectionById(s.id);
				if (sec) r = { ...sectionRect(sec), y0: sec.y - head };
			} else {
				const m = markById(s.id);
				if (m) r = markRect(m);
			}
			if (!r) continue;
			x0 = Math.min(x0, r.x0);
			y0 = Math.min(y0, r.y0);
			x1 = Math.max(x1, r.x1);
			y1 = Math.max(y1, r.y1);
		}
		return x0 === Infinity ? null : { x0, y0, x1, y1 };
	}

	/** @param {number} wx @param {number} wy */
	function toScreen(wx, wy) {
		const r = plane.getBoundingClientRect();
		return { x: r.left + view.x + wx * view.z, y: r.top + view.y + wy * view.z };
	}
	/** @param {number} cx @param {number} cy */
	function toWorld(cx, cy) {
		const r = plane.getBoundingClientRect();
		return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z };
	}

	// What floats over the plane next to something on it follows the view: the selection's bar
	// above it (below when it would leave the screen), the thread's box beside its pin, the
	// invite to comment beside the drawing just made, the colors over the tools.
	function placeFloating() {
		const top = plane.getBoundingClientRect().top;
		if (!ctx.hidden) {
			const r = selBox();
			if (!r) ctx.hidden = true;
			else {
				const a = toScreen(r.x0, r.y0);
				const b = toScreen(r.x1, r.y1);
				let x = (a.x + b.x) / 2 - ctx.offsetWidth / 2;
				let y = a.y - ctx.offsetHeight - 10;
				if (y < top + 8) y = Math.min(b.y + 10, innerHeight - ctx.offsetHeight - 90);
				x = clamp(x, 8, innerWidth - ctx.offsetWidth - 8);
				y = clamp(y, top + 8, innerHeight - ctx.offsetHeight - 8);
				ctx.style.left = `${x}px`;
				ctx.style.top = `${y}px`;
			}
		}
		if (!swatches.hidden) {
			const r = tools.getBoundingClientRect();
			swatches.style.left = `${r.left + r.width / 2 - swatches.offsetWidth / 2}px`;
			swatches.style.top = `${r.top - swatches.offsetHeight - 8}px`;
		}
		placeThread();
		placeInvite();
	}

	// Selection.
	/** @param {Sel['t']} t @param {string} id */
	const isSel = (t, id) => ui.sel.some((s) => s.t === t && s.id === id);
	/** @param {Sel[]} items @param {boolean} [add] */
	function select(items, add = false) {
		ui.sel = add
			? [
					...ui.sel.filter((s) => !items.some((i) => i.t === s.t && i.id === s.id)),
					...items.filter((i) => !isSel(i.t, i.id)),
				]
			: items;
		if (ui.sel.length === 1) {
			const s = ui.sel[0];
			const f = s.t === 'frame' ? frameById(s.id) : null;
			const m = s.t === 'mark' ? markById(s.id) : null;
			say(
				f
					? T.selectedFrame(frameTitle(f))
					: m
						? T.selectedMark(m.kind, m.author.name)
						: T.selectedSection,
			);
		} else if (ui.sel.length > 1) say(T.selectedN(ui.sel.length));
		renderPlane();
		renderChrome();
	}
	/** Drops from the selection what is not on screen any more. */
	function pruneSelection() {
		ui.sel = ui.sel.filter((s) =>
			s.t === 'frame'
				? !!frameById(s.id)
				: s.t === 'section'
					? !!sectionById(s.id)
					: !!markById(s.id),
		);
		if (ui.invite && !markById(ui.invite)) ui.invite = '';
	}
	/** @param {Sel} s */
	function mayDelete(s) {
		if (s.t === 'mark') return markById(s.id)?.canEdit === true;
		return team();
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
		if (Math.abs(inkZ - view.z) > 1e-6) {
			// The halo and the hit area of strokes are sized on screen.
			inkZ = view.z;
			renderInk();
		}
		placeMapView();
		placeFloating();
		scheduleSync();
	}
	let inkZ = 0;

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
		const l = cur();
		if (l) {
			for (const s of l.sections) rects.push({ ...sectionRect(s), y0: s.y - 60 });
			for (const f of l.frames) rects.push(frameRect(f));
			for (const m of visibleMarks()) if (m.kind === 'note') rects.push(markRect(m));
		}
		if (rects.length === 0) return { x0: 0, y0: 0, x1: 1000, y1: 600 };
		return {
			x0: Math.min(...rects.map((r) => r.x0)),
			y0: Math.min(...rects.map((r) => r.y0)),
			x1: Math.max(...rects.map((r) => r.x1)),
			y1: Math.max(...rects.map((r) => r.y1)),
		};
	}

	/** The width the board may use: the side panel takes its room on a wide screen. */
	const roomW = () => plane.clientWidth - (ui.side && !narrow.matches ? 360 : 0);

	/** The zoom that fits a rectangle in the plane. @param {Rect} r @param {Pads} pads */
	function fitZoom(r, pads) {
		const aw = Math.max(40, roomW() - pads.l - pads.r);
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

	// The first visit: someone outside the team is told how the board works, once per browser; a
	// member on a touch screen gets the gesture hint. Either goes at the first touch.
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let hintTimer;
	function showHint() {
		const key = team() ? 'webshard:board-hint' : 'webshard:board-guest-hint';
		if (stored(key)) return;
		store(key, '1');
		if (!team()) {
			fill(
				hintBox,
				h('p', {}, h('b', {}, touch.matches ? T.guestHintTouch : T.guestHint)),
				h('p', {}, T.guestHintMore),
				h(
					'div',
					{ class: 'row' },
					h('button', { type: 'button', class: 'btn primary', onclick: () => hideHint() }, T.gotIt),
				),
			);
			hintBox.setAttribute('aria-label', T.howItWorks);
			hintBox.hidden = false;
			return;
		}
		if (!touch.matches) return;
		hint.hidden = false;
		requestAnimationFrame(() => hint.classList.add('on'));
		hintTimer = setTimeout(hideHint, 4000);
	}
	function hideHint() {
		clearTimeout(hintTimer);
		hintBox.hidden = true;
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

	/** Brings a point of the plane into view, at a zoom where a pin reads. @param {{ x: number, y: number }} p */
	function reveal(p) {
		const s = toScreen(p.x, p.y);
		const pr = plane.getBoundingClientRect();
		const right = innerWidth - (ui.side && !narrow.matches ? 360 : 0) - 360;
		if (s.x > pr.left + 24 && s.x < right && s.y > pr.top + 24 && s.y < innerHeight - 140) return;
		const z = Math.max(view.z, PREVIEW_BELOW);
		go({ z, x: roomW() / 2 - 180 - p.x * z, y: plane.clientHeight / 2 - p.y * z }, true);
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
		ui.sel = [];
		ui.invite = '';
		v.el.classList.add('using');
		showUsing(f);
		usingLine.hidden = false;
		// The frame in use has the screen: the minimap would sit over its corner.
		chrome.classList.add('using');
		fitRect(frameRect(f), USE_PADS, true);
		syncLive();
		renderPlane();
		renderChrome();
		say(T.usingSay(frameTitle(f)));
		v.iframe?.focus();
	}

	function leave() {
		if (!ui.using) return;
		views.get(ui.using)?.el.classList.remove('using');
		ui.using = '';
		usingLine.hidden = true;
		chrome.classList.remove('using');
		renderChrome();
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
	const zoomTo = (f) => fitRect({ ...frameRect(f), y0: f.y - 50 }, FRAME_PADS, true);

	/**
	 * A click on a frame's body, or on the background when `id` is empty. `now` uses it at any
	 * zoom: the Use button of the selection says so.
	 * @param {string} id @param {boolean} [now]
	 */
	function activate(id, now = false) {
		if (!id) return leave();
		if (id === ui.using) return;
		const f = frameById(id);
		if (!f) return;
		// A frame this screen cannot show at a usable size opens full screen at the first tap:
		// zooming to it first would only reach the same unusable size.
		if (f.src && cramped(f)) return openSheet(id);
		if ((view.z < PREVIEW_BELOW && !now) || !f.src) {
			leave();
			zoomTo(f);
		} else use(id);
	}

	// Playing the order: the view fits each frame in turn, its step lit, for two seconds. Any
	// input on the plane, a key or a button of the bar stops it; the tools step aside meanwhile.
	function play() {
		const l = cur();
		if (!l || l.order.length === 0) return;
		leave();
		ui.sel = [];
		ui.thread = '';
		ui.draft = null;
		const steps = l.order.map(frameById).filter((f) => f !== null);
		let i = 0;
		ui.playing = true;
		renderPlay();
		renderChrome();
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
		renderChrome();
	}

	// The minimap: the whole board in a corner, the view as a rectangle; a press moves the view.
	let map = { s: 1, x0: 0, y0: 0 };
	function renderMinimap() {
		const l = cur();
		// Under 640 px the minimap would cover a frame; pinching and dragging are enough there.
		if (!l || l.frames.length === 0 || narrow.matches) {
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
			...l.sections.map((x) => box(sectionRect(x), 'sec')),
			...l.frames.map((f) => box(frameRect(f), f.src ? 'fr' : 'fr off')),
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
	// pinch, with every tool; the plain wheel pans and ctrl or cmd with the wheel zooms, which is
	// also what a trackpad pinch sends. With Select, the team drags a frame by its head and a
	// section by its title, resizes a frame from its corner, and Shift drags a rectangle around
	// several things; on a touch screen a head moves only after a press of 300 ms, so a finger that
	// scrolls never moves a page by mistake. Pen draws with one finger, Arrow drags from a point to
	// another, Note and Comment place what they make where the press lands. The plane handles every
	// press itself, so nothing on it is ever selected as text.
	/**
	 * @typedef {{ t: 'frame', id: string, x: number, y: number, section: string | null, keep?: boolean }
	 *   | { t: 'section', id: string, x: number, y: number }
	 *   | { t: 'note' | 'ink', id: string, on: string | null, x: number, y: number, ax: number, ay: number }
	 *   | { t: 'arrow', id: string, from: End, to: End, a: { x: number, y: number }, b: { x: number, y: number } }} Moving
	 */
	/**
	 * @typedef {{ type: 'pan' | 'tap' | 'pending' | 'move' | 'resize' | 'draw' | 'arrow' | 'marquee',
	 *   sx: number, sy: number, wx: number, wy: number, vx: number, vy: number, moved: boolean,
	 *   shift: boolean, touch: boolean, click?: (() => void) | null, t?: Sel['t'], id?: string,
	 *   timer?: ReturnType<typeof setTimeout>, armed?: boolean, dbl?: boolean, items?: Moving[],
	 *   w0?: number, h0?: number, pts?: number[][], width?: number, to?: { x: number, y: number },
	 *   r?: Rect, guides?: number[][], last?: { x: number, y: number, alt: boolean },
	 *   rects?: Map<string, Rect> }} Gesture
	 */
	/** @type {Map<number, { x: number, y: number }>} */
	const pointers = new Map();
	/** @type {Gesture | null} */
	let gesture = null;
	/** @type {{ d: number, mx: number, my: number, z: number, vx: number, vy: number } | null} */
	let pinch = null;
	/** @type {{ t: number, id: string }} */
	let lastTap = { t: 0, id: '' };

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

	/**
	 * What a press lands on: a pin, a note, a stroke or an arrow (over whatever is under them), a
	 * frame's head, body or corner, a section's title, or the plane.
	 * @param {Element | null} target @param {{ x: number, y: number }} w
	 * @returns {{ kind: '' | 'pin' | 'note' | 'mark' | 'head' | 'body' | 'handle' | 'sectitle', id: string }}
	 */
	function hitAt(target, w) {
		const pin = /** @type {HTMLElement | null} */ (target?.closest('[data-pin]') ?? null);
		if (pin) return { kind: 'pin', id: pin.dataset.pin ?? '' };
		const note = /** @type {HTMLElement | null} */ (target?.closest('[data-note]') ?? null);
		const frame = /** @type {HTMLElement | null} */ (target?.closest('[data-frame]') ?? null);
		const sec = /** @type {HTMLElement | null} */ (target?.closest('[data-section]') ?? null);
		const part = /** @type {HTMLElement | null} */ (target?.closest('[data-kind]') ?? null);
		if (!note && part?.dataset.kind !== 'handle' && part?.dataset.kind !== 'head') {
			const m = !readOnly() ? markAt(w.x, w.y) : null;
			if (m) return { kind: 'mark', id: m.id };
		}
		if (note) return { kind: 'note', id: note.dataset.note ?? '' };
		if (frame && part) {
			const kind = /** @type {'head' | 'body' | 'handle'} */ (part.dataset.kind);
			return { kind, id: frame.dataset.frame ?? '' };
		}
		if (frame) return { kind: 'body', id: frame.dataset.frame ?? '' };
		if (sec && target?.closest('.stitle'))
			return { kind: 'sectitle', id: sec.dataset.section ?? '' };
		return { kind: '', id: '' };
	}

	// A press on the plane or the minimap keeps the focus where it is, so the note being written
	// would never lose it: a press anywhere outside it ends the writing, as a click outside does.
	document.addEventListener(
		'pointerdown',
		(e) => {
			if (!ui.editing || !(e.target instanceof Element)) return;
			const n = e.target.closest('[data-note]');
			if (!n || /** @type {HTMLElement} */ (n).dataset.note !== ui.editing) endEdit();
		},
		true,
	);

	plane.addEventListener('pointerdown', (e) => {
		if (e.pointerType === 'mouse' && e.button !== 0) return;
		if (status !== 'ready') return;
		hideHint();
		const target = e.target instanceof Element ? e.target : null;
		// The head's link opens the shard on its own, and the note being written takes its own
		// presses: neither is a press on the plane.
		if (target?.closest('a, textarea, input, label')) return;
		e.preventDefault();
		stopPlay();
		cancelAnimationFrame(anim);
		closeMenus();
		plane.setPointerCapture(e.pointerId);
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pointers.size === 2) {
			// A second finger turns whatever the first began into a pinch: a stroke is dropped.
			if (gesture) {
				clearTimeout(gesture.timer);
				cancelGesture();
			}
			startPinch();
			return;
		}
		if (pointers.size > 2) return;
		const w = toWorld(e.clientX, e.clientY);
		const hit = hitAt(target, w);
		/** @type {Gesture} */
		const base = {
			type: 'pan',
			sx: e.clientX,
			sy: e.clientY,
			wx: w.x,
			wy: w.y,
			vx: view.x,
			vy: view.y,
			moved: false,
			shift: e.shiftKey,
			touch: e.pointerType === 'touch',
			click: null,
		};
		if (ui.using && hit.id !== ui.using) leave();
		plane.classList.add('panning');
		const pan = (/** @type {(() => void) | null} */ click) => (gesture = { ...base, click });
		if (readOnly()) {
			return void pan(hit.kind === 'body' || hit.kind === 'head' ? () => activate(hit.id) : null);
		}
		if (hit.kind === 'pin') return void pan(() => openThread(hit.id));
		const tool = ui.tool;
		if (tool === 'pen' || tool === 'arrow') {
			if (toolBlocked(tool)) return void pan(null);
			if (needsName()) {
				pointers.delete(e.pointerId);
				plane.classList.remove('panning');
				return void askName(() => {});
			}
			hideInvite();
			const width = round(3 / view.z);
			if (tool === 'pen') gesture = { ...base, type: 'draw', pts: [[w.x, w.y]], width };
			else gesture = { ...base, type: 'arrow', width };
			plane.classList.remove('panning');
			return;
		}
		if (tool === 'comment') {
			if (hit.kind === 'note' || hit.kind === 'mark') return void pan(() => commentOn(hit.id));
			return void pan(() => addComment(w.x, w.y));
		}
		if (tool === 'note') return void pan(() => addNote(w.x, w.y));
		// Select.
		if (hit.kind === 'handle' && team()) {
			const f = frameById(hit.id);
			if (!f) return;
			gesture = { ...base, type: 'resize', id: f.id, w0: f.w, h0: f.h };
			select([{ t: 'frame', id: f.id }]);
			return;
		}
		if ((hit.kind === 'head' || hit.kind === 'sectitle') && team()) {
			/** @type {Gesture} */
			const g = {
				...base,
				type: 'pending',
				t: hit.kind === 'head' ? 'frame' : 'section',
				id: hit.id,
			};
			gesture = g;
			if (g.touch) g.timer = setTimeout(() => arm(g), LONG_PRESS);
			return;
		}
		if (hit.kind === 'head') return void pan(() => activate(hit.id));
		if (hit.kind === 'note' || hit.kind === 'mark') {
			const m = markById(hit.id);
			if (m && m.canEdit && !m.pending && ui.editing !== m.id) {
				/** @type {Gesture} */
				const g = { ...base, type: 'pending', t: 'mark', id: m.id, dbl: m.kind === 'note' };
				gesture = g;
				if (g.touch) g.timer = setTimeout(() => arm(g), LONG_PRESS);
			} else if (m) pan(() => select([{ t: 'mark', id: m.id }], e.shiftKey));
			return;
		}
		if (hit.kind === 'body') {
			return void pan(() =>
				e.shiftKey && team() ? select([{ t: 'frame', id: hit.id }], true) : activate(hit.id),
			);
		}
		if (e.shiftKey && !base.touch) {
			gesture = { ...base, type: 'marquee' };
			plane.classList.remove('panning');
			return;
		}
		pan(() => {
			if (ui.sel.length) select([]);
			stashReply();
			closeThread();
		});
	});

	/** A long press on a touch screen: what was pressed starts to move. @param {Gesture} g */
	function arm(g) {
		if (gesture !== g || g.type !== 'pending') return;
		g.armed = true;
		navigator.vibrate?.(10);
		startMove(g);
		renderChrome();
	}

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
		const g = gesture;
		if (!g) return;
		const dx = e.clientX - g.sx;
		const dy = e.clientY - g.sy;
		if (!g.moved && Math.hypot(dx, dy) < SLOP && g.type !== 'draw') return;
		const w = toWorld(e.clientX, e.clientY);
		if (g.type === 'pending') {
			clearTimeout(g.timer);
			// Without the long press, a finger on a head pans the board.
			if (g.touch && !g.armed) Object.assign(g, { type: 'pan', click: null });
			else startMove(g);
		}
		const first = !g.moved && Math.hypot(dx, dy) >= SLOP;
		if (first) g.moved = true;
		if (g.type === 'pan') {
			if (!g.moved) return;
			view.x = g.vx + dx;
			view.y = g.vy + dy;
			applyView();
		} else if (g.type === 'move') {
			g.last = { x: w.x, y: w.y, alt: e.altKey };
			moveTo(g, w, e.altKey);
			if (first) renderCtx();
		} else if (g.type === 'resize') {
			g.last = { x: w.x, y: w.y, alt: e.altKey };
			resizeBy(g, w, e.altKey);
			if (first) renderCtx();
		} else if (g.type === 'draw' && g.pts) {
			const last = g.pts[g.pts.length - 1];
			if (Math.hypot(w.x - last[0], w.y - last[1]) * view.z > 2 && g.pts.length < LIMITS.points) {
				g.pts.push([w.x, w.y]);
				g.moved = true;
				renderOverlay();
			}
		} else if (g.type === 'arrow') {
			g.to = w;
			renderOverlay();
		} else if (g.type === 'marquee') {
			g.r = {
				x0: Math.min(g.wx, w.x),
				y0: Math.min(g.wy, w.y),
				x1: Math.max(g.wx, w.x),
				y1: Math.max(g.wy, w.y),
			};
			renderOverlay();
		}
	});

	/** @param {PointerEvent} e */
	function release(e) {
		if (!pointers.delete(e.pointerId)) return;
		if (pinch) {
			if (pointers.size < 2) pinch = null;
			// The finger left on the glass pans on from where it is, without a click at the end.
			const rest = [...pointers.values()][0];
			gesture = rest
				? {
						type: 'pan',
						sx: rest.x,
						sy: rest.y,
						wx: 0,
						wy: 0,
						vx: view.x,
						vy: view.y,
						moved: true,
						shift: false,
						touch: true,
						click: null,
					}
				: null;
			if (!rest) plane.classList.remove('panning');
			return;
		}
		if (pointers.size > 0) return;
		plane.classList.remove('panning');
		const g = gesture;
		gesture = null;
		if (!g) return;
		clearTimeout(g.timer);
		if (e.type === 'pointercancel') {
			cancelGesture(g);
			return;
		}
		if (!g.moved && g.type !== 'move') {
			if (g.type === 'pending' && g.id && g.t) {
				const now = performance.now();
				if (g.dbl && now - lastTap.t < 350 && lastTap.id === g.id) {
					lastTap = { t: 0, id: '' };
					return startEdit(g.id);
				}
				lastTap = { t: now, id: g.id };
				return select([{ t: g.t, id: g.id }], g.shift);
			}
			if (g.type === 'draw' || g.type === 'arrow' || g.type === 'marquee') {
				renderOverlay();
				return;
			}
			g.click?.();
			return;
		}
		if (g.type === 'move') endMove(g);
		else if (g.type === 'resize') endResize(g);
		else if (g.type === 'draw') endDraw(g);
		else if (g.type === 'arrow') endArrow(g);
		else if (g.type === 'marquee') endMarquee(g);
		renderOverlay();
	}
	plane.addEventListener('pointerup', release);
	plane.addEventListener('pointercancel', release);

	plane.addEventListener('dblclick', (e) => {
		const n = e.target instanceof Element ? e.target.closest('[data-note]') : null;
		const m = n ? markById(/** @type {HTMLElement} */ (n).dataset.note ?? '') : null;
		if (m && m.canEdit && !ui.editing && !readOnly()) startEdit(m.id);
	});

	// A key on something of the plane reached with Tab: a frame's head or a section's title, a
	// note, a drawing's button, a pin. Enter or Space act as a click; a pointer's clicks were
	// already handled on its release.
	plane.addEventListener('click', (e) => {
		if (e.detail !== 0 || !(e.target instanceof Element)) return;
		const t = e.target;
		const pin = /** @type {HTMLElement | null} */ (t.closest('[data-pin]'));
		if (pin) return openThread(pin.dataset.pin ?? '');
		const mk = /** @type {HTMLElement | null} */ (t.closest('[data-mark]'));
		if (mk) return select([{ t: 'mark', id: mk.dataset.mark ?? '' }]);
		const frame = /** @type {HTMLElement | null} */ (t.closest('[data-frame]'));
		if (frame?.dataset.frame) return activate(frame.dataset.frame, true);
		const sec = /** @type {HTMLElement | null} */ (t.closest('[data-section]'));
		if (sec?.dataset.section && team()) select([{ t: 'section', id: sec.dataset.section }]);
	});
	plane.addEventListener('keydown', (e) => {
		const n = e.target instanceof Element ? e.target.closest('[data-note]') : null;
		if (!n || e.target !== n || e.key !== 'Enter') return;
		e.preventDefault();
		const m = markById(/** @type {HTMLElement} */ (n).dataset.note ?? '');
		if (m?.canEdit && !readOnly()) startEdit(m.id);
	});
	// The focus on something of the plane selects it, so the keyboard can act on it.
	plane.addEventListener('focusin', (e) => {
		if (gesture || readOnly() || !(e.target instanceof HTMLElement)) return;
		const t = e.target;
		/** @type {Sel | null} */
		let s = null;
		if (t.dataset.note && t.dataset.note !== ui.newNote?.id) s = { t: 'mark', id: t.dataset.note };
		else if (t.dataset.mark) s = { t: 'mark', id: t.dataset.mark };
		else if (t.dataset.kind === 'head') {
			const id = /** @type {HTMLElement | null} */ (t.closest('[data-frame]'))?.dataset.frame;
			if (id) s = { t: 'frame', id };
		} else if (t.classList.contains('stitle') && team()) {
			const id = /** @type {HTMLElement | null} */ (t.closest('[data-section]'))?.dataset.section;
			if (id) s = { t: 'section', id };
		}
		if (s && !(ui.sel.length === 1 && isSel(s.t, s.id))) {
			ui.sel = [s];
			renderPlane();
			renderChrome();
		}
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

	// What the gesture under way draws over the world: the stroke, the arrow, the guides of a
	// snap, the rectangle of a selection.
	function renderOverlay() {
		const g = gesture;
		/** @type {Element[]} */
		const out = [];
		if (g?.type === 'draw' && g.pts) {
			out.push(
				svg('path', {
					class: `stroke c${ui.color.pen}`,
					d: smooth(g.pts),
					'stroke-width': g.width ?? 3,
				}),
			);
		}
		if (g?.type === 'arrow' && g.to) {
			out.push(
				svg('path', {
					class: `stroke c${ui.color.arrow}`,
					d: `M${g.wx} ${g.wy}L${g.to.x} ${g.to.y}`,
					'stroke-width': g.width ?? 3,
					'marker-end': `url(#bh${ui.color.arrow})`,
				}),
			);
		}
		for (const l of g?.guides ?? []) {
			out.push(
				svg('line', {
					class: 'guide',
					x1: l[0],
					y1: l[1],
					x2: l[2],
					y2: l[3],
					'stroke-width': 1.5 / view.z,
					'stroke-dasharray': `${6 / view.z} ${6 / view.z}`,
				}),
			);
		}
		if (g?.type === 'marquee' && g.r) {
			out.push(
				svg('rect', {
					class: 'marquee',
					x: g.r.x0,
					y: g.r.y0,
					width: g.r.x1 - g.r.x0,
					height: g.r.y1 - g.r.y0,
					'stroke-width': 1.5 / view.z,
				}),
			);
		}
		overlay.replaceChildren(...out);
	}

	/** The ids a gesture is moving or resizing, which live updates leave alone. */
	function draggedIds() {
		const g = gesture;
		/** @type {Set<string>} */
		const ids = new Set();
		if (g?.type === 'resize' && g.id) ids.add(g.id);
		for (const i of g?.type === 'move' ? (g.items ?? []) : []) ids.add(i.id);
		return ids;
	}
	/** After a read of the board, what is being dragged goes back under the pointer. */
	function keepGesture() {
		const g = gesture;
		if (!g?.last) return;
		if (g.type === 'move') moveTo(g, g.last, g.last.alt, true);
		else if (g.type === 'resize') resizeBy(g, g.last, g.last.alt, true);
	}

	// Moving: the frames, sections and marks selected, or the one pressed. Frames snap as a group
	// to the grid and to the other frames; a frame dropped in another section joins it.
	/** @param {Gesture} g */
	function startMove(g) {
		if (!g.t || !g.id) return;
		flushNudge();
		if (!isSel(g.t, g.id)) ui.sel = [{ t: g.t, id: g.id }];
		const l = board;
		/** @type {Moving[]} */
		const items = [];
		for (const s of ui.sel) {
			if (s.t === 'frame' && team()) {
				const f = frameById(s.id);
				if (f) items.push({ t: 'frame', id: f.id, x: f.x, y: f.y, section: f.section });
			} else if (s.t === 'section' && team()) {
				const sec = sectionById(s.id);
				if (!sec || !l) continue;
				items.push({ t: 'section', id: sec.id, x: sec.x, y: sec.y });
				for (const f of l.frames.filter((x) => x.section === sec.id)) {
					if (!items.some((i) => i.id === f.id)) {
						items.push({ t: 'frame', id: f.id, x: f.x, y: f.y, section: f.section, keep: true });
					}
				}
			} else if (s.t === 'mark') {
				const m = markById(s.id);
				if (!m || !m.canEdit || m.pending) continue;
				if (m.kind === 'arrow') {
					const [a, b] = endsOf(m);
					items.push({
						t: 'arrow',
						id: m.id,
						from: { ...a },
						to: { ...b },
						a: endAbs(a),
						b: endAbs(b),
					});
				} else {
					const abs = absOf(m);
					items.push({ t: m.kind, id: m.id, on: m.on, x: m.x, y: m.y, ax: abs.x, ay: abs.y });
				}
			}
		}
		const rects = new Map((l?.sections ?? []).map((s) => [s.id, sectionRect(s)]));
		Object.assign(g, { type: 'move', items, moved: true, rects });
		stashReply();
		closeThread();
		renderPlane();
	}

	/**
	 * Moves what the gesture holds by the pointer's way from where it pressed. `again` replays it
	 * over a board just read, without changing the guides.
	 * @param {Gesture} g @param {{ x: number, y: number }} w @param {boolean} noSnap @param {boolean} [again]
	 */
	function moveTo(g, w, noSnap, again = false) {
		const l = board;
		if (!l || !g.items) return;
		let dx = w.x - g.wx;
		let dy = w.y - g.wy;
		/** @type {number[][]} */
		const guides = [];
		const frames = /** @type {Extract<Moving, { t: 'frame' }>[]} */ (
			g.items.filter((i) => i.t === 'frame')
		);
		const fs = frames
			.map((i) => l.frames.find((f) => f.id === i.id))
			.filter((f) => f !== undefined);
		if (frames.length && fs.length === frames.length && !noSnap) {
			// The group's box snaps to the grid, then to the edges and middles of the other frames.
			const moving = new Set(frames.map((i) => i.id));
			const bx0 = Math.min(...frames.map((i) => i.x));
			const by0 = Math.min(...frames.map((i) => i.y));
			const bx1 = Math.max(...frames.map((i, k) => i.x + fs[k].w));
			const by1 = Math.max(...frames.map((i, k) => i.y + fs[k].h));
			dx = Math.round((bx0 + dx) / GRID) * GRID - bx0;
			dy = Math.round((by0 + dy) / GRID) * GRID - by0;
			const tol = SNAP_PX / view.z;
			const xs = [bx0, (bx0 + bx1) / 2, bx1];
			const ys = [by0, (by0 + by1) / 2, by1];
			/** @type {{ d: number, at: number, o: Frame } | null} */
			let bestX = null;
			/** @type {{ d: number, at: number, o: Frame } | null} */
			let bestY = null;
			for (const o of l.frames.filter((f) => !moving.has(f.id))) {
				for (const ox of [o.x, o.x + o.w / 2, o.x + o.w]) {
					for (const x of xs) {
						const d = ox - (x + dx);
						if (Math.abs(d) < tol && (!bestX || Math.abs(d) < Math.abs(bestX.d)))
							bestX = { d, at: ox, o };
					}
				}
				for (const oy of [o.y, o.y + o.h / 2, o.y + o.h]) {
					for (const y of ys) {
						const d = oy - (y + dy);
						if (Math.abs(d) < tol && (!bestY || Math.abs(d) < Math.abs(bestY.d)))
							bestY = { d, at: oy, o };
					}
				}
			}
			if (bestX) {
				dx += bestX.d;
				guides.push([
					bestX.at,
					Math.min(by0 + dy, bestX.o.y) - 80,
					bestX.at,
					Math.max(by1 + dy, bestX.o.y + bestX.o.h) + 80,
				]);
			}
			if (bestY) {
				dy += bestY.d;
				guides.push([
					Math.min(bx0 + dx, bestY.o.x) - 80,
					bestY.at,
					Math.max(bx1 + dx, bestY.o.x + bestY.o.w) + 80,
					bestY.at,
				]);
			}
		}
		dx = Math.round(dx);
		dy = Math.round(dy);
		for (const i of g.items) {
			if (i.t === 'frame') {
				const f = l.frames.find((x) => x.id === i.id);
				if (!f) continue;
				f.x = i.x + dx;
				f.y = i.y + dy;
			} else if (i.t === 'section') {
				const s = l.sections.find((x) => x.id === i.id);
				if (s) Object.assign(s, { x: i.x + dx, y: i.y + dy });
			} else if (i.t === 'note' || i.t === 'ink') {
				// On its way, a mark is a point of the plane; it attaches where it is dropped.
				const m = markById(i.id);
				if (m) Object.assign(m, { on: null, x: i.ax + dx, y: i.ay + dy });
			} else if (i.t === 'arrow') {
				const m = markById(i.id);
				if (m) {
					m.data = {
						...m.data,
						from: { on: null, x: i.a.x + dx, y: i.a.y + dy },
						to: { on: null, x: i.b.x + dx, y: i.b.y + dy },
					};
				}
			}
		}
		// The section the moved frames would land in, when none of them moves with its section:
		// the sections keep the boxes they had when the drag began, so a frame dragged a little
		// inside its own section never leaves it.
		ui.drop = '';
		const loose = frames.filter((i) => !i.keep);
		const held = loose.find((i) => i.id === g.id) ?? loose[0];
		const first = held ? l.frames.find((x) => x.id === held.id) : null;
		if (first && held) {
			const target = landing(first, held.section, g);
			ui.drop = target && target !== held.section ? target : '';
		}
		if (!again) g.guides = guides;
		renderPlane();
		renderOverlay();
		placeFloating();
	}

	/**
	 * A section's box around its frames, the server's way; `without` leaves out the frames being
	 * dragged, so a section does not grow after a frame leaving it.
	 * @param {Section} s @param {Set<string>} [without] @returns {Rect | null}
	 */
	function sectionWithout(s, without = new Set()) {
		const fs = (board?.frames ?? []).filter((f) => f.section === s.id && !without.has(f.id));
		if (fs.length === 0) return sectionRect(s);
		return {
			x0: Math.min(...fs.map((f) => f.x)) - PAD,
			y0: Math.min(...fs.map((f) => f.y)) - HEAD,
			x1: Math.max(...fs.map((f) => f.x + f.w)) + PAD,
			y1: Math.max(...fs.map((f) => f.y + f.h)) + PAD,
		};
	}
	/** Fits a section's box to its frames, as the server does after a change. @param {string} sid @param {Set<string>} [without] */
	function fitSection(sid, without) {
		const s = board?.sections.find((x) => x.id === sid);
		if (!s) return;
		const held = (board?.frames ?? []).filter((f) => f.section === sid && !without?.has(f.id));
		if (held.length === 0) return;
		const r = /** @type {Rect} */ (sectionWithout(s, without));
		Object.assign(s, { x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0 });
	}

	/**
	 * A frame's section after a drop: the one its middle lands in, else the one under the pointer
	 * (a tall page held by its head has its middle far below the hand), its own while near it, or
	 * none, against the boxes the sections had when the drag began.
	 * @param {Frame} f @param {string | null} was @param {Gesture} g
	 */
	function landing(f, was, g) {
		const cx = f.x + f.w / 2;
		const cy = f.y + f.h / 2;
		/** @param {Rect} r @param {number} m */
		const within = (r, m) => cx >= r.x0 - m && cx <= r.x1 + m && cy >= r.y0 - m && cy <= r.y1 + m;
		const rects = g.rects ?? new Map();
		const own = was ? rects.get(was) : undefined;
		if (own && within(own, 0)) return was;
		for (const [sid, r] of rects) if (within(r, 0)) return sid;
		const p = f.id === g.id ? g.last : undefined;
		if (p) {
			for (const [sid, r] of rects) {
				if (p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1) return sid;
			}
		}
		return own && within(own, 200) ? was : null;
	}

	/** @param {Gesture} g */
	function endMove(g) {
		const items = g.items ?? [];
		const l = board;
		if (!l || items.length === 0) {
			ui.drop = '';
			return;
		}
		/** @type {any[]} */
		const ops = [];
		/** @type {any[]} */
		const back = [];
		for (const i of items) {
			if (i.t === 'section') {
				const s = l.sections.find((x) => x.id === i.id);
				if (!s || (s.x === i.x && s.y === i.y)) continue;
				ops.push({ op: 'move_section', id: s.id, x: s.x, y: s.y });
				back.push({ op: 'move_section', id: s.id, x: i.x, y: i.y });
			}
		}
		for (const i of items) {
			if (i.t !== 'frame' || i.keep) continue;
			const f = l.frames.find((x) => x.id === i.id);
			if (!f) continue;
			const section = landing(f, i.section, g);
			if (f.x === i.x && f.y === i.y && section === i.section) continue;
			f.section = section;
			if (i.section) fitSection(i.section);
			if (section) fitSection(section);
			ops.push({ op: 'move_frame', id: f.id, x: f.x, y: f.y, section });
			back.push({ op: 'move_frame', id: f.id, x: i.x, y: i.y, section: i.section });
		}
		ui.drop = '';
		/** @type {{ id: string, before: Record<string, unknown>, after: Record<string, unknown> }[]} */
		const patches = [];
		for (const i of items) {
			const m = i.t === 'note' || i.t === 'ink' || i.t === 'arrow' ? markById(i.id) : null;
			if (!m) continue;
			if (i.t === 'arrow') {
				const [a, b] = endsOf(m);
				const from = attach(a.x, a.y, m.id);
				const to = attach(b.x, b.y, m.id);
				m.data = { ...m.data, from, to };
				patches.push({
					id: m.id,
					before: { data: { ...m.data, from: i.from, to: i.to } },
					after: { data: m.data },
				});
			} else if (i.t === 'note' || i.t === 'ink') {
				// A note attaches where its corner lands, a stroke where its middle does.
				const r = markRect(m);
				const p =
					i.t === 'note' ? { x: m.x, y: m.y } : { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 };
				const a = attach(p.x, p.y, m.id);
				const o = originOf(a.on) ?? { x: 0, y: 0 };
				const next = { on: a.on, x: Math.round(m.x - o.x), y: Math.round(m.y - o.y) };
				Object.assign(m, next);
				patches.push({ id: m.id, before: { on: i.on, x: i.x, y: i.y }, after: next });
			}
		}
		if (ops.length === 0 && patches.length === 0) return renderPlane();
		const nFrames = ops.filter((o) => o.op === 'move_frame').length;
		const first = nFrames ? frameById(ops.find((o) => o.op === 'move_frame').id) : null;
		const label =
			nFrames === 1 && first
				? T.didMove(frameTitle(first))
				: nFrames > 1
					? T.didMoveN(nFrames)
					: T.didMoveMark;
		say(T.moved);
		change(label, ops, back, patches);
	}

	/** @param {Gesture} g @param {{ x: number, y: number }} w @param {boolean} noSnap @param {boolean} [again] */
	function resizeBy(g, w, noSnap, again = false) {
		const f = board?.frames.find((x) => x.id === g.id);
		if (!f || g.w0 === undefined || g.h0 === undefined) return;
		let nw = Math.max(280, Math.round((g.w0 + (w.x - g.wx)) / GRID) * GRID);
		let nh = Math.max(280, Math.round((g.h0 + (w.y - g.wy)) / GRID) * GRID);
		if (!noSnap) {
			for (const [, sw, sh] of SIZES) {
				if (Math.abs(nw - sw) <= 16) {
					nw = sw;
					if (Math.abs(nh - sh) <= 24) nh = sh;
				}
			}
		}
		f.w = Math.min(2560, nw);
		f.h = Math.min(4000, nh);
		ui.resizing = f.id;
		if (f.section) fitSection(f.section);
		if (!again) renderPlane();
		else renderFrames();
		placeFloating();
	}

	/** @param {Gesture} g */
	function endResize(g) {
		ui.resizing = '';
		const f = board?.frames.find((x) => x.id === g.id);
		if (!f || g.w0 === undefined || g.h0 === undefined) return;
		if (f.w === g.w0 && f.h === g.h0) return renderPlane();
		change(
			T.didResize(frameTitle(f), f.w, f.h),
			[{ op: 'resize_frame', id: f.id, w: f.w, h: f.h }],
			[{ op: 'resize_frame', id: f.id, w: g.w0, h: g.h0 }],
			[],
		);
	}

	/** Esc during a gesture, or a second finger: it is undone and nothing is sent. @param {Gesture | null} [g] */
	function cancelGesture(g = gesture) {
		gesture = null;
		if (!g) return;
		clearTimeout(g.timer);
		if (g.type === 'move' && g.items && board) {
			for (const i of g.items) {
				if (i.t === 'frame') {
					const f = board.frames.find((x) => x.id === i.id);
					if (f) Object.assign(f, { x: i.x, y: i.y });
				} else if (i.t === 'section') {
					const s = board.sections.find((x) => x.id === i.id);
					if (s) Object.assign(s, { x: i.x, y: i.y });
				} else if (i.t === 'arrow') {
					const m = markById(i.id);
					if (m) m.data = { ...m.data, from: i.from, to: i.to };
				} else {
					const m = markById(i.id);
					if (m) Object.assign(m, { on: i.on, x: i.x, y: i.y });
				}
			}
			for (const s of board.sections) fitSection(s.id);
		}
		if (g.type === 'resize' && board) {
			const f = board.frames.find((x) => x.id === g.id);
			if (f && g.w0 !== undefined && g.h0 !== undefined) Object.assign(f, { w: g.w0, h: g.h0 });
			if (f?.section) fitSection(f.section);
		}
		ui.drop = '';
		ui.resizing = '';
		plane.classList.remove('panning');
		renderOverlay();
		renderPlane();
		renderChrome();
	}

	/** @param {Gesture} g */
	function endMarquee(g) {
		const r = g.r;
		if (!r) return;
		/** @param {Rect} b */
		const inside = (b) => b.x0 >= r.x0 && b.x1 <= r.x1 && b.y0 >= r.y0 && b.y1 <= r.y1;
		/** @type {Sel[]} */
		const items = [];
		if (team())
			for (const f of board?.frames ?? [])
				if (inside(frameRect(f))) items.push({ t: 'frame', id: f.id });
		for (const m of visibleMarks()) {
			if (m.canEdit && !m.pending && inside(markRect(m))) items.push({ t: 'mark', id: m.id });
		}
		select(items, true);
	}

	// Drawing: a stroke at 3 screen pixels, kept in plane units, smoothed and simplified, attached
	// to the note or the frame under its middle; an arrow from a point to another, each end
	// attached to what it lies on. Pen stays on for the next stroke; Arrow goes back to Select.
	/** @param {Gesture} g */
	function endDraw(g) {
		const pts = simplify(g.pts ?? [], 0.8 / view.z).slice(0, LIMITS.points);
		if (pts.length < 2) return;
		const xs = pts.map((p) => p[0]);
		const ys = pts.map((p) => p[1]);
		const cx = Math.round((Math.min(...xs) + Math.max(...xs)) / 2);
		const cy = Math.round((Math.min(...ys) + Math.max(...ys)) / 2);
		const a = attach(cx, cy);
		const f = frameAt(cx, cy);
		/** @type {MarkData} */
		const data = {
			points: pts.map(([x, y]) => [round(x - cx), round(y - cy)]),
			color: ui.color.pen,
			width: g.width ?? 3,
		};
		createMark('ink', data, a, f ? elementAt(f.id, cx - f.x, cy - f.y) : null);
	}

	/** @param {Gesture} g */
	function endArrow(g) {
		const to = g.to;
		if (!to || Math.hypot(to.x - g.wx, to.y - g.wy) * view.z < 12) return;
		const f = frameAt(to.x, to.y);
		/** @type {MarkData} */
		const data = { from: attach(g.wx, g.wy), to: attach(to.x, to.y), color: ui.color.arrow };
		createMark(
			'arrow',
			data,
			{ on: null, x: 0, y: 0 },
			f ? elementAt(f.id, to.x - f.x, to.y - f.y) : null,
		);
		setTool('select');
	}

	/**
	 * A stroke with the points that add nothing taken out (Ramer, Douglas and Peucker), within a
	 * tolerance in plane units.
	 * @param {number[][]} pts @param {number} tol @returns {number[][]}
	 */
	function simplify(pts, tol) {
		if (pts.length < 3) return pts;
		const keep = new Uint8Array(pts.length);
		keep[0] = 1;
		keep[pts.length - 1] = 1;
		/** @type {[number, number][]} */
		const stack = [[0, pts.length - 1]];
		while (stack.length) {
			const [a, b] = /** @type {[number, number]} */ (stack.pop());
			let far = -1;
			let d = tol;
			for (let i = a + 1; i < b; i++) {
				const di = segDist(pts[i][0], pts[i][1], pts[a][0], pts[a][1], pts[b][0], pts[b][1]);
				if (di > d) {
					d = di;
					far = i;
				}
			}
			if (far >= 0) {
				keep[far] = 1;
				stack.push([a, far], [far, b]);
			}
		}
		return pts.filter((_, i) => keep[i]);
	}

	// Asking a frame's page what element is under a point, in the frame's own pixels: the review
	// page passes the question to the shard and the answer back. A page that does not answer in
	// 300 ms, or a frame not loaded, leaves the mark without it.
	/** @type {Map<string, (over: unknown) => void>} */
	const asks = new Map();
	/** @param {string} frameId @param {number} x @param {number} y @returns {Promise<unknown>} */
	function elementAt(frameId, x, y) {
		const win = views.get(frameId)?.iframe?.contentWindow;
		if (!win) return Promise.resolve(null);
		const req = randomId(9);
		return new Promise((resolve) => {
			const timer = setTimeout(() => done(null), ELEMENT_MS);
			/** @param {unknown} over */
			const done = (over) => {
				clearTimeout(timer);
				asks.delete(req);
				resolve(over ?? null);
			};
			asks.set(req, done);
			win.postMessage(
				{ webshard: 1, type: 'elementAt', req, x: Math.round(x), y: Math.round(y) },
				location.origin,
			);
		});
	}

	/**
	 * Rebuilds a container and gives the focus back to the control that had it: the same element
	 * when it was only moved, else the one with its `data-focus` key, or with its name. The lists
	 * and the bars are drawn again on every change, the keyboard stays where it was.
	 * @param {HTMLElement} el @param {() => void} build
	 */
	function keepFocus(el, build) {
		const a = document.activeElement;
		if (!(a instanceof HTMLElement) || a === el || !el.contains(a)) return build();
		/** @param {HTMLElement} x */
		const nameOf = (x) => x.dataset.focus ?? x.getAttribute('aria-label') ?? x.textContent;
		const name = nameOf(a);
		build();
		if (document.activeElement === a) return;
		const same = el.contains(a)
			? a
			: /** @type {HTMLElement[]} */ ([...el.querySelectorAll('button, a, input, textarea')]).find(
					(x) => nameOf(x) === name,
				);
		same?.focus({ preventScroll: true });
	}
	/** @param {HTMLElement} el @param {string} key */
	const focusKey = (el, key) => ((el.dataset.focus = key), el);

	// The side panel: the comments of the board and of its pages, or the history (team only).
	/**
	 * What the history panel shows: the layout's revisions and what happened to the marks.
	 * @type {{ rev: number, revisions: { rev: number, by: string, at: string, ops: string[] }[],
	 *   marks: { at: string, kind: 'create' | 'edit' | 'delete' | 'restore', markId: string,
	 *   markKind: 'note' | 'ink' | 'arrow', actor: string | null, text?: string, restorable?: boolean }[] } | null}
	 */
	let revs = null;
	let revsFailed = false;

	/** @param {'' | 'comments' | 'history'} which */
	function toggleSide(which) {
		stopPlay();
		ui.side = ui.side === which ? '' : which;
		if (ui.side === 'history') loadHistory();
		if (ui.side !== 'history' && preview) closePreview();
		renderChrome();
		if (ui.side) /** @type {HTMLElement | null} */ (side.querySelector('header .btn'))?.focus();
		else if (which === 'comments') commentsButton.focus();
	}

	function renderSide() {
		if (pressed) return void (drawAfter = true);
		const show =
			status === 'ready' && ui.side !== '' && (ui.side === 'comments' || team()) && !ui.playing;
		side.hidden = !show;
		if (!show) return;
		side.setAttribute('aria-label', ui.side === 'comments' ? T.comments : T.history);
		keepFocus(side, () => {
			const close = focusKey(
				h(
					'button',
					{
						type: 'button',
						class: 'btn quiet icon',
						'aria-label': T.close,
						onclick: () => toggleSide(ui.side),
					},
					icon(I.x),
				),
				'close',
			);
			const head = h(
				'header',
				{},
				h('strong', {}, ui.side === 'comments' ? T.comments : T.history),
				h('span', { class: 'grow' }),
				close,
			);
			if (ui.side === 'comments') fill(side, head, ...commentsPanel());
			else fill(side, head, historyPanel());
		});
	}

	function commentsPanel() {
		const all = roots().filter((c) => !(ui.hideResolved && c.resolvedAt !== null));
		const open = all.filter((c) => c.resolvedAt === null);
		const done = all.filter((c) => c.resolvedAt !== null);
		const pages = (cur()?.frames ?? []).filter((f) => openIn(f.id) > 0);
		const inPages = pages.reduce((n, f) => n + openIn(f.id), 0);
		/** @param {'board' | 'pages'} id @param {string} label */
		const tab = (id, label) =>
			focusKey(
				h(
					'button',
					{
						type: 'button',
						role: 'tab',
						'aria-selected': String(ui.tab === id),
						'aria-pressed': String(ui.tab === id),
						onclick: () => {
							ui.tab = id;
							renderSide();
						},
					},
					label,
				),
				`tab-${id}`,
			);
		const tabs = h(
			'div',
			{ class: 'stabs' },
			h(
				'div',
				{ class: 'seg', role: 'tablist' },
				tab('board', T.onBoardTab(open.length)),
				tab('pages', T.inPagesTab(inPages)),
			),
		);
		/** @param {Comment} c */
		const row = (c) => {
			const n = repliesOf(c.id).length;
			const on = onLabel(c);
			return focusKey(
				h(
					'button',
					{
						type: 'button',
						class: `item${ui.thread === c.id ? ' on' : ''}${c.resolvedAt ? ' done' : ''}`,
						onclick: () => {
							reveal(pinPoint(c));
							openThread(c.id);
						},
					},
					h('span', { class: `tag${c.resolvedAt ? ' done' : ''}` }, String(c.number ?? '')),
					h(
						'span',
						{ class: 'line' },
						h('b', {}, c.author.name),
						c.teamOnly ? h('span', { class: 'chip team' }, T.teamOnly) : null,
					),
					h(
						'span',
						{ class: `body${c.deleted ? ' gone' : ''}` },
						c.deleted ? T.deletedComment : c.body,
					),
					h('span', { class: 'sub' }, [on, T.replies(n)].filter(Boolean).join(' · ')),
				),
				`c-${c.id}`,
			);
		};
		const list = h('div', { class: 'list', role: 'tabpanel' });
		if (ui.tab === 'board') {
			fill(
				list,
				open.length
					? null
					: h('p', { class: 'empty' }, all.length ? T.noOpenBoard : T.noBoardComments),
				...open.map(row),
				done.length ? h('h3', {}, T.resolvedGroup) : null,
				...done.map(row),
				ui.hideResolved && roots().some((c) => c.resolvedAt !== null)
					? h('p', { class: 'empty' }, T.resolvedHidden)
					: null,
			);
		} else {
			fill(
				list,
				pages.length ? null : h('p', { class: 'empty' }, T.noPageComments),
				...pages.map((f) =>
					focusKey(
						h(
							'button',
							{
								type: 'button',
								class: 'item',
								onclick: () => {
									if (narrow.matches) ui.side = '';
									activate(f.id, true);
								},
							},
							h('span', { class: 'tag other' }, String(openIn(f.id))),
							h('span', { class: 'line' }, h('b', {}, frameTitle(f))),
							h('span', { class: 'sub' }, T.pageThreadsHint),
						),
						`p-${f.id}`,
					),
				),
			);
		}
		return [tabs, list];
	}

	async function loadHistory() {
		if (!team()) return;
		const res = await call('GET', `/_api/boards/${boardId}/revs`);
		revsFailed = !res.ok;
		if (res.ok) revs = res.body;
		if (ui.side === 'history') renderSide();
	}

	function historyPanel() {
		const list = h('div', { class: 'list' });
		if (!revs) {
			fill(list, h('p', { class: 'empty' }, revsFailed ? T.historyFailed : T.loading));
			return list;
		}
		/** @type {{ at: string, el: HTMLElement }[]} */
		const items = [];
		// The list may know of a change the board on screen is still about to read, or the reverse.
		const latest = Math.max(revs.rev, board?.rev ?? 0);
		for (const r of revs.revisions) {
			const now = r.rev === latest;
			const shown = preview ? preview.rev === r.rev : now;
			items.push({
				at: r.at,
				el: focusKey(
					h(
						'button',
						{
							type: 'button',
							class: `item rev${shown ? ' on' : ''}`,
							'aria-current': shown ? 'true' : undefined,
							onclick: () => (now ? closePreview() : previewRev(r.rev)),
						},
						h(
							'span',
							{ class: 'line' },
							h('b', {}, T.revLabel(r.ops)),
							now ? h('span', { class: 'chip ok' }, T.now) : null,
						),
						h('span', { class: 'sub' }, `${person(r.by).name} · ${when(r.at)}`),
					),
					`r-${r.rev}`,
				),
			});
		}
		for (const e of revs.marks) {
			const m = markById(e.markId);
			items.push({
				at: e.at,
				el: h(
					'div',
					{ class: 'item ev' },
					h('span', { class: 'line' }, h('b', {}, T.markEvent(e.kind, e.markKind, e.text))),
					h(
						'span',
						{ class: 'sub' },
						h('span', {}, `${e.actor ?? T.someone} · ${when(e.at)}`),
						e.restorable && !m
							? focusKey(
									h(
										'button',
										{
											type: 'button',
											class: 'btn',
											disabled: writeBlocked() !== null,
											onclick: () => restoreMark(e.markId),
										},
										T.restore,
									),
									`m-${e.markId}`,
								)
							: null,
					),
				),
			});
		}
		items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
		fill(
			list,
			items.length ? null : h('p', { class: 'empty' }, T.noHistory),
			...items.map((i) => i.el),
		);
		return list;
	}

	// A past revision, read-only: the plane shows its layout with today's marks, the banner says
	// whose it was and offers to bring it back.
	/** @param {number} rev */
	async function previewRev(rev) {
		const res = await call('GET', `/_api/boards/${boardId}/revs/${rev}`);
		if (!res.ok) return void toast(res.status === 404 ? T.revGone : T.historyFailed);
		const v = res.body.view ?? {};
		stopPlay();
		leave();
		stashReply();
		ui.sel = [];
		ui.thread = '';
		ui.draft = null;
		ui.invite = '';
		if (ui.editing) endEdit();
		replyField.value = '';
		preview = {
			rev,
			at: res.body.at,
			by: res.body.by,
			view: {
				id: boardId,
				title: v.title ?? res.body.title ?? board?.title ?? '',
				rev,
				by: res.body.by,
				updatedAt: res.body.at,
				sections: v.sections ?? [],
				frames: v.frames ?? [],
				arrows: v.arrows ?? [],
				order: v.order ?? [],
			},
		};
		renderAll();
		fitBoard(true);
	}
	function closePreview() {
		if (!preview) return;
		preview = null;
		renderAll();
		fitBoard(true);
	}
	async function restorePreview() {
		const p = preview;
		if (!p || !team()) return;
		if (writeBlocked()) return void toast(T.notNow(writeBlocked() ?? ''));
		const res = await writing(() =>
			call('POST', `/_api/boards/${boardId}/restore`, { rev: p.rev, requestId: newRequestId() }),
		);
		if (!res.ok) {
			if (res.status !== 0) toast(explain(res.error));
			else toast(T.notRestored, T.retry, () => restorePreview());
			return;
		}
		myRevs.add(res.body.rev);
		preview = null;
		toast(T.restoredAt(moment(p.at)));
		say(T.restoredAt(moment(p.at)));
		await load();
		fitBoard(true);
	}

	// The thread's box, beside its pin: the messages, then the composer, which stays the same
	// element while the thread is open so what is being written survives a live update.
	/** @type {HTMLElement} */
	const threadHead = h('div', { class: 'head' });
	/** @type {HTMLElement} */
	const threadBody = h('div', { class: 'body' });
	const replyField = /** @type {HTMLTextAreaElement} */ (
		h('textarea', { class: 'field tall', maxLength: 4000, rows: 3 })
	);
	const replyTeam = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox' }));
	const replyTeamLabel = h('label', { class: 'ncheck' }, replyTeam, T.teamOnly);
	const replySend = h('button', {
		type: 'button',
		class: 'btn primary',
		onclick: () => sendReply(),
	});
	const threadFoot = h(
		'div',
		{ class: 'foot' },
		replyField,
		h('div', { class: 'row' }, replyTeamLabel, h('span', { class: 'grow' }), replySend),
	);
	threadBox.append(threadHead, threadBody, threadFoot);
	let escArmed = false;
	replyField.addEventListener('input', () => (escArmed = false));
	replyField.addEventListener('keydown', (e) => {
		e.stopPropagation();
		if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			sendReply();
		}
		if (e.key === 'Escape') {
			e.preventDefault();
			// With text written, the first Esc only warns: nothing is lost by accident.
			if (replyField.value.trim() && !escArmed) {
				escArmed = true;
				toast(T.escAgain);
				return;
			}
			closeThread();
		}
	});
	threadBox.addEventListener('keydown', (e) => {
		if (
			e.key === 'Escape' &&
			e.target !== replyField &&
			!(e.target instanceof HTMLTextAreaElement)
		) {
			e.preventDefault();
			stashReply();
			closeThread();
		}
	});
	/** The message being edited in the box, and its field. */
	let editingMsg = '';
	/** @type {HTMLTextAreaElement | null} */
	let editField = null;

	// What was being written in a thread when it closed on its own (a click beside it, a drag,
	// another thread opened): it is there again when the thread opens; 'draft' is a new comment's.
	/** @type {Map<string, string>} */
	const unsent = new Map();
	function stashReply() {
		if (!ui.thread) return;
		if (replyField.value.trim()) unsent.set(ui.thread, replyField.value);
		else unsent.delete(ui.thread);
	}

	/** @param {string} id */
	function openThread(id) {
		if (id !== 'draft') ui.draft = null;
		if (ui.thread !== id) {
			stashReply();
			replyField.value = unsent.get(id) ?? '';
			unsent.delete(id);
			editingMsg = '';
		}
		ui.thread = id;
		ui.invite = '';
		renderPins();
		renderChrome();
		const c = comments.find((x) => x.id === id);
		if (c) say(T.threadSay(c.number, c.body));
		requestAnimationFrame(() => {
			if (threadBox.hidden) return;
			if (id === 'draft' || !touch.matches) replyField.focus({ preventScroll: true });
			else threadBox.focus({ preventScroll: true });
		});
	}
	function closeThread() {
		if (!ui.thread) return;
		const back = ui.thread !== 'draft' ? pinEls.get(ui.thread) : null;
		ui.thread = '';
		ui.draft = null;
		escArmed = false;
		editingMsg = '';
		replyField.value = '';
		renderPins();
		renderChrome();
		(back ?? plane).focus({ preventScroll: true });
	}

	function renderThread() {
		const draft = ui.thread === 'draft' ? ui.draft : null;
		const c = draft ? null : comments.find((x) => x.id === ui.thread);
		if (!ui.thread || readOnly() || status !== 'ready' || (!draft && !c)) {
			threadBox.hidden = true;
			if (ui.thread && !draft && !c) ui.thread = '';
			return;
		}
		threadBox.hidden = false;
		threadBox.classList.toggle('draft', !!draft);
		threadBox.setAttribute('aria-label', c ? T.threadLabel(c.number) : T.newComment);
		const off = writeBlocked();
		const on = c ? onLabel(c) : draft?.on ? draftOn(draft.on) : null;
		keepFocus(threadHead, () =>
			fill(
				threadHead,
				h('b', {}, c ? `#${c.number ?? ''}` : T.newComment),
				on ? h('span', { class: 'chip', title: on }, on) : null,
				c?.teamOnly ? h('span', { class: 'chip team' }, T.teamOnly) : null,
				h('span', { class: 'grow' }),
				c && c.canResolve && !c.deleted
					? focusKey(
							h(
								'button',
								{
									type: 'button',
									class: `btn${c.resolvedAt ? '' : ' quiet'}`,
									disabled: off !== null,
									onclick: () => resolve(c),
								},
								c.resolvedAt ? null : icon(I.check),
								c.resolvedAt ? T.reopen : T.resolve,
							),
							'resolve',
						)
					: null,
				focusKey(
					h(
						'button',
						{
							type: 'button',
							class: 'btn quiet icon',
							'aria-label': T.close,
							onclick: () => {
								stashReply();
								closeThread();
							},
						},
						icon(I.x),
					),
					'close',
				),
			),
		);
		keepFocus(threadBody, () =>
			fill(threadBody, ...(c ? [c, ...repliesOf(c.id)].map(messageEl) : [])),
		);
		threadBody.hidden = !c;
		replyField.placeholder = draft ? T.commentPlaceholder : T.replyPlaceholder;
		replyField.setAttribute('aria-label', draft ? T.yourComment : T.reply);
		replyField.disabled = off !== null;
		replyTeamLabel.hidden = !(draft && team());
		replySend.textContent = draft ? T.commentVerb : T.reply;
		replySend.toggleAttribute('disabled', off !== null);
		replySend.title = off ?? '';
		// A thread on something that went away can still be read and answered, not resolved by
		// a guest: the server decides that through canResolve.
		threadFoot.hidden = !!c?.deleted && repliesOf(c.id).length === 0;
	}
	/** @param {string} on */
	function draftOn(on) {
		const m = markById(on);
		if (m) return T.onMark(m.kind, m.author.name);
		const f = frameById(on);
		return f ? T.onPage(frameTitle(f)) : null;
	}

	/** A message of a thread, with edit and delete for its author. @param {Comment} m */
	function messageEl(m) {
		const editing = editingMsg === m.id;
		const edited = m.updatedAt !== m.createdAt && !m.deleted;
		const acts =
			m.mine && !m.deleted && !editing && !writeBlocked()
				? h(
						'span',
						{ class: 'acts' },
						focusKey(
							h(
								'button',
								{
									type: 'button',
									class: 'btn quiet icon',
									'aria-label': T.edit,
									onclick: () => {
										editingMsg = m.id;
										editField = null;
										renderThread();
									},
								},
								icon(I.pencil),
							),
							`e-${m.id}`,
						),
						focusKey(
							h(
								'button',
								{
									type: 'button',
									class: 'btn quiet icon',
									'aria-label': T.del,
									onclick: () => deleteComment(m),
								},
								icon(I.trash),
							),
							`d-${m.id}`,
						),
					)
				: null;
		/** @type {Node} */
		let text;
		if (m.deleted) text = h('p', { class: 'text gone' }, T.deletedComment);
		else if (editing) {
			if (!editField) {
				editField = /** @type {HTMLTextAreaElement} */ (
					h('textarea', {
						class: 'field tall',
						maxLength: 4000,
						value: m.body,
						'aria-label': T.edit,
					})
				);
				const f = editField;
				f.addEventListener('keydown', (e) => {
					e.stopPropagation();
					if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) saveEdit(m, f.value);
					if (e.key === 'Escape') {
						e.preventDefault();
						editingMsg = '';
						renderThread();
					}
				});
				requestAnimationFrame(() => f.focus());
			}
			const f = editField;
			text = h(
				'div',
				{ class: 'edit' },
				f,
				h(
					'div',
					{ class: 'row' },
					h('span', { class: 'grow' }),
					h(
						'button',
						{
							type: 'button',
							class: 'btn',
							onclick: () => {
								editingMsg = '';
								renderThread();
							},
						},
						T.cancel,
					),
					h(
						'button',
						{ type: 'button', class: 'btn primary', onclick: () => saveEdit(m, f.value) },
						T.save,
					),
				),
			);
		} else text = h('p', { class: 'text' }, m.body);
		return h(
			'div',
			{ class: 'msg' },
			h(
				'div',
				{ class: 'by' },
				h('b', {}, m.author.name),
				h(
					'span',
					{ class: 'who', title: new Date(m.createdAt).toLocaleString() },
					when(m.createdAt),
				),
				edited ? h('span', { class: 'edited' }, T.edited) : null,
				acts,
			),
			text,
		);
	}

	/** Where the thread's box stands: beside its pin, on the side with room. */
	function placeThread() {
		if (threadBox.hidden || narrow.matches) return;
		const draft = ui.thread === 'draft' ? ui.draft : null;
		const c = draft ? null : comments.find((x) => x.id === ui.thread);
		const m = draft?.on ? markById(draft.on) : null;
		const a = c ? pinPoint(c) : m ? markTip(m) : draft ? endAbs(draft) : null;
		if (!a) return;
		const p = toScreen(a.x, a.y);
		const top = plane.getBoundingClientRect().top;
		const w = threadBox.offsetWidth;
		const right = innerWidth - (ui.side ? 368 : 8);
		let x = p.x + 24;
		if (x + w > right) x = p.x - w - 24;
		threadBox.style.left = `${clamp(x, 8, Math.max(8, right - w))}px`;
		threadBox.style.top = `${clamp(p.y - 40, top + 8, Math.max(top + 8, innerHeight - threadBox.offsetHeight - 8))}px`;
	}

	// The invite to say what a drawing means: next to the drawing just made, for six seconds,
	// never required.
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let inviteTimer;
	/** @param {string} id */
	function showInvite(id) {
		clearTimeout(inviteTimer);
		ui.invite = id;
		say(T.inviteSay);
		placeInvite();
		inviteTimer = setTimeout(hideInvite, INVITE_MS);
	}
	function hideInvite() {
		clearTimeout(inviteTimer);
		if (!ui.invite) return;
		ui.invite = '';
		placeInvite();
	}
	function placeInvite() {
		const m = ui.invite ? markById(ui.invite) : null;
		if (!m || m.pending || readOnly() || ui.thread || ui.using || writeBlocked()) {
			invite.hidden = true;
			return;
		}
		invite.hidden = false;
		const t = markTip(m);
		const p = toScreen(t.x, t.y);
		const top = plane.getBoundingClientRect().top;
		invite.style.left = `${clamp(p.x + 12, 8, innerWidth - invite.offsetWidth - 8)}px`;
		invite.style.top = `${clamp(p.y + 12, top + 8, innerHeight - invite.offsetHeight - 96)}px`;
	}

	// Menus: a list of actions under the button that opened it; arrows move, Esc and Tab close.
	/**
	 * @typedef {{ label: string, icon?: string, fn: () => void, disabled?: boolean, danger?: boolean,
	 *   pressed?: boolean }} MenuItem
	 */
	/** @param {HTMLElement} anchor @param {(MenuItem | '-')[]} items */
	function menu(anchor, items) {
		closeMenus();
		const m = h('div', { class: 'bmenu', role: 'menu' });
		for (const it of items) {
			if (it === '-') {
				m.append(h('hr', {}));
				continue;
			}
			m.append(
				h(
					'button',
					{
						type: 'button',
						role: it.pressed === undefined ? 'menuitem' : 'menuitemcheckbox',
						'aria-checked': it.pressed === undefined ? undefined : String(it.pressed),
						class: it.danger ? 'danger' : undefined,
						disabled: !!it.disabled,
						onclick: () => {
							closeMenus();
							it.fn();
						},
					},
					it.icon ? icon(it.icon) : h('span', { class: 'noicon' }),
					it.label,
				),
			);
		}
		menus.append(m);
		anchor.setAttribute('aria-expanded', 'true');
		menuAnchor = anchor;
		const r = anchor.getBoundingClientRect();
		m.style.left = `${clamp(r.right - m.offsetWidth, 8, innerWidth - m.offsetWidth - 8)}px`;
		m.style.top = `${r.bottom + 6 + m.offsetHeight > innerHeight ? Math.max(8, r.top - m.offsetHeight - 6) : r.bottom + 6}px`;
		/** @type {HTMLElement | null} */ (m.querySelector('button:not(:disabled)'))?.focus();
		m.addEventListener('keydown', (e) => {
			e.stopPropagation();
			const bs = /** @type {HTMLElement[]} */ ([...m.querySelectorAll('button:not(:disabled)')]);
			const i = bs.indexOf(/** @type {HTMLElement} */ (document.activeElement));
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				bs[(i + 1) % bs.length]?.focus();
			} else if (e.key === 'ArrowUp') {
				e.preventDefault();
				bs[(i - 1 + bs.length) % bs.length]?.focus();
			} else if (e.key === 'Escape' || e.key === 'Tab') {
				e.preventDefault();
				closeMenus();
				anchor.focus();
			}
		});
	}
	/** @type {HTMLElement | null} */
	let menuAnchor = null;
	function closeMenus() {
		if (!menus.firstChild) return;
		menus.replaceChildren();
		menuAnchor?.setAttribute('aria-expanded', 'false');
		menuAnchor = null;
	}
	document.addEventListener(
		'pointerdown',
		(e) => {
			const t = e.target instanceof Element ? e.target : null;
			if (
				menus.firstChild &&
				!t?.closest('.bmenu') &&
				t !== menuAnchor &&
				!menuAnchor?.contains(t)
			) {
				closeMenus();
			}
		},
		true,
	);

	function openBarMenu() {
		if (menus.firstChild) return closeMenus();
		stopPlay();
		/** @type {(MenuItem | '-')[]} */
		const items = [];
		if (team() && status === 'ready') {
			items.push({ label: T.history, icon: I.history, fn: () => toggleSide('history') });
		}
		if (status === 'ready') {
			items.push({
				label: T.hideResolved,
				icon: I.eyeOff,
				pressed: ui.hideResolved,
				fn: () => {
					ui.hideResolved = !ui.hideResolved;
					store(HIDE_KEY, ui.hideResolved ? '1' : '0');
					say(ui.hideResolved ? T.resolvedHiddenSay : T.resolvedShownSay);
					renderPlane();
					renderChrome();
				},
			});
		}
		if (keyboard.matches)
			items.push({ label: T.shortcuts, icon: I.keyboard, fn: () => shortcuts() });
		if (phone.matches && status === 'ready' && !readOnly()) {
			items.push(
				'-',
				{
					label: T.undo,
					icon: I.undo,
					disabled: undoStack.length === 0 || !!writeBlocked(),
					fn: () => undo(),
				},
				{
					label: T.redo,
					icon: I.redo,
					disabled: redoStack.length === 0 || !!writeBlocked(),
					fn: () => redo(),
				},
			);
		}
		if (team() && board) {
			const b = board;
			const full = b.sections.length >= LIMITS.sections;
			items.push(
				'-',
				{
					label: full ? T.limitSections : T.newSection,
					icon: I.section,
					disabled: !!writeBlocked() || readOnly() || full,
					fn: () => rename(T.sectionTitle, '', addSection, T.add),
				},
				{
					label: T.readingOrder,
					icon: I.order,
					disabled: !!writeBlocked() || readOnly() || b.frames.length === 0,
					fn: () => orderDialog(),
				},
				{
					label: T.renameBoard,
					icon: I.pencil,
					disabled: !!writeBlocked() || readOnly(),
					fn: () =>
						rename(T.boardTitle, b.title, (title) =>
							change(
								T.didRenameBoard(title),
								[{ op: 'set_title', title }],
								[{ op: 'set_title', title: b.title }],
								[],
								true,
							),
						),
				},
				{
					label: T.manage,
					icon: I.manage,
					fn: () => open(`/_app/#/b/${encodeURIComponent(boardId)}`, '_blank', 'noopener'),
				},
			);
		}
		if (items[0] === '-') items.shift();
		if (items.length) menu(moreButton, items);
	}

	/** @param {HTMLElement} anchor @param {Frame} f */
	function frameMenu(anchor, f) {
		const off = !!writeBlocked();
		/** @type {(MenuItem | '-')[]} */
		const items = [
			{
				label: T.rename,
				icon: I.pencil,
				disabled: off,
				fn: () =>
					rename(T.pageTitle, f.title ?? baseTitle(f), (title) =>
						change(
							T.didRename(frameTitle(f), title),
							[{ op: 'set_frame', id: f.id, title }],
							[{ op: 'set_frame', id: f.id, title: f.title }],
							[],
							true,
						),
					),
			},
		];
		if (!f.proposal && f.state === 'ok') {
			if (f.pinned) {
				items.push({
					label: T.followLatest,
					disabled: off,
					fn: () =>
						change(
							T.didFollow(frameTitle(f)),
							[{ op: 'set_frame', id: f.id, version: null }],
							[{ op: 'set_frame', id: f.id, version: f.version }],
							[],
							true,
						),
				});
			} else if (f.latest !== null) {
				const v = f.latest;
				items.push({
					label: T.pinTo(v),
					disabled: off,
					fn: () =>
						change(
							T.didPin(frameTitle(f), v),
							[{ op: 'set_frame', id: f.id, version: v }],
							[{ op: 'set_frame', id: f.id, version: null }],
							[],
							true,
						),
				});
			}
		}
		if (f.link) {
			const link = f.link;
			items.push('-', {
				label: T.openShard,
				icon: I.open,
				fn: () => open(link, '_blank', 'noopener'),
			});
		}
		menu(anchor, items);
	}

	// Dialogs: a title, a body, Annulla and the action. No form: the page allows none to submit,
	// so Enter in a single-line field acts as the action's button.
	/**
	 * @param {string} title @param {(Node | null)[]} body @param {string} ok
	 * @param {() => boolean | void | Promise<boolean | void>} onOk false keeps it open
	 * @param {{ cancel?: string, danger?: boolean, wide?: boolean }} [opts]
	 */
	function openDialog(title, body, ok, onOk, opts = {}) {
		const back = /** @type {HTMLElement | null} */ (document.activeElement);
		const okButton = h(
			'button',
			{
				type: 'button',
				class: `btn ${opts.danger ? 'danger' : 'primary'}`,
				onclick: async () => {
					okButton.toggleAttribute('disabled', true);
					try {
						if ((await onOk()) !== false) dialog.close();
					} finally {
						okButton.toggleAttribute('disabled', false);
					}
				},
			},
			ok,
		);
		const id = `dlg-${randomId(6)}`;
		fill(
			dialog,
			h(
				'header',
				{},
				h('h2', { id }, title),
				h(
					'button',
					{
						type: 'button',
						class: 'btn quiet icon',
						'aria-label': T.close,
						onclick: () => dialog.close(),
					},
					icon(I.x),
				),
			),
			h('div', { class: 'dbody' }, ...body),
			h(
				'footer',
				{},
				opts.cancel === ''
					? null
					: h(
							'button',
							{ type: 'button', class: 'btn', onclick: () => dialog.close() },
							opts.cancel ?? T.cancel,
						),
				okButton,
			),
		);
		dialog.setAttribute('aria-labelledby', id);
		dialog.classList.toggle('wide', !!opts.wide);
		dialog.onkeydown = (e) => {
			e.stopPropagation();
			const t = e.target;
			if (e.key === 'Enter' && t instanceof HTMLInputElement && t.type !== 'checkbox') {
				e.preventDefault();
				okButton.click();
			}
		};
		dialog.onclose = () => {
			if (back?.isConnected) back.focus({ preventScroll: true });
		};
		closeMenus();
		dialog.showModal();
		/** @type {HTMLElement | null} */ (
			dialog.querySelector('.dbody input, .dbody button') ?? okButton
		)?.focus();
		return dialog;
	}

	/** A field with its label. @param {string} label @param {HTMLElement} field */
	function labelled(label, field) {
		const id = `f-${randomId(6)}`;
		field.id = id;
		return h('div', { class: 'dfield' }, h('label', { htmlFor: id, class: 'lbl' }, label), field);
	}

	// A guest's name, asked once at the first thing they write; members and personal links have
	// one already.
	const needsName = () => !team() && !stored(REVIEWER_KEY) && !stored(NAME_KEY)?.trim();
	/** @param {() => void} then */
	function askName(then) {
		const input = /** @type {HTMLInputElement} */ (
			h('input', {
				type: 'text',
				class: 'field',
				maxLength: 60,
				autocomplete: 'name',
				placeholder: T.namePlaceholder,
			})
		);
		openDialog(
			T.askNameTitle,
			[labelled(T.yourName, input), h('p', { class: 'help' }, T.askNameHelp)],
			T.continue,
			() => {
				const v = input.value.trim();
				if (!v) {
					input.classList.add('invalid');
					input.focus();
					return false;
				}
				store(NAME_KEY, v);
				setTimeout(then, 0);
			},
		);
	}
	/** The name a guest's writes carry; the server knows the others'. */
	const guestName = () =>
		team() || stored(REVIEWER_KEY) ? undefined : stored(NAME_KEY)?.trim() || undefined;

	/** @param {string} title @param {string} value @param {(v: string) => void} save @param {string} [ok] */
	function rename(title, value, save, ok = T.save) {
		const input = /** @type {HTMLInputElement} */ (
			h('input', { type: 'text', class: 'field', maxLength: 200, value })
		);
		openDialog(title, [labelled(T.titleLabel, input)], ok, () => {
			const v = input.value.trim();
			if (!v) {
				input.classList.add('invalid');
				return false;
			}
			if (v !== value) save(v);
		});
		input.select();
	}

	function shortcuts() {
		/** @type {[string, string][]} */
		const keys = [
			['V', T.tool.select],
			['N', T.tool.note],
			['P', T.tool.pen],
			['A', T.tool.arrow],
			['C', T.tool.comment],
			[T.keyShiftDrag, T.keySelectMany],
			[T.delKey, T.keyDelete],
			[T.keyArrows, T.keyMove],
			[`${MOD}Z`, T.undo],
			[`⇧${MOD}Z`, T.redo],
			[T.keyAlt, T.keyNoSnap],
			['0', T.keyFit],
			['1', T.key100],
			['+ / -', T.zoom],
			['Esc', T.keyEsc],
		];
		openDialog(
			T.shortcuts,
			[
				h(
					'div',
					{ class: 'keys' },
					...keys.flatMap(([k, v]) => [h('kbd', {}, k), h('span', {}, v)]),
				),
			],
			T.close,
			() => {},
			{ cancel: '' },
		);
	}

	// Adding a page: the team's shards, searched by name or label or found from a pasted link,
	// then the page, the version and the width. It goes at the end of the section in the middle
	// of the view, or of the last one.
	/**
	 * @typedef {{ id: string, label: string, name: string, version: number,
	 *   versions: { n: number, entry: string, files: string[] }[] }} ShardInfo
	 */
	/** @type {ShardInfo[] | null} */
	let shards = null;
	async function addPage() {
		const blocked = addBlocked();
		if (blocked) return void toast(blocked);
		stopPlay();
		leave();
		const st = {
			q: '',
			shard: '',
			page: '',
			/** @type {number | null} */
			version: null,
			size: /** @type {'phone' | 'tablet' | 'desktop'} */ ('desktop'),
			loading: shards === null,
			failed: false,
		};
		const area = h('div', { class: 'addpage' });
		const search = /** @type {HTMLInputElement} */ (
			h('input', {
				type: 'search',
				class: 'field',
				placeholder: T.searchShards,
				autocomplete: 'off',
				oninput: () => {
					st.q = search.value;
					fromLink(st.q);
					draw();
				},
			})
		);
		/** @param {string} q */
		const isLink = (q) => /^\s*https?:/i.test(q);
		/** @param {string} q */
		function fromLink(q) {
			if (!isLink(q)) return;
			const m = q.match(/\/([0-9A-Za-z]{22})(?:\/|$)/);
			const s = m ? shards?.find((x) => x.id === m[1]) : null;
			st.shard = '';
			if (!s) return;
			const rest = q
				.slice(q.indexOf(m?.[1] ?? '') + 22)
				.replace(/^\//, '')
				.split(/[?#]/)[0];
			// A proposal's link is not one of the shard's versions: nothing to add from it here.
			if (rest.startsWith('~')) return;
			st.shard = s.id;
			const v = rest.match(/^@(\d+)(?:\/(.*))?$/);
			st.version = v ? Number(v[1]) : null;
			const file = decodeURIComponent((v ? v[2] : rest) || '');
			const pages = pagesOf(s, st.version);
			st.page = pages.includes(file) ? file : (entryOf(s, st.version) ?? pages[0] ?? '');
		}
		/** @param {ShardInfo} s @param {number | null} v */
		const versionOf = (s, v) =>
			s.versions.find((x) => x.n === (v ?? s.version)) ?? s.versions[s.versions.length - 1];
		/** @param {ShardInfo} s @param {number | null} v */
		const pagesOf = (s, v) =>
			(versionOf(s, v)?.files ?? []).filter((f) => /\.html?$/i.test(f)).sort();
		/** @param {ShardInfo} s @param {number | null} v */
		const entryOf = (s, v) => versionOf(s, v)?.entry ?? null;
		/** @param {string} key @param {Node} el */
		const keyed = (key, el) => focusKey(/** @type {HTMLElement} */ (el), key);
		function draw() {
			keepFocus(area, () => {
				if (st.loading || st.failed || !shards) {
					fill(area, h('p', { class: 'help' }, st.failed ? T.shardsFailed : T.loading));
					return;
				}
				const q = st.q.trim().toLowerCase();
				const list = shards.filter(
					(s) => !q || isLink(q) || `${s.name} ${s.label}`.toLowerCase().includes(q),
				);
				// What the action adds is always in sight: the first match, unless one is chosen.
				if (!isLink(q) && !list.some((x) => x.id === st.shard)) {
					st.shard = list[0]?.id ?? '';
					st.version = null;
					st.page = list[0] ? (entryOf(list[0], null) ?? '') : '';
				}
				const s = shards.find((x) => x.id === st.shard) ?? null;
				const pages = s ? pagesOf(s, st.version) : [];
				fill(
					area,
					h(
						'div',
						{ class: 'pick', role: 'listbox', 'aria-label': T.shard },
						...list.map((x) =>
							keyed(
								`s-${x.id}`,
								h(
									'button',
									{
										type: 'button',
										role: 'option',
										'aria-selected': String(x.id === st.shard),
										onclick: () => {
											st.shard = x.id;
											st.version = null;
											st.page = entryOf(x, null) ?? pagesOf(x, null)[0] ?? '';
											draw();
										},
									},
									h('b', {}, x.name),
									h('span', {}, `${x.label} · ${T.pagesN(pagesOf(x, null).length)}`),
								),
							),
						),
						list.length
							? null
							: h('p', { class: 'help' }, shards.length ? T.noShardMatch : T.noShards),
					),
					s && pages.length > 1
						? h(
								'div',
								{ class: 'dfield' },
								h('span', { class: 'lbl' }, T.pageLabel),
								h(
									'div',
									{ class: 'seg wrap', role: 'group', 'aria-label': T.pageLabel },
									...pages.map((p) =>
										keyed(
											`p-${p}`,
											h(
												'button',
												{
													type: 'button',
													'aria-pressed': String(p === st.page),
													onclick: () => {
														st.page = p;
														draw();
													},
												},
												p,
											),
										),
									),
								),
							)
						: null,
					s && s.versions.length > 1
						? h(
								'div',
								{ class: 'dfield' },
								h('span', { class: 'lbl' }, T.versionLabel),
								h(
									'div',
									{ class: 'seg wrap', role: 'group', 'aria-label': T.versionLabel },
									keyed(
										'v-latest',
										h(
											'button',
											{
												type: 'button',
												'aria-pressed': String(st.version === null),
												onclick: () => {
													st.version = null;
													draw();
												},
											},
											T.latestVersion,
										),
									),
									...s.versions.map((v) =>
										keyed(
											`v-${v.n}`,
											h(
												'button',
												{
													type: 'button',
													'aria-pressed': String(st.version === v.n),
													onclick: () => {
														st.version = v.n;
														if (!pagesOf(s, v.n).includes(st.page)) st.page = entryOf(s, v.n) ?? '';
														draw();
													},
												},
												`v${v.n}`,
											),
										),
									),
								),
								h('p', { class: 'help' }, st.version === null ? T.followsHelp : T.pinnedHelp),
							)
						: null,
					h(
						'div',
						{ class: 'dfield' },
						h('span', { class: 'lbl' }, T.widthLabel),
						h(
							'div',
							{ class: 'seg wrap', role: 'group', 'aria-label': T.widthLabel },
							...SIZES.map(([k, w]) =>
								keyed(
									`w-${k}`,
									h(
										'button',
										{
											type: 'button',
											'aria-pressed': String(st.size === k),
											onclick: () => {
												st.size = k;
												draw();
											},
										},
										icon(I[k]),
										`${T.size[k]} · ${w}`,
									),
								),
							),
						),
					),
				);
			});
		}
		openDialog(
			T.addPageTitle,
			[labelled(T.shard, search), area],
			T.add,
			() => {
				const s = shards?.find((x) => x.id === st.shard);
				if (!s) {
					search.classList.add('invalid');
					search.focus();
					return false;
				}
				placeNewFrame(s, st.page, st.version, st.size);
			},
			{ wide: true },
		);
		draw();
		search.focus();
		// Read at every opening, over the list of the last one: a shard pushed since is there.
		{
			const res = await call('GET', '/_api/mocks');
			st.loading = false;
			if (!res.ok) st.failed = shards === null;
			else {
				shards = (res.body?.mocks ?? [])
					.filter((/** @type {any} */ m) => Array.isArray(m.versions) && m.versions.length > 0)
					.map((/** @type {any} */ m) => ({
						id: m.id,
						label: String(m.label ?? ''),
						name: shardName(String(m.label ?? m.id)),
						version: Number(m.version),
						versions: m.versions.map((/** @type {any} */ v) => ({
							n: Number(v.n),
							entry: String(v.entry ?? ''),
							files: Array.isArray(v.files) ? v.files.map(String) : [],
						})),
					}));
			}
			if (isLink(st.q) && !st.shard) fromLink(st.q);
			if (area.isConnected) draw();
		}
	}
	/** A shard's name for people, as the server makes it: the last part of its label. @param {string} label */
	function shardName(label) {
		const parts = label.trim().split(/[\\/]/).filter(Boolean);
		const last = parts[parts.length - 1] ?? label;
		if (/^index\.html?$/i.test(last) && parts.length > 1) return parts[parts.length - 2];
		return last.replace(/\.html?$/i, '');
	}

	/**
	 * Sends a new frame: at the end of the row of the section in the middle of the view, or of
	 * the last section; on an empty board, in the middle of the view.
	 * @param {ShardInfo} s @param {string} page @param {number | null} version @param {'phone' | 'tablet' | 'desktop'} size
	 */
	function placeNewFrame(s, page, version, size) {
		const l = board;
		if (!l) return;
		const [, w, hh] = /** @type {[string, number, number]} */ (SIZES.find((x) => x[0] === size));
		const r = plane.getBoundingClientRect();
		const c = toWorld(r.left + roomW() / 2, r.top + r.height / 2);
		const under =
			l.sections.find((x) => c.x >= x.x && c.x <= x.x + x.w && c.y >= x.y && c.y <= x.y + x.h) ??
			l.sections[l.sections.length - 1] ??
			null;
		const row = under ? l.frames.filter((f) => f.section === under.id) : [];
		const x = row.length
			? Math.max(...row.map((f) => f.x + f.w)) + GAP
			: under
				? under.x + PAD
				: Math.round((c.x - w / 2) / GRID) * GRID;
		const y = row.length
			? Math.min(...row.map((f) => f.y))
			: under
				? under.y + HEAD
				: Math.round((c.y - hh / 2) / GRID) * GRID;
		const id = newItemId('f', l);
		const entry = versionOf(s, version);
		const title = page && page !== entry ? `${s.name} · ${page.replace(/\.html?$/i, '')}` : s.name;
		/** @type {any} */
		const op = {
			op: 'add_frame',
			id,
			shard: s.id,
			width: w,
			height: hh,
			x,
			y,
			section: under?.id ?? null,
		};
		if (page && page !== entry) op.page = page;
		if (version !== null) op.version = version;
		ui.sel = [{ t: 'frame', id }];
		change(T.didAdd(title), [op], [{ op: 'remove_frame', id }], [], true).then(() => {
			const f = frameById(id);
			if (f) zoomTo(f);
		});
		/** @param {ShardInfo} sh @param {number | null} v */
		function versionOf(sh, v) {
			return (
				(sh.versions.find((x) => x.n === (v ?? sh.version)) ?? sh.versions[sh.versions.length - 1])
					?.entry ?? ''
			);
		}
	}
	/** An id the server takes for a new frame or section: a letter and random digits. @param {string} prefix @param {Layout} l */
	function newItemId(prefix, l) {
		const used = new Set([...l.frames.map((f) => f.id), ...l.sections.map((s) => s.id)]);
		let id = '';
		do
			id = `${prefix}-${randomId(6)
				.toLowerCase()
				.replace(/[^a-z0-9]/g, '')}`;
		while (used.has(id) || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id));
		return id;
	}

	// Tooltips: what a control does, its key, and why it is off. Not on touch: a finger has no
	// hover, and the reason is in the control's description for assistive technology.
	document.addEventListener('pointerover', (e) => {
		const t =
			e.target instanceof Element
				? /** @type {HTMLElement | null} */ (e.target.closest('[data-tip]'))
				: null;
		if (!t || e.pointerType === 'touch') {
			tip.hidden = true;
			return;
		}
		fill(tip, t.dataset.tip ?? '', t.dataset.key ? h('kbd', {}, t.dataset.key) : null);
		tip.hidden = false;
		const r = t.getBoundingClientRect();
		tip.style.left = `${clamp(r.left + r.width / 2 - tip.offsetWidth / 2, 8, innerWidth - tip.offsetWidth - 8)}px`;
		tip.style.top = `${r.top - tip.offsetHeight - 8 < 52 ? r.bottom + 8 : r.top - tip.offsetHeight - 8}px`;
	});
	document.addEventListener('pointerout', (e) => {
		if (e.target instanceof Element && e.target.closest('[data-tip]')) tip.hidden = true;
	});

	// Writing. A change is on screen at once; the layout's operations go to the server in one
	// batch and the marks' changes one by one. A refusal reads the board again and says why; a
	// network failure puts things back as they were, with a way to try again.
	/** A change to a mark: its fields before and after. @typedef {{ id: string, before: Record<string, any>, after: Record<string, any> }} Patch */
	// The title a frame being added shows until the server names it.
	/** @type {Map<string, string>} */
	const localTitles = new Map();
	// The frames this page removed, as they were, to show them at once when they come back.
	/** @type {Map<string, { frame: Frame, step: number }>} */
	const removedHere = new Map();

	/** Applies one layout operation to the board on screen, the server's way. @param {any} op */
	function applyLocal(op) {
		const l = board;
		if (!l) return;
		const f = op.id ? l.frames.find((x) => x.id === op.id) : undefined;
		const s = op.id ? l.sections.find((x) => x.id === op.id) : undefined;
		/** @type {Set<string>} */
		const touched = new Set();
		if (f?.section) touched.add(f.section);
		switch (op.op) {
			case 'move_frame':
				if (!f) break;
				f.x = op.x;
				f.y = op.y;
				if ('section' in op) f.section = op.section ?? null;
				break;
			case 'resize_frame':
				if (f) Object.assign(f, { w: op.w, h: op.h });
				break;
			case 'add_frame':
				if (f) break;
				l.frames.push({
					id: op.id,
					title: op.title ?? localTitles.get(op.id) ?? null,
					name: null,
					page: op.page ?? null,
					section: op.section ?? null,
					x: op.x,
					y: op.y,
					w: op.width,
					h: op.height,
					proposal: null,
					version: op.version ?? null,
					latest: null,
					pinned: op.version !== undefined && op.version !== null,
					src: null,
					state: 'ok',
					link: null,
				});
				break;
			case 'set_frame':
				if (!f) break;
				if ('title' in op) f.title = op.title;
				if ('version' in op) {
					f.pinned = op.version !== null;
					f.version = op.version ?? f.latest;
				}
				break;
			case 'remove_frame':
				if (f) removedHere.set(f.id, { frame: { ...f }, step: l.order.indexOf(f.id) });
				l.frames = l.frames.filter((x) => x.id !== op.id);
				l.order = l.order.filter((x) => x !== op.id);
				break;
			case 'bring_back_frame': {
				const was = removedHere.get(op.id);
				if (f || !was) break;
				const back = { ...was.frame };
				if (!l.sections.some((x) => x.id === back.section)) back.section = null;
				l.frames.push(back);
				if (was.step >= 0) l.order.splice(was.step, 0, back.id);
				break;
			}
			case 'add_section':
				if (s) break;
				l.sections.push({
					id: op.id,
					title: op.title ?? '',
					note: op.note ?? null,
					x: op.x ?? 0,
					y: op.y ?? 0,
					// As the server makes an empty one; frames moved into it give it their own box.
					w: 1200,
					h: 600,
				});
				break;
			case 'move_section': {
				if (!s) break;
				const dx = op.x - s.x;
				const dy = op.y - s.y;
				s.x += dx;
				s.y += dy;
				for (const x of l.frames) {
					if (x.section !== s.id) continue;
					x.x += dx;
					x.y += dy;
				}
				break;
			}
			case 'rename_section':
				if (!s) break;
				if ('title' in op) s.title = op.title ?? '';
				if ('note' in op) s.note = op.note ?? null;
				break;
			case 'remove_section':
				l.sections = l.sections.filter((x) => x.id !== op.id);
				for (const x of l.frames) if (x.section === op.id) x.section = null;
				break;
			case 'set_title':
				l.title = op.title;
				break;
			case 'set_order':
				l.order = op.order.filter((/** @type {string} */ x) => l.frames.some((g) => g.id === x));
				break;
		}
		const g = op.id ? l.frames.find((x) => x.id === op.id) : undefined;
		if (g?.section) touched.add(g.section);
		for (const sid of touched) fitSection(sid);
	}

	/** @param {string} id @param {Record<string, any>} fields */
	function applyPatch(id, fields) {
		const m = markById(id);
		if (m) Object.assign(m, fields);
	}

	/**
	 * Whether a failed write may pass if sent again: the network, too many at once, the server.
	 * @param {Answer} res
	 */
	const passing = (res) => res.status === 0 || res.status === 429 || res.status >= 500;
	/** What a failed write says: what was not saved, and why when it was not the network. @param {string} what @param {Answer | null} res */
	const lost = (what, res) =>
		res && !res.ok && res.status !== 0 ? `${what}. ${explain(res.error)}` : what;
	/** The answer to the last write that may be sent again. @type {Answer | null} */
	let lastMiss = null;

	/**
	 * Sends layout operations; 'ok', 'refused' (said, and the board read again) or 'later', when
	 * the same request may pass if sent again.
	 * @param {any[]} ops @param {string} requestId @returns {Promise<'ok' | 'refused' | 'later'>}
	 */
	async function sendOps(ops, requestId) {
		const res = await writing(() =>
			call('POST', `/_api/boards/${boardId}/ops`, { ops, requestId }),
		);
		if (passing(res)) {
			lastMiss = res;
			return 'later';
		}
		if (!res.ok) {
			toast(res.status === 409 ? T.changedMeanwhile : explain(res.error));
			load();
			return 'refused';
		}
		myRevs.add(res.body.rev);
		if (board) {
			board.rev = res.body.rev;
			board.lastBy = me?.name ?? board.lastBy;
			board.updatedAt = new Date().toISOString();
		}
		/** @type {{ ok: boolean, code?: string, error?: string, by?: string }[]} */
		const results = res.body.results ?? [];
		const bad = results.find((r) => r && r.ok === false);
		if (bad) {
			toast(
				bad.code === 'gone'
					? bad.by
						? T.goneBy(person(bad.by).name)
						: T.goneNow
					: explain(bad.error ?? ''),
			);
			load();
			return 'refused';
		}
		// What the server derives (the page's address, the shard's name, the marks a removed
		// page leaves on the plane) comes with a read.
		if (
			ops.some((o) =>
				/^(add_frame|bring_back_frame|set_frame|remove_frame|remove_section)$/.test(o.op),
			)
		)
			load();
		return 'ok';
	}

	// Changes to a mark on screen that the server has not answered yet: until the last of them, an
	// answer is older than what is shown, and only its stamp is taken.
	/** @type {Map<string, number>} */
	const ahead = new Map();
	/** @param {string} id @param {number} by */
	const hold = (id, by) => ahead.set(id, (ahead.get(id) ?? 0) + by);

	/** @param {string} id @param {Record<string, any>} body */
	async function patchMark(id, body) {
		const name = guestName();
		hold(id, 1);
		const res = await writing(() =>
			call(
				'PATCH',
				`/_c/${boardId}/marks/${encodeURIComponent(id)}`,
				name ? { ...body, name } : body,
			),
		);
		hold(id, -1);
		if (res.ok && res.body) {
			stamp(res.body, true);
			const i = marks.findIndex((m) => m.id === id);
			if (i < 0) marks.push(res.body);
			else if ((ahead.get(id) ?? 0) > 0) marks[i].updatedAt = res.body.updatedAt;
			else marks[i] = res.body;
			kinds.set(id, res.body.kind);
			keepGesture();
		}
		return res;
	}
	/** @param {string} id */
	async function deleteMark(id) {
		const res = await writing(() =>
			call('DELETE', `/_c/${boardId}/marks/${encodeURIComponent(id)}`),
		);
		if (res.ok || res.status === 404) marks = marks.filter((m) => m.id !== id);
		return res;
	}

	/**
	 * What is left to send of a change: a try cut short leaves in it what did not pass, for the next
	 * one to go on from there.
	 * @typedef {{ ops: any[], patches: { id: string, body: Record<string, any> }[], requestId: string }} Job
	 */
	/** @param {any[]} ops @param {Job['patches']} [patches] @param {string} [requestId] @returns {Job} */
	const jobOf = (ops, patches = [], requestId = newRequestId()) => ({
		ops,
		patches: [...patches],
		requestId,
	});
	/**
	 * Sends a change already on screen.
	 * @param {Job} job @returns {Promise<'ok' | 'refused' | 'later'>}
	 */
	async function commit(job) {
		if (closing) {
			if (job.ops.length) sendOps(job.ops, job.requestId);
			for (const p of job.patches) patchMark(p.id, p.body);
			return 'ok';
		}
		if (job.ops.length) {
			const r = await sendOps(job.ops, job.requestId);
			if (r !== 'ok') return r;
			job.ops = [];
		}
		while (job.patches.length) {
			const p = job.patches[0];
			const res = await patchMark(p.id, p.body);
			if (passing(res)) {
				lastMiss = res;
				return 'later';
			}
			if (!res.ok) {
				toast(res.status === 404 ? T.markGone : explain(res.error));
				loadMarks();
				return 'refused';
			}
			job.patches.shift();
		}
		return 'ok';
	}

	function redraw() {
		renderPlane();
		renderMinimap();
		renderChrome();
	}

	/**
	 * A change by this page, with its way back for Annulla. `apply` puts it on screen first; a
	 * gesture has done that already. `again` is what is left of it, sent once more.
	 * @param {string} label @param {any[]} ops @param {any[]} back @param {Patch[]} patches
	 * @param {boolean} [apply] @param {Job} [again]
	 */
	function change(label, ops, back, patches, apply = false, again) {
		flushNudge();
		return act(makeChange(label, ops, back, patches, apply, again));
	}
	/**
	 * @param {string} label @param {any[]} ops @param {any[]} back @param {Patch[]} patches
	 * @param {boolean} apply @param {Job} [again]
	 */
	async function makeChange(label, ops, back, patches, apply, again) {
		const blocked = again ? (me?.revoked ? T.linkRevoked : null) : writeBlocked();
		if (blocked) {
			// Offline the tools are off; a drag that ended meanwhile goes back where it was.
			for (const op of back) applyLocal(op);
			for (const p of patches) applyPatch(p.id, p.before);
			redraw();
			toast(T.notNow(blocked));
			return false;
		}
		const job =
			again ??
			jobOf(
				ops,
				patches.map((p) => ({ id: p.id, body: p.after })),
			);
		/** @param {Patch} p */
		const unsaved = (p) => job.patches.some((x) => x.id === p.id);
		// Words someone wrote stay at hand until they are saved or let go.
		const written = patches.find((p) => p.after.data?.text !== p.before.data?.text);
		if (again) {
			const rest = patches.filter(unsaved);
			const free =
				(!job.ops.length || still(back) || still(ops)) &&
				(rest.every((p) => holds(p.id, p.before)) || rest.every((p) => holds(p.id, p.after)));
			if (!free) {
				const m = written && markById(written.id);
				if (m)
					toast(T.overtaken(label), T.edit, () => startEdit(m.id, written.after.data.text), true);
				else toast(T.overtaken(label));
				return false;
			}
		}
		if (apply) {
			if (job.ops.length) for (const op of ops) applyLocal(op);
			for (const p of patches.filter(unsaved)) applyPatch(p.id, p.after);
		}
		redraw();
		const r = await commit(job);
		if (r === 'later') {
			if (job.ops.length) for (const op of back) applyLocal(op);
			for (const p of patches.filter(unsaved)) applyPatch(p.id, p.before);
			redraw();
			reread();
			toast(
				lost(T.notSaved(label), lastMiss),
				T.retry,
				() => change(label, ops, back, patches, true, job),
				!!written,
			);
			return false;
		}
		if (r === 'ok') pushStep(layoutStep(label, ops, back, patches));
		redraw();
		return r === 'ok';
	}

	/** Whether two values say the same, whatever the order of their fields. @param {any} a @param {any} b @returns {boolean} */
	function same(a, b) {
		if (a === b) return true;
		if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
		const keys = Object.keys(a);
		return keys.length === Object.keys(b).length && keys.every((k) => same(a[k], b[k]));
	}
	/** Whether a mark is there with these fields. @param {string} id @param {Record<string, any>} fields */
	function holds(id, fields) {
		const m = /** @type {Record<string, any> | null} */ (markById(id));
		return !!m && Object.entries(fields).every(([k, v]) => same(m[k], v));
	}

	/** Whether the board still is as `ops` leave it. @param {any[]} ops */
	function still(ops) {
		const l = board;
		if (!l) return false;
		return ops.every((op) => {
			const f = l.frames.find((x) => x.id === op.id);
			const s = l.sections.find((x) => x.id === op.id);
			switch (op.op) {
				case 'move_frame':
					return !!f && f.x === op.x && f.y === op.y;
				case 'resize_frame':
					return !!f && f.w === op.w && f.h === op.h;
				case 'add_frame':
				case 'bring_back_frame':
					return !!f;
				case 'remove_frame':
					return !f;
				case 'set_frame':
					return (
						!!f &&
						(!('title' in op) || f.title === op.title) &&
						(!('version' in op) || f.pinned === (op.version !== null))
					);
				case 'add_section':
					return !!s;
				case 'remove_section':
					return !s;
				case 'move_section':
					return !!s && s.x === op.x && s.y === op.y;
				case 'rename_section':
					return !!s && (!('title' in op) || s.title === op.title);
				case 'set_title':
					return l.title === op.title;
				case 'set_order':
					return l.order.join() === op.order.join();
				default:
					return true;
			}
		});
	}

	// Annulla and Ripeti: this person's changes in this session, the layout's and the marks'. A
	// step whose object someone changed since is skipped, with a word, rather than undoing their
	// change too. A step begins when what was done before it has arrived, so it undoes the last thing
	// done, not the last one answered.
	/** What this page is changing now. @type {Set<Promise<unknown>>} */
	const acts = new Set();
	/** @template T @param {Promise<T>} p @returns {Promise<T>} */
	function act(p) {
		acts.add(p);
		const done = () => void acts.delete(p);
		p.then(done, done);
		return p;
	}
	/** @type {Promise<unknown>} */
	let steps = Promise.resolve();
	/** @param {() => Promise<void>} fn */
	function inTurn(fn) {
		flushNudge();
		steps = steps.then(async () => {
			while (acts.size) await Promise.allSettled([...acts]);
			await fn();
		});
		return steps;
	}
	/** @param {Step} step */
	function pushStep(step) {
		undoStack.push(step);
		if (undoStack.length > 100) undoStack.shift();
		redoStack.length = 0;
		renderTools();
	}
	/** How many times others changed these marks so far. @param {string[]} ids */
	const othersOn = (ids) => new Map(ids.map((id) => [id, foreign.get(id) ?? 0]));
	/** Whether these marks are there and nobody else changed them since. @param {Map<string, number>} since */
	const untouched = (since) =>
		[...since].every(([id, n]) => markById(id) !== null && (foreign.get(id) ?? 0) === n);

	/** @param {string} label @param {any[]} ops @param {any[]} back @param {Patch[]} patches @returns {Step} */
	function layoutStep(label, ops, back, patches) {
		const since = othersOn(patches.map((p) => p.id));
		/** What a try cut short still has to send. @type {Job | null} */
		let left = null;
		/** @param {boolean} forward */
		const run = async (forward) => {
			const expect = forward ? back : ops;
			const next = forward ? ops : back;
			const was = forward ? 'before' : 'after';
			const now = forward ? 'after' : 'before';
			const job =
				left ??
				jobOf(
					next,
					patches.map((p) => ({ id: p.id, body: p[now] })),
				);
			const rest = patches.filter((p) => job.patches.some((x) => x.id === p.id));
			const free = !job.ops.length || still(expect) || (left !== null && still(next));
			left = null;
			if (
				!free ||
				!untouched(new Map([...since].filter(([id]) => rest.some((p) => p.id === id))))
			) {
				toast(T.skipped(label));
				return false;
			}
			if (job.ops.length) for (const op of next) applyLocal(op);
			for (const p of rest) applyPatch(p.id, p[now]);
			redraw();
			const r = await commit(job);
			if (r === 'later') {
				left = job;
				if (job.ops.length) for (const op of expect) applyLocal(op);
				for (const p of rest) if (job.patches.some((x) => x.id === p.id)) applyPatch(p.id, p[was]);
				redraw();
				reread();
				toast(lost(T.notSaved(label), lastMiss));
				return null;
			}
			redraw();
			return r === 'ok';
		};
		return { label, undo: () => run(false), redo: () => run(true) };
	}

	/**
	 * Marks made (`created`) or deleted by one action: undoing deletes them or brings them back.
	 * @param {string} label @param {string[]} ids @param {boolean} created @returns {Step}
	 */
	function markStep(label, ids, created) {
		const since = othersOn(ids);
		// A try cut short goes on from the first mark it did not get to.
		let left = ids;
		const remove = async () => {
			if (!untouched(new Map([...since].filter(([id]) => left.includes(id))))) {
				left = ids;
				toast(T.skipped(label));
				return false;
			}
			while (left.length) {
				const res = await deleteMark(left[0]);
				if (!res.ok && res.status !== 404) {
					toast(lost(T.notSaved(label), res));
					redraw();
					if (passing(res)) return null;
					left = ids;
					return false;
				}
				left = left.slice(1);
			}
			left = ids;
			if (ui.invite && ids.includes(ui.invite)) hideInvite();
			pruneSelection();
			redraw();
			loadComments();
			return true;
		};
		const bring = async () => {
			if (left.some((id) => markById(id))) {
				left = ids;
				toast(T.skipped(label));
				return false;
			}
			while (left.length) {
				const res = await patchMark(left[0], { deleted: false });
				// Back already: the answer to an earlier try was lost.
				if (!res.ok && /is not deleted/.test(res.error)) reloadQueued = true;
				else if (!res.ok) {
					toast(lost(T.notSaved(label), res));
					redraw();
					if (passing(res)) return null;
					left = ids;
					return false;
				}
				left = left.slice(1);
			}
			left = ids;
			readQueued();
			redraw();
			loadComments();
			return true;
		};
		return { label, undo: created ? remove : bring, redo: created ? bring : remove };
	}

	/**
	 * Two steps made by one action, undone and done again together: when the second is cut short, the
	 * next try does not repeat the first.
	 * @param {string} label @param {Step} a @param {Step} b @returns {Step}
	 */
	function bothSteps(label, a, b) {
		let half = false;
		/** @param {'undo' | 'redo'} way */
		const run = async (way) => {
			if (!half) {
				const r = await a[way]();
				if (!r) return r;
			}
			const r = await b[way]();
			half = r === null;
			return r;
		};
		return { label, undo: () => run('undo'), redo: () => run('redo') };
	}

	// A step the network stopped goes back on its pile, to be tried again.
	const undo = () =>
		inTurn(async () => {
			if (writeBlocked() || readOnly()) return;
			const s = undoStack.pop();
			if (!s) return;
			renderTools();
			const done = await s.undo();
			if (done === null) undoStack.push(s);
			else if (done) {
				redoStack.push(s);
				say(T.undone(s.label));
				toast(T.undone(s.label));
			}
			renderTools();
		});
	const redo = () =>
		inTurn(async () => {
			if (writeBlocked() || readOnly()) return;
			const s = redoStack.pop();
			if (!s) return;
			renderTools();
			const done = await s.redo();
			if (done === null) redoStack.push(s);
			else if (done) {
				undoStack.push(s);
				say(T.redone(s.label));
			}
			renderTools();
		});

	// Marks.
	/**
	 * Sends a new note, stroke or arrow; it shows at once, grey until the server keeps it. The
	 * element under it, when a frame says in time, goes with it.
	 * @param {'note' | 'ink' | 'arrow'} kind @param {MarkData} data @param {End} at
	 * @param {Promise<unknown> | null} over @param {{ teamOnly?: boolean, requestId?: string }} [opts]
	 */
	const createMark = (kind, data, at, over, opts = {}) => act(makeMark(kind, data, at, over, opts));
	/**
	 * @param {'note' | 'ink' | 'arrow'} kind @param {MarkData} data @param {End} at
	 * @param {Promise<unknown> | null} over @param {{ teamOnly?: boolean, requestId?: string }} opts
	 */
	async function makeMark(kind, data, at, over, opts) {
		const requestId = opts.requestId ?? newRequestId();
		const now = new Date().toISOString();
		/** @type {Mark} */
		const temp = {
			id: `tmp-${requestId}`,
			kind,
			data,
			x: at.x,
			y: at.y,
			on: at.on,
			author: { name: me?.name ?? guestName() ?? T.you, verified: false, team: team() },
			mine: true,
			canEdit: true,
			teamOnly: !!opts.teamOnly,
			createdAt: now,
			updatedAt: now,
			pending: true,
		};
		marks.push(temp);
		const spot = absOf(temp);
		redraw();
		const element = over ? await over : null;
		const sent = element ? { ...data, over: element } : data;
		const name = guestName();
		const res = await writing(() =>
			call('POST', `/_c/${boardId}/marks`, {
				kind,
				data: sent,
				x: at.x,
				y: at.y,
				on: at.on,
				requestId,
				...(opts.teamOnly ? { teamOnly: true } : {}),
				...(name ? { name } : {}),
			}),
		);
		marks = marks.filter((m) => m !== temp);
		if (!res.ok) {
			// Nothing written is lost with a refusal: a note stays at hand, to send again or to
			// change where it was.
			const why = lost(T.markNotSaved(kind), res);
			if (/at most/.test(res.error)) ui.markLimit = explain(res.error);
			if (passing(res)) {
				toast(
					why,
					T.retry,
					() => createMark(kind, sent, at, null, { ...opts, requestId }),
					kind === 'note',
				);
			} else if (kind === 'note') {
				toast(why, T.edit, () => writeNote(spot.x, spot.y, data, !!opts.teamOnly), true);
				load();
			} else toast(why);
			redraw();
			return null;
		}
		/** @type {Mark} */
		const m = res.body;
		if (!marks.some((x) => x.id === m.id)) marks.push(m);
		kinds.set(m.id, m.kind);
		stamp(m, true);
		// Selected while it was on its way, it stays selected under the id the server gave it.
		ui.sel = ui.sel.map((s) => (s.t === 'mark' && s.id === temp.id ? { t: 'mark', id: m.id } : s));
		pushStep(markStep(T.didMark(kind), [m.id], true));
		say(T.markAdded(kind));
		redraw();
		if (kind !== 'note') showInvite(m.id);
		return m;
	}

	/** @param {number} wx @param {number} wy */
	function addNote(wx, wy) {
		if (needsName()) return askName(() => addNote(wx, wy));
		const blocked = markBlocked();
		if (blocked) return void toast(blocked);
		writeNote(wx, wy, { text: '', color: 1, w: NOTE_W }, false);
	}
	/** Opens a new note to write at a point. @param {number} wx @param {number} wy @param {MarkData} data @param {boolean} teamOnly */
	function writeNote(wx, wy, data, teamOnly) {
		if (ui.editing) endEdit();
		const at = attach(wx, wy);
		const now = new Date().toISOString();
		ui.newNote = {
			id: `new-${randomId(6)}`,
			kind: 'note',
			data,
			x: at.x,
			y: at.y,
			on: at.on,
			author: { name: me?.name ?? guestName() ?? T.you, verified: false, team: team() },
			mine: true,
			canEdit: true,
			teamOnly: false,
			createdAt: now,
			updatedAt: now,
			pending: true,
		};
		ui.newNoteTeam = teamOnly;
		ui.tool = 'select';
		ui.sel = [];
		ui.editing = ui.newNote.id;
		noteField = null;
		redraw();
	}
	/** Opens a note to change it, with `text` in place of its own when given. @param {string} id @param {string} [text] */
	function startEdit(id, text) {
		const m = markById(id);
		if (!m || !m.canEdit || m.kind !== 'note' || readOnly() || writeBlocked()) return;
		ui.editing = id;
		ui.sel = [{ t: 'mark', id }];
		noteField = null;
		redraw();
		const field = /** @type {HTMLTextAreaElement | null} */ (noteField);
		if (text !== undefined && field) {
			field.value = text;
			field.dispatchEvent(new Event('input'));
		}
	}
	/** Ends the writing of a note: a new one is sent when it has text, a changed one patched. */
	function endEdit() {
		const id = ui.editing;
		if (!id) return;
		const text = (noteField?.value ?? '').trim();
		ui.editing = '';
		noteField = null;
		const fresh = ui.newNote?.id === id ? ui.newNote : null;
		if (fresh) {
			ui.newNote = null;
			const teamOnly = ui.newNoteTeam && team();
			ui.newNoteTeam = false;
			if (text) {
				createMark(
					'note',
					{ ...fresh.data, text },
					{ on: fresh.on, x: fresh.x, y: fresh.y },
					null,
					{ teamOnly },
				);
			}
			redraw();
			plane.focus({ preventScroll: true });
			return;
		}
		const m = markById(id);
		redraw();
		if (!m || !text || text === m.data.text) return;
		change(
			T.didEditNote,
			[],
			[],
			[{ id, before: { data: m.data }, after: { data: { ...m.data, text } } }],
			true,
		);
		noteEls.get(id)?.focus({ preventScroll: true });
	}
	/** @param {Mark} m @param {number} c */
	function recolor(m, c) {
		if (m.data.color === c) return;
		change(
			T.didRecolor,
			[],
			[],
			[{ id: m.id, before: { data: m.data }, after: { data: { ...m.data, color: c } } }],
			true,
		);
	}
	/** @param {string} id */
	async function restoreMark(id) {
		const res = await patchMark(id, { deleted: false });
		if (!res.ok) return void toast(res.status === 0 ? T.notSaved(T.restore) : explain(res.error));
		pushStep(markStep(T.didRestoreMark, [id], false));
		redraw();
		loadComments();
		loadHistory();
	}

	// Frames and sections.
	/** @param {Frame} f @param {number} w @param {number} hh */
	function resizeTo(f, w, hh) {
		if (f.w === w && f.h === hh) return;
		change(
			T.didResize(frameTitle(f), w, hh),
			[{ op: 'resize_frame', id: f.id, w, h: hh }],
			[{ op: 'resize_frame', id: f.id, w: f.w, h: f.h }],
			[],
			true,
		);
	}
	/** An empty section under everything else, brought into view: pages are dragged into it. @param {string} title */
	function addSection(title) {
		const l = board;
		if (!l) return;
		const boxes = [...l.sections, ...l.frames];
		const x = boxes.length ? Math.min(...boxes.map((b) => b.x)) : 0;
		const y = boxes.length ? Math.max(...boxes.map((b) => b.y + b.h)) + SECTION_GAP : 0;
		const id = newItemId('s', l);
		ui.sel = [{ t: 'section', id }];
		change(
			T.didAddSection(title),
			[{ op: 'add_section', id, title, x, y }],
			[{ op: 'remove_section', id }],
			[],
			true,
		);
		const s = sectionById(id);
		if (s) fitRect({ x0: s.x, y0: s.y, x1: s.x + s.w, y1: s.y + s.h }, BOARD_PADS, true);
	}

	// The reading order: the pages Riproduci walks, one after the other. Pages left out stay on the
	// board without a number.
	/** The frames as the eye reads them: section by section, then row by row. @param {Layout} l */
	function readingOrder(l) {
		/** @template {{ x: number, y: number, h: number }} B @param {B[]} boxes @returns {B[]} */
		const read = (boxes) => {
			/** @type {B[][]} */
			const rows = [];
			for (const b of [...boxes].sort((p, q) => p.y - q.y)) {
				const row = rows.at(-1);
				if (row && b.y < row[0].y + row[0].h / 2) row.push(b);
				else rows.push([b]);
			}
			return rows.flatMap((r) => r.sort((p, q) => p.x - q.x));
		};
		return [
			...read(l.sections).flatMap((s) => read(l.frames.filter((f) => f.section === s.id))),
			...read(l.frames.filter((f) => f.section === null)),
		].map((f) => f.id);
	}
	function orderDialog() {
		const l = board;
		if (!l) return;
		const before = [...l.order];
		let order = [...l.order];
		const list = h('div', { class: 'orderlist' });
		/** @param {string} id @param {string} [focus] the action to leave the focus on */
		const draw = (id = '', focus = '') => {
			const out = readingOrder(l).filter((x) => !order.includes(x));
			/** @param {string} label @param {string} paths @param {string} act @param {boolean} off @param {() => void} fn */
			const button = (label, paths, act, off, fn) =>
				h(
					'button',
					{
						type: 'button',
						class: 'btn quiet icon',
						'aria-label': label,
						title: label,
						disabled: off,
						'data-act': act,
						onclick: fn,
					},
					icon(paths),
				);
			/** @param {string} x @param {number} i */
			const row = (x, i) => {
				const f = frameById(x);
				const title = f ? frameTitle(f) : x;
				const section = f?.section ? sectionById(f.section)?.title : '';
				/** @param {number} by */
				const move = (by) => {
					order.splice(i, 1);
					order.splice(i + by, 0, x);
					say(T.orderMoved(title, i + by + 1));
					draw(x, by < 0 ? 'up' : 'down');
				};
				return h(
					'div',
					{ class: `orow${i < 0 ? ' out' : ''}`, 'data-frame-row': x },
					h('span', { class: 'n' }, i < 0 ? '' : String(i + 1)),
					h('span', { class: 'what' }, h('b', {}, title), section ? h('span', {}, section) : null),
					i < 0
						? button(T.orderAdd(title), I.plus, 'add', false, () => {
								order.push(x);
								draw(x, 'remove');
							})
						: null,
					...(i < 0
						? []
						: [
								button(T.orderUp(title), I.up, 'up', i === 0, () => move(-1)),
								button(T.orderDown(title), I.down, 'down', i === order.length - 1, () => move(1)),
								button(T.orderRemove(title), I.x, 'remove', false, () => {
									order.splice(i, 1);
									draw(x, 'add');
								}),
							]),
				);
			};
			fill(list, ...order.map(row), ...out.map((x) => row(x, -1)));
			// The row was built again: the focus goes back to the same action, or to one that works.
			const again = id ? list.querySelector(`[data-frame-row="${id}"]`) : null;
			/** @type {HTMLElement | null | undefined} */ (
				again?.querySelector(`[data-act="${focus}"]:not(:disabled)`) ??
					again?.querySelector('button:not(:disabled)')
			)?.focus();
		};
		draw();
		openDialog(
			T.readingOrder,
			[
				h('p', { class: 'help' }, T.orderHelp),
				h(
					'div',
					{ class: 'orderquick' },
					h(
						'button',
						{
							type: 'button',
							class: 'btn',
							onclick: () => {
								order = readingOrder(l);
								draw();
							},
						},
						T.orderAsLaidOut,
					),
					h(
						'button',
						{
							type: 'button',
							class: 'btn',
							onclick: () => {
								order = [];
								draw();
							},
						},
						T.orderNone,
					),
				),
				list,
			],
			T.save,
			() => {
				// A page someone removed while the dialog was open is no longer part of it.
				const next = order.filter((x) => frameById(x));
				if (next.join() === before.join()) return;
				change(
					T.didOrder,
					[{ op: 'set_order', order: next }],
					[{ op: 'set_order', order: before }],
					[],
					true,
				);
			},
			{ wide: true },
		);
	}

	/** @param {Section} s */
	function renameSection(s) {
		rename(T.sectionTitle, s.title, (title) =>
			change(
				T.didRenameSection(title),
				[{ op: 'rename_section', id: s.id, title }],
				[{ op: 'rename_section', id: s.id, title: s.title }],
				[],
				true,
			),
		);
	}
	/**
	 * Deletes what is selected and may be deleted: frames and sections for the team, own marks.
	 * `again` is the same request sent once more, by its id.
	 * @param {string} [again]
	 */
	function deleteSelection(again) {
		flushNudge();
		return act(removeSelection(again));
	}
	/** @param {string} [again] */
	async function removeSelection(again) {
		if ((writeBlocked() && !again) || readOnly()) return;
		const l = board;
		if (!l) return;
		const items = ui.sel.filter(mayDelete);
		if (items.length === 0) return;
		const frames = items
			.filter((s) => s.t === 'frame')
			.map((s) => frameById(s.id))
			.filter((f) => f !== null);
		const sections = items
			.filter((s) => s.t === 'section')
			.map((s) => sectionById(s.id))
			.filter((s) => s !== null);
		const ids = items.filter((s) => s.t === 'mark').map((s) => s.id);
		/** @type {any[]} */
		const ops = [];
		/** @type {any[]} */
		const back = [];
		for (const s of sections) {
			back.push({ op: 'add_section', id: s.id, title: s.title, note: s.note, x: s.x, y: s.y });
		}
		for (const f of frames) {
			ops.push({ op: 'remove_frame', id: f.id });
		}
		// The last one removed comes back first, so each finds its place in the reading order.
		for (const f of [...frames].reverse()) back.push({ op: 'bring_back_frame', id: f.id });
		for (const s of sections) {
			ops.push({ op: 'remove_section', id: s.id });
			for (const f of l.frames.filter((x) => x.section === s.id && !frames.includes(x))) {
				back.push({ op: 'move_frame', id: f.id, x: f.x, y: f.y, section: s.id });
			}
		}
		ui.sel = [];
		const what =
			frames.length + sections.length + ids.length === 1
				? frames[0]
					? T.didRemove(frameTitle(frames[0]))
					: sections[0]
						? T.didRemoveSection(sections[0].title || T.untitledSection)
						: T.didDelete(markById(ids[0])?.kind ?? 'ink')
				: T.didDeleteN(frames.length + sections.length + ids.length);
		/** @type {Step | null} */
		let layout = null;
		if (ops.length) {
			for (const op of ops) applyLocal(op);
			redraw();
			const requestId = again ?? newRequestId();
			const r = await commit(jobOf(ops, [], requestId));
			if (r === 'later') {
				for (const op of back) applyLocal(op);
				redraw();
				reread();
				toast(lost(T.notSaved(what), lastMiss), T.retry, () => {
					ui.sel = items;
					deleteSelection(requestId);
				});
				return;
			}
			if (r === 'ok') layout = layoutStep(what, ops, back, []);
		}
		/** @type {string[]} */
		const gone = [];
		for (const id of ids) {
			const res = await deleteMark(id);
			if (res.ok || res.status === 404) gone.push(id);
			else toast(lost(T.notSaved(what), res));
		}
		if (ui.invite && gone.includes(ui.invite)) hideInvite();
		const markPart = gone.length ? markStep(what, gone, false) : null;
		if (layout && markPart) pushStep(bothSteps(what, layout, markPart));
		else if (layout ?? markPart) pushStep(/** @type {Step} */ (layout ?? markPart));
		say(what);
		if (gone.length) loadComments();
		redraw();
	}

	// Comments on the board.
	/** A comment on a note, a stroke or an arrow: its pin stands at the mark's tip. @param {string} id */
	function commentOn(id) {
		const m = markById(id);
		if (!m || m.pending) return;
		if (writeBlocked()) return void toast(writeBlocked() ?? '');
		if (needsName()) return askName(() => commentOn(id));
		hideInvite();
		const tip = markTip(m);
		ui.tool = 'select';
		ui.sel = [];
		ui.draft = {
			x: Math.round(tip.x),
			y: Math.round(tip.y),
			on: id,
			element: Promise.resolve(m.data.over ?? null),
		};
		openThread('draft');
	}
	/** A comment on a frame, near its top right corner. @param {Frame} f */
	function commentOnFrame(f) {
		if (writeBlocked()) return void toast(writeBlocked() ?? '');
		if (needsName()) return askName(() => commentOnFrame(f));
		const x = Math.max(16, f.w - 32);
		ui.sel = [];
		ui.draft = { x, y: 32, on: f.id, element: elementAt(f.id, x, 32) };
		reveal({ x: f.x + x, y: f.y + 32 });
		openThread('draft');
	}
	/** A comment on a point: of the frame under it, or of the plane. @param {number} wx @param {number} wy */
	function addComment(wx, wy) {
		if (writeBlocked()) return void toast(writeBlocked() ?? '');
		if (needsName()) return askName(() => addComment(wx, wy));
		const f = frameAt(wx, wy);
		const x = Math.round(f ? wx - f.x : wx);
		const y = Math.round(f ? wy - f.y : wy);
		ui.tool = 'select';
		ui.sel = [];
		ui.draft = {
			x,
			y,
			on: f?.id ?? null,
			element: f ? elementAt(f.id, x, y) : Promise.resolve(null),
		};
		openThread('draft');
	}

	// The request id of a message on its way: sending the same text again after a lost answer
	// is the same message.
	let sending = { text: '', thread: '', id: '' };
	/** @param {boolean} [again] after a failure: tried also while the page counts itself offline */
	async function sendReply(again = false) {
		const text = replyField.value.trim();
		if (!text) return void replyField.focus();
		if (writeBlocked() && !(again && !me?.revoked)) return void toast(writeBlocked() ?? '');
		if (needsName()) return askName(() => sendReply());
		const draft = ui.thread === 'draft' ? ui.draft : null;
		const c = draft ? null : comments.find((x) => x.id === ui.thread);
		if (!draft && !c) return;
		if (sending.text !== text || sending.thread !== ui.thread)
			sending = { text, thread: ui.thread, id: newRequestId() };
		const name = guestName();
		const thread = ui.thread;
		const requestId = sending.id;
		/** Whether the box still holds what is being sent. */
		const here = () => ui.thread === thread && (!draft || ui.draft === draft);
		/** @type {Record<string, unknown>} */
		let body;
		if (draft) {
			/** @type {Record<string, unknown>} */
			const anchor = { board: { x: draft.x, y: draft.y, on: draft.on } };
			const over = await draft.element;
			if (over) anchor.element = over;
			body = { body: text, anchor, requestId };
			if (replyTeam.checked && team()) body.teamOnly = true;
		} else body = { parent: /** @type {Comment} */ (c).id, body: text, requestId };
		if (name) body.name = name;
		replySend.toggleAttribute('disabled', true);
		const res = await call('POST', `/_c/${boardId}/comments`, body);
		replySend.toggleAttribute('disabled', false);
		if (!res.ok) {
			if (!here()) unsent.set(thread, text);
			toast(lost(T.commentNotSent, res), T.retry, () => {
				if (!here() && !draft) openThread(thread);
				if (here()) sendReply(true);
			});
			return;
		}
		/** @type {Comment} */
		const made = res.body;
		if (!comments.some((x) => x.id === made.id)) comments.push(made);
		if (sending.id === requestId) sending = { text: '', thread: '', id: '' };
		// Meanwhile the reader may have opened another thread, and be writing there.
		if (unsent.get(thread)?.trim() === text) unsent.delete(thread);
		if (here()) {
			if (replyField.value.trim() === text) replyField.value = '';
			replyTeam.checked = false;
			if (draft) {
				ui.draft = null;
				ui.thread = made.id;
			}
		}
		say(draft ? T.commentSent(made.number) : T.replySent);
		renderPins();
		renderInk();
		renderMarkButtons();
		renderChrome();
	}
	/** @param {Comment} c */
	async function resolve(c) {
		const resolved = c.resolvedAt === null;
		const res = await call('PATCH', `/_c/${boardId}/comments/${encodeURIComponent(c.id)}`, {
			resolved,
		});
		if (!res.ok) return void toast(res.status === 0 ? T.notSaved(T.resolve) : explain(res.error));
		replaceComment(res.body);
		say(resolved ? T.resolvedSay(c.number) : T.reopenedSay(c.number));
		renderPlane();
		renderChrome();
	}
	/** @param {Comment} m @param {string} value */
	async function saveEdit(m, value) {
		const text = value.trim();
		if (!text) return;
		if (text === m.body) {
			editingMsg = '';
			return renderThread();
		}
		const res = await call('PATCH', `/_c/${boardId}/comments/${encodeURIComponent(m.id)}`, {
			body: text,
		});
		if (!res.ok) return void toast(res.status === 0 ? T.notSaved(T.edit) : explain(res.error));
		editingMsg = '';
		replaceComment(res.body);
		renderChrome();
	}
	/** @param {Comment} m */
	function deleteComment(m) {
		openDialog(
			T.deleteCommentTitle,
			[h('p', {}, T.deleteCommentBody)],
			T.del,
			async () => {
				const res = await call('DELETE', `/_c/${boardId}/comments/${encodeURIComponent(m.id)}`);
				if (!res.ok && res.status !== 404) {
					toast(res.status === 0 ? T.notSaved(T.del) : explain(res.error));
					return false;
				}
				await loadComments();
			},
			{ danger: true },
		);
	}
	/** @param {Comment} c */
	function replaceComment(c) {
		const i = comments.findIndex((x) => x.id === c.id);
		if (i >= 0) comments[i] = c;
		else comments.push(c);
	}

	/** @param {'select' | 'note' | 'pen' | 'arrow' | 'comment'} t */
	function setTool(t) {
		const blocked = toolBlocked(t);
		if (blocked) return void toast(blocked);
		if (ui.editing) endEdit();
		hideInvite();
		leave();
		ui.tool = t;
		if (t !== 'select') ui.sel = [];
		say(T.toolSay(T.tool[t]));
		renderPlane();
		renderChrome();
	}

	// Keys. With a frame in use its page has the keyboard: Esc there comes back as a message.
	addEventListener('keydown', (e) => {
		if (status !== 'ready') return;
		const t = e.target;
		if (
			t instanceof HTMLElement &&
			(t.isContentEditable ||
				/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) ||
				t.closest('dialog, .bmenu'))
		) {
			return;
		}
		if (dialog.open) return;
		const mod = e.metaKey || e.ctrlKey;
		if (e.key === 'Escape') {
			if (gesture) return cancelGesture();
			if (ui.playing) return stopPlay();
			if (ui.sheet) return closeSheet();
			if (ui.using) return leave();
			if (ui.thread) {
				stashReply();
				return closeThread();
			}
			if (preview) return closePreview();
			if (ui.invite) return hideInvite();
			if (ui.tool !== 'select') return setTool('select');
			if (ui.sel.length) return select([]);
			if (ui.side) return toggleSide(ui.side);
			return;
		}
		if (ui.sheet || e.altKey) return;
		// A key on a button of the bar or a panel is that button's: Space on Ferma must not play again.
		const onChrome = t instanceof Element && !!t.closest('.chrome');
		if (mod && e.key.toLowerCase() === 'z' && !ui.using && !readOnly()) {
			e.preventDefault();
			return void (e.shiftKey ? redo() : undo());
		}
		if (mod && e.key.toLowerCase() === 'y' && !ui.using && !readOnly()) {
			e.preventDefault();
			return void redo();
		}
		if (mod) return;
		const cx = plane.clientWidth / 2;
		const cy = plane.clientHeight / 2;
		/** @type {Record<string, () => void>} */
		const zoomKeys = {
			0: () => (leave(), fitBoard(true)),
			1: () => zoomAt(1 / view.z, cx, cy),
			'+': () => zoomAt(1.25, cx, cy),
			'=': () => zoomAt(1.25, cx, cy),
			'-': () => zoomAt(0.8, cx, cy),
			_: () => zoomAt(0.8, cx, cy),
		};
		if (zoomKeys[e.key]) {
			e.preventDefault();
			stopPlay();
			return zoomKeys[e.key]();
		}
		if (!onChrome) stopPlay();
		if (ui.using || readOnly()) return;
		if (e.key === '?') return shortcuts();
		const tool = TOOLS.find((x) => x[2].toLowerCase() === e.key.toLowerCase());
		if (tool && !e.shiftKey) {
			e.preventDefault();
			return setTool(tool[0]);
		}
		if (onChrome && !t.closest('.ctx')) return;
		if (e.key === 'Enter' && ui.invite && !(t instanceof HTMLButtonElement)) {
			e.preventDefault();
			return commentOn(ui.invite);
		}
		if ((e.key === 'Delete' || e.key === 'Backspace') && ui.sel.length) {
			e.preventDefault();
			return void deleteSelection();
		}
		if ((e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) && !ctx.hidden) {
			e.preventDefault();
			return /** @type {HTMLElement | null} */ (
				ctx.querySelector('button:not(:disabled)')
			)?.focus();
		}
		/** @type {Record<string, [number, number]>} */
		const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
		const dir = arrows[e.key];
		if (dir && ui.sel.length && !onChrome) {
			e.preventDefault();
			nudge(dir[0] * (e.shiftKey ? 40 : GRID), dir[1] * (e.shiftKey ? 40 : GRID));
		}
	});

	// A key held down is one move: what it does shows at once, and goes to the server when the keys
	// rest, as one change and one step of Annulla. Reads of the board wait for it.
	/** @type {{ key: string, ops: any[], back: any[], patches: Patch[], timer: ReturnType<typeof setTimeout> } | null} */
	let nudged = null;
	function flushNudge() {
		const n = nudged;
		if (!n) return;
		nudged = null;
		clearTimeout(n.timer);
		pending--;
		for (const p of n.patches) hold(p.id, -1);
		change(n.ops.length ? T.didMoveN(n.ops.length) : T.didMoveMark, n.ops, n.back, n.patches);
		readQueued();
	}
	addEventListener('pagehide', () => {
		closing = true;
		flushNudge();
	});
	addEventListener('pageshow', (e) => {
		if (!closing) return;
		closing = false;
		if (e.persisted) load();
	});

	/** Moves the selection by the keyboard. @param {number} dx @param {number} dy */
	function nudge(dx, dy) {
		if (writeBlocked()) return;
		const key = JSON.stringify(ui.sel);
		if (nudged && nudged.key !== key) flushNudge();
		/** @type {any[]} */
		const ops = [];
		/** @type {any[]} */
		const back = [];
		/** @type {Patch[]} */
		const patches = [];
		for (const s of ui.sel) {
			if (s.t === 'frame' && team()) {
				const f = frameById(s.id);
				if (!f) continue;
				ops.push({ op: 'move_frame', id: f.id, x: f.x + dx, y: f.y + dy, section: f.section });
				back.push({ op: 'move_frame', id: f.id, x: f.x, y: f.y, section: f.section });
			} else if (s.t === 'section' && team()) {
				const sec = sectionById(s.id);
				if (!sec) continue;
				ops.push({ op: 'move_section', id: sec.id, x: sec.x + dx, y: sec.y + dy });
				back.push({ op: 'move_section', id: sec.id, x: sec.x, y: sec.y });
			} else if (s.t === 'mark') {
				const m = markById(s.id);
				if (!m || !m.canEdit || m.pending) continue;
				if (m.kind === 'arrow') {
					const [a, b] = endsOf(m);
					patches.push({
						id: m.id,
						before: { data: m.data },
						after: {
							data: {
								...m.data,
								from: { ...a, x: a.x + dx, y: a.y + dy },
								to: { ...b, x: b.x + dx, y: b.y + dy },
							},
						},
					});
				} else
					patches.push({
						id: m.id,
						before: { x: m.x, y: m.y },
						after: { x: m.x + dx, y: m.y + dy },
					});
			}
		}
		if (!ops.length && !patches.length) return;
		for (const op of ops) applyLocal(op);
		for (const p of patches) applyPatch(p.id, p.after);
		if (nudged) {
			const began = nudged.patches;
			clearTimeout(nudged.timer);
			nudged.ops = ops;
			nudged.patches = patches.map((p) => ({
				...p,
				before: began.find((x) => x.id === p.id)?.before ?? p.before,
			}));
			nudged.timer = setTimeout(flushNudge, NUDGE_MS);
		} else {
			pending++;
			for (const p of patches) hold(p.id, 1);
			nudged = { key, ops, back, patches, timer: setTimeout(flushNudge, NUDGE_MS) };
		}
		redraw();
	}

	// The embedded review pages talk to the board: what element is under a point, how many
	// threads are open on their page; and, from the frame in use, Esc with nothing open inside
	// and a link followed. A link to a page another frame shows moves the view to that frame,
	// which takes the input, while the first frame goes back to the page it was composed with.
	// Full screen, the page stays where it is and only the title follows it.
	addEventListener('message', (e) => {
		if (e.origin !== location.origin) return;
		const m = e.data;
		if (!m || m.webshard !== 1 || !board) return;
		if (m.type === 'element' && typeof m.req === 'string') {
			asks.get(m.req)?.(m.over);
			return;
		}
		if (sheetFrame && sheetFrame.contentWindow === e.source) {
			if (m.type === 'leave') closeSheet();
			else if (m.type === 'page' && typeof m.path === 'string') retitleSheet(m.path);
			return;
		}
		let id = '';
		for (const [fid, v] of views) if (v.iframe && v.iframe.contentWindow === e.source) id = fid;
		if (!id) return;
		if (m.type === 'open' && Number.isFinite(Number(m.count))) {
			openCounts.set(id, Number(m.count));
			const v = views.get(id);
			const f = frameById(id);
			if (v && f) updateFrame(v, f);
			if (ui.side === 'comments') renderSide();
			return;
		}
		if (m.type === 'version') {
			news.add('board');
			clearTimeout(soon);
			soon = setTimeout(catchUp, 150);
			return;
		}
		if (id !== ui.using) return;
		if (m.type === 'leave') leave();
		else if (m.type === 'page' && typeof m.path === 'string') follow(id, m.path);
	});

	// What an address opened in frame `f` shows. The team's addresses are the shard's, the same in
	// every frame; a guest's begin with the frame (`/<board>~<frame>/`), so there the first frame
	// showing the same version stands for all of them.
	/** @param {Frame} f @param {string | null} src */
	const pathOf = (f, src) => {
		if (!src) return '';
		const path = new URL(src, location.href).pathname.replace(/\/$/, '/index.html');
		return path.replace(/^\/[^/~]+~[^/]+\//, `${f.same ?? f.id}:/`);
	};

	/** The full screen view followed a link: it now shows the frame of that page, if any. @param {string} path */
	function retitleSheet(path) {
		const from = frameById(ui.sheet);
		const l = cur();
		if (!l || !from) return;
		const now = pathOf(from, path);
		if (pathOf(from, from.src) === now) return;
		const showing = l.frames.filter((f) => f.src && pathOf(f, f.src) === now);
		const to = showing.find((f) => f.w === from.w) ?? showing[0];
		if (!to) return;
		ui.sheet = to.id;
		sheetTitle.textContent = frameTitle(to);
		if (sheetFrame) sheetFrame.title = frameTitle(to);
	}

	/** @param {string} from @param {string} path */
	function follow(from, path) {
		const l = cur();
		if (!l) return;
		const source = frameById(from);
		if (!source) return;
		const now = pathOf(source, path);
		if (pathOf(source, source.src) === now) return;
		const showing = l.frames.filter((f) => f.id !== from && f.src && pathOf(f, f.src) === now);
		if (showing.length === 0) return;
		// The arrow the composer laid out decides between two frames of the same page.
		const linked = l.arrows.filter((a) => a.from === from).map((a) => a.to);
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
		renderTools();
		applyView();
	});
	phone.addEventListener('change', () => renderTools());

	renderAll();
	joined.then(() => load());

	// The words of the page, in Italian and in English. Names and texts that come from the API are
	// passed in, never written into markup.
	function IT() {
		/** @type {Record<'note' | 'ink' | 'arrow', string>} */
		const kindOf = { note: 'Nota', ink: 'Disegno', arrow: 'Freccia' };
		/** @type {Record<'note' | 'ink' | 'arrow', string>} */
		const aKind = { note: 'una nota', ink: 'un disegno', arrow: 'una freccia' };
		/** @param {number} n @param {string} one @param {string} many */
		const plural = (n, one, many) => (n === 1 ? one : many);
		/** @type {Record<string, (n: number) => string>} */
		const ops = {
			move_frame: (n) => plural(n, 'Ha spostato una pagina', `Ha spostato ${n} pagine`),
			resize_frame: (n) =>
				plural(
					n,
					'Ha cambiato la larghezza di una pagina',
					`Ha cambiato la larghezza di ${n} pagine`,
				),
			add_frame: (n) => plural(n, 'Ha aggiunto una pagina', `Ha aggiunto ${n} pagine`),
			set_frame: (n) => plural(n, 'Ha cambiato una pagina', `Ha cambiato ${n} pagine`),
			remove_frame: (n) => plural(n, 'Ha tolto una pagina', `Ha tolto ${n} pagine`),
			bring_back_frame: (n) => plural(n, 'Ha rimesso una pagina', `Ha rimesso ${n} pagine`),
			add_section: (n) => plural(n, 'Ha aggiunto una sezione', `Ha aggiunto ${n} sezioni`),
			move_section: (n) => plural(n, 'Ha spostato una sezione', `Ha spostato ${n} sezioni`),
			rename_section: (n) => plural(n, 'Ha rinominato una sezione', `Ha rinominato ${n} sezioni`),
			remove_section: (n) => plural(n, 'Ha tolto una sezione', `Ha tolto ${n} sezioni`),
			set_order: () => 'Ha cambiato l’ordine di lettura',
			set_title: () => 'Ha rinominato la board',
			replace_layout: () => 'Ha ricomposto la board',
		};
		return {
			board: 'Board',
			play: 'Riproduci',
			stop: 'Ferma',
			zoom: 'Zoom',
			zoomIn: 'Ingrandisci',
			zoomOut: 'Riduci',
			fit: 'Adatta',
			fitHint: 'Mostra tutta la board (0)',
			manage: 'Gestisci i link',
			minimap: 'Clicca per spostare la vista',
			hint: 'Trascina per muoverti, due dita per lo zoom',
			usingBefore: 'Stai usando ',
			usingAfter: ' · Esc per uscire',
			leave: 'Esci',
			close: 'Chiudi',
			cancel: 'Annulla',
			save: 'Salva',
			add: 'Aggiungi',
			continue: 'Continua',
			retry: 'Riprova',
			more: 'Altre azioni',
			owner: 'il proprietario',
			someone: 'Qualcuno',
			you: 'Tu',
			/** @param {{ name: string, owner: boolean }} by @param {string} when */
			changedBy: (by, when) =>
				`modificata ${by.owner ? 'dal proprietario' : `da ${by.name}`}, ${when}`,
			justNow: 'adesso',
			latest: 'ultima versione',
			latestVersion: 'La più recente',
			/** @param {number} v */
			versionN: (v) => `versione ${v}`,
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
				`In conflitto con ${v ? `la v${v}` : 'l’ultima versione'}: ${by.name} deve aggiornarla prima che si possa accettare.`,
			/** @param {number} w */
			px: (w) => `${w} px`,
			preview: 'anteprima',
			open: 'Apri',
			openHint: 'Apri lo shard da solo, in una nuova scheda',
			/** @param {string} t */
			openLabel: (t) => `Apri ${t} in una nuova scheda`,
			untitled: 'Senza titolo',
			untitledSection: 'Sezione senza nome',
			goneFrameTitle: 'Shard rimosso',
			goneFrameBody: 'Questo shard è stato rimosso o è scaduto.',
			addingFrame: 'Aggiungo la pagina…',
			clickNear: 'Clic per avvicinarti',
			clickUse: 'Clic per usare la pagina',
			/** @param {string} t */
			useLabel: (t) => `Usa ${t}`,
			/** @param {string} t */
			nearLabel: (t) => `Avvicinati a ${t}`,
			/** @param {string} t */
			usingSay: (t) => `Stai usando ${t}. Esc per tornare alla board.`,
			/** @param {number | null} step @param {string} t @param {string} version @param {number} w @param {number} hh @param {number} open */
			frameLabel: (step, t, version, w, hh, open) =>
				`${step !== null ? `Pagina ${step}, ` : ''}${t}, ${version}, ${w} per ${hh}${open ? `, ${plural(open, '1 commento aperto', `${open} commenti aperti`)}` : ''}`,
			/** @param {number} n */
			openThreads: (n) =>
				plural(n, '1 commento aperto nella pagina', `${n} commenti aperti nella pagina`),
			/** @param {string} t */
			sectionLabel: (t) => `Sezione ${t}`,
			loading: 'Caricamento della board…',
			missingTitle: 'Questa board non c’è',
			missingBody: 'Il link è sbagliato, oppure la board è stata rimossa o è scaduta.',
			goneTitle: 'Questa board non c’è più',
			goneBody: 'È stata rimossa o è scaduta mentre la guardavi.',
			errorTitle: 'Non è stato possibile leggere la board',
			emptyTitle: 'Questa board non ha ancora pagine',
			emptyTeam: 'Aggiungi le pagine da confrontare, oppure chiedi a un agente di comporla.',
			emptyGuest: 'Torna più tardi o scrivi a chi te l’ha mandata.',
			offline: 'Offline',
			offlineBody: 'Sei offline o il server non risponde.',
			youAreOffline: 'Sei offline',
			backOnline: 'Torna online per modificare',
			/** @param {string} why */
			notNow: (why) => `Non ora: ${why.charAt(0).toLowerCase()}${why.slice(1)}.`,
			errTooMany: 'Troppe modifiche in poco tempo: riprova tra un minuto.',
			errTeamOnly: 'Solo il team può farlo.',
			errBoardGone: 'La board è stata rimossa o è scaduta.',
			errMissing: 'Non c’è più: è stato tolto, oppure il link è sbagliato.',
			errGeneric: 'Non è andato a buon fine: riprova.',
			limitFrames: 'La board ha già 24 pagine',
			limitSections: 'La board ha già 12 sezioni',
			linkRevoked: 'Il tuo link personale non è più attivo: puoi guardare la board, non scriverci',
			inviteFailed: 'Questo invito è già stato usato o è scaduto: chiedine un altro',
			limitMarks: 'La board ha già 600 note e disegni',
			limitGuest: 'Hai già lasciato 150 note e disegni su questa board',
			/** @param {string} why */
			refreshFailed: (why) => `La board non si è aggiornata. ${why}`,
			changedMeanwhile: 'Nel frattempo la board è cambiata: la rileggo.',
			/** @param {string} by */
			goneBy: (by) => `${by} ha tolto questa pagina dalla board`,
			goneNow: 'Questa pagina non è più sulla board',
			markGone: 'Questa annotazione non c’è più',
			/** @param {string} what */
			notSaved: (what) => `Non ho salvato: ${what.charAt(0).toLowerCase()}${what.slice(1)}`,
			notRestored: 'Non ho ripristinato la versione',
			/** @param {'note' | 'ink' | 'arrow'} k */
			markNotSaved: (k) => `Non ho salvato ${aKind[k]}`,
			commentNotSent: 'Non ho inviato il commento',
			/** @param {string} what */
			overtaken: (what) => `Non salvato, nel frattempo è cambiato: ${what}`,
			/** @param {string} what */
			skipped: (what) => `Non annullato, nel frattempo qualcuno ci ha messo mano: ${what}`,
			/** @param {string} what */
			undone: (what) => `Annullato: ${what}`,
			/** @param {string} what */
			redone: (what) => `Ripetuto: ${what}`,
			// The tools.
			toolsLabel: 'Strumenti',
			ctxLabel: 'Azioni della selezione',
			tool: {
				select: 'Seleziona',
				note: 'Nota',
				pen: 'Penna',
				arrow: 'Freccia',
				comment: 'Commento',
			},
			/** @param {string} t */
			toolSay: (t) => `Strumento: ${t}`,
			undo: 'Annulla',
			redo: 'Ripeti',
			addPage: 'Aggiungi pagina',
			addPageHint: 'Aggiungi una pagina da uno shard',
			page: 'Pagina',
			color: 'Colore',
			inkColors: ['Nero', 'Rosso', 'Blu', 'Verde'],
			noteColors: ['Giallo', 'Rosa', 'Azzurro', 'Verde'],
			size: { phone: 'Telefono', tablet: 'Tablet', desktop: 'Desktop' },
			use: 'Usa',
			commentVerb: 'Commenta',
			edit: 'Modifica',
			edited: 'modificato',
			rename: 'Rinomina',
			del: 'Elimina',
			delKey: 'Canc',
			moreOnPage: 'Altro sulla pagina',
			/** @param {number} n */
			selectedN: (n) => `${n} selezionati`,
			/** @param {string} t */
			selectedFrame: (t) => `Selezionato: pagina ${t}`,
			/** @param {'note' | 'ink' | 'arrow'} k @param {string} name */
			selectedMark: (k, name) => `Selezionato: ${kindOf[k].toLowerCase()} di ${name}`,
			selectedSection: 'Selezionata: sezione',
			/** @param {'note' | 'ink' | 'arrow'} k @param {string} name */
			markOf: (k, name) => `${kindOf[k]} di ${name}`,
			moved: 'Spostato',
			/** @param {string} who @param {string} t */
			movedBy: (who, t) => `${who} ha spostato ${t}`,
			/** @param {string} who @param {number} n */
			movedMany: (who, n) => `${who} ha spostato ${n} pagine`,
			// What a change is called in Annulla, Ripeti and the notes about them.
			/** @param {string} t */
			didMove: (t) => `Spostato «${t}»`,
			/** @param {number} n */
			didMoveN: (n) => plural(n, 'Spostato un oggetto', `Spostati ${n} oggetti`),
			didMoveMark: 'Spostata un’annotazione',
			/** @param {string} t @param {number} w @param {number} hh */
			didResize: (t, w, hh) => `«${t}» a ${w} per ${hh}`,
			/** @param {string} t */
			didAdd: (t) => `Aggiunta «${t}»`,
			/** @param {string} t */
			didAddSection: (t) => `Aggiunta la sezione «${t}»`,
			didOrder: 'Cambiato l’ordine di lettura',
			/** @param {string} t */
			didRemove: (t) => `Tolta «${t}»`,
			/** @param {string} t */
			didRemoveSection: (t) => `Tolta la sezione «${t}»`,
			/** @param {'note' | 'ink' | 'arrow'} k */
			didDelete: (k) => `Eliminat${k === 'ink' ? 'o' : 'a'} ${aKind[k]}`,
			/** @param {number} n */
			didDeleteN: (n) => `Eliminati ${n} oggetti`,
			/** @param {string} from @param {string} to */
			didRename: (from, to) => `«${from}» rinominata in «${to}»`,
			/** @param {string} t */
			didRenameSection: (t) => `Sezione rinominata in «${t}»`,
			/** @param {string} t */
			didRenameBoard: (t) => `Board rinominata in «${t}»`,
			/** @param {string} t */
			didFollow: (t) => `«${t}» segue la versione più recente`,
			/** @param {string} t @param {number} v */
			didPin: (t, v) => `«${t}» fissata sulla v${v}`,
			/** @param {'note' | 'ink' | 'arrow'} k */
			didMark: (k) => `Aggiunt${k === 'ink' ? 'o' : 'a'} ${aKind[k]}`,
			didEditNote: 'Modificata una nota',
			didRecolor: 'Cambiato il colore',
			didRestoreMark: 'Ripristinata un’annotazione',
			/** @param {'note' | 'ink' | 'arrow'} k @returns {string} */
			markAdded: (k) =>
				k === 'note' ? 'Nota aggiunta' : 'Disegno aggiunto. Aggiungi un commento con Invio',
			// Notes and drawings.
			notePlaceholder: 'Scrivi una nota',
			noteField: 'Nota, campo di testo',
			teamOnly: 'Solo team',
			aNote: 'una nota',
			/** @param {string} name @param {boolean} teamOnly @param {string} text @param {number} n */
			noteLabel: (name, teamOnly, text, n) =>
				`Nota di ${name}${teamOnly ? ', solo team' : ''}: ${text}${n ? `, ${plural(n, '1 commento', `${n} commenti`)}` : ''}`,
			/** @param {'note' | 'ink' | 'arrow'} k @param {string} name @param {string} where @param {boolean} done @param {number} open */
			drawingLabel: (k, name, where, done, open) =>
				`${kindOf[k]} di ${name}${where ? ` sopra ${where}` : ''}${done ? ', risolto' : ''}${open ? `, ${plural(open, '1 commento aperto', `${open} commenti aperti`)}` : ''}`,
			// Comments.
			comments: 'Commenti',
			/** @param {number} n */
			commentsLabel: (n) => (n ? `Commenti, ${plural(n, '1 aperto', `${n} aperti`)}` : 'Commenti'),
			addComment: 'Aggiungi un commento',
			inviteSay: 'Disegno aggiunto. Invio per aggiungere un commento.',
			newComment: 'Commento nuovo',
			commentPlaceholder: 'Scrivi un commento sulla board',
			replyPlaceholder: 'Rispondi',
			yourComment: 'Il tuo commento',
			reply: 'Rispondi',
			resolve: 'Risolvi',
			reopen: 'Riapri',
			deletedComment: 'Commento eliminato',
			escAgain: 'Premi di nuovo Esc per scartare il testo.',
			/** @param {number | null} n */
			threadLabel: (n) => `Commento ${n ?? ''}`,
			/** @param {number | null} n @param {string} body */
			threadSay: (n, body) => `Commento ${n ?? ''}: ${body}`,
			/** @param {number | null} n @param {boolean} done @param {boolean} teamOnly @param {string} body */
			pinLabel: (n, done, teamOnly, body) =>
				`Commento ${n ?? ''}${done ? ', risolto' : ''}${teamOnly ? ', solo team' : ''}: ${body}`,
			/** @param {number | null} n */
			commentSent: (n) => `Commento ${n ?? ''} inviato`,
			replySent: 'Risposta inviata',
			/** @param {number | null} n */
			resolvedSay: (n) => `Commento ${n ?? ''} risolto`,
			/** @param {number | null} n */
			reopenedSay: (n) => `Commento ${n ?? ''} riaperto`,
			deleteCommentTitle: 'Eliminare il messaggio?',
			deleteCommentBody: 'Al suo posto resta scritto che è stato eliminato.',
			onRemovedPage: 'su una pagina tolta',
			/** @param {'note' | 'ink' | 'arrow'} k */
			onDeleted: (k) =>
				`su ${k === 'note' ? 'una nota eliminata' : k === 'arrow' ? 'una freccia eliminata' : 'un disegno eliminato'}`,
			/** @param {'note' | 'ink' | 'arrow'} k @param {string} name */
			onMark: (k, name) => `su ${aKind[k]} di ${name}`,
			/** @param {string} t */
			onPage: (t) => `su ${t}`,
			/** @param {number} n */
			onBoardTab: (n) => `Sulla board · ${n}`,
			/** @param {number} n */
			inPagesTab: (n) => `Nelle pagine · ${n}`,
			/** @param {number} n */
			replies: (n) => (n === 0 ? 'nessuna risposta' : plural(n, '1 risposta', `${n} risposte`)),
			resolvedGroup: 'Risolti',
			resolvedHidden: 'I commenti risolti sono nascosti: li mostri dal menu ⋯.',
			noOpenBoard: 'Nessun commento aperto sulla board.',
			noBoardComments:
				'Nessun commento sulla board. Scegli Commento in basso e tocca un punto per scriverne uno.',
			noPageComments: 'Nessun commento aperto nelle pagine.',
			pageThreadsHint: 'Commenti dello shard su questa pagina: si leggono dentro la pagina',
			hideResolved: 'Nascondi i risolti',
			resolvedHiddenSay: 'Commenti e disegni risolti nascosti',
			resolvedShownSay: 'Commenti e disegni risolti di nuovo visibili',
			// History.
			history: 'Cronologia',
			now: 'Ora',
			restore: 'Ripristina',
			restoreThis: 'Ripristina questa versione',
			historyFailed: 'Non è stato possibile leggere la cronologia.',
			noHistory: 'Ancora nessuna modifica.',
			revGone: 'Questa versione non è più conservata.',
			/** @param {string} t */
			todayAt: (t) => `alle ${t}`,
			/** @param {string} d @param {string} t */
			dayAt: (d, t) => `il ${d} alle ${t}`,
			/** @param {string} at @param {{ name: string, owner: boolean }} by */
			previewing: (at, by) =>
				`Stai guardando la board com’era ${at}, modificata ${by.owner ? 'dal proprietario' : `da ${by.name}`}. Le annotazioni sono quelle di oggi.`,
			/** @param {string} at */
			restoredAt: (at) => `Ripristinata la board com’era ${at}`,
			/** @param {string[]} list */
			revLabel: (list) => {
				const restore = list.find((o) => o.startsWith('restore '));
				if (restore) return `Ha ripristinato la versione ${restore.slice(8)}`;
				/** @type {Map<string, number>} */
				const n = new Map();
				for (const o of list) {
					const k = o.split(' ')[0];
					n.set(k, (n.get(k) ?? 0) + 1);
				}
				const parts = [...n].map(([k, c]) => ops[k]?.(c)).filter(Boolean);
				if (parts.length === 0) return 'Ha creato la board';
				return (
					parts
						.slice(0, 2)
						.map((p, i) => (i ? p.charAt(0).toLowerCase() + p.slice(1) : p))
						.join(', ') + (parts.length > 2 ? ' e altro' : '')
				);
			},
			/** @param {'create' | 'edit' | 'delete' | 'restore'} kind @param {'note' | 'ink' | 'arrow'} mk @param {string | undefined} text */
			markEvent: (kind, mk, text) => {
				const verb = {
					create: 'Ha aggiunto',
					edit: 'Ha modificato',
					delete: 'Ha eliminato',
					restore: 'Ha ripristinato',
				}[kind];
				return `${verb} ${aKind[mk]}${text ? `: «${text.length > 60 ? `${text.slice(0, 60)}…` : text}»` : ''}`;
			},
			// Menus and dialogs.
			shortcuts: 'Scorciatoie',
			renameBoard: 'Rinomina la board',
			newSection: 'Nuova sezione',
			readingOrder: 'Ordine di lettura',
			orderHelp: 'Riproduci mostra le pagine una dopo l’altra, in questo ordine.',
			orderAsLaidOut: 'Come sono disposte',
			orderNone: 'Nessun ordine',
			/** @param {string} t */
			orderUp: (t) => `Sposta prima «${t}»`,
			/** @param {string} t */
			orderDown: (t) => `Sposta dopo «${t}»`,
			/** @param {string} t */
			orderRemove: (t) => `Togli «${t}» dall’ordine`,
			/** @param {string} t */
			orderAdd: (t) => `Aggiungi «${t}» all’ordine`,
			/** @param {string} t @param {number} n */
			orderMoved: (t, n) => `«${t}» è ora la numero ${n}`,
			boardTitle: 'Titolo della board',
			pageTitle: 'Titolo della pagina',
			sectionTitle: 'Nome della sezione',
			titleLabel: 'Titolo',
			followLatest: 'Segui la versione più recente',
			/** @param {number} v */
			pinTo: (v) => `Fissa sulla v${v}`,
			openShard: 'Apri lo shard',
			askNameTitle: 'Come ti chiami?',
			yourName: 'Il tuo nome',
			namePlaceholder: 'Giulia Rossi',
			askNameHelp:
				'Compare accanto a quello che scrivi o disegni su questa board. Lo chiediamo una volta sola.',
			addPageTitle: 'Aggiungi una pagina',
			shard: 'Shard',
			searchShards: 'Cerca per nome o etichetta, o incolla un link',
			shardsFailed: 'Non è stato possibile leggere gli shard: chiudi e riprova.',
			noShards: 'Non c’è ancora nessuno shard.',
			noShardMatch: 'Nessuno shard con questo nome.',
			/** @param {number} n */
			pagesN: (n) => plural(n, '1 pagina', `${n} pagine`),
			pageLabel: 'Pagina',
			versionLabel: 'Versione',
			widthLabel: 'Larghezza',
			followsHelp: 'La pagina si aggiorna da sola a ogni versione nuova.',
			pinnedHelp: 'La pagina resta su questa versione.',
			keyShiftDrag: 'Maiusc + trascina',
			keySelectMany: 'Seleziona più oggetti',
			keyDelete: 'Elimina la selezione',
			keyArrows: 'Frecce',
			keyMove: 'Sposta di 8 (con Maiusc: 40)',
			keyAlt: 'Alt mentre trascini',
			keyNoSnap: 'Senza aggancio',
			keyFit: 'Adatta la board',
			key100: 'Zoom al 100%',
			keyEsc: 'Esci dalla pagina o deseleziona',
			// The first visit.
			howItWorks: 'Come funziona la board',
			guestHint: 'Trascina per muoverti, clicca una pagina per usarla.',
			guestHintTouch: 'Trascina con un dito per muoverti, tocca una pagina per usarla.',
			guestHintMore:
				'Con Commento lasci un messaggio a chi ha preparato la board; con Nota e Penna puoi segnare le pagine.',
			gotIt: 'Ho capito',
		};
	}

	/** @returns {ReturnType<typeof IT>} */
	function EN() {
		/** @type {Record<'note' | 'ink' | 'arrow', string>} */
		const kindOf = { note: 'Note', ink: 'Drawing', arrow: 'Arrow' };
		/** @type {Record<'note' | 'ink' | 'arrow', string>} */
		const aKind = { note: 'a note', ink: 'a drawing', arrow: 'an arrow' };
		/** @param {number} n @param {string} one @param {string} many */
		const plural = (n, one, many) => (n === 1 ? one : many);
		/** @type {Record<string, (n: number) => string>} */
		const ops = {
			move_frame: (n) => plural(n, 'Moved a page', `Moved ${n} pages`),
			resize_frame: (n) => plural(n, 'Resized a page', `Resized ${n} pages`),
			add_frame: (n) => plural(n, 'Added a page', `Added ${n} pages`),
			set_frame: (n) => plural(n, 'Changed a page', `Changed ${n} pages`),
			remove_frame: (n) => plural(n, 'Removed a page', `Removed ${n} pages`),
			bring_back_frame: (n) => plural(n, 'Put back a page', `Put back ${n} pages`),
			add_section: (n) => plural(n, 'Added a section', `Added ${n} sections`),
			move_section: (n) => plural(n, 'Moved a section', `Moved ${n} sections`),
			rename_section: (n) => plural(n, 'Renamed a section', `Renamed ${n} sections`),
			remove_section: (n) => plural(n, 'Removed a section', `Removed ${n} sections`),
			set_order: () => 'Changed the reading order',
			set_title: () => 'Renamed the board',
			replace_layout: () => 'Composed the board again',
		};
		return {
			board: 'Board',
			play: 'Play',
			stop: 'Stop',
			zoom: 'Zoom',
			zoomIn: 'Zoom in',
			zoomOut: 'Zoom out',
			fit: 'Fit',
			fitHint: 'Show the whole board (0)',
			manage: 'Manage links',
			minimap: 'Click to move the view',
			hint: 'Drag to move, pinch to zoom',
			usingBefore: 'You are using ',
			usingAfter: ' · Esc to leave',
			leave: 'Leave',
			close: 'Close',
			cancel: 'Cancel',
			save: 'Save',
			add: 'Add',
			continue: 'Continue',
			retry: 'Try again',
			more: 'More actions',
			owner: 'the owner',
			someone: 'Someone',
			you: 'You',
			changedBy: (by, when) => `changed by ${by.name}, ${when}`,
			justNow: 'just now',
			latest: 'latest version',
			latestVersion: 'The latest',
			versionN: (v) => `version ${v}`,
			proposal: 'Proposal',
			proposalTitle: (n, by) => `Proposal ${n} by ${by.name}`,
			acceptedAs: (v) => (v === null ? 'Accepted' : `Accepted as v${v}`),
			discarded: 'Discarded',
			discardedBody: 'Proposal discarded.',
			conflictChip: 'In conflict',
			conflict: (by, v) =>
				`Conflicts with ${v ? `v${v}` : 'the latest version'}: ${by.name} has to update it before it can be accepted.`,
			px: (w) => `${w} px`,
			preview: 'preview',
			open: 'Open',
			openHint: 'Open the shard on its own, in a new tab',
			openLabel: (t) => `Open ${t} in a new tab`,
			untitled: 'Untitled',
			untitledSection: 'Unnamed section',
			goneFrameTitle: 'Shard removed',
			goneFrameBody: 'This shard was removed or has expired.',
			addingFrame: 'Adding the page…',
			clickNear: 'Click to get closer',
			clickUse: 'Click to use the page',
			useLabel: (t) => `Use ${t}`,
			nearLabel: (t) => `Get closer to ${t}`,
			usingSay: (t) => `You are using ${t}. Esc to go back to the board.`,
			frameLabel: (step, t, version, w, hh, open) =>
				`${step !== null ? `Page ${step}, ` : ''}${t}, ${version}, ${w} by ${hh}${open ? `, ${plural(open, '1 open comment', `${open} open comments`)}` : ''}`,
			openThreads: (n) => plural(n, '1 open comment on the page', `${n} open comments on the page`),
			sectionLabel: (t) => `Section ${t}`,
			loading: 'Loading the board…',
			missingTitle: 'There is no such board',
			missingBody: 'The link is wrong, or the board was removed or has expired.',
			goneTitle: 'This board is gone',
			goneBody: 'It was removed or expired while you were looking at it.',
			errorTitle: 'The board could not be read',
			emptyTitle: 'This board has no pages yet',
			emptyTeam: 'Add the pages to compare, or ask an agent to compose it.',
			emptyGuest: 'Come back later or write to whoever sent it to you.',
			offline: 'Offline',
			offlineBody: 'You are offline or the server does not answer.',
			youAreOffline: 'You are offline',
			backOnline: 'Get back online to make changes',
			notNow: (why) => `Not now: ${why.charAt(0).toLowerCase()}${why.slice(1)}.`,
			errTooMany: 'Too many changes in a short time: try again in a minute.',
			errTeamOnly: 'Only the team can do that.',
			errBoardGone: 'The board was removed or has expired.',
			errMissing: 'It is not there anymore: it was removed, or the link is wrong.',
			errGeneric: 'That did not work: try again.',
			limitFrames: 'The board already has 24 pages',
			limitSections: 'The board already has 12 sections',
			linkRevoked: 'Your personal link no longer works: you can look at the board, not write on it',
			inviteFailed: 'This invite was already used or has expired: ask for another one',
			limitMarks: 'The board already has 600 notes and drawings',
			limitGuest: 'You already left 150 notes and drawings on this board',
			refreshFailed: (why) => `The board could not be updated. ${why}`,
			changedMeanwhile: 'The board changed meanwhile: reading it again.',
			goneBy: (by) => `${by} removed this page from the board`,
			goneNow: 'This page is not on the board anymore',
			markGone: 'This annotation is not there anymore',
			notSaved: (what) => `Not saved: ${what.charAt(0).toLowerCase()}${what.slice(1)}`,
			notRestored: 'The version was not restored',
			markNotSaved: (k) => `${aKind[k].charAt(0).toUpperCase()}${aKind[k].slice(1)} was not saved`,
			commentNotSent: 'The comment was not sent',
			overtaken: (what) => `Not saved, it changed meanwhile: ${what}`,
			skipped: (what) => `Not undone, someone changed it meanwhile: ${what}`,
			undone: (what) => `Undone: ${what}`,
			redone: (what) => `Redone: ${what}`,
			toolsLabel: 'Tools',
			ctxLabel: 'Actions on the selection',
			tool: { select: 'Select', note: 'Note', pen: 'Pen', arrow: 'Arrow', comment: 'Comment' },
			toolSay: (t) => `Tool: ${t}`,
			undo: 'Undo',
			redo: 'Redo',
			addPage: 'Add page',
			addPageHint: 'Add a page from a shard',
			page: 'Page',
			color: 'Color',
			inkColors: ['Black', 'Red', 'Blue', 'Green'],
			noteColors: ['Yellow', 'Pink', 'Light blue', 'Green'],
			size: { phone: 'Phone', tablet: 'Tablet', desktop: 'Desktop' },
			use: 'Use',
			commentVerb: 'Comment',
			edit: 'Edit',
			edited: 'edited',
			rename: 'Rename',
			del: 'Delete',
			delKey: 'Del',
			moreOnPage: 'More on the page',
			selectedN: (n) => `${n} selected`,
			selectedFrame: (t) => `Selected: page ${t}`,
			selectedMark: (k, name) => `Selected: ${kindOf[k].toLowerCase()} by ${name}`,
			selectedSection: 'Selected: section',
			markOf: (k, name) => `${kindOf[k]} by ${name}`,
			moved: 'Moved',
			movedBy: (who, t) => `${who} moved ${t}`,
			movedMany: (who, n) => `${who} moved ${n} pages`,
			didMove: (t) => `Moved “${t}”`,
			didMoveN: (n) => plural(n, 'Moved one item', `Moved ${n} items`),
			didMoveMark: 'Moved an annotation',
			didResize: (t, w, hh) => `“${t}” at ${w} by ${hh}`,
			didAdd: (t) => `Added “${t}”`,
			/** @param {string} t */
			didAddSection: (t) => `Added the section “${t}”`,
			didOrder: 'Changed the reading order',
			didRemove: (t) => `Removed “${t}”`,
			didRemoveSection: (t) => `Removed the section “${t}”`,
			didDelete: (k) => `Deleted ${aKind[k]}`,
			didDeleteN: (n) => `Deleted ${n} items`,
			didRename: (from, to) => `Renamed “${from}” to “${to}”`,
			didRenameSection: (t) => `Section renamed to “${t}”`,
			didRenameBoard: (t) => `Board renamed to “${t}”`,
			didFollow: (t) => `“${t}” follows the latest version`,
			didPin: (t, v) => `“${t}” pinned to v${v}`,
			didMark: (k) => `Added ${aKind[k]}`,
			didEditNote: 'Edited a note',
			didRecolor: 'Changed the color',
			didRestoreMark: 'Restored an annotation',
			markAdded: (k) =>
				k === 'note' ? 'Note added' : 'Drawing added. Press Enter to add a comment',
			notePlaceholder: 'Write a note',
			noteField: 'Note, text field',
			teamOnly: 'Team only',
			aNote: 'a note',
			noteLabel: (name, teamOnly, text, n) =>
				`Note by ${name}${teamOnly ? ', team only' : ''}: ${text}${n ? `, ${plural(n, '1 comment', `${n} comments`)}` : ''}`,
			drawingLabel: (k, name, where, done, open) =>
				`${kindOf[k]} by ${name}${where ? ` over ${where}` : ''}${done ? ', resolved' : ''}${open ? `, ${plural(open, '1 open comment', `${open} open comments`)}` : ''}`,
			comments: 'Comments',
			commentsLabel: (n) => (n ? `Comments, ${n} open` : 'Comments'),
			addComment: 'Add a comment',
			inviteSay: 'Drawing added. Press Enter to add a comment.',
			newComment: 'New comment',
			commentPlaceholder: 'Write a comment on the board',
			replyPlaceholder: 'Reply',
			yourComment: 'Your comment',
			reply: 'Reply',
			resolve: 'Resolve',
			reopen: 'Reopen',
			deletedComment: 'Comment deleted',
			escAgain: 'Press Esc again to discard the text.',
			threadLabel: (n) => `Comment ${n ?? ''}`,
			threadSay: (n, body) => `Comment ${n ?? ''}: ${body}`,
			pinLabel: (n, done, teamOnly, body) =>
				`Comment ${n ?? ''}${done ? ', resolved' : ''}${teamOnly ? ', team only' : ''}: ${body}`,
			commentSent: (n) => `Comment ${n ?? ''} sent`,
			replySent: 'Reply sent',
			resolvedSay: (n) => `Comment ${n ?? ''} resolved`,
			reopenedSay: (n) => `Comment ${n ?? ''} reopened`,
			deleteCommentTitle: 'Delete the message?',
			deleteCommentBody: 'In its place the thread says that it was deleted.',
			onRemovedPage: 'on a removed page',
			onDeleted: (k) =>
				`on a deleted ${k === 'note' ? 'note' : k === 'arrow' ? 'arrow' : 'drawing'}`,
			onMark: (k, name) => `on ${aKind[k]} by ${name}`,
			onPage: (t) => `on ${t}`,
			onBoardTab: (n) => `On the board · ${n}`,
			inPagesTab: (n) => `In the pages · ${n}`,
			replies: (n) => (n === 0 ? 'no replies' : plural(n, '1 reply', `${n} replies`)),
			resolvedGroup: 'Resolved',
			resolvedHidden: 'Resolved comments are hidden: show them from the ⋯ menu.',
			noOpenBoard: 'No open comments on the board.',
			noBoardComments: 'No comments on the board. Pick Comment below and tap a point to write one.',
			noPageComments: 'No open comments in the pages.',
			pageThreadsHint: 'The shard’s comments on this page: read them inside the page',
			hideResolved: 'Hide resolved',
			resolvedHiddenSay: 'Resolved comments and drawings hidden',
			resolvedShownSay: 'Resolved comments and drawings shown again',
			history: 'History',
			now: 'Now',
			restore: 'Restore',
			restoreThis: 'Restore this version',
			historyFailed: 'The history could not be read.',
			noHistory: 'No changes yet.',
			revGone: 'This version is not kept anymore.',
			todayAt: (t) => `at ${t}`,
			dayAt: (d, t) => `on ${d} at ${t}`,
			previewing: (at, by) =>
				`You are looking at the board as it was ${at}, changed by ${by.name}. The annotations are today’s.`,
			restoredAt: (at) => `Restored the board as it was ${at}`,
			revLabel: (list) => {
				const restore = list.find((o) => o.startsWith('restore '));
				if (restore) return `Restored version ${restore.slice(8)}`;
				/** @type {Map<string, number>} */
				const n = new Map();
				for (const o of list) {
					const k = o.split(' ')[0];
					n.set(k, (n.get(k) ?? 0) + 1);
				}
				const parts = [...n].map(([k, c]) => ops[k]?.(c)).filter(Boolean);
				if (parts.length === 0) return 'Created the board';
				return (
					parts
						.slice(0, 2)
						.map((p, i) => (i ? p.charAt(0).toLowerCase() + p.slice(1) : p))
						.join(', ') + (parts.length > 2 ? ' and more' : '')
				);
			},
			markEvent: (kind, mk, text) => {
				const verb = { create: 'Added', edit: 'Edited', delete: 'Deleted', restore: 'Restored' }[
					kind
				];
				return `${verb} ${aKind[mk]}${text ? `: “${text.length > 60 ? `${text.slice(0, 60)}…` : text}”` : ''}`;
			},
			shortcuts: 'Shortcuts',
			renameBoard: 'Rename the board',
			newSection: 'New section',
			readingOrder: 'Reading order',
			orderHelp: 'Play shows the pages one after the other, in this order.',
			orderAsLaidOut: 'As they are laid out',
			orderNone: 'No order',
			/** @param {string} t */
			orderUp: (t) => `Move “${t}” earlier`,
			/** @param {string} t */
			orderDown: (t) => `Move “${t}” later`,
			/** @param {string} t */
			orderRemove: (t) => `Take “${t}” out of the order`,
			/** @param {string} t */
			orderAdd: (t) => `Add “${t}” to the order`,
			/** @param {string} t @param {number} n */
			orderMoved: (t, n) => `“${t}” is now number ${n}`,
			boardTitle: 'Board title',
			pageTitle: 'Page title',
			sectionTitle: 'Section name',
			titleLabel: 'Title',
			followLatest: 'Follow the latest version',
			pinTo: (v) => `Pin to v${v}`,
			openShard: 'Open the shard',
			askNameTitle: 'What is your name?',
			yourName: 'Your name',
			namePlaceholder: 'Jane Smith',
			askNameHelp: 'It shows next to what you write or draw on this board. We ask only once.',
			addPageTitle: 'Add a page',
			shard: 'Shard',
			searchShards: 'Search by name or label, or paste a link',
			shardsFailed: 'The shards could not be read: close and try again.',
			noShards: 'There are no shards yet.',
			noShardMatch: 'No shard with this name.',
			pagesN: (n) => plural(n, '1 page', `${n} pages`),
			pageLabel: 'Page',
			versionLabel: 'Version',
			widthLabel: 'Width',
			followsHelp: 'The page updates by itself at every new version.',
			pinnedHelp: 'The page stays on this version.',
			keyShiftDrag: 'Shift + drag',
			keySelectMany: 'Select several items',
			keyDelete: 'Delete the selection',
			keyArrows: 'Arrows',
			keyMove: 'Move by 8 (with Shift: 40)',
			keyAlt: 'Alt while dragging',
			keyNoSnap: 'No snapping',
			keyFit: 'Fit the board',
			key100: 'Zoom to 100%',
			keyEsc: 'Leave the page or deselect',
			howItWorks: 'How the board works',
			guestHint: 'Drag to move, click a page to use it.',
			guestHintTouch: 'Drag with one finger to move, tap a page to use it.',
			guestHintMore:
				'With Comment you leave a message for whoever prepared the board; with Note and Pen you can mark the pages.',
			gotIt: 'Got it',
		};
	}
})();
