// Someone given only the link of a board: what they can open, say and leave, and what they are
// never shown. A shard's own link is not theirs to have.
import { APP, expect, test } from './board';

const frame = (id: string) => `.frm[data-frame="${id}"]`;

test('opens the pages at the addresses of the board', async ({ api, visit }) => {
	const { url, board, shard } = await api.board();
	const page = await visit(url);
	const asked: string[] = [];
	page.on('request', (r) => asked.push(r.url()));
	await page.reload();
	const inside = page.frameLocator(`${frame('home')} iframe`);
	await expect(inside.frameLocator('iframe').getByText('Caffè ogni mese')).toBeVisible();
	expect(asked.some((u) => u.includes(`${board}~home`))).toBe(true);
	expect(asked.filter((u) => u.includes(shard))).toEqual([]);
	expect(await page.content()).not.toContain(shard);
});

test('has the pen and the comments, not the layout', async ({ api, visit }) => {
	const { url, board } = await api.board();
	const page = await visit(url);
	await expect(page.locator('nav.tools')).toBeVisible();
	await expect(page.locator('nav.tools').getByRole('button', { name: 'Pagina' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Altre azioni' }).click();
	await expect(page.locator('.bmenu')).toBeVisible();
	await expect(page.locator('.bmenu')).not.toContainText('Nuova sezione');
	await expect(page.locator('.bmenu')).not.toContainText('Cronologia');
	await page.keyboard.press('Escape');

	const before = await api.layout(board);
	const box = (await page.locator(`${frame('home')} .grab`).boundingBox())!;
	await page.mouse.move(box.x + 20, box.y + 5);
	await page.mouse.down();
	await page.mouse.move(box.x + 20, box.y + 90, { steps: 5 });
	await page.mouse.up();
	await page.waitForTimeout(400);
	expect((await api.layout(board)).frames).toEqual(before.frames);
});

test('says their name once, then leaves notes', async ({ api, visit }) => {
	const { url } = await api.board();
	const page = await visit(url);
	const box = (await page.locator(frame('home')).boundingBox())!;
	const spot = { x: box.x + 60, y: box.y + box.height + 50 };
	await page.keyboard.press('n');
	await page.mouse.click(spot.x, spot.y);
	const dialog = page.locator('dialog.bdlg');
	await dialog.getByRole('textbox').fill('Giulia');
	await page.keyboard.press('Enter');
	await page.locator('.nfield').fill('Mi piace');
	await page.keyboard.press('Escape');
	await expect(page.locator('.bnote', { hasText: 'Mi piace' })).toContainText('Giulia');

	await page.keyboard.press('n');
	await page.mouse.click(spot.x + 350, spot.y);
	await expect(page.locator('.nfield')).toBeVisible();
	await expect(dialog).toBeHidden();
});

test('follows a link from a page to the next one on the board', async ({ api, visit }) => {
	const { url } = await api.board();
	const page = await visit(url);
	await page.locator(`${frame('home')} .shield`).click();
	await page.waitForTimeout(500);
	if (await page.locator('.inuse').isHidden()) {
		await page.locator(`${frame('home')} .shield`).click();
	}
	await expect(page.locator('.inuse')).toBeVisible();
	await page
		.frameLocator(`${frame('home')} iframe`)
		.frameLocator('iframe')
		.getByRole('link', { name: 'Scegli' })
		.click();
	// The board moves to the page that shows it, instead of loading it twice.
	await expect(page.locator(frame('plans'))).toHaveClass(/using/);
	await expect(page.locator(`${frame('home')} iframe`)).toHaveAttribute('src', /~home/);
});

test('is known by the name of a personal link, until it is revoked', async ({ api, visit }) => {
	const { board } = await api.board();
	const guest = await api.call<{ id: string; url: string }>('POST', `/boards/${board}/reviewers`, {
		name: 'Cliente Rossi',
	});
	const page = await visit(guest.url);
	await expect(page).not.toHaveURL(/#r=/);
	const box = (await page.locator(frame('home')).boundingBox())!;
	await page.keyboard.press('n');
	await page.mouse.click(box.x + 60, box.y + box.height + 50);
	await page.locator('.nfield').fill('Approvato');
	await page.keyboard.press('Escape');
	await expect(page.locator('.bnote', { hasText: 'Approvato' })).toContainText('Cliente Rossi');

	await page.waitForTimeout(300);
	await api.call('DELETE', `/boards/${board}/reviewers/${guest.id}`);
	await page.reload();
	await expect(page.locator('.bnote', { hasText: 'Approvato' })).toBeVisible();
	await expect(page.locator('nav.tools').getByRole('button', { name: 'Nota' })).toBeDisabled();
});

test('comments inside a page, also when a new version comes out meanwhile', async ({
	api,
	visit,
}) => {
	const { url, shard } = await api.board();
	const page = await visit(url);
	const shield = page.locator(`${frame('home')} .shield`);
	const inside = page.frameLocator(`${frame('home')} iframe`);
	await expect(inside.frameLocator('iframe').getByText('Caffè ogni mese')).toBeVisible();
	await shield.click();
	await page.waitForTimeout(500);
	if (await page.locator('.inuse').isHidden()) await shield.click();
	await expect(page.locator('.inuse')).toBeVisible();
	await inside.getByRole('button', { name: 'Commenta', exact: true }).click();
	await inside.frameLocator('iframe').getByText('Caffè ogni mese').click();
	await inside.getByRole('textbox', { name: /nome/i }).fill('Giulia');
	const text = inside.locator('textarea');
	await text.fill('Titolo da accorciare');

	await api.shard('caffe', shard);
	await page.waitForTimeout(800);
	await expect(text).toHaveValue('Titolo da accorciare');
	await inside.getByRole('button', { name: 'Invia' }).click();
	// Sent on the version it was written on, then the frame moves on to the new one.
	await expect
		.poll(async () => {
			const { comments } = await api.call<{ comments: { version: number; body: string }[] }>(
				'GET',
				`/mocks/${shard}/comments`,
			);
			return comments.map((c) => `v${c.version} ${c.body}`);
		})
		.toEqual(['v1 Titolo da accorciare']);
});

test('sees the new version of a page as it is pushed', async ({ api, visit }) => {
	const { url, shard } = await api.board();
	const page = await visit(url);
	const inside = page.frameLocator(`${frame('home')} iframe`);
	await expect(inside.locator('.version')).toContainText('v1');
	await api.shard('caffe', shard);
	await expect(inside.locator('.version')).toContainText('v2');
	await expect(inside.frameLocator('iframe').getByText('Caffè ogni mese')).toBeVisible();
});

test('finishes an answer in someone else’s thread when a new version comes out', async ({
	api,
	visit,
}) => {
	const { url, shard } = await api.board();
	const key = await api.member('Ada');
	const made = await fetch(`${APP}/_c/${shard}/comments`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'X-Webshard-Key': key },
		body: JSON.stringify({
			version: 1,
			page: 'index.html',
			anchor: { selector: 'h1', x: 0.5, y: 0.5 },
			body: 'Che ne dite?',
		}),
	});
	expect(made.status, await made.clone().text()).toBe(201);
	const page = await visit(url);
	const inside = page.frameLocator(`${frame('home')} iframe`);
	const shield = page.locator(`${frame('home')} .shield`);
	await expect(inside.frameLocator('iframe').getByText('Caffè ogni mese')).toBeVisible();
	await shield.click();
	await page.waitForTimeout(500);
	if (await page.locator('.inuse').isHidden()) await shield.click();
	await expect(page.locator('.inuse')).toBeVisible();
	await inside.frameLocator('iframe').locator('.pin').first().click();
	await inside.getByRole('textbox', { name: /nome/i }).fill('Giulia');
	const answer = inside.locator('.popover textarea');
	await answer.fill('Più corto');

	await api.shard('caffe', shard);
	await page.waitForTimeout(800);
	await expect(answer).toHaveValue('Più corto');
	await answer.press('ControlOrMeta+Enter');
	await expect
		.poll(async () => {
			const { comments } = await api.call<{ comments: { body: string }[] }>(
				'GET',
				`/mocks/${shard}/comments`,
			);
			return JSON.stringify(comments);
		})
		.toContain('Più corto');
	await expect(inside.locator('.version')).toContainText('v2');
});

test.describe('when the page on show is gone from the new version', () => {
	test.use({ provoked: /Failed to load resource.*404/ });

	test('goes back to the page the shard opens on', async ({ api, visit }) => {
		const { url, shard } = await api.board();
		const page = await visit(url);
		const plans = page.frameLocator(`${frame('plans')} iframe`);
		await expect(plans.frameLocator('iframe').getByText('Scegli il piano')).toBeVisible();
		await api.shard('caffe', shard, ['index.html']);
		await expect(plans.locator('.version')).toContainText('v2');
		await expect(plans.frameLocator('iframe').getByText('Caffè ogni mese')).toBeVisible();
	});
});

test('learns of a version pushed while the live connection was still opening', async ({
	api,
	visit,
}) => {
	const { url, shard } = await api.board();
	const page = await visit(url);
	let connect = () => {};
	const held = new Promise<void>((r) => (connect = r));
	await page.routeWebSocket(/~home\/live/, async (ws) => {
		await held;
		ws.connectToServer();
	});
	await page.reload();
	const inside = page.frameLocator(`${frame('home')} iframe`);
	await expect(inside.locator('.version')).toContainText('v1');
	await api.shard('caffe', shard);
	await page.waitForTimeout(300);
	connect();
	await expect(inside.locator('.version')).toContainText('v2');
});
