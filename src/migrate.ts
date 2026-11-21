// One-off migration of the mocks stored before this release. A manifest written before versions
// existed lists `entry` and `files` at the top level and keeps its files under `m/<id>/<path>`:
// it becomes version 1 under `m/<id>/1/<path>`. Every manifest without a subdomain label gets one.
// Idempotent: what is already done is left alone, so the call can be repeated after a partial run.

import { type Manifest, putManifest } from './mocks';
import { claimLabel } from './origins';

interface LegacyManifest extends Omit<Manifest, 'versions' | 'subdomain'> {
	entry: string;
	files: string[];
}

/** What a migration run did to each manifest. */
export interface MigrationReport {
	migrated: string[];
	labelled: string[];
	skipped: { id: string; reason: string }[];
}

/** Moves every legacy mock to version 1, labels every mock, and reports what it did. */
export async function migrateToVersions(
	bucket: R2Bucket,
	db: D1Database,
): Promise<MigrationReport> {
	const report: MigrationReport = { migrated: [], labelled: [], skipped: [] };
	let cursor: string | undefined;
	do {
		const page = await bucket.list({ prefix: '_meta/', cursor });
		for (const o of page.objects) {
			const obj = await bucket.get(o.key);
			if (!obj) continue;
			const m = (await obj.json()) as Manifest | LegacyManifest;
			if ('versions' in m) {
				if (!m.subdomain) {
					await putManifest(bucket, { ...m, subdomain: await claimLabel(db, m.id) });
					report.labelled.push(m.id);
				}
				continue;
			}
			// `m/<id>/1/x` is both the new key of `x` and the old key of `1/x`: copying one would
			// overwrite the other, and deleting the old key would delete the new copy.
			if (m.files.some((p) => /^\d+\//.test(p))) {
				report.skipped.push({ id: m.id, reason: 'a top-level folder named with digits' });
				continue;
			}
			await migrateOne(bucket, m, await claimLabel(db, m.id));
			report.migrated.push(m.id);
		}
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	return report;
}

// Same order as a push: the files first, then the manifest that points at them, and only then
// the old keys, so the mock is served at every step.
async function migrateOne(
	bucket: R2Bucket,
	legacy: LegacyManifest,
	subdomain: string,
): Promise<void> {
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
		subdomain,
		versions: [{ n: 1, entry, files: present, createdAt: legacy.updatedAt }],
	};
	await putManifest(bucket, manifest);
	const old = present.map((p) => `m/${legacy.id}/${p}`);
	for (let i = 0; i < old.length; i += 1000) await bucket.delete(old.slice(i, i + 1000));
}
