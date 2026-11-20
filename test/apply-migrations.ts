// Brings the test database to the schema of `migrations/` before the tests run.

import { applyD1Migrations, env } from 'cloudflare:test';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
