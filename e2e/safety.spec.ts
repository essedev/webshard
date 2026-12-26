// Nothing done on a board is lost or done twice: undo step by step, a network that fails, a limit
// reached, someone else working at the same time.
import type { Page } from '@playwright/test';
import { drag, expect, middle, test } from './board';

const frame = (id: string) => `.frm[data-frame="${id}"]`;
const at = async (page: Page, selector: string) => {
	const s = await page.locator(selector).evaluate((e) => {
		const { left, top } = (e as HTMLElement).style;
		return { x: Number.parseFloat(left), y: Number.parseFloat(top) };
	});
	return s;
};
/** Writes a note at a point of the screen. */
async function note(page: Page, x: number, y: number, text: string) {
	await page.keyboard.press('n');
	await page.mouse.click(x, y);
	await page.locator('.nfield').fill(text);
	await page.keyboard.press('Escape');
}
async function under(page: Page, id = 'home') {
	const b = (await page.locator(frame(id)).boundingBox())!;
	return { x: b.x + 60, y: b.y + b.height + 50 };
}

test('undoes every change to a note, one by one, up to its making', async ({ api, visit }) => {
	const { url } = await api.board();
	const page = await visit(url, await api.member('Ada'));
	const spot = await under(page);
	await note(page, spot.x, spot.y, 'Una');
	// The note as the server kept it: while on its way it has an id of the page's own.
	const el = '.bnote:not([data-note^="tmp"])';
	await expect(page.locator(el)).toBeVisible();
	const start = await at(page, el);

	await page.locator(el).click();
	// A key held down is one step.
	for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
	expect((await at(page, el)).x).toBe(start.x + 200);
	await page.waitForTimeout(500);
	await page.keyboard.press('Shift+ArrowUp');
	await page.waitForTimeout(500);
	await page.locator('.ctx .sw.nc3').click();
	await expect(page.locator(el)).toHaveClass(/nc3/);

	await page.keyboard.press('ControlOrMeta+z');
	await expect(page.locator(el)).toHaveClass(/nc1/);
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(async () => (await at(page, el)).y).toBe(start.y);
	expect((await at(page, el)).x).toBe(start.x + 200);
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(async () => (await at(page, el)).x).toBe(start.x);
	await page.keyboard.press('ControlOrMeta+z');
	await expect(page.locator(el)).toHaveCount(0);
});

test('undoes the drag just made, not the one before', async ({ api, visit }) => {
	const { url, board } = await api.board();
	const page = await visit(url, await api.member('Ada'));
	const before = (await api.layout(board)).frames.find((f) => f.id === 'home')!;
	// The answers are slow: the second drag is undone before the server has kept it.
	await page.route('**/ops', async (route) => {
		await new Promise((r) => setTimeout(r, 400));
		await route.continue();
	});
	const one = await middle(page, `${frame('home')} .grab`);
	await drag(page, one, { x: one.x, y: one.y + 60 });
	const y = (await at(page, frame('home'))).y;
	expect(y).toBeGreaterThan(before.y);
	const two = await middle(page, `${frame('home')} .grab`);
	await drag(page, two, { x: two.x, y: two.y + 60 });
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(async () => (await at(page, frame('home'))).y).toBe(y);
	await expect
		.poll(async () => (await api.layout(board)).frames.find((f) => f.id === 'home')!.y)
		.toBe(y);
});

test('puts a removed page back as it was', async ({ api, visit }) => {
	const { url, board } = await api.board({ order: ['plans', 'home'] });
	const page = await visit(url, await api.member('Ada'));
	const before = await api.layout(board);
	await page.locator(`${frame('home')} .grab`).click();
	await page.keyboard.press('Delete');
	await expect(page.locator(frame('home'))).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+z');
	await expect(page.locator(`${frame('home')} iframe`)).toBeVisible();
	const after = await api.layout(board);
	const byId = (l: typeof after) => [...l.frames].sort((a, b) => (a.id < b.id ? -1 : 1));
	expect(byId(after)).toEqual(byId(before));
	expect(after.order).toEqual(before.order);
});

