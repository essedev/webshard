# webshard - Instructions for Claude

Public repository: code, comments, docs and commits in English; README.md is mirrored in README.it.md in the same commit.

## What it is

A Cloudflare Worker that serves HTML mocks at `<host>/<id>/` (a 128-bit random id, the link is the
only secret) and the `shard` CLI that uploads and manages them. Trunk-based on `main`. It was called
mockbox with a `mock` CLI until 2026-12-08: in code, in the API and in the activity log a
published page is still a "mock", and the R2 bucket of the live install is still `mockbox`.
Everything a person reads (the management page, the CLI output, the READMEs) calls it a "shard".

## Map

- `src/index.ts`: dispatch by host (app origin or a mock's subdomain, `src/origins.ts`).
- `src/serve.ts`: the review page on the app origin, the mock's files with `frame.js` appended on
  its subdomain.
- `src/api.ts`: `/_api` behind the owner's token or a member's key: mocks, team, activity.
- `src/mocks.ts`: the R2 layout (a directory per version and proposal), the conditional manifest
  write (`mutate`), ids, path validation, content types.
- `src/proposals.ts`: proposals, merged onto the latest version on the server with `src/merge.ts`
  (the three-way merge the CLI uses too); `docs/features/PROPOSALS.md`.
- `src/boards.ts`: boards, several shard pages laid out on one plane at `/<id>/`: the layout, the
  team's, changed by operations, each one a revision; `src/marks.ts`: notes, strokes and arrows
  anyone with the link leaves on it, in D1; a board's threads are comments with its id.
  `assets/board.js` draws it, each frame the shard's review page embedded with `?embed=1`;
  a guest reaches a frame at `/<board>~<frame>/` (`frameScope`), never by the shard's id;
  `docs/features/BOARDS.md`.
- `src/mcp.ts` and `src/oauth.ts`: the MCP server at `/mcp` on the same functions as `/_api`, with
  a member key as bearer or OAuth for claude.ai (consent page `assets/authorize.js`).
- `src/review.ts` and `src/comments.ts`: the public `/_c/` routes and the D1 side of comments
  and personal links (`migrations/`, `docs/DATABASE_SCHEMA.md`).
- `src/team.ts`: members, their keys, one-time invites, the activity log; `src/crypto.ts`: key
  digests.
- `src/live.ts`: the Durable Object of each mock, which signals open review pages over WebSockets.
- `src/http.ts`: public headers, the one 404, JSON errors; `src/pages.ts`: the HTML of the 404
  and of the home page at the root, Italian or English by `Accept-Language`.
- `assets/app.js` and `app.css`: the management page at `/_app/`, on the same `/_api` as the CLI.
- `assets/review.js` and `review.css`: the review page (bar, threads, keys, API calls);
  `assets/frame.js`: inside the mock's frame (anchors, pins). Plain JavaScript, type checked by
  `tsconfig.assets.json`; they talk only through `postMessage`.
- `cli/shard.ts` and `cli/lib.ts`: the CLI; `lib.ts` stays free of filesystem access so it is testable.
- `skills/webshard/SKILL.md`: the review loop for an agent (push, read, apply, reply, resolve).
- `src/webhook.ts`: new comments to `WEBHOOK_URL`; optional secrets are typed in `src/env.d.ts`.

## Commands

`make help` lists them. `make dev` (Worker on :4630), `make check` (format, prose language,
typecheck, tests), `make e2e` (the board in a real browser, on a Worker of its own at :4631),
`make deploy` (runs `check`, `e2e` and the migrations first), `make logs`, `make skill` (links
`skills/webshard` for the agents installed on the machine).

## Gotchas

- Workers and R2 APIs change: before using a new one, read the current docs
  (developers.cloudflare.com) or the MCP server `https://docs.mcp.cloudflare.com/mcp`.
- After a change to `wrangler.jsonc` run `make types`: `worker-configuration.d.ts` is generated.
- A schema change is a new file in `migrations/`, never an edit to an applied one; `make deploy`
  applies migrations before the Worker goes out.
- The CLI runs on Node's type stripping: no `enum`, no parameter properties, imports with the
  `.ts` extension (enforced by `erasableSyntaxOnly` in `cli/tsconfig.json`).
- `wrangler dev` rewrites `request.url` to the production route unless started with
  `--infer-origin-from-routes=false`, as `make dev` does; without it every host looks like the
  apex and the subdomains never match. Locally the mocks run on `<label>.localhost:4630`
  (`.dev.vars`).
- The manifest decides what is served: a file in R2 without a live manifest, or outside the
  versions and proposals it lists, never goes out. Files go to a fresh directory first, then the
  manifest names them through `mutate`, which writes only over the manifest it read: never a
  plain `putManifest` on an existing shard. A push never deletes files, only `rm --purge` does.
- `src/merge.ts` has no imports and stays erasable syntax: the CLI imports it from `../src/`.
- The token is never printed: it reaches `wrangler secret put` and `shard login` through stdin.
- The CLI has no default host on purpose: a token must never go to a server nobody chose.
