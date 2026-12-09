<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.png">
    <img src="docs/images/logo-light.png" alt="webshard" width="276">
  </picture>
</h1>

**English** · [Italiano](README.it.md)

Self-hosted artifacts for any HTML. A Cloudflare Worker and a small CLI: push a page from the
terminal, send the unguessable link, collect comments on the exact spot, and update it in place
while people look at it. An agent can run the whole loop: it reads the comments, applies them and
publishes the next version.

```text
$ shard push pricing.html --comments
https://webshard.example/1551V8egh8RAsGSRKcSARK/
  live, version 1, 23 files, comments on, "~/projects/app/pricing.html"
  updated 2026-12-09 19:41, expires -
  link copied
```

![A page under review: the bar with the page, its version and the threads, numbered pins on the page, and a thread open next to its pin](docs/images/review.png)

## Why

A design concept is a single HTML file with a few images next to it. Sharing it should not take
a deploy per concept, a hosting project per client, or an account for whoever opens it. webshard
publishes it as a shard at `/<id>/`, where the id is 128 random bits: whoever has the link sees
the shard, and nobody else has a way to find it.

## How it works

- **Worker** (`src/`): serves shards from an R2 bucket and exposes a token-protected `/_api`.
- **CLI** (`cli/shard.ts`): uploads a file or a folder, remembers which local file is which shard,
  and pushes the same file back to the same link.
- **Agent skill** (`skills/webshard/`): the review loop for a coding agent. It publishes the
  page, reads the comments, applies them, answers the ones it leaves out, and publishes the next
  version closing the threads it resolved.
- A single HTML file brings along the files it references (`src`, `href`, `srcset`, `url()`,
  CSS included) from anywhere inside its git repository, so relative links keep working
  untouched. Files a page loads from JavaScript are added with `--with`.
- Every push adds a version: the link always shows the last one, and `/<id>/@<n>/` keeps each
  earlier version reachable.
- Removing a shard stops serving it and keeps the files; `--purge` deletes them for good.

The details, and the reasons behind them, are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Security model

The link is the only secret. That is a deliberate trade-off, and it has limits:

- Ids are 22 base62 characters (more than 128 bits). There is no index: an unknown id, a
  removed shard, an expired one and a missing file all return the same 404. The root of the
  domain only explains that pages open from their own link.
- Every public response sends `Referrer-Policy: no-referrer`, so the link does not leak to the
  fonts and CDNs a shard loads, and `X-Robots-Tag: noindex` plus a `robots.txt` that closes
  everything. Responses are `private, no-cache`.
- Whoever receives a link can forward it. For a shard that must not circulate, put Cloudflare
  Access in front of a dedicated path instead of relying on the link.
- Each shard runs in a frame on a host name of its own, so its JavaScript cannot read another
  shard's storage, the comment keys or the review page around it.
- The upload token is compared in constant time. Uploads are limited to 200 files and 50 MB.

## Install

Requirements: a Cloudflare account with a zone (a domain of its own isolates best, see below),
Workers, R2 and D1; Node 24 or later; pnpm.

```bash
git clone https://github.com/essedev/webshard && cd webshard
make install                      # dependencies, and the `shard` command in ~/.local/bin
pnpm exec wrangler login
pnpm exec wrangler r2 bucket create webshard     # its name goes in wrangler.jsonc
pnpm exec wrangler d1 create webshard    # put its id in wrangler.jsonc
```

Set your host names in `wrangler.jsonc`: the two `routes` (the app as a custom domain, the shard
hosts as a route), `APP_ORIGIN` and `CONTENT_ORIGIN`, and add a proxied wildcard DNS record (`*`)
to the zone. Each shard gets a host name one level below the domain, the depth the free
certificate covers, in one of two shapes:

| Setup                 | `APP_ORIGIN`                | `CONTENT_ORIGIN`                    | Shard route             |
| --------------------- | --------------------------- | ----------------------------------- | ----------------------- |
| A domain of its own   | `https://webshard.example`  | `https://{label}.webshard.example`  | `*.webshard.example/*`  |
| Beside other services | `https://shard.example.com` | `https://{label}-shard.example.com` | `*-shard.example.com/*` |

A domain of its own isolates best. Beside other services a shard is same-site with them: its
JavaScript could set cookies for the whole domain, or read theirs if they set one for the whole
domain without `HttpOnly`, and if a shard were ever flagged as phishing the flag would fall on the
domain. Fine when only you and your team publish. The wildcard record also makes every unused
name of the zone answer from Cloudflare instead of not existing. Deeper names, like
`{label}.shard.example.com`, need Cloudflare's paid Advanced Certificate Manager.

Then create the token, deploy, and log the CLI in. The token goes through pipes and never
reaches the screen:

```bash
TOKEN=$(openssl rand -hex 32)
printf %s "$TOKEN" | pnpm exec wrangler secret put UPLOAD_TOKEN
make deploy                       # runs the checks first
printf %s "$TOKEN" | shard login --url https://webshard.example
unset TOKEN
```

The CLI saves the host and the token in `~/.config/webshard/config.json` with mode 600;
`WEBSHARD_URL` and `WEBSHARD_TOKEN` override it.

## Usage

