// Live updates: one Durable Object per mock (or board) holds the pages open on it, as hibernating
// WebSockets, and tells them "changed" when a comment or a version moves. A board's pages get a
// small JSON message instead, saying which part changed (the layout and its revision, the marks,
// the comments). It carries no data and checks no permission: the pages read again through the
// API, with their own keys, so what each one sees is decided there. Reading again when a tab comes
// back to the foreground stays as the fallback.

import { DurableObject } from 'cloudflare:workers';

/** The Durable Object of one mock: a room of review pages to signal. */
export class MockRoom extends DurableObject<Env> {
	/** Accepts a review page's WebSocket; hibernation keeps it open without keeping the object awake. */
	async fetch(request: Request): Promise<Response> {
		if (request.headers.get('Upgrade') !== 'websocket') {
			return new Response('Expected a WebSocket', { status: 426 });
		}
		const [client, server] = Object.values(new WebSocketPair());
		this.ctx.acceptWebSocket(server);
		return new Response(null, { status: 101, webSocket: client });
	}

	/** Tells every page open on the mock to read again: `changed`, or what a board's page reads. */
	async changed(message = 'changed'): Promise<void> {
		for (const ws of this.ctx.getWebSockets()) {
			try {
				ws.send(message);
			} catch (e) {
				// A socket closing as we send: the page reconnects and reads again on its own.
				console.warn('live: send failed', e);
			}
		}
	}

	// Pages only listen; anything they send is ignored.
	async webSocketMessage(): Promise<void> {}

	// 1005 and 1006 say no code was given or the connection dropped: they cannot be sent back.
	async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
		if (code === 1005 || code === 1006 || code === 1015) ws.close();
		else ws.close(code, reason);
	}
}

/** Signals a mock's room after the response, so a write never waits for it. */
export function signal(env: Env, ctx: ExecutionContext, mockId: string, message?: string): void {
	const room = env.ROOMS.getByName(mockId);
	ctx.waitUntil(
		room.changed(message).catch((e: unknown) => console.error('live: signal failed', mockId, e)),
	);
}

/** The room of a mock, for a review page that wants to listen. */
export function joinRoom(env: Env, mockId: string, request: Request): Promise<Response> {
	return env.ROOMS.getByName(mockId).fetch(request);
}
