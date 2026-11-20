# mockbox - Instructions for Claude

Public repository: code, comments, docs and commits in English; README.md is mirrored in README.it.md in the same commit.

## What it is

A Cloudflare Worker that serves HTML mocks at `<host>/<id>/` (a 128-bit random id, the link is the
only secret) and the `mock` CLI that uploads and manages them. Trunk-based on `main`.

## Map

- `src/index.ts`: public serving, privacy headers, the same 404 for everything that is not served.
- `src/api.ts`: `/_api/mocks` behind a bearer token (POST, PUT, PATCH, DELETE).
- `src/mocks.ts`: the R2 layout (one folder per version), ids, path validation, content types.
- `src/review.ts` and `src/comments.ts`: the public `/_c/` routes and the D1 side of comments
  and personal links (`migrations/`, `docs/DATABASE_SCHEMA.md`).
- `src/http.ts`: public headers, the one 404, JSON errors.
- `assets/overlay.js`: the comments overlay, plain JavaScript run in the reviewer's browser.
- `cli/mock.ts` and `cli/lib.ts`: the CLI; `lib.ts` stays free of filesystem access so it is testable.

## Commands

`make help` lists them. `make dev` (Worker on :4630), `make check` (format, prose language,
typecheck, tests), `make deploy` (runs `check` first), `make logs`.

## Gotchas

- Workers and R2 APIs change: before using a new one, read the current docs
  (developers.cloudflare.com) or the MCP server `https://docs.mcp.cloudflare.com/mcp`.
- After a change to `wrangler.jsonc` run `make types`: `worker-configuration.d.ts` is generated.
- A schema change is a new file in `migrations/`, never an edit to an applied one; `make deploy`
  applies migrations before the Worker goes out.
- The CLI runs on Node's type stripping: no `enum`, no parameter properties, imports with the
  `.ts` extension (enforced by `erasableSyntaxOnly` in `cli/tsconfig.json`).
- Under `wrangler dev`, `request.url` carries the production route as its host: the links the API
  returns point to the deployed host even locally. To try one, use `http://localhost:4630/<id>/`.
- The manifest decides what is served: a file in R2 without a live manifest, or outside the
  versions it lists, never goes out. That is why `writeVersion` writes the files first, then the
  manifest; a push never deletes files, only `rm --purge` does.
- The token is never printed: it reaches `wrangler secret put` and `mock login` through stdin.
- The CLI has no default host on purpose: a token must never go to a server nobody chose.
