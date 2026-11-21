// The two kinds of host the Worker answers on. The app origin serves the review page (the bar,
// the comments, the keys) and the API; each mock runs in a frame on a subdomain of its own, so
// its JavaScript cannot read the keys or another mock's storage. The subdomain is derived from
// the id and is not secret: hostnames often travel in clear in DNS queries, so the id, the only
// secret, stays in the path on both sides.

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

const LABEL_PATTERN = /^[a-z2-7]{26}$/;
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

/** The subdomain label of a mock: 128 bits of SHA-256 of its id, in lowercase base32. */
export async function labelFor(id: string): Promise<string> {
	const digest = new Uint8Array(
		await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`mockbox-label:${id}`)),
	);
	let bits = 0;
	let value = 0;
	let out = '';
	for (const byte of digest.subarray(0, 16)) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			out += BASE32[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
	return out;
}
