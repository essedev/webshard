# Architecture

## Overview

An HTML mock has to reach a client or a colleague as a link, without a deploy per mock and
without an account to create. mockbox does it with an unguessable id in the path: whoever has the
link sees the mock, whoever does not has no way to find it.

## Components

- **Worker** (`src/`), on a custom domain set in `wrangler.jsonc`; `workers.dev` and preview URLs
  are off, so there is no second way into the same links.
- **R2**, bucket `mockbox`:
  - `m/<id>/<n>/<path>`: the files of version `n` of the mock;
  - `_meta/<id>.json`: the manifest, with `label`, `versions` (each with `n`, `entry`, `files`,
    `createdAt`), `createdAt`, `updatedAt`, `expiresAt`, `deletedAt`.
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
- **Entry page (`entry`, per version)**: a single HTML file that uses files from sibling folders (for example
  `../updates/x.png`) is uploaded from the folder common to all its files, inside its git
  repository. Relative links keep working without rewriting the HTML, and `/<id>/` redirects to the
  page.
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

## Deliberate limits

- All mocks share one origin: the JavaScript of one mock can read the `localStorage` of another.
  Fine for static mocks. Isolating them would take a subdomain per mock with a wildcard
  certificate.
- Whoever receives a link can forward it. A mock that must not circulate needs Cloudflare Access
  on a dedicated path, not a longer id.
- Uploads are limited to 200 files and 50 MB per mock, within the request body limit of a Worker.

## Boundary

The Worker knows nothing about projects: no logic specific to any of them. Which file is which
mock is known only to the CLI, on the machine that uploads.
