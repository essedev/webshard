// A member of the team works on a board: the layout, the notes and drawings, the comments, and
// the way back from each. What the page shows is checked against what the Worker kept.
import type { Page } from '@playwright/test';
import { type Api, drag, expect, middle, test } from './board';

const frame = (id: string) => `.frm[data-frame="${id}"]`;
const button = (page: Page, name: string | RegExp) =>
	page.getByRole('button', { name, exact: typeof name === 'string' });

async function open(api: Api, visit: (url: string, key?: string) => Promise<Page>, layout = {}) {
	const made = await api.board(layout);
	const key = await api.member('Ada');
	const page = await visit(made.url, key);
	await expect(page.locator('nav.tools')).toBeVisible();
	const at = async (id: string) =>
		(await api.layout(made.board)).frames.find((f) => f.id === id) ?? null;
	return { ...made, key, page, at };
}

/** Opens the menu of the bar and picks an action. */
async function pick(page: Page, label: string) {
	await button(page, 'Altre azioni').click();
	await page.locator('.bmenu').getByRole('menuitem', { name: label }).click();
}

/** A free spot of the plane, under the pages. */
async function empty(page: Page) {
	const boxes = await page.locator('.frm').evaluateAll((els) =>
		els.map((e) => {
			const r = e.getBoundingClientRect();
			return { left: r.left, bottom: r.bottom };
		}),
	);
	return {
		x: Math.min(...boxes.map((b) => b.left)) + 60,
		y: Math.max(...boxes.map((b) => b.bottom)) + 50,
	};
}

test('moves a page, undoes it and does it again', async ({ api, visit }) => {
	const { page, at } = await open(api, visit);
	const before = (await at('home'))!;
	const from = await middle(page, `${frame('home')} .grab`);
	await drag(page, from, { x: from.x + 40, y: from.y + 120 });
	await expect.poll(async () => (await at('home'))!.y).toBeGreaterThan(before.y);
	const moved = (await at('home'))!;

	await button(page, 'Annulla').click();
	await expect.poll(async () => (await at('home'))!.y).toBe(before.y);
	await button(page, 'Ripeti').click();
	await expect.poll(async () => (await at('home'))!.y).toBe(moved.y);
});

test('resizes a page by its corner and to a named size', async ({ api, visit }) => {
	const { page, at } = await open(api, visit);
	await page.locator(`${frame('plans')} .grab`).click();
	const from = await middle(page, `${frame('plans')} .handle`);
	await drag(page, from, { x: from.x - 80, y: from.y - 30 });
	await expect.poll(async () => (await at('plans'))!.w).toBeLessThan(1000);

	await page
		.locator('.ctx')
		.getByRole('button', { name: /^Telefono/ })
		.click();
	await expect.poll(async () => (await at('plans'))!.w).toBe(390);
});

test('adds a page from a shard, renames it and removes it', async ({ api, visit }) => {
	const { page, board } = await open(api, visit);
	await button(page, 'Pagina').click();
	const dialog = page.locator('dialog.bdlg');
	await dialog.getByRole('option').first().click();
	await dialog.getByRole('button', { name: 'plans.html' }).click();
	await dialog.getByRole('button', { name: /^Telefono/ }).click();
	await dialog.getByRole('button', { name: 'Aggiungi', exact: true }).click();
	await expect(page.locator('.frm')).toHaveCount(3);
	await expect.poll(async () => (await api.layout(board)).frames.length).toBe(3);

	await page.locator('.ctx').getByRole('button', { name: 'Altro sulla pagina' }).click();
	await page.getByRole('menuitem', { name: 'Rinomina' }).click();
	await dialog.getByRole('textbox').fill('Piani da telefono');
	await page.keyboard.press('Enter');
	await expect(page.locator('.ftitle', { hasText: 'Piani da telefono' })).toBeVisible();

	await page.locator('.ctx').getByRole('button', { name: 'Elimina' }).click();
	await expect(page.locator('.frm')).toHaveCount(2);
	await expect.poll(async () => (await api.layout(board)).frames.length).toBe(2);
});

test('makes a section and drags a page into it', async ({ api, visit }) => {
	const { page, board, at } = await open(api, visit);
	await pick(page, 'Nuova sezione');
	await page.locator('dialog.bdlg').getByRole('textbox').fill('Da telefono');
	await page.keyboard.press('Enter');
	await expect.poll(async () => (await api.layout(board)).sections.length).toBe(2);
	const made = (await api.layout(board)).sections.find((s) => s.title === 'Da telefono')!;

	await button(page, 'Adatta').click();
	const target = page.locator(`[data-section="${made.id}"]`).first();
	await expect(target).toBeInViewport();
	await page.waitForTimeout(400);
	const from = await middle(page, `${frame('home')} .grab`);
	const box = (await target.boundingBox())!;
	await drag(page, from, { x: box.x + box.width / 2, y: box.y + box.height / 3 });
	await expect.poll(async () => (await at('home'))!.section).toBe(made.id);
});

