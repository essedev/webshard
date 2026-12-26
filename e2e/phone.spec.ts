// The board on a phone, with Safari's engine and a finger: nothing wider than the screen, nothing
// too small to touch, and the same work by tapping.
import type { Page } from '@playwright/test';
import { expect, test } from './board';

/** The controls in view smaller than a finger, each with its size. */
const small = (page: Page) =>
	page.locator('.chrome button, .chrome a, .chrome input, .chrome textarea').evaluateAll((els) =>
		els
			.map((e) => ({ e, r: e.getBoundingClientRect() }))
			.filter(({ r }) => r.width > 0 && r.height > 0)
			.filter(({ e, r }) => (e as HTMLInputElement).type !== 'checkbox' && r.height < 40)
			.map(
				({ e, r }) => `${e.className || e.tagName} ${Math.round(r.width)}x${Math.round(r.height)}`,
			),
	);
const fits = (page: Page) =>
	page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('fits the screen, with controls a finger can hit', async ({ api, visit }) => {
	const { url } = await api.board();
	const page = await visit(url, await api.member('Ada'));
	await expect(page.locator('nav.tools')).toBeVisible();
	expect(await fits(page)).toBe(true);
	expect(await small(page)).toEqual([]);

	await page.getByRole('button', { name: 'Altre azioni' }).tap();
	await expect(page.locator('.bmenu')).toBeVisible();
	expect(await small(page)).toEqual([]);
	await page.getByRole('menuitem', { name: 'Ordine di lettura' }).tap();
	await expect(page.locator('dialog.bdlg')).toBeVisible();
	expect(await fits(page)).toBe(true);
	expect(await small(page)).toEqual([]);
});

test('leaves a note and a comment by tapping', async ({ api, visit }) => {
	const { url } = await api.board();
	const page = await visit(url, await api.member('Ada'));
	const box = (await page.locator('.frm[data-frame="home"]').boundingBox())!;
	const tools = page.locator('nav.tools');
	await tools.getByRole('button', { name: 'Nota' }).tap();
	await page.touchscreen.tap(box.x + 40, box.y + box.height + 60);
	await page.locator('.sheet textarea, .nfield').first().fill('Dal telefono');
	await page.locator('.bar').tap({ position: { x: 60, y: 10 } });
	await expect(page.locator('.bnote', { hasText: 'Dal telefono' })).toBeVisible();

	await tools.getByRole('button', { name: 'Commento' }).tap();
	await page.touchscreen.tap(box.x + 40, box.y - 60);
	const thread = page.locator('.bthread');
	await thread.locator('textarea').fill('Più spazio');
	await thread.locator('.foot .btn.primary').tap();
	await expect(page.locator('.bpin')).toHaveCount(1);
	expect(await fits(page)).toBe(true);
});
