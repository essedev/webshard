import { defineConfig, devices } from '@playwright/test';

// The board in a real browser, against a Worker of its own: port, data and token apart from
// `make dev`, and data thrown away at every run, so the tests never touch what is being worked on.
const PORT = 4631;
const DATA = '.wrangler/e2e';

export default defineConfig({
	testDir: 'e2e',
	outputDir: '.wrangler/e2e-results',
	fullyParallel: true,
	workers: 3,
	timeout: 30_000,
	expect: { timeout: 5_000 },
	reporter: 'list',
	use: { baseURL: `http://localhost:${PORT}`, locale: 'it-IT', trace: 'retain-on-failure' },
	projects: [
		{
			name: 'desktop',
			testIgnore: /phone/,
			use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
		},
		// Safari's engine at an iPhone's size, with touch: the closest thing to the phone in hand.
		{ name: 'phone', testMatch: /phone/, use: { ...devices['iPhone 15'] } },
	],
	webServer: {
		command: [
			`rm -rf ${DATA}`,
			`pnpm exec wrangler d1 migrations apply webshard --local --persist-to ${DATA}`,
			`pnpm exec wrangler dev --port ${PORT} --inspector-port 9331 --persist-to ${DATA}` +
				' --infer-origin-from-routes=false --show-interactive-dev-session=false' +
				' --env-file e2e/worker.vars',
		].join(' && '),
		url: `http://localhost:${PORT}/`,
		reuseExistingServer: false,
		timeout: 60_000,
	},
});
