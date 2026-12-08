# mockbox

**English** · [Italiano](README.it.md)

A Cloudflare Worker and a small CLI to share HTML mocks behind unguessable links: push a page
from the terminal, send the link, update it in place while people look at it.

```text
$ mock push docs/concepts/concept-b.html --ttl 30d
https://mock.example.com/1551V8egh8RAsGSRKcSARK/
  live, 23 files, "~/projects/app/docs/concepts/concept-b.html"
  updated 2026-11-01 19:41, expires 2026-12-01 19:32
  link copied
```

## Why

A design concept is a single HTML file with a few images next to it. Sharing it should not take
a deploy per mock, a hosting project per client, or an account for whoever opens it. mockbox
serves each mock at `/<id>/`, where the id is 128 random bits: whoever has the link sees the
mock, and nobody else has a way to find it.

## How it works

- **Worker** (`src/`): serves mocks from an R2 bucket and exposes a token-protected `/_api`.
- **CLI** (`cli/mock.ts`): uploads a file or a folder, remembers which local file is which mock,
  and pushes the same file back to the same link.
- A single HTML file brings along the files it references (`src`, `href`, `srcset`, `url()`,
  CSS included) from anywhere inside its git repository, so relative links keep working
  untouched. Files a page loads from JavaScript are added with `--with`.
- Every push adds a version: the link always shows the last one, and `/<id>/@<n>/` keeps each
  earlier version reachable.
- Removing a mock stops serving it and keeps the files; `--purge` deletes them for good.

The details, and the reasons behind them, are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Security model

The link is the only secret. That is a deliberate trade-off, and it has limits:

- Ids are 22 base62 characters (more than 128 bits). There is no index: an unknown id, a
  removed mock, an expired one and a missing file all return the same 404.
- Every public response sends `Referrer-Policy: no-referrer`, so the link does not leak to the
  fonts and CDNs a mock loads, and `X-Robots-Tag: noindex` plus a `robots.txt` that closes
  everything. Responses are `private, no-cache`.
- Whoever receives a link can forward it. For a mock that must not circulate, put Cloudflare
  Access in front of a dedicated path instead of relying on the link.
- Each mock runs in a frame on a host name of its own, so its JavaScript cannot read another
  mock's storage, the comment keys or the review page around it.
- The upload token is compared in constant time. Uploads are limited to 200 files and 50 MB.

## Install

Requirements: a Cloudflare account with a zone (a domain of its own isolates best, see below),
Workers, R2 and D1; Node 24 or later; pnpm.

```bash
git clone https://github.com/essedev/mockbox && cd mockbox
make install                      # dependencies, and the `mock` command in ~/.local/bin
pnpm exec wrangler login
pnpm exec wrangler r2 bucket create mockbox
pnpm exec wrangler d1 create mockbox    # put its id in wrangler.jsonc
```

Set your host names in `wrangler.jsonc`: the two `routes` (the app as a custom domain, the mock
hosts as a route), `APP_ORIGIN` and `CONTENT_ORIGIN`, and add a proxied wildcard DNS record (`*`)
to the zone. Each mock gets a host name one level below the domain, the depth the free
certificate covers, in one of two shapes:

| Setup                 | `APP_ORIGIN`               | `CONTENT_ORIGIN`                   | Mock route             |
| --------------------- | -------------------------- | ---------------------------------- | ---------------------- |
| A domain of its own   | `https://mockbox.example`  | `https://{label}.mockbox.example`  | `*.mockbox.example/*`  |
| Beside other services | `https://mock.example.com` | `https://{label}-mock.example.com` | `*-mock.example.com/*` |

A domain of its own isolates best. Beside other services a mock is same-site with them: its
JavaScript could set cookies for the whole domain, or read theirs if they set one for the whole
domain without `HttpOnly`, and if a mock were ever flagged as phishing the flag would fall on the
domain. Fine when only you and your team publish. The wildcard record also makes every unused
name of the zone answer from Cloudflare instead of not existing. Deeper names, like
`{label}.mock.example.com`, need Cloudflare's paid Advanced Certificate Manager.

Then create the token, deploy, and log the CLI in. The token goes through pipes and never
reaches the screen:

```bash
TOKEN=$(openssl rand -hex 32)
printf %s "$TOKEN" | pnpm exec wrangler secret put UPLOAD_TOKEN
make deploy                       # runs the checks first
printf %s "$TOKEN" | mock login --url https://mockbox.example
unset TOKEN
```

