# Roadmap

## Current state

Deployed and in daily use: uploads of files and folders, a stable link across pushes, expiry,
soft delete and purge, extra files with `--with`. Built, not yet deployed: versions, comments
with personal links.

## Next

- [ ] Deploy versions and comments: create the D1 database, `make deploy`, then
      `POST /_api/migrate-versions` once and drop the endpoint in the next commit.

- [ ] Periodic cleanup (Cron Trigger) of the files of mocks removed or expired more than N days
      ago, once R2 storage starts to matter.
- [ ] Suggest `mock push` from the agent skill that writes mocks, when a mock has to be shared.