test.describe('when the server cannot be reached', () => {
	test.use({ provoked: /Failed to load resource/ });

	test('keeps a note the server refuses, and sends it again', async ({ api, visit }) => {
		const { url } = await api.board();
		const page = await visit(url, await api.member('Ada'));
		const spot = await under(page);
		let refuse = true;
		await page.route('**/marks', async (route) => {
			if (refuse && route.request().method() === 'POST') {
				return route.fulfill({ status: 503, json: { error: 'try later' } });
			}
			return route.continue();
		});
		await note(page, spot.x, spot.y, 'Un testo lungo da non perdere');
		const toast = page.locator('.btoast.stays');
		await expect(toast).toBeVisible();
		refuse = false;
		await toast.getByRole('button', { name: 'Riprova' }).click();
		await expect(page.locator('.bnote:not([data-note^="tmp"])')).toContainText(
			'Un testo lungo da non perdere',
		);
		await page.reload();
		await expect(page.locator('.bnote')).toHaveCount(1);
	});

	test('goes on with an undo the server cut short', async ({ api, visit }) => {
		const { url } = await api.board();
		const page = await visit(url, await api.member('Ada'));
		const spot = await under(page);
		const kept = page.locator('.bnote:not([data-note^="tmp"])');
		for (let i = 0; i < 3; i++) {
			await note(page, spot.x + i * 260, spot.y, `Nota ${i}`);
			await expect(kept).toHaveCount(i + 1);
		}
		await kept.nth(0).click();
		await kept.nth(1).click({ modifiers: ['Shift'] });
		await kept.nth(2).click({ modifiers: ['Shift'] });
		await page.keyboard.press('Delete');
		await expect(kept).toHaveCount(0);
		// The first note comes back, then a limit is reached.
		let answered = 0;
		await page.route('**/marks/*', async (route) => {
			if (route.request().method() === 'PATCH' && ++answered === 2) {
				return route.fulfill({ status: 429, json: { error: 'too many requests' } });
			}
			return route.continue();
		});
		await page.keyboard.press('ControlOrMeta+z');
		await expect(page.locator('.btoast').first()).toBeVisible();
		await expect(kept).toHaveCount(1);
		await page.keyboard.press('ControlOrMeta+z');
		await expect(kept).toHaveCount(3);
		await page.reload();
		await expect(kept).toHaveCount(3);
	});

	test('shows what the server has when only the first of two moves fails', async ({
		api,
		visit,
	}) => {
		const { url, board } = await api.board();
		const page = await visit(url, await api.member('Ada'));
		await page.route(
			'**/ops',
			async (route) => {
				await new Promise((r) => setTimeout(r, 1500));
				await route.fulfill({ status: 503, json: { error: 'try later' } });
			},
			{ times: 1 },
		);
		const one = await middle(page, `${frame('home')} .grab`);
		await drag(page, one, { x: one.x, y: one.y + 60 });
		const two = await middle(page, `${frame('home')} .grab`);
		await drag(page, two, { x: two.x, y: two.y + 60 });
		const y = (await at(page, frame('home'))).y;
		const retry = page.getByRole('button', { name: 'Riprova' });
		await expect(retry).toBeVisible();
		const onServer = async () => (await api.layout(board)).frames.find((f) => f.id === 'home')!.y;
		await expect.poll(onServer).toBe(y);
		await expect.poll(async () => (await at(page, frame('home'))).y).toBe(y);
		// The first move is older than what is there: sending it again would undo the second.
		await retry.click();
		await expect(page.getByText(/nel frattempo è cambiato/)).toBeVisible();
		expect(await onServer()).toBe(y);
	});

	test('comes back by itself after a request that failed', async ({ api, visit }) => {
		const { url, board } = await api.board();
		const page = await visit(url, await api.member('Ada'));
		await page.route('**/ops', (route) => route.abort(), { times: 1 });
		const from = await middle(page, `${frame('home')} .grab`);
		await drag(page, from, { x: from.x, y: from.y + 80 });
		await expect(page.locator('.bar .offline')).toBeVisible();
		// Its own button works at once, without waiting for the page to be online again.
		await page.getByRole('button', { name: 'Riprova' }).click();
		const y = (await at(page, frame('home'))).y;
		await expect
			.poll(async () => (await api.layout(board)).frames.find((f) => f.id === 'home')!.y)
			.toBe(y);
		await expect(page.locator('.bar .offline')).toBeHidden();
	});
});

test('keeps a move by the keyboard when the page closes at once', async ({ api, visit }) => {
	const { url, board } = await api.board();
	const page = await visit(url, await api.member('Ada'));
	const before = (await api.layout(board)).frames.find((f) => f.id === 'home')!;
	await page.locator(`${frame('home')} .grab`).click();
	await page.keyboard.press('Shift+ArrowDown');
	await page.goto('about:blank');
	await expect
		.poll(async () => (await api.layout(board)).frames.find((f) => f.id === 'home')!.y)
		.toBe(before.y + 40);
});