test('sets the reading order, and Play follows it', async ({ api, visit }) => {
	const { page, board } = await open(api, visit, { order: [] });
	await pick(page, 'Ordine di lettura');
	const dialog = page.locator('dialog.bdlg');
	await dialog.getByRole('button', { name: 'Come sono disposte' }).click();
	await expect(dialog.locator('[data-frame-row]').first()).toHaveAttribute(
		'data-frame-row',
		'home',
	);
	await dialog.locator('[data-frame-row="home"] [data-act="down"]').click();
	await dialog.getByRole('button', { name: 'Salva' }).click();
	await expect.poll(async () => (await api.layout(board)).order).toEqual(['plans', 'home']);
	await expect(page.locator(`${frame('plans')} .step`)).toHaveText('1');

	await button(page, 'Riproduci').click();
	await expect(page.locator(`${frame('plans')} .step`)).toHaveClass(/on/);
	await page.keyboard.press('Escape');
	await expect(button(page, 'Riproduci')).toBeVisible();
});

test('leaves a note, a stroke and an arrow, and they are there after a reload', async ({
	api,
	visit,
}) => {
	const { page } = await open(api, visit);
	const spot = await empty(page);
	await page.keyboard.press('n');
	await page.mouse.click(spot.x, spot.y);
	await page.locator('.nfield').fill('Prezzo in evidenza?');
	await page.keyboard.press('Escape');
	await expect(page.locator('.bnote', { hasText: 'Prezzo in evidenza?' })).toBeVisible();

	await page.keyboard.press('p');
	await drag(page, { x: spot.x + 300, y: spot.y }, { x: spot.x + 420, y: spot.y + 40 });
	await expect(page.locator('.mkb')).toHaveCount(1);
	await page.keyboard.press('a');
	await drag(page, { x: spot.x + 500, y: spot.y }, { x: spot.x + 640, y: spot.y + 40 });
	await expect(page.locator('.mkb')).toHaveCount(2);

	await page.waitForTimeout(500);
	await page.reload();
	await expect(page.locator('.bnote', { hasText: 'Prezzo in evidenza?' })).toBeVisible();
	await expect(page.locator('.mkb')).toHaveCount(2);
});

test('comments on a page and on a drawing, and resolves', async ({ api, visit }) => {
	const { page } = await open(api, visit);
	const thread = page.locator('.bthread');
	await page.locator(`${frame('home')} .grab`).click();
	await page.locator('.ctx').getByRole('button', { name: 'Commenta' }).click();
	await thread.locator('textarea').fill('Il titolo è lungo');
	await thread.locator('.foot .btn.primary').click();
	await expect(page.locator('.bpin')).toHaveCount(1);

	// A pin is a number to read: white on the accent, never white on nothing.
	const pin = page.locator('.bpin');
	await expect(pin).toHaveCSS('color', 'rgb(255, 255, 255)');
	await expect(pin).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await expect(pin).not.toHaveCSS('background-color', 'rgb(255, 255, 255)');
	await expect(thread).toContainText('#1');
	await page.keyboard.press('Escape');
	await expect(thread).toBeHidden();

	const spot = await empty(page);
	await page.keyboard.press('p');
	await drag(page, { x: spot.x + 300, y: spot.y }, { x: spot.x + 420, y: spot.y + 40 });
	await expect(page.locator('.mkb')).toHaveCount(1);
	await page.locator('.invite').click();
	await thread.locator('textarea').fill('Qui serve aria');
	await thread.locator('.foot .btn.primary').click();
	await expect(page.locator('.bpin')).toHaveCount(2);

	await thread.getByRole('button', { name: 'Risolvi' }).click();
	await page.keyboard.press('Escape');
	await button(page, 'Commenti, 1 aperto').click();
	await expect(page.locator('.bside .item')).toHaveCount(2);
	await expect(page.locator('.bside .item.done')).toContainText('Qui serve aria');
});

test('looks at an earlier layout and restores it', async ({ api, visit }) => {
	const { page, board, at } = await open(api, visit);
	const before = (await at('home'))!;
	await api.call('POST', `/boards/${board}/ops`, {
		ops: [{ op: 'move_frame', id: 'home', x: before.x, y: before.y + 900 }],
	});
	await pick(page, 'Cronologia');
	await expect(page.locator('.bside .item.rev')).toHaveCount(2);
	await page.locator('.bside .item.rev').last().click();
	await expect(page.locator('.banner')).toBeVisible();
	await page.locator('.banner').getByRole('button', { name: 'Ripristina' }).click();
	await expect.poll(async () => (await at('home'))!.y).toBe(before.y);
	await expect(page.locator('.banner')).toBeHidden();
});

test('sees what someone else does, as they do it', async ({ api, visit }) => {
	const { page, url, at } = await open(api, visit);
	const other = await visit(url, await api.member('Bruno'));
	await expect(other.locator('nav.tools')).toBeVisible();
	const left = () =>
		other.locator(frame('home')).evaluate((e) => Number.parseFloat((e as HTMLElement).style.top));
	const before = await left();
	const from = await middle(page, `${frame('home')} .grab`);
	await drag(page, from, { x: from.x, y: from.y + 100 });
	await expect.poll(left).toBeGreaterThan(before);

	// An undo gives back only one's own move: the other's stays where they put it.
	const theirs = await middle(other, `${frame('plans')} .grab`);
	const plans = (await at('plans'))!;
	await drag(other, theirs, { x: theirs.x, y: theirs.y + 100 });
	await expect.poll(async () => (await at('plans'))!.y).toBeGreaterThan(plans.y);
	await button(page, 'Annulla').click();
	await expect.poll(left).toBe(before);
	expect((await at('plans'))!.y).toBeGreaterThan(plans.y);
});
