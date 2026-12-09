import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// The D1 migrations, applied to the test database by test/apply-migrations.ts.
const migrations = await readD1Migrations('./migrations');

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: './wrangler.jsonc' },
			miniflare: {
				bindings: {
					UPLOAD_TOKEN: 'test-token',
					APP_ORIGIN: 'https://webshard.esse.dev',
					CONTENT_ORIGIN: 'https://{label}-webshard.esse.dev',
					TEST_MIGRATIONS: migrations,
				},
			},
		}),
	],
	test: { include: ['test/**/*.spec.ts'], setupFiles: ['./test/apply-migrations.ts'] },
});
