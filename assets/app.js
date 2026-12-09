// @ts-check
// The management page of webshard, at /_app/ on the app origin: the mocks with their open threads
// and expiry, one mock with its versions, link and guests, the team, the activity log, and
// publishing by dropping a file or a folder. It calls the same /_api routes as the CLI, with the
// member key this browser got from a one-time invite (`#i=<code>`). Text from the API is always
// set through textContent.

(() => {
	/**
	 * @typedef {{ id: string, url: string, label: string, version: number, open: number,
	 *   versions: { n: number, entry: string, files: string[], createdAt: string }[],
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

	/** @param {string | null} iso */
	const when = (iso) =>
		iso
			? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
			: '-';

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
			root.replaceChildren(
				h(
					'section',
					{ class: 'gate' },
					h('h1', {}, mark(), 'webshard'),
					h('p', {}, T.needInvite),
					state.error ? h('p', { class: 'error' }, state.error) : null,
				),
			);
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
			body = h('p', { class: 'error' }, /** @type {Error} */ (e).message);
		}
		if (mine !== generation) return;
		root.replaceChildren(
			...[
				h(
					'header',
					{},
					h('a', { class: 'brand', href: '#/' }, mark(), 'webshard'),
					h(
						'nav',
						{},
						h('a', { href: '#/', class: view === '' || view === 'm' ? 'on' : '' }, T.mocks),
						h('a', { href: '#/team', class: view === 'team' ? 'on' : '' }, T.team),
						h('a', { href: '#/activity', class: view === 'activity' ? 'on' : '' }, T.activity),
					),
					h('span', { class: 'me' }, state.me.name),
				),
				state.error ? h('p', { class: 'error', role: 'alert' }, state.error) : null,
				state.notice ? h('p', { class: 'notice', role: 'status' }, state.notice) : null,
				state.made ? madeLink(state.made) : null,
				body,
			].filter((x) => x !== null),
		);
	}

	/** @param {{ label: string, url: string }} made */
	function madeLink(made) {
		return h(
			'div',
			{ class: 'made' },
			h('span', {}, made.label),
			h('input', {
				readOnly: true,
				value: made.url,
				onfocus: (/** @type {Event} */ e) => /** @type {HTMLInputElement} */ (e.target).select(),
			}),
			copyButton(made.url),
		);
	}

	/** @param {string} text */
	function copyButton(text) {
		return h(
			'button',
			{
				class: 'small',
				onclick: async (/** @type {Event} */ e) => {
					const b = /** @type {HTMLButtonElement} */ (e.currentTarget);
					try {
						await navigator.clipboard.writeText(text);
						b.textContent = T.copied;
					} catch {
						b.textContent = T.copyFailed;
					}
				},
			},
			T.copy,
		);
	}

	// The list of mocks, with a drop zone that publishes a new one.
	async function listView() {
		const { mocks } = /** @type {{ mocks: Mock[] }} */ (await api('GET', '/mocks?all=1'));
		const rows = mocks.map((m) =>
			h(
				'tr',
				{ class: m.live ? '' : 'off' },
				h('td', {}, h('a', { href: `#/m/${m.id}` }, m.label || m.id)),
				h('td', { class: 'num' }, `v${m.version}`),
				h('td', { class: 'num' }, m.open > 0 ? h('span', { class: 'pill' }, String(m.open)) : '0'),
				h(
					'td',
					{},
					m.deletedAt ? T.removed : !m.live ? T.expired : m.expiresAt ? when(m.expiresAt) : T.never,
				),
				h('td', {}, when(m.updatedAt)),
			),
		);
		return h(
			'section',
			{},
			h('div', { class: 'title' }, h('h1', {}, T.mocks), uploadControls(null)),
			mocks.length === 0
				? h('p', { class: 'muted' }, T.noMocks)
				: h(
						'table',
						{},
						h(
							'thead',
							{},
							h(
								'tr',
								{},
								h('th', {}, T.mock),
								h('th', {}, T.version),
								h('th', {}, T.openThreads),
								h('th', {}, T.expires),
								h('th', {}, T.updated),
							),
						),
						h('tbody', {}, ...rows),
					),
		);
	}

	// One mock: link, versions, settings, guests, its own log, and a drop zone for a new version.
	/** @param {string} id */
	async function mockView(id) {
		const [m, { reviewers }, { activity }] = await Promise.all([
			/** @type {Promise<Mock>} */ (api('GET', `/mocks/${id}`)),
			/** @type {Promise<{ reviewers: Person[] }>} */ (api('GET', `/mocks/${id}/reviewers`)),
			/** @type {Promise<{ activity: Activity[] }>} */ (
				api('GET', `/activity?mock=${id}&limit=20`)
			),
		]);
		const label = /** @type {HTMLInputElement} */ (h('input', { value: m.label, maxLength: 200 }));
		const guest = /** @type {HTMLInputElement} */ (
			h('input', { placeholder: T.guestName, maxLength: 60 })
		);
		const ttl = /** @type {HTMLSelectElement} */ (
			h(
				'select',
				{ 'aria-label': T.expires },
				h('option', { value: '' }, T.setExpiry),
				...[
					['7', T.days(7)],
					['30', T.days(30)],
					['90', T.days(90)],
					['none', T.never],
				].map(([v, t]) => h('option', { value: v }, t)),
			)
		);
		ttl.addEventListener('change', () =>
			run(async () => {
				const v = ttl.value;
				if (!v) return;
				await api('PATCH', `/mocks/${id}`, { ttl: v === 'none' ? null : Number(v) * 86400 });
				state.notice = T.saved;
			}),
		);

		return h(
			'section',
			{},
			h('p', {}, h('a', { href: '#/' }, `← ${T.mocks}`)),
			h('div', { class: 'title' }, h('h1', {}, m.label || m.id), uploadControls(id)),
			h(
				'div',
				{ class: 'card' },
				h(
					'div',
					{ class: 'row' },
					h('input', { readOnly: true, value: m.url }),
					copyButton(m.url),
					h('a', { class: 'button', href: m.url, target: '_blank', rel: 'noopener' }, T.openIt),
				),
				h(
					'p',
					{ class: 'muted' },
					`${m.deletedAt ? T.removed : m.live ? T.live : T.expired} · ${T.version} ${m.version} · ${m.open} ${T.openThreads.toLowerCase()} · ${T.expires.toLowerCase()} ${m.expiresAt ? when(m.expiresAt) : T.never}`,
				),
				h(
					'div',
					{ class: 'row' },
					label,
					h(
						'button',
						{
							onclick: () =>
								run(async () => {
									await api('PATCH', `/mocks/${id}`, { label: label.value });
									state.notice = T.saved;
								}),
						},
						T.saveLabel,
					),
				),
				h(
					'div',
					{ class: 'row' },
					h(
						'label',
						{},
						h('input', {
							type: 'checkbox',
							checked: m.comments,
							onchange: (/** @type {Event} */ e) =>
								run(async () => {
									await api('PATCH', `/mocks/${id}`, {
										comments: /** @type {HTMLInputElement} */ (e.target).checked,
									});
								}),
						}),
						' ',
						T.commentsOn,
					),
					ttl,
					m.deletedAt
						? h(
								'button',
								{
									onclick: () =>
										run(async () => void (await api('PATCH', `/mocks/${id}`, { restore: true }))),
								},
								T.restore,
							)
						: h(
								'button',
								{
									class: 'danger',
									onclick: () => run(async () => void (await api('DELETE', `/mocks/${id}`))),
								},
								T.remove,
							),
				),
			),
			h('h2', {}, T.versions),
			h(
				'ul',
				{ class: 'list' },
				...m.versions
					.slice()
					.reverse()
					.map((v) =>
						h(
							'li',
							{},
							h(
								'a',
								{
									href: v.n === m.version ? m.url : `${m.url}@${v.n}/`,
									target: '_blank',
									rel: 'noopener',
								},
								`${T.version} ${v.n}`,
							),
							h(
								'span',
								{ class: 'muted' },
								` · ${when(v.createdAt)} · ${v.files.length} ${T.files}`,
							),
						),
					),
			),
			h('h2', {}, T.guests),
			h(
				'div',
				{ class: 'row' },
				guest,
				h(
					'button',
					{
						onclick: () =>
							run(async () => {
								const r = await api('POST', `/mocks/${id}/reviewers`, { name: guest.value });
								state.made = { label: T.guestLink(r.name), url: r.url };
							}),
					},
					T.invite,
				),
			),
			h(
				'ul',
				{ class: 'list' },
				...reviewers
					.filter((r) => r.role === 'reviewer')
					.map((r) =>
						h(
							'li',
							{ class: r.revoked_at ? 'off' : '' },
							h('span', {}, r.name),
							h(
								'span',
								{ class: 'muted' },
								` · ${when(r.created_at)}${r.revoked_at ? ` · ${T.revoked}` : ''}`,
							),
							r.revoked_at
								? null
								: h(
										'button',
										{
											class: 'small',
											onclick: () =>
												run(
													async () => void (await api('DELETE', `/mocks/${id}/reviewers/${r.id}`)),
												),
										},
										T.revoke,
									),
						),
					),
			),
			h('h2', {}, T.activity),
			activityList(activity, false),
		);
	}

	async function teamView() {
		const { members } = /** @type {{ members: Person[] }} */ (await api('GET', '/team'));
		const owner = state.me?.role === 'owner';
		const name = /** @type {HTMLInputElement} */ (
			h('input', { placeholder: T.memberName, maxLength: 60 })
		);
		return h(
			'section',
			{},
			h(
				'div',
				{ class: 'title' },
				h('h1', {}, T.team),
				h(
					'button',
					{
						onclick: () =>
							run(async () => {
								const r = await api('POST', '/team/me/invites', {});
								state.made = { label: T.deviceLink, url: r.url };
							}),
					},
					T.addDevice,
				),
			),
			owner
				? h(
						'div',
						{ class: 'row' },
						name,
						h(
							'button',
							{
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
				{ class: 'list' },
				...members.map((m) =>
					h(
						'li',
						{},
						h('span', {}, m.name),
						h(
							'span',
							{ class: 'muted' },
							` · ${m.role === 'owner' ? T.owner : T.member} · ${T.devices(m.devices ?? 0)} · ${when(m.created_at)}`,
						),
						owner && m.role !== 'owner'
							? h(
									'span',
									{ class: 'actions' },
									h(
										'button',
										{
											class: 'small',
											onclick: () =>
												run(async () => {
													const r = await api('POST', `/team/${m.id}/invites`, {});
													state.made = { label: T.memberLink(m.name), url: r.url };
												}),
										},
										T.newInvite,
									),
									h(
										'button',
										{
											class: 'small danger',
											onclick: () =>
												run(async () => {
													if (!confirm(T.confirmRemove(m.name))) return;
													await api('DELETE', `/team/${m.id}`);
												}),
										},
										T.removeMember,
									),
								)
							: null,
					),
				),
			),
		);
	}

	/** @type {Activity[]} */
	let older = [];
	async function activityView() {
		const { activity } = /** @type {{ activity: Activity[] }} */ (
			await api('GET', '/activity?limit=50')
		);
		older = activity;
		const list = activityList(activity, true);
		const more = h(
			'button',
			{
				onclick: async () => {
					const last = older[older.length - 1];
					if (!last) return;
					try {
						const next = /** @type {{ activity: Activity[] }} */ (
							await api('GET', `/activity?limit=50&before=${encodeURIComponent(last.at)}`)
						).activity;
						older = older.concat(next);
						for (const item of activityItems(next, true)) list.append(item);
						if (next.length < 50) more.remove();
					} catch (e) {
						state.error = /** @type {Error} */ (e).message;
						render();
					}
				},
			},
			T.more,
		);
		return h('section', {}, h('h1', {}, T.activity), list, activity.length === 50 ? more : null);
	}

	/** @param {Activity[]} entries @param {boolean} withMock */
	function activityList(entries, withMock) {
		if (entries.length === 0) return h('p', { class: 'muted' }, T.noActivity);
		return h('ul', { class: 'list log' }, ...activityItems(entries, withMock));
	}

	/** @param {Activity[]} entries @param {boolean} withMock */
	function activityItems(entries, withMock) {
		return entries.map((a) =>
			h(
				'li',
				{},
				h('span', { class: 'muted' }, when(a.at)),
				' ',
				h('strong', {}, a.actor),
				' ',
				T.action(a.action, a.detail ?? {}),
				withMock && a.mock_id
					? h('a', { href: `#/m/${a.mock_id}` }, ` · ${a.mock_id.slice(0, 8)}…`)
					: null,
			),
		);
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
			h('span', { class: 'muted' }, id ? T.dropVersion : T.dropNew),
			h('button', { onclick: () => files.click() }, T.pickFiles),
			h('button', { onclick: () => folder.click() }, T.pickFolder),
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
			mocks: 'Mock',
			mock: 'Mock',
			team: 'Team',
			activity: 'Attività',
			version: 'Versione',
			versions: 'Versioni',
			openThreads: 'Aperti',
			expires: 'Scade',
			updated: 'Aggiornato',
			removed: 'rimosso',
			expired: 'scaduto',
			live: 'pubblico',
			noMocks: 'Nessun mock. Trascina qui un file HTML o una cartella per pubblicarlo.',
			needInvite:
				"Per entrare serve un invito: chiedi all'owner un link (shard team add) e aprilo qui.",
			inviteError: (/** @type {string} */ m) => `Invito non accettato (${m}).`,
			signedOut: 'La chiave di questo browser non vale più: serve un nuovo invito.',
			copy: 'Copia',
			copied: 'Copiato',
			copyFailed: 'Copia non riuscita',
			openIt: 'Apri',
			saveLabel: 'Salva nome',
			saved: 'Salvato.',
			commentsOn: 'Commenti attivi',
			setExpiry: 'Scadenza…',
			days: (/** @type {number} */ n) => `tra ${n} giorni`,
			never: 'mai',
			remove: 'Rimuovi',
			restore: 'Ripristina',
			files: 'file',
			guests: 'Ospiti',
			guestName: "Nome dell'ospite",
			invite: 'Invita',
			guestLink: (/** @type {string} */ n) => `Link personale di ${n}:`,
			revoked: 'revocato',
			revoke: 'Revoca',
			memberName: 'Nome del membro',
			addMember: 'Aggiungi',
			addDevice: 'Aggiungi un mio dispositivo',
			deviceLink: 'Invito monouso per un tuo dispositivo:',
			memberLink: (/** @type {string} */ n) => `Invito monouso per ${n}:`,
			owner: 'owner',
			member: 'membro',
			devices: (/** @type {number} */ n) => (n === 1 ? '1 dispositivo' : `${n} dispositivi`),
			newInvite: 'Nuovo invito',
			removeMember: 'Togli dal team',
			confirmRemove: (/** @type {string} */ n) =>
				`Togliere ${n} dal team? Le sue chiavi smettono di funzionare, i commenti restano.`,
			more: 'Altre',
			noActivity: 'Ancora niente.',
			dropNew: 'Trascina qui per pubblicare, oppure',
			dropVersion: 'Trascina qui per una nuova versione, oppure',
			pickFiles: 'File…',
			pickFolder: 'Cartella…',
			needIndex: 'Serve un index.html, o una sola pagina HTML.',
			publishing: 'Pubblicazione in corso…',
			published: (/** @type {number} */ v) => `Pubblicata la versione ${v}.`,
			action: (/** @type {string} */ a, /** @type {Record<string, unknown>} */ d) =>
				({
					'mock.create': 'ha pubblicato un mock',
					'mock.push': `ha pubblicato la versione ${d.version}`,
					'mock.update': `ha cambiato ${Object.keys(d).join(', ')}`,
					'mock.remove': 'ha rimosso il mock',
					'mock.purge': 'ha eliminato per sempre un mock',
					'guest.invite': `ha invitato ${d.name}`,
					'guest.revoke': `ha revocato il link di ${d.name}`,
					'comment.delete': 'ha cancellato un commento',
					'team.add': `ha aggiunto ${d.name} al team`,
					'team.remove': `ha tolto ${d.name} dal team`,
					'team.invite': `ha creato un invito per ${d.name}`,
					'team.join': `è entrato da ${d.device === 'cli' ? 'terminale' : 'browser'}`,
				})[a] ?? a,
		};
	}

	function EN() {
		return {
			mocks: 'Mocks',
			mock: 'Mock',
			team: 'Team',
			activity: 'Activity',
			version: 'Version',
			versions: 'Versions',
			openThreads: 'Open',
			expires: 'Expires',
			updated: 'Updated',
			removed: 'removed',
			expired: 'expired',
			live: 'live',
			noMocks: 'No mocks. Drop an HTML file or a folder here to publish it.',
			needInvite:
				'You need an invite to get in: ask the owner for a link (shard team add) and open it here.',
			inviteError: (/** @type {string} */ m) => `Invite not accepted (${m}).`,
			signedOut: 'The key of this browser is no longer valid: you need a new invite.',
			copy: 'Copy',
			copied: 'Copied',
			copyFailed: 'Copy failed',
			openIt: 'Open',
			saveLabel: 'Save name',
			saved: 'Saved.',
			commentsOn: 'Comments on',
			setExpiry: 'Expiry…',
			days: (/** @type {number} */ n) => `in ${n} days`,
			never: 'never',
			remove: 'Remove',
			restore: 'Restore',
			files: 'files',
			guests: 'Guests',
			guestName: 'Guest name',
			invite: 'Invite',
			guestLink: (/** @type {string} */ n) => `Personal link of ${n}:`,
			revoked: 'revoked',
			revoke: 'Revoke',
			memberName: 'Member name',
			addMember: 'Add',
			addDevice: 'Add a device of mine',
			deviceLink: 'One-time invite for a device of yours:',
			memberLink: (/** @type {string} */ n) => `One-time invite for ${n}:`,
			owner: 'owner',
			member: 'member',
			devices: (/** @type {number} */ n) => (n === 1 ? '1 device' : `${n} devices`),
			newInvite: 'New invite',
			removeMember: 'Remove from team',
			confirmRemove: (/** @type {string} */ n) =>
				`Remove ${n} from the team? Their keys stop working, their comments stay.`,
			more: 'More',
			noActivity: 'Nothing yet.',
			dropNew: 'Drop here to publish, or',
			dropVersion: 'Drop here for a new version, or',
			pickFiles: 'Files…',
			pickFolder: 'Folder…',
			needIndex: 'An index.html is needed, or a single HTML page.',
			publishing: 'Publishing…',
			published: (/** @type {number} */ v) => `Version ${v} is out.`,
			action: (/** @type {string} */ a, /** @type {Record<string, unknown>} */ d) =>
				({
					'mock.create': 'published a mock',
					'mock.push': `published version ${d.version}`,
					'mock.update': `changed ${Object.keys(d).join(', ')}`,
					'mock.remove': 'removed the mock',
					'mock.purge': 'purged a mock',
					'guest.invite': `invited ${d.name}`,
					'guest.revoke': `revoked the link of ${d.name}`,
					'comment.delete': 'deleted a comment',
					'team.add': `added ${d.name} to the team`,
					'team.remove': `removed ${d.name} from the team`,
					'team.invite': `made an invite for ${d.name}`,
					'team.join': `joined from a ${d.device === 'cli' ? 'terminal' : 'browser'}`,
				})[a] ?? a,
		};
	}
})();
