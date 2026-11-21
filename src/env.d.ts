// Optional secrets, set with `wrangler secret put` only where they are used: `wrangler types`
// cannot know about them, so they are declared here.

interface Env {
	/** Where new comments are posted, if anywhere (webhook.ts). */
	WEBHOOK_URL?: string;
	/** Signs the webhook's body with HMAC-SHA256 when set. */
	WEBHOOK_SECRET?: string;
}