The CLI saves the host and the token in `~/.config/mockbox/config.json` with mode 600;
`MOCKBOX_URL` and `MOCKBOX_TOKEN` override it.

## Usage

```bash
mock push page.html                  # upload, print the link, copy it
mock push page.html                  # again: same link, a new version
mock versions page.html              # every version, each at its own /<id>/@<n>/ link
mock push page.html --new            # a fresh link for the same file
mock push ./dist --ttl 30d           # a folder with an index.html, expiring in 30 days
mock push page.html --with img/      # also files the page loads from JavaScript (remembered)
mock ls                              # live mocks (--all: removed and expired too)
mock ttl page.html none              # clear the expiry
mock rm page.html                    # stop serving it, keep the files
mock restore page.html               # serve it again
mock rm page.html --purge            # delete the files for good
```

### Comments

Reviewers leave comments on any point of the page and reply to each other, Figma style. They are
off until a mock turns them on:

```bash
mock push page.html --comments       # turn them on: anyone with the link comments
mock invite page.html Mario          # a personal link: Mario's comments show as verified
mock open page.html                  # open it with your own personal link
mock comments page.html              # open comments as Markdown, ready for an agent
mock revoke page.html Mario          # Mario's link can no longer write
mock comments page.html off          # hide the overlay again, comments are kept
```

With the plain link, the browser generates its own key and the reviewer types a name: anyone can
type any name. A personal link carries a key you issued for a name, from any device that opens
it, until you revoke it. Either way a key edits and deletes only its own comments.

### Team

```bash
mock team add Anna                   # a one-time invite: Anna opens it, or pastes it in mock login
mock team                            # the team and the devices of each member
mock team link                       # an invite for another device of your own
mock team rm Anna                    # her keys stop working, her comments stay
mock log page.html                   # who did what on this mock
```

Members comment with their name verified on every mock and can mark a thread "team only", hidden
from guests and from the plain link. They use the API and the CLI like the owner, except for the
team, purges and migrations.

### Management page

`/_app/` on your domain lists the mocks with their open threads, shows each one with its
versions, link and guests, manages the team and reads the activity log. Dropping a file or a
folder on it publishes a new mock, or a new version of the mock on screen. It signs in with a
one-time invite: `mock team link` makes one for a device of yours.

### With an agent

`mock comments` prints the open threads as Markdown, numbered. The agent applies them, answers
the ones it leaves out with `mock reply page.html 2 -m "..."`, and publishes the fix with
`mock push page.html --resolves 1,3 -m "Bigger title, button CTA"`: those threads close with
that version and that note, which their reviewers read on the page. The cycle is written for
the agent in [skills/mockbox/SKILL.md](skills/mockbox/SKILL.md); for Claude Code, link it with
`ln -s "$PWD/skills/mockbox" ~/.claude/skills/mockbox`.

To hear about new comments elsewhere, set `WEBHOOK_URL` (and `WEBHOOK_SECRET` to sign the body,
`X-Mockbox-Signature: sha256=<hmac>`) with `wrangler secret put`.

The API behind it, for scripts: `POST /_api/mocks` and `PUT /_api/mocks/<id>` take multipart
fields `file:<path>`, plus optional `entry`, `label`, `ttl`, `message` and `resolves`
(`1,3`); `GET`, `PATCH` and `DELETE` work on `/_api/mocks/<id>`. Under it, `comments` (`GET`,
`DELETE` on one, `POST comments/<n>/replies`) and `reviewers` (`GET`, `POST {name}`, and
`DELETE` on one to revoke). Next to them `team`, `activity` and `me`. All of them want
`Authorization: Bearer <token>`, the owner's token or a member's key.

## Development

```bash
make dev        # the Worker on :4630, mocks on <label>.localhost:4630, local R2 and D1
make check      # format, prose language, typecheck, tests
make logs       # live logs of the deployed Worker
```

## Status

In daily use by its author to share design concepts with clients and colleagues. Built for a
small team: one owner token, a key per member device, no accounts.

A direction is under evaluation: from a sharing tool for one person to a review loop a small team
uses with its clients, for any HTML an agent writes. It is described, with its open decisions, in
[docs/ROADMAP.md](docs/ROADMAP.md).

## License

[MIT](LICENSE)
