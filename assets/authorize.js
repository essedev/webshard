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
				data.verified ? T.publishedBy(data.verified) : T.unverified(data.client ?? ''),
				' ',
				T.sendsTo(data.redirect ?? ''),
			),
		];
		if (data.loopback) lines.push(h('p', { class: 'warn' }, T.loopback));
		return lines;
	}

	// What the client may do is everything the MCP tools do, listed, so the person connecting it
	// knows that it can also publish, decide on proposals and remove boards.
	/** @param {string} key @param {string} name */
	function consent(key, name) {
		show(
			h('h1', {}, T.connect(data.client ?? '', name)),
			h('p', {}, T.what(data.client ?? '')),
			h('ul', { class: 'can' }, ...T.can.map((line) => h('li', {}, line))),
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
			// The owner who never gave a name is "owner" on the server.
			consent(key, !me.name || me.name === 'owner' ? T.theOwner : me.name);
		} catch {
			show(h('h1', {}, T.errorTitle), h('p', {}, T.failed));
		}
	}

	function IT() {
		return {
			lang: 'it',
			connect: (/** @type {string} */ c, /** @type {string} */ n) => `Collega ${c} come ${n}`,
			what: (/** @type {string} */ c) => `${c} potrà, a nome tuo:`,
			can: [
				'leggere gli shard del team e i loro commenti;',
				'proporre e pubblicare versioni nuove;',
				'commentare, rispondere e risolvere i commenti;',
				'accettare o scartare le proposte, quando glielo chiedi;',
				'comporre e rimuovere le board.',
			],
			theOwner: 'il proprietario',
			publishedBy: (/** @type {string} */ d) => `Il client è pubblicato da ${d}.`,
			unverified: (/** @type {string} */ c) =>
				`Claude si presenta come «${c}»: è il nome che dichiara. Collega solo se hai appena avviato tu il collegamento da Claude.`,
			sendsTo: (/** @type {string} */ r) => `L'accesso va a ${r}.`,
			loopback:
				"L'accesso va a un'app di questo computer: continua solo se hai appena avviato il collegamento da lì.",
			revoke:
				'Il collegamento vale finché resti nel team con questo browser: per chiuderlo, rimuovi il connettore webshard nelle impostazioni di Claude.',
			allow: 'Collega',
			cancel: 'Annulla',
			loading: 'Caricamento…',
			noKeyTitle: 'Questo browser non è nel team',
			noKey: (/** @type {string} */ c) =>
				`Per collegare ${c} serve la chiave che il browser riceve da un invito. Chiedi un invito al proprietario del team, aprilo in questo browser (si apre la pagina di gestione), poi ricomincia il collegamento da ${c}.`,
			openApp: 'Apri la pagina di gestione',
			errorTitle: 'Collegamento non riuscito',
			error: 'La richiesta di collegamento non è valida. Ricomincia da Claude.',
			expired: 'Questa pagina è scaduta o è già stata usata: ricomincia il collegamento da Claude.',
			keyGone: 'La chiave di questo browser non vale più: serve un nuovo invito.',
			failed: 'Non è andato a buon fine: riprova.',
		};
	}

	function EN() {
		return {
			lang: 'en',
			connect: (/** @type {string} */ c, /** @type {string} */ n) => `Connect ${c} as ${n}`,
			what: (/** @type {string} */ c) => `On your behalf, ${c} will be able to:`,
			can: [
				"read the team's shards and their comments;",
				'propose and publish new versions;',
				'comment, reply and resolve comments;',
				'accept or discard proposals, when you ask it to;',
				'compose and remove boards.',
			],
			theOwner: 'the owner',
			publishedBy: (/** @type {string} */ d) => `The client is published by ${d}.`,
			unverified: (/** @type {string} */ c) =>
				`Claude introduces itself as "${c}": that is the name it declares. Connect only if you just started connecting from Claude yourself.`,
			sendsTo: (/** @type {string} */ r) => `Access goes to ${r}.`,
			loopback:
				'Access goes to an app on this computer: continue only if you just started connecting from it.',
			revoke:
				'The connection holds while you stay on the team with this browser: to end it, remove the webshard connector in the settings of Claude.',
			allow: 'Connect',
			cancel: 'Cancel',
			loading: 'Loading…',
			noKeyTitle: 'This browser is not on the team',
			noKey: (/** @type {string} */ c) =>
				`Connecting ${c} takes the key this browser gets from an invite. Ask the owner of the team for an invite, open it in this browser (it opens the management page), then start connecting from ${c} again.`,
			openApp: 'Open the management page',
			errorTitle: 'Could not connect',
			error: 'The connection request is not valid. Start again from Claude.',
			expired: 'This page has expired or was already used: start connecting from Claude again.',
			keyGone: 'The key of this browser is no longer valid: you need a new invite.',
			failed: 'That did not work: try again.',
		};
	}

	start();
})();
