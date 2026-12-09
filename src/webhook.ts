// The webhook: when WEBHOOK_URL is set, every comment and reply, and every step of a proposal
// (created, updated, in conflict, accepted, discarded), is posted to it as JSON after the response,
// signed with WEBHOOK_SECRET when there is one (HMAC-SHA256 of the body in
// `X-Webshard-Signature: sha256=<hex>`). Team-only comments go too: the webhook belongs to the team.

import type { CommentView } from './comments';

/** Posts a new comment to the webhook, if one is configured, without delaying the response. */
export function notifyComment(
	env: Env,
	ctx: ExecutionContext,
	mock: { id: string; label: string; url: string },
	comment: CommentView,
): void {
	notify(env, ctx, mock.id, { event: 'comment.created', mock, comment });
}

/** Posts an event to the webhook, if one is configured, without delaying the response. */
export function notify(
	env: Env,
	ctx: ExecutionContext,
	mockId: string,
	event: Record<string, unknown>,
): void {
	if (!env.WEBHOOK_URL) return;
	const body = JSON.stringify(event);
	ctx.waitUntil(
		post(env.WEBHOOK_URL, env.WEBHOOK_SECRET, body).catch((e: unknown) =>
			console.error('webhook: delivery failed', mockId, e),
		),
	);
}

/** The value of `X-Webshard-Signature` for a body: `sha256=` and the hex HMAC-SHA256. */
export async function signature(secret: string, body: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	);
	const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
	return `sha256=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

async function post(url: string, secret: string | undefined, body: string): Promise<void> {
	const headers: Record<string, string> = { 'Content-Type': 'application/json' };
	if (secret) headers['X-Webshard-Signature'] = await signature(secret, body);
	const res = await fetch(url, { method: 'POST', headers, body });
	if (!res.ok) throw new Error(`webhook answered ${res.status}`);
}
