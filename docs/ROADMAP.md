# Roadmap

## Current state

Deployed and in daily use: uploads of files and folders, a stable link across pushes, expiry,
soft delete and purge, extra files with `--with`.

## Next

- [ ] Periodic cleanup (Cron Trigger) of the files of mocks removed or expired more than N days
      ago, once R2 storage starts to matter.
- [ ] Suggest `mock push` from the agent skill that writes mocks, when a mock has to be shared.
