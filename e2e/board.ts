// What the board tests share: shards and boards made through the API, pages opened as a member or
// as a guest, and a watch on the console, since a page that works while logging errors does not.
import {
	type APIRequestContext,
	type BrowserContext,
	type Page,
	test as base,
	expect,
} from '@playwright/test';

export const APP = 'http://localhost:4631';
const AUTH = { Authorization: 'Bearer e2e-token' };

const page = (title: string, body: string) =>
	`<!doctype html><html lang="it"><meta name="viewport" content="width=device-width"><title>${title}</title>` +
	`<body style="margin:0;font:18px system-ui"><main style="padding:40px">${body}</main></body></html>`;

const PAGES = {
	'index.html': page('Home', '<h1>Caffè ogni mese</h1><a id="go" href="plans.html">Scegli</a>'),
	'plans.html': page('Piani', '<h1>Scegli il piano</h1><button id="buy">Famiglia</button>'),
};

export interface Made {
	shard: string;
	board: string;
	url: string;
}
interface Frame {
	id: string;
	x: number;
	y: number;
	w: number;
	h: number;
	section: string | null;
}
export interface Layout {
	rev: number;
	order: string[];
	sections: { id: string; title: string; x: number; y: number; w: number; h: number }[];
	frames: Frame[];
}

/** Calls to the API as the owner. */
export class Api {
	constructor(
		private request: APIRequestContext,
		private members: Map<string, string>,
	) {}

	async call<T>(method: string, path: string, data?: object): Promise<T> {
		const res = await this.request.fetch(`${APP}/_api${path}`, { method, headers: AUTH, data });
		expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
		return (res.status() === 204 ? undefined : await res.json()) as T;
	}

	/** A shard of two linked pages, or its next version when `on` names it, with fewer when asked. */
	async shard(
		label: string,
		on?: string,
		pages: (keyof typeof PAGES)[] = ['index.html', 'plans.html'],
	): Promise<string> {
		const multipart = Object.fromEntries(
			pages
				.map((name) => [name, PAGES[name]] as const)
				.map(([name, html]) => [
					`file:${name}`,
					{ name, mimeType: 'text/html', buffer: Buffer.from(html) },
				]),
		);
		const res = await this.request.fetch(`${APP}/_api/mocks${on ? `/${on}` : ''}`, {
			method: on ? 'PUT' : 'POST',
			headers: AUTH,
			multipart: { ...multipart, label },
		});
		expect(res.ok(), await res.text()).toBe(true);
		return on ?? ((await res.json()) as { id: string }).id;
	}

	/** A shard with comments on, and a board that shows its two pages. */
	async board(layout: object = {}): Promise<Made> {
		const shard = await this.shard('caffe');
		await this.call('PATCH', `/mocks/${shard}`, { comments: true });
		const { id, url } = await this.call<{ id: string; url: string }>('POST', '/boards', {
			title: 'Acquisto',
			sections: [
				{
					title: 'Da computer',
					frames: [
						{ id: 'home', shard, width: 1000, height: 700 },
						{ id: 'plans', shard, page: 'plans.html', width: 1000, height: 700 },
					],
				},
			],
			...layout,
		});
		return { shard, board: id, url };
	}

	layout(board: string): Promise<Layout> {
		return this.call<Layout>('GET', `/boards/${board}`);
	}

	/** A key of a member of the team, as an invite gives it to a browser. */
	async member(name: string): Promise<string> {
		const known = this.members.get(name);
		if (known) return known;
		const { code } = await this.call<{ code: string }>('POST', '/team', {
			name: `${name} ${Math.random().toString(36).slice(2, 7)}`,
		});
		const res = await this.request.post(`${APP}/_c/join`, { data: { code, device: 'browser' } });
		expect(res.ok(), await res.text()).toBe(true);
		const { key } = (await res.json()) as { key: string };
		this.members.set(name, key);
		return key;
	}
}

type Fixtures = {
	/** Errors in the console a test provokes on purpose. */
	provoked: RegExp | null;
	api: Api;
	/** Opens the board as someone: with a member's key, or as a guest of the plain link. */
	visit: (url: string, key?: string) => Promise<Page>;
};

export const test = base.extend<Fixtures, { members: Map<string, string> }>({
	// Joining the team is limited to a few times a minute: each worker's people join once.
	members: [async ({}, use) => use(new Map()), { scope: 'worker' }],
	provoked: [null, { option: true }],
	api: async ({ request, members }, use) => use(new Api(request, members)),
	visit: async ({ browser, contextOptions, provoked }, use) => {
		const errors: string[] = [];
		const contexts: BrowserContext[] = [];
		await use(async (url, key) => {
			const context = await browser.newContext(contextOptions);
			contexts.push(context);
			await context.addInitScript(
				([origin, k]) => {
					if (location.origin !== origin) return;
					if (k) localStorage.setItem('webshard:member', k);
					// The first visit's hint covers the plane: it has a test of its own to appear in.
					localStorage.setItem('webshard:board-hint', '1');
					localStorage.setItem('webshard:board-guest-hint', '1');
				},
				[APP, key ?? ''] as const,
			);
			const p = await context.newPage();
			p.on(
				'console',
				(m) => m.type() === 'error' && errors.push(`${m.text()} ${m.location().url}`),
			);
			p.on('pageerror', (e) => errors.push(String(e)));
			await p.goto(url);
			await expect(p.locator('.frm').first()).toBeVisible();
			return p;
		});
		await Promise.all(contexts.map((c) => c.close()));
		expect(
			errors.filter((e) => !provoked?.test(e)),
			'errors in the console',
		).toEqual([]);
	},
});

export { expect };

/** The middle of an element, on screen. */
export async function middle(page: Page, selector: string) {
	const b = (await page.locator(selector).boundingBox())!;
	return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** A drag of the mouse, in steps, as a hand makes it. */
export async function drag(
	page: Page,
	from: { x: number; y: number },
	to: { x: number; y: number },
) {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
	await page.mouse.move(to.x, to.y, { steps: 6 });
	await page.mouse.up();
}
