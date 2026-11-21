# Architecture

## Overview

An HTML mock has to reach a client or a colleague as a link, without a deploy per mock and
without an account to create. mockbox does it with an unguessable id in the path: whoever has the
link sees the mock, whoever does not has no way to find it.

A mock is any static HTML with its files: a prototype, a document, a demo without a backend.
mockbox does not ask which, and serves and comments them the same way.

## Components

- **Worker** (`src/`), on a custom domain set in `wrangler.jsonc`; `workers.dev` and preview URLs
  are off, so there is no second way into the same links.
- **R2**, bucket `mockbox`:
  - `m/<id>/<n>/<path>`: the files of version `n` of the mock;
  - `_meta/<id>.json`: the manifest, with `label`, `versions` (each with `n`, `entry`, `files`,
    `createdAt`), `createdAt`, `updatedAt`, `expiresAt`, `deletedAt`.
- **D1**, database `mockbox`: comments and personal links, see
  [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).
- **Static assets** (`assets/`): the comments overlay, reachable only through the Worker
  (`run_worker_first`), which serves it at `/_c/overlay.js` with the public headers.
- **CLI** (`cli/`), which talks to `/_api` and keeps in `~/.config/mockbox/registry.json` which
  local file is which id: pushing the same file again updates the same link. The `--with` paths
  of each file are kept in `with.json` next to it.

## Key decisions

- **128-bit ids in base62 (22 characters)**: security is the secrecy of the link. There is no
  public index. An unknown id, a removed mock, an expired one and a missing file give the same
  404, and from outside they cannot be told apart.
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
- **One token, compared in constant time** (SHA-256 digests with `timingSafeEqual`): a single
  user, so no account system.
- **No default host in the CLI**: the host comes from `mock login --url`, so a token never goes to
  a server nobody chose.
- **Comments, off by default**: a mock turns them on with `PATCH {comments: true}` or by inviting
  someone. Only then do its HTML pages get the overlay script, appended by `HTMLRewriter` while
  serving (the file in R2 stays as uploaded), and only then does `/_c/<id>/comments` answer;
  otherwise it gives the same 404 as everything else. The injected page has its own ETag, so a
  copy cached before the switch is not revalidated as current.
- **Two identities, no accounts**: a personal link (`/<id>/#r=<key>`) carries a key the owner
  issued for a name, so comments written with it show that name as verified, from any device
  that opens the link, until the owner revokes it. Anyone else with the plain link comments with
  a key the browser generates and a name they type: unverified, and tied to that browser. The key
  sits in the fragment, which never reaches a server or a Referer, and the overlay moves it to
  `localStorage` and drops it from the address bar. The server stores only SHA-256 digests, and
  a key edits and deletes only what it wrote; resolving is open to anyone taking part.
- **Anchors**: a comment points at an element (its CSS path, the offset inside its box, the
  first 80 characters of its text) on the version it was written on. There the path is enough,
  since the file is the same. On another version the text must match too, otherwise the comment
  stays in the list with a link to its own version, instead of a pin on the wrong spot. The
  overlay runs in a Shadow DOM, captures clicks only while a comment is being placed, and
  resolves anchors again when the mock changes its own DOM.
- **Threads, one level deep**: a comment without a parent opens a thread on a point; replies
  share its place and its resolved state, as in Figma. Deleting the comment that opens a thread
  leaves a placeholder while it has replies, so one person's delete does not take down what
  others wrote.
- **Writes from the public side**: with comments on, the link also lets people write. Writes are
  rate limited per mock and address (20 a minute, approximate by design), a mock holds at most
  2000 comments, bodies at most 4000 characters, anchors at most 2 KB.

## Deliberate limits

- All mocks share one origin: the JavaScript of one mock can read the `localStorage` of another,
  comment keys included. Fine for mocks uploaded by their owner. Isolating them would take a
  subdomain per mock with a wildcard certificate. It stops being fine once several people upload
  or guests hold keys worth stealing, which is why isolated origins come first in
  [ROADMAP.md](ROADMAP.md).
- A mock lives under `/<id>/`, and a path that is not a file of the version is a 404. A build
  that loads `/assets/...` by absolute path does not find its files, and an app that changes the
  address without reloading breaks on reload: today a demo needs relative paths and hash
  routing.
- Whoever forwards a personal link forwards the identity with it; `mock revoke` is the remedy.
- Whoever receives a link can forward it. A mock that must not circulate needs Cloudflare Access
  on a dedicated path, not a longer id.
- Uploads are limited to 200 files and 50 MB per mock, within the request body limit of a Worker.

## Boundary

The Worker knows nothing about projects: no logic specific to any of them. Which file is which
mock is known only to the CLI, on the machine that uploads.