test('catches up when the live connection drops', async ({ api, visit }) => {
	const { url, board } = await api.board();
	const page = await visit(url, await api.member('Ada'));
	let drop = () => {};
	await page.routeWebSocket(`**/_c/${board}/live`, (ws) => {
		ws.connectToServer();
		drop = () => ws.close();
	});
	await page.reload();
	await expect(page.locator(frame('home'))).toBeVisible();
	await page.waitForTimeout(500);
	const before = await api.layout(board);
	const home = before.frames.find((f) => f.id === 'home')!;
	drop();
	await api.call('POST', `/boards/${board}/ops`, {
		ops: [{ op: 'move_frame', id: 'home', x: home.x, y: home.y + 400 }],
	});
	await expect.poll(async () => (await at(page, frame('home'))).y).toBe(home.y + 400);
});

test('keeps what is being written while others work and threads close', async ({ api, visit }) => {
	const { url, board } = await api.board();
	const page = await visit(url, await api.member('Ada'));
	const thread = page.locator('.bthread');
	await page.locator(`${frame('home')} .grab`).click();
	await page.locator('.ctx').getByRole('button', { name: 'Commenta' }).click();
	await thread.locator('.foot textarea').fill('Primo');
	await thread.locator('.foot .btn.primary').click();
	await expect(thread).toContainText('#1');

	// A page is selected, a message is being changed, someone else moves something.
	await thread.getByRole('button', { name: 'Modifica' }).click();
	const field = thread.locator('.edit textarea');
	await expect(field).toBeFocused();
	const plans = (await api.layout(board)).frames.find((f) => f.id === 'plans')!;
	await api.call('POST', `/boards/${board}/ops`, {
		ops: [{ op: 'move_frame', id: 'plans', x: plans.x, y: plans.y + 200 }],
	});
	await expect.poll(async () => (await at(page, frame('plans'))).y).toBe(plans.y + 200);
	await expect(field).toBeFocused();
	await page.keyboard.press('End');
	await page.keyboard.type(' pensiero');
	await page.keyboard.press('ControlOrMeta+Enter');
	await expect(thread.locator('.msg')).toContainText('Primo pensiero');

	// A click beside the thread closes it; the answer begun is there when it opens again.
	await thread.locator('.foot textarea').fill('Rispondo tra poco');
	const spot = await under(page);
	await page.mouse.click(spot.x, spot.y + 40);
	await expect(thread).toBeHidden();
	await page.locator('.bpin').click();
	await expect(thread.locator('.foot textarea')).toHaveValue('Rispondo tra poco');
});

test('adds the shard found by the search, not the one before it', async ({ api, visit }) => {
	const { url, board } = await api.board();
	const label = `pricing-${Date.now()}`;
	const page = await visit(url, await api.member('Ada'));
	const id = await api.shard(label);
	await page.getByRole('button', { name: 'Pagina', exact: true }).click();
	const dialog = page.locator('dialog.bdlg');
	await dialog.getByRole('searchbox').fill(label);
	await expect(dialog.getByRole('option', { selected: true })).toContainText(label);
	await page.keyboard.press('Enter');
	await expect(page.locator('.frm')).toHaveCount(3);
	await expect
		.poll(async () =>
			(await api.call<{ frames: { shard: string }[] }>('GET', `/boards/${board}`)).frames.map(
				(f) => f.shard,
			),
		)
		.toContain(id);
});

test('leaves a page far from the hand out of the section of the one dragged', async ({
	api,
	visit,
}) => {
	const { url, board, shard } = await api.board();
	await api.call('POST', `/boards/${board}/ops`, {
		ops: [{ op: 'add_frame', id: 'far', shard, width: 390, height: 700, x: 200, y: 2600 }],
	});
	const page = await visit(url, await api.member('Ada'));
	await page.locator(`${frame('far')} .grab`).click();
	await page.locator(`${frame('home')} .grab`).click({ modifiers: ['Shift'] });
	const from = await middle(page, `${frame('home')} .grab`);
	await drag(page, from, { x: from.x + 20, y: from.y + 10 });
	await expect
		.poll(async () => (await api.layout(board)).frames.find((f) => f.id === 'far')!.x)
		.not.toBe(200);
	const frames = (await api.layout(board)).frames;
	expect(frames.find((f) => f.id === 'far')!.section).toBeNull();
	expect(frames.find((f) => f.id === 'home')!.section).not.toBeNull();
});
