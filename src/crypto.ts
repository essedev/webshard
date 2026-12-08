// Key digests: every key webshard hands out is stored only as its SHA-256.

/** The hex SHA-256 of a key: what the tables store in its place. */
export async function hashKey(key: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
