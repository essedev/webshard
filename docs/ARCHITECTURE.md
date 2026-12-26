# Architecture

## Overview

An HTML mock has to reach a client or a colleague as a link, without a deploy per mock and
without an account to create. webshard does it with an unguessable id in the path: whoever has the
link sees the mock, whoever does not has no way to find it.

A mock is any static HTML with its files: a prototype, a document, a demo without a backend.
webshard does not ask which, and serves and comments them the same way.

## Components

- **Worker** (`src/`), on the host names set in `wrangler.jsonc`: the app (`APP_ORIGIN`)
  serves the review page, the API and the comments, each mock's own host (`CONTENT_ORIGIN`) its
  files. A host the app lived on before (`LEGACY_ORIGINS`, here `mock.esse.dev`) answers every
  path with a permanent redirect to the same path on the app. `workers.dev` and preview URLs are off, so there is no second
  way into the same links.
- **R2**, the bucket named in `wrangler.jsonc`:
  - `m/<id>/<dir>/<path>`: the files of a version or a proposal, each written to a directory
    of its own (`<n>` for versions pushed before proposals existed);
  - `_meta/<id>.json`: the manifest, with `label`, `subdomain`, `versions` (each with `n`,
    `entry`, `files`, `createdAt`, `message`, `dir`, `from`, `by`, `fromProposal`),
    `proposals` ([features/PROPOSALS.md](features/PROPOSALS.md)), `comments`, `createdAt`,
    `updatedAt`, `expiresAt`, `deletedAt`. `from` maps a file to the directory that already
    holds its bytes, so an unchanged image is stored once;
  - `_boards/<id>.json` and `_board-revs/<id>/<rev>.json`: the layout of a board and of its
    revisions ([features/BOARDS.md](features/BOARDS.md)).
- **Durable Objects**, class `MockRoom`, one per mock (SQLite-backed, the kind the free plan
  offers), and one per board: the pages open on it, as hibernating WebSockets, to tell when something
  changed.
- **D1**, database `webshard`: comments and personal links, marks on boards, see
  [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).
- **Static assets** (`assets/`), reachable only through the Worker (`run_worker_first`), which
  serves them with the public headers: `review.js` and `review.css` for the review page,
  `app.js` and `app.css` for the management page, `board.js` and `board.css` (on top of
  `review.css`) for a board, `authorize.js` and `authorize.css` for the MCP consent page, all
  under `/_c/`, with the brand's font
  (`sora.woff2`, SIL OFL, license in `sora-OFL.txt`) and `favicon.svg`, both kept here since the
  pages' policy allows only their own origin, and the Lucide icons (ISC, license in
  `lucide-LICENSE.txt`) inlined in the scripts; `frame.js` for the mock's pages at
  `/_webshard/frame.js` on the mock's origin.
- **CLI** (`cli/`), which talks to `/_api` and keeps in `~/.config/webshard/registry.json` which
  local file is which id: pushing the same file again updates the same link. The `--with` paths
  of each file are kept in `with.json` next to it, and in `bases.json` the version each local
  copy came from, with the hashes of its files, so a push names its base and `shard pull` knows
  whether the copy changed. `boards.json` does the same for board files: the board each one made
  and the revision last read.
- **MCP server** (`src/mcp.ts`, `src/oauth.ts`) at `/mcp` on the app origin, Streamable HTTP, on
  the same functions as `/_api`: a bearer with the owner's token or a member key, or OAuth for
  claude.ai through Cloudflare's Workers OAuth Provider, which keeps clients and grants in the
  KV namespace `OAUTH_KV`. The consent page (`/authorize`, `assets/authorize.js`) connects
  Claude as the member whose key the browser already holds from `/_app/`; the grant keeps that
  key encrypted and every request checks it again, so removing the member or revoking the key
  stops the connection at once.

## Key decisions

- **128-bit ids in base62 (22 characters)**: security is the secrecy of the link. There is no
  public index. An unknown id, a removed mock, an expired one and a missing file give the same
  404, and from outside they cannot be told apart. The 404 is a short page (`src/pages.ts`) in
  the browser's language: every route makes it in English and the Worker's entry point alone
  swaps the language, so the body depends on the request, never on the reason. The root of the
  app origin is a page too, the only one that says what the server is: how its links look and the
  way to `/_app/`. Neither carries a script or anything about the install.
- **Headers on every public response**:
  - `Referrer-Policy: no-referrer`: the link does not travel as a Referer to the fonts and CDNs
    the mock loads;
  - `X-Robots-Tag: noindex` and a `robots.txt` that closes everything: search engines keep
    nothing;
  - `Cache-Control: private, no-cache` with an ETag: no shared cache, and a re-uploaded mock shows
    at once.
- **Soft delete**: `rm` sets `deletedAt` and the mock stops being served, but the files stay and
  `restore` brings it back. Only `rm --purge` deletes from R2.
- **Entry page (`entry`, per version)**: a single HTML file that uses files from sibling folders
  (for example `../updates/x.png`) is uploaded from the folder common to all its files, inside its
  git repository. Relative links keep working without rewriting the HTML, and `/<id>/` redirects
  to the page.
