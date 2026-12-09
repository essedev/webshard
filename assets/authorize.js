// @ts-check
// The consent page at /authorize, where an MCP client such as claude.ai asks to act for a member
// of the team. It reads the member key this browser got from an invite on the management page,
// asks /_api/me whose it is, and on confirm sends the key with the decision: the server binds the
// grant to that member. Everything about the client comes from its own registration, so it is
// only ever set through textContent.

(() => {
	const root = /** @type {HTMLElement} */ (document.getElementById('authorize'));
	const data = root.dataset;
	const T = /^it\b/i.test(navigator.language) ? IT() : EN();
	document.documentElement.lang = T.lang;
	const KEY = 'webshard:member';

	/** @returns {string | null} */
	const memberKey = () => {
		try {
			return localStorage.getItem(KEY);
		} catch {
			return null;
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
			else el.setAttribute(k, v === true ? '' : String(v));
		}
		for (const c of children) {
			if (c === null || c === undefined || c === false) continue;
			el.append(typeof c === 'string' ? document.createTextNode(c) : c);
		}
		return el;
	}

	// The webshard mark, as on the management page.
	function mark() {
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', '0 0 64 64');
		svg.setAttribute('aria-hidden', 'true');
		svg.innerHTML =
			'<path d="M8 56V22a14 14 0 0 1 14-14h20a14 14 0 0 1 14 14v20a14 14 0 0 1-14 14Z" fill="currentColor"/>' +
			'<path d="M8 56V38l18 18Z" fill="#2f6bff"/>';
		return svg;
	}

	/** @param {Node[]} children */
	function show(...children) {
		root.replaceChildren(h('div', { class: 'brand' }, mark(), 'webshard'), ...children);
	}

	/** @param {'approve' | 'deny'} decision @param {string | null} key */
	async function decide(decision, key) {
		for (const b of root.querySelectorAll('button')) b.setAttribute('disabled', '');
		const status = root.querySelector('.status');
		if (status) status.textContent = '';
		try {
			const res = await fetch('/authorize', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ handle: data.handle, decision, key }),
			});
			/** @type {{ redirectTo?: string, error?: string }} */
			const body = await res.json().catch(() => ({}));
			if (res.ok && body.redirectTo) {
				location.assign(body.redirectTo);
				return;
			}
			throw new Error(
				body.error === 'expired' ? T.expired : body.error === 'key' ? T.keyGone : T.failed,
			);
		} catch (e) {
			for (const b of root.querySelectorAll('button')) b.removeAttribute('disabled');
			if (status) status.textContent = /** @type {Error} */ (e).message || T.failed;
		}
	}

	function client() {
		const lines = [
			h(
				'p',
				{ class: 'muted' },
				data.verified ? T.publishedBy(data.verified) : T.unverified,
				' ',
				T.sendsTo(data.redirect ?? ''),
			),
		];
		if (data.loopback) lines.push(h('p', { class: 'warn' }, T.loopback));
		return lines;
	}

	/** @param {string} key @param {string} name */
	function consent(key, name) {
		show(
			h('h1', {}, T.connect(data.client ?? '', name)),
			h('p', {}, T.what(data.client ?? '')),
			...client(),
			h('p', { class: 'muted' }, T.revoke),
			h(
				'div',
				{ class: 'actions' },
				h('button', { class: 'primary', onclick: () => decide('approve', key) }, T.allow),
				h('button', { onclick: () => decide('deny', null) }, T.cancel),
			),
			h('p', { class: 'status', role: 'status' }),
		);
	}

	function noKey() {
		show(
			h('h1', {}, T.noKeyTitle),
			h('p', {}, T.noKey(data.client ?? '')),
			h('p', {}, h('a', { href: '/_app/', target: '_blank', rel: 'noopener' }, T.openApp)),
			h(
				'div',
				{ class: 'actions' },
				h('button', { onclick: () => decide('deny', null) }, T.cancel),
			),
			h('p', { class: 'status', role: 'status' }),
		);
	}

	async function start() {
		if (data.error !== undefined) {
			show(h('h1', {}, T.errorTitle), h('p', {}, T.error), h('p', { class: 'muted' }, data.error));
			return;
		}
		const key = memberKey();
		if (!key) return noKey();
		show(h('p', { class: 'muted' }, T.loading));
		try {
			const res = await fetch('/_api/me', { headers: { Authorization: `Bearer ${key}` } });
			if (res.status === 401) return noKey();
			if (!res.ok) throw new Error(String(res.status));
			const me = /** @type {{ name: string }} */ (await res.json());
			consent(key, me.name);
		} catch {
			show(h('h1', {}, T.errorTitle), h('p', {}, T.failed));
		}
	}

	function IT() {
		return {
			lang: 'it',
			connect: (/** @type {string} */ c, /** @type {string} */ n) => `Collega ${c} come ${n}`,
			what: (/** @type {string} */ c) =>
				`${c} potrà leggere gli shard del team, i loro file e i commenti, proporre modifiche, commentare e pubblicare a nome tuo.`,
			publishedBy: (/** @type {string} */ d) => `Il client è pubblicato da ${d}.`,
			unverified: 'Il client si è registrato da solo: il suo nome non è verificato.',
			sendsTo: (/** @type {string} */ r) => `L'accesso va a ${r}.`,
			loopback:
				"L'accesso va a un'app di questo computer: continua solo se hai appena avviato il collegamento da lì.",
			revoke:
				"Il collegamento vale finché resti nel team con questo browser: per chiuderlo, togli l'app da Claude.",
			allow: 'Collega',
			cancel: 'Annulla',
			loading: 'Un momento…',
			noKeyTitle: 'Questo browser non è nel team',
			noKey: (/** @type {string} */ c) =>
				`Per collegare ${c} serve la chiave che il browser riceve da un invito. Chiedi all'owner un invito, aprilo in questo browser (si apre la pagina di gestione), poi ricomincia il collegamento da ${c}.`,
			openApp: 'Apri la pagina di gestione',
			errorTitle: 'Collegamento non riuscito',
			error: 'La richiesta di collegamento non è valida. Ricomincia da Claude.',
			expired: 'Questa pagina è scaduta o è già stata usata: ricomincia il collegamento da Claude.',
			keyGone: 'La chiave di questo browser non vale più: serve un nuovo invito.',
			failed: 'Qualcosa non ha funzionato. Riprova.',
		};
	}

	function EN() {
		return {
			lang: 'en',
			connect: (/** @type {string} */ c, /** @type {string} */ n) => `Connect ${c} as ${n}`,
			what: (/** @type {string} */ c) =>
				`${c} will be able to read the team's shards, their files and comments, propose changes, comment and publish on your behalf.`,
			publishedBy: (/** @type {string} */ d) => `The client is published by ${d}.`,
			unverified: 'The client registered itself: its name is not verified.',
			sendsTo: (/** @type {string} */ r) => `Access goes to ${r}.`,
			loopback:
				'Access goes to an app on this computer: continue only if you just started connecting from it.',
			revoke:
				'The connection holds while you stay on the team with this browser: to end it, remove the app from Claude.',
			allow: 'Connect',
			cancel: 'Cancel',
			loading: 'One moment…',
			noKeyTitle: 'This browser is not on the team',
			noKey: (/** @type {string} */ c) =>
				`Connecting ${c} takes the key this browser gets from an invite. Ask the owner for an invite, open it in this browser (it opens the management page), then start connecting from ${c} again.`,
			openApp: 'Open the management page',
			errorTitle: 'Could not connect',
			error: 'The connection request is not valid. Start again from Claude.',
			expired: 'This page has expired or was already used: start connecting from Claude again.',
			keyGone: 'The key of this browser is no longer valid: you need a new invite.',
			failed: 'Something went wrong. Try again.',
		};
	}

	start();
})();