```bash
shard push page.html                  # upload, print the link, copy it
shard push page.html                  # again: same link, a new version
shard versions page.html              # every version, each at its own /<id>/@<n>/ link
shard push page.html --new            # a fresh link for the same file
shard push ./dist --ttl 30d           # a folder with an index.html, expiring in 30 days
shard push page.html --with img/      # also files the page loads from JavaScript (remembered)
shard ls                              # live shards (--all: removed and expired too)
shard ttl page.html none              # clear the expiry
shard rm page.html                    # stop serving it, keep the files
shard restore page.html               # serve it again
shard rm page.html --purge            # delete the files for good
```

### Comments

Reviewers leave comments on any point of the page and reply to each other, Figma style. With
comments on, a bar at the top shows the page, the version (with a picker), the threads and the
Comment button, and a first visit gets a one-time note on how to comment. Each thread has a
numbered pin on the point it is about, colored by its state: open, resolved, or written on
another version. The list of threads filters open and resolved ones. Comments are off until a
shard turns them on:

```bash
shard push page.html --comments       # turn them on: anyone with the link comments
shard invite page.html Mario          # a personal link: Mario's comments show as verified
shard open page.html                  # open it with your own personal link
shard comments page.html              # open comments as Markdown, ready for an agent
shard revoke page.html Mario          # Mario's link can no longer write
shard comments page.html off          # hide the overlay again, comments are kept
```

With the plain link, the browser generates its own key and the reviewer types a name: anyone can
type any name. A personal link carries a key you issued for a name, from any device that opens
it, until you revoke it. Either way a key edits and deletes only its own comments. A thread is
resolved by whoever opened it or by a verified name (the team, the owner, a personal link), since
with the plain link anyone can type any name. A thread's history sits among its messages, at its
moment: resolutions, reopenings, deletions with a way to bring the comment back, and a mark on an
edited message that opens what it said before (for its author and the team only). A long thread
folds its middle replies, a send that fails stays under its field with a Retry, and on a phone
the thread opens as a sheet from the bottom.

### With an agent

`shard comments` prints the open threads as Markdown, numbered. The agent applies them, answers
the ones it leaves out with `shard reply page.html 2 -m "..."`, and publishes the fix with
`shard push page.html --resolves 1,3 -m "Bigger title, button CTA"`: those threads close with
that version and that note, which their reviewers read on the page.

The whole cycle is written for the agent as a skill, [skills/webshard/SKILL.md](skills/webshard/SKILL.md),
in the `SKILL.md` format that Claude Code, Codex, Pi and OpenCode read. `make skill` links it
into the skills folder of each agent installed on the machine:

| Agent        | Folder                      |
| ------------ | --------------------------- |
| Claude Code  | `~/.claude/skills/webshard` |
| Codex        | `~/.codex/skills/webshard`  |
| Pi, OpenCode | `~/.agents/skills/webshard` |

The link points into the repository, so a `git pull` updates the skill too. Then ask the agent
to "publish this mock", "what did they say on the mock" or "apply the comments".

To hear about new comments elsewhere, set `WEBHOOK_URL` (and `WEBHOOK_SECRET` to sign the body,
`X-Webshard-Signature: sha256=<hmac>`) with `wrangler secret put`.

The API behind it, for scripts: `POST /_api/mocks` and `PUT /_api/mocks/<id>` take multipart
fields `file:<path>`, plus optional `entry`, `label`, `ttl`, `message` and `resolves`
(`1,3`); `GET`, `PATCH` and `DELETE` work on `/_api/mocks/<id>`. Under it, `comments` (`GET`,
`DELETE` on one, `POST comments/<n>/replies`) and `reviewers` (`GET`, `POST {name}`, and
`DELETE` on one to revoke). Next to them `team`, `activity` and `me`. All of them want
`Authorization: Bearer <token>`, the owner's token or a member's key.

### Team

```bash
shard team add Anna                   # a one-time invite: Anna opens it, or pastes it in shard login
shard team                            # the team and the devices of each member
shard team link                       # an invite for another device of your own
shard team rm Anna                    # her keys stop working, her comments stay
shard log page.html                   # who did what on this shard
```

Members comment with their name verified on every shard and can mark a thread "team only", hidden
from guests and from the plain link. They use the API and the CLI like the owner, except for the
team and purges.

### Management page

`/_app/` on your domain is for the owner and the team members, not for reviewers: it lists the
shards with their open threads (searchable, filtered, twenty to a page), shows each one with its
versions, link, settings and guests, manages the team and reads the activity log. Dropping a file or a
folder on it publishes a new shard, or a new version of the shard on screen. It signs in with a
one-time invite: `shard team link` makes one for a device of yours.

## Development

```bash
make dev        # the Worker on :4630, shards on <label>.localhost:4630, local R2 and D1
make check      # format, prose language, typecheck, tests
make logs       # live logs of the deployed Worker
```

## Status

In daily use by its author to share design concepts and documents with clients and colleagues,
on a single Cloudflare account. The review loop described in [docs/ROADMAP.md](docs/ROADMAP.md)
is built and deployed: isolated origins, a team with roles, the management page, live updates
and the cycle with an agent. What may come next is in [docs/BACKLOG.md](docs/BACKLOG.md).

Built for a small team: one owner token, a key per member device, no accounts.

## License

[MIT](LICENSE)
