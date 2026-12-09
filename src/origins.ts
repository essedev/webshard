// The two kinds of host the Worker answers on. The app origin serves the review page (the bar,
// the comments, the keys) and the API; each mock runs in a frame on a subdomain of its own, so
// its JavaScript cannot read the keys or another mock's storage. The subdomain's label is random,
// drawn once per mock and kept unique by D1; it is not secret: hostnames often travel in clear in
// DNS queries, so the id, the only secret, stays in the path on both sides.

/** Where the Worker serves what, read from `APP_ORIGIN` and `CONTENT_ORIGIN`. */
export interface Origins {
	/** The origin of the review page and the API, `https://<domain>`. */
	app: string;
	/** The origin a mock's files are served from. */
	content(label: string): string;
	/** The label of a content host, or null when the host is not one. */
	labelOf(host: string): string | null;
}

const LABEL_PATTERN = /^[a-z2-7]{8}$/;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

// `CONTENT_ORIGIN` is a template with `{label}` in the first part of the host name, so every
// mock gets one name one level below a domain, the only depth the free certificate covers:
// `https://{label}.example.dev` on a domain of its own, or `https://{label}-shard.example.com`
// beside other services on a domain already in use. README "Install" weighs the two.
/** The origins configured for this Worker. */
export function origins(env: Env): Origins {
	const app = new URL(env.APP_ORIGIN).origin;
	const template = /^(https?:\/\/)([a-z0-9-]*)\{label\}([a-z0-9-]*\.[a-z0-9.-]+(?::\d+)?)$/.exec(
		env.CONTENT_ORIGIN,
	);
	if (!template) {
		throw new Error(
			'CONTENT_ORIGIN must have {label} in the first part of the host name, like ' +
				'https://{label}.example.dev or https://{label}-shard.example.com',
		);
	}
	const [, scheme, before, after] = template;
	const o: Origins = {
		app,
		content: (label) => `${scheme}${before}${label}${after}`,
		labelOf(host) {
			if (!host.startsWith(before) || !host.endsWith(after)) return null;
			const label = host.slice(before.length, host.length - after.length);
			return LABEL_PATTERN.test(label) ? label : null;
		},
	};
	// A request to the app would otherwise be served as a mock's files.
	if (o.labelOf(new URL(app).host)) {
		throw new Error('APP_ORIGIN must not look like a CONTENT_ORIGIN host');
	}
	return o;
}

// Eight characters of base32 are 2^40 labels: drawing one already taken is rare, and the primary
// key of `labels` turns it into a retry instead of two mocks on one origin.
const LABEL_LENGTH = 8;
const ATTEMPTS = 8;

/** A random subdomain label. */
export function newLabel(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(LABEL_LENGTH));
	return [...bytes].map((b) => BASE32[b & 31]).join('');
}

// A mock that already holds a label keeps it: claiming again after a write that failed between
// recording the label and writing the manifest gives back the same one.
/** A label no other mock has, recorded for this one; `draw` is replaceable for tests. */
export async function claimLabel(
	db: D1Database,
	mockId: string,
	draw: () => string = newLabel,
): Promise<string> {
	const held = await db
		.prepare('SELECT label FROM labels WHERE mock_id = ?')
		.bind(mockId)
		.first<{ label: string }>();
	if (held) return held.label;
	for (let i = 0; i < ATTEMPTS; i++) {
		const label = draw();
		const { meta } = await db
			.prepare(
				'INSERT INTO labels (label, mock_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
			)
			.bind(label, mockId, new Date().toISOString())
			.run();
		if (meta.changes === 1) return label;
	}
	throw new Error(`no free label after ${ATTEMPTS} attempts`);
}