- **Versions**: every push adds a version and none is rewritten. `/<id>/` serves the last one,
  `/<id>/@<n>/` version `n`; `@` is outside the characters a file path may use, so it never
  shadows a file of the mock. A version stays reachable until the mock is purged, so feedback
  given on it keeps pointing at what the reviewer saw.
- **Write order**: a new version writes its files, then the manifest that lists it. A reader
  never sees a manifest pointing at a missing file, and nothing is deleted on a push.
- **Conditional manifest writes**: every change to a manifest is computed from the one it
  replaces and written only over it (R2's `etagMatches`); a writer that loses the race reads
  again and starts over (`mutate` in `src/mocks.ts`). Files go to a fresh directory before the
  manifest names them, so the loser has overwritten nothing and its files are dropped. Two
  pushes at once make two versions, never one that hides the other.
- **A push names its base**: the version it was made from. One made from an older version than
  the latest is refused (409, with the versions it would undo) unless forced, so a stale local
  copy never replaces what the team published meanwhile. A push without a base, from an older
  CLI, goes out as before.
- **The owner's token, compared in constant time** (SHA-256 digests with `timingSafeEqual`):
  the root of trust; members' keys are checked by their digest in D1.
- **No default host in the CLI**: the host comes from `shard login --url`, so a token never goes to
  a server nobody chose.
- **Isolated origins**: `/<id>/<path>` on the app origin answers with the review page, which
  frames the same path on the mock's own origin, `CONTENT_ORIGIN` with its label filled in:
  `<label>.<domain>` on a domain of its own, `<label>-webshard.<domain>` beside other services (the
  Worker route's `*` matches any characters, so it takes only the mocks). The label is 8 random
  base32 characters drawn when the mock is created; the primary key of the `labels` table in D1
  makes it unique, so two mocks never share an origin (a label already taken is drawn again),
  and the manifest keeps a copy, so serving a file never reads D1. It is not a secret: hostnames
  often travel in clear in DNS queries even where ECH hides them in TLS, so the id stays in the
  path on both sides, and a mock host serves only the mock whose manifest names it. One level
  below the domain is the only depth Universal SSL covers for free. The review page holds the
  keys and talks to the API under a strict Content Security Policy, frames only its mock's
  origin, spelled out since a CSP wildcard covers whole labels only, and may be framed only by a
  board of its own origin; a mock may be framed only by the review page, and its frame is
  sandboxed. Neither side can read the other: they exchange `postMessage`, each checking the
  sender's window and origin.
- **The frame script**: `HTMLRewriter` appends `frame.js` to every HTML page served on a mock's
  origin (the file in R2 stays as uploaded). It reports the page, version and title on show, so
  the address bar and the title of the review page follow navigation inside the mock, and with
  comments on it resolves anchors, draws the pins and turns a click into an anchor. It never
  receives a key or the text of a comment: a pin is a number. The page's ETag carries whether
  comments are on, so turning them on is never answered with a 304.
- **Comments, off by default**: a mock turns them on with `PATCH {comments: true}` or by inviting
  someone. Only then does the review page show the bar and `/_c/<id>/comments` answer; otherwise
  it gives the same 404 as everything else. The bar holds the top 48 px and the mock's frame
  starts below it, so the page is never covered; the frame reports points in its own viewport and
  the review page adds the frame's offset.
- **Team and roles, no accounts**: the owner holds `UPLOAD_TOKEN`; members get keys through
  one-time invites (`/_app/#i=<code>` or `/<id>/#i=<code>`, a week to use, accepted once in the
  same statement that marks it used), one key per device, valid on every mock and as the API's
  bearer. Members do everything on mocks; the owner also manages the team and purges.
  A member's comments belong to the member, so any of their devices edits them, and only members
  see team-only threads. Every change lands in the activity log with its author's name.
- **Management page** (`/_app/`): a static page under the same strict policy as the review page,
  holding no data. It signs in with a member key from a one-time invite and calls the same
  `/_api` routes as the CLI: mocks with their open threads and proposals, one mock with versions,
  proposals, settings, guests and its log, the team, the activity log, and publishing or
  proposing a dropped file or folder (a folder needs an `index.html`; a page that loads files
  from elsewhere is for the CLI, which finds them). Without a key it shows only how to get in.
- **Boards** ([features/BOARDS.md](features/BOARDS.md)): pages of shards laid out on one plane,
  at a link of their own as secret as a shard's. The layout (sections, frames, order) is the
  team's: stored at `_boards/<id>.json`, changed by operations applied on the latest revision
  through the same conditional write, each change a revision kept at `_board-revs/<id>/`. A
  composer may declare it whole and let the server place it, which also draws arrows from the
  links between pages. Notes, strokes and arrows are marks in D1 (`src/marks.ts`), owned by their
  author, and the board's threads are comments with the board's id: anyone with the link writes
  them. Each frame is the shard's review page, embedded (`?embed=1`), so comments and proposals
  work inside it unchanged: that is why the review page may be framed by its own origin
  (`frame-ancestors 'self'`) and by nothing else. A frame holding a proposal, and whatever hangs
  on it, is not there for whoever is not on the team, and a guest gets each frame at an address
  of the board (`/<board>~<frame>/`), without the shard's id, on the version it shows only
  ([DECISIONS #17](DECISIONS.md#17-a-boards-link-opens-its-pages-not-their-shards)).
- **Proposals** ([features/PROPOSALS.md](features/PROPOSALS.md)): versions offered to the team on
  the same link, served at their own secret path until accepted. The three-way merge
  (`src/merge.ts`) runs on the server for proposals and in the CLI for local copies, one
  implementation for both.
- **Guests and plain links**: a personal link (`/<id>/#r=<key>`) carries a key the owner
  issued for a name, so comments written with it show that name as verified, from any device
  that opens the link, until the owner revokes it. Anyone else with the plain link comments with
  a key the browser generates and a name they type: unverified, and tied to that browser. The key
  sits in the fragment, which never reaches a server or a Referer, and the review page moves it
  to `localStorage` on the app origin, out of the mocks' reach, and drops it from the address
  bar. The server stores only SHA-256 digests, and
  a key edits and deletes only what it wrote; resolving is open to anyone taking part.
- **Anchors**: a comment points at an element (its CSS path, the offset inside its box, the
  first 80 characters of its text) on the version it was written on. There the path is enough,
  since the file is the same. On another version the text must match too, otherwise the comment
  stays in the list with a link to its own version, instead of a pin on the wrong spot. The
  pins live in a Shadow DOM inside the frame; the frame captures clicks only while a comment is
  being placed, and resolves anchors again when the mock changes its own DOM.
- **Threads, one level deep**: a comment without a parent opens a thread on a point; replies
  share its place and its resolved state, as in Figma. Deleting the comment that opens a thread
  leaves a placeholder while it has replies, so one person's delete does not take down what
  others wrote.
- **A send is safe to repeat**: the review page gives each comment it sends a `requestId` and
  keeps it until the send succeeds, and a unique index on `(mock_id, request_id)` makes the
  server answer a repeat with the comment it already wrote. Retry after a lost answer never writes
  twice.
- **Who resolves, and nothing lost**: a thread is resolved or reopened by whoever opened it or by
  a verified name (members, the owner, guests with a personal link): with the plain link anyone
  types any name, so resolving someone else's thread takes one that means something. Every change
  after a comment is written is a row of `comment_events`, written in the same batch as the change:
  an edit keeps the text it replaced, a deletion the text it hid, a reopening the resolution it
  undid. The history of a thread (`/_c/<id>/comments/<thread>/history`) merges those rows with the
  comments; the replaced and hidden texts go only to the comment's author and the team, who can
  bring a deleted comment back. Writing a comment is not an event: the comment row already says it.
- **Live updates carry no data**: after a comment is written, changed or deleted, a version is
  pushed or the mock's settings change, the Worker tells the mock's room "changed" (after the
  response, through `waitUntil`) and the open review pages read the comments again through the
  API with their own keys. The room checks no permission and so can leak nothing but the fact
  that something moved, team-only threads included. Hibernation keeps the sockets open without
  keeping the object awake; a page whose socket drops retries, and reads again whenever a socket
  opens and when its tab comes back to the foreground.
- **The loop with the agent**: threads have numbers from the database, the same for everyone
  and never reused, so "#3" means one thing in the review page, the export and the CLI.
  `shard push --resolves 1,3 -m "..."` checks every number before writing anything, then writes
  the version with its message and resolves those threads with it, so each one tells its
  reviewers how it was closed. `shard reply <n>` answers a thread left out. The export is the
  agent's input; the skill in `skills/webshard/` is the cycle for it to follow. A webhook
  (`WEBHOOK_URL`, signed with `WEBHOOK_SECRET`) gets every new comment and every step of a
  proposal.
- **Writes from the public side**: with comments on, the link also lets people write. Writes are
  rate limited per mock and address (20 a minute, approximate by design), a mock holds at most
  2000 comments, bodies at most 4000 characters, anchors at most 2 KB.

## Deliberate limits

- A mock lives under `/<id>/`, and a path that is not a file of the version is a 404. A build
  that loads `/assets/...` by absolute path does not find its files, and an app that changes the
  address without reloading breaks on reload: a demo needs relative paths and hash routing.
- On a domain shared with other services a mock is same-site with them: its JavaScript could
  set cookies for the whole domain, or read theirs set for the whole domain without `HttpOnly`,
  and a phishing flag on a mock would fall on the domain. A domain of its own avoids both; the
  app origin sets no cookies either way. `webshard.esse.dev` accepts this, since only the team
  publishes.
- Whoever forwards a personal link forwards the identity with it; `shard revoke` is the remedy.
- Whoever receives a link can forward it. A mock that must not circulate needs Cloudflare Access
  on a dedicated path, not a longer id.
- Uploads are limited to 200 files and 50 MB per mock, within the request body limit of a Worker.

## Boundary

The Worker knows nothing about projects: no logic specific to any of them. Which file is which
mock is known only to the CLI, on the machine that uploads.
