// One-off migration to versioned storage: a manifest written before versions existed lists
// `entry` and `files` at the top level and keeps its files under `m/<id>/<path>`. Each one
// becomes version 1 under `m/<id>/1/<path>`. Idempotent: a manifest that already has versions
// is left alone, so the call can be repeated after a partial run.

import { type Manifest, putManifest } from './mocks';

interface LegacyManifest extends Omit<Manifest, 'versions'> {
	entry: string;
	files: string[];
}

/** What a migration run did to each manifest. */
export interface MigrationReport {
	migrated: string[];
	skipped: { id: string; reason: string }[];
}

/** Moves every legacy mock to version 1 and reports which ones it moved or left alone. */
export async function migrateToVersions(bucket: R2Bucket): Promise<MigrationReport> {
	const report: MigrationReport = { migrated: [], skipped: [] };
	let cursor: string | undefined;
	do {
		const page = await bucket.list({ prefix: '_meta/', cursor });
		for (const o of page.objects) {
			const obj = await bucket.get(o.key);
			if (!obj) continue;
			const m = (await obj.json()) as Manifest | LegacyManifest;
			if ('versions' in m) continue;
			// `m/<id>/1/x` is both the new key of `x` and the old key of `1/x`: copying one would
			// overwrite the other, and deleting the old key would delete the new copy.
			if (m.files.some((p) => /^\d+\//.test(p))) {
				report.skipped.push({ id: m.id, reason: 'a top-level folder named with digits' });
				continue;
			}
			await migrateOne(bucket, m);
			report.migrated.push(m.id);
		}
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	return report;
}

// Same order as a push: the files first, then the manifest that points at them, and only then
// the old keys, so the mock is served at every step.
async function migrateOne(bucket: R2Bucket, legacy: LegacyManifest): Promise<void> {
	const present: string[] = [];
	for (const path of legacy.files) {
		const obj = await bucket.get(`m/${legacy.id}/${path}`);
		if (!obj) continue;
		await bucket.put(`m/${legacy.id}/1/${path}`, obj.body, { httpMetadata: obj.httpMetadata });
		present.push(path);
	}
	const { entry, files: _files, ...rest } = legacy;
	const manifest: Manifest = {
		...rest,
		versions: [{ n: 1, entry, files: present, createdAt: legacy.updatedAt }],
	};
	await putManifest(bucket, manifest);
	const old = present.map((p) => `m/${legacy.id}/${p}`);
	for (let i = 0; i < old.length; i += 1000) await bucket.delete(old.slice(i, i + 1000));
}
