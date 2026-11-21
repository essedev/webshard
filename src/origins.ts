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
	/** The CSP source that matches every content origin, for `frame-src`. */
	contentSource: string;
}

const LABEL_PATTERN = /^[a-z2-7]{8}$/;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

// `CONTENT_ORIGIN` is a template like `https://{label}.example.dev`: one level below the domain,
// the only depth the free certificate covers.
/** The origins configured for this Worker. */
export function origins(env: Env): Origins {
	const app = new URL(env.APP_ORIGIN).origin;
	if (!env.CONTENT_ORIGIN.includes('{label}.')) {
		throw new Error('CONTENT_ORIGIN must look like https://{label}.example.dev');
	}
	const sample = new URL(env.CONTENT_ORIGIN.replace('{label}', 'x'));
	const suffix = sample.host.slice(1); // ".example.dev" plus the port, if any
	return {
		app,
		content: (label) => `${sample.protocol}//${label}${suffix}`,
		labelOf(host) {
			if (!host.endsWith(suffix)) return null;
			const label = host.slice(0, -suffix.length);
			return LABEL_PATTERN.test(label) ? label : null;
		},
		contentSource: `${sample.protocol}//*${suffix}`,
	};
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

// A mock that already holds a label keeps it: a migration interrupted between recording the label
// and writing the manifest picks up the same one when it runs again.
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
