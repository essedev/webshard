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
publishes the next version. The team can propose a version before the client sees it, and lay
several pages out side by side on a board.

```text
$ shard push pricing.html --comments
https://webshard.example/1551V8egh8RAsGSRKcSARK/
  live, version 1, 23 files, comments on, "pricing"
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

- **Worker** (`src/`): serves each shard from an R2 bucket, in a frame on a host name of its own,
  keeps comments, the team and the activity log in D1, and exposes `/_api` to the owner's token
  and to members' keys.
- **CLI** (`cli/shard.ts`): publishes a file or a folder, remembers which local file is which
  shard, and pushes the same file back to the same link as a new version.
- **Agent skill** (`skills/webshard/`): the review loop for a coding agent, from publishing to
  closing the threads it resolved.
- **Management page** at `/_app/` and **MCP server** at `/mcp`: the same work for whoever has no
  terminal, in the browser or from Claude.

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
where the Worker uses R2, D1, KV and a Durable Object; Node 24 or later; pnpm.

```bash
git clone https://github.com/essedev/webshard && cd webshard
make install                      # dependencies, and the `shard` command in ~/.local/bin
pnpm exec wrangler login
pnpm exec wrangler r2 bucket create webshard            # the shards' files
pnpm exec wrangler d1 create webshard                   # comments, team, activity log
pnpm exec wrangler kv namespace create webshard-oauth   # the MCP server's OAuth grants
```

`wrangler.jsonc` describes the author's install: replace the bucket name, the D1 and KV ids
these commands print, the `routes` (the app as a custom domain, the shard hosts as a route),
`APP_ORIGIN` and `CONTENT_ORIGIN`. Drop the route of the author's earlier host and empty
`LEGACY_ORIGINS`, which only redirect old links. Then add a proxied wildcard DNS record (`*`) to
the zone. Each shard gets a host name one level below the domain, the depth the free certificate
covers, in one of two shapes:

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
make deploy                       # the checks, the D1 migrations, then the Worker
printf %s "$TOKEN" | shard login --url https://webshard.example --name "Your name"
unset TOKEN
```

The CLI saves the host and the token in `~/.config/webshard/config.json` with mode 600;
`WEBSHARD_URL` and `WEBSHARD_TOKEN` override it. `--name` is how the owner appears to the team and
to guests, on versions, replies and the activity log. Without it the CLI takes git's `user.name`,
and with neither the owner reads "owner" until named. The first name given stays; to give one
later without passing the token again, run `shard login --name "Your name" < /dev/null`.

## Usage

### Publish

One command publishes a file or a folder and prints its link; pushing the same file again adds a
version at the same link.

```bash
shard push page.html                  # upload, print the link
shard push page.html -m "Bigger title"  # again: same link, a new version with a message
shard push ./dist --ttl 30d           # a folder with an index.html, expiring in 30 days
shard push page.html --with img/      # also files the page loads from JavaScript (remembered)
shard push page.html --new            # a fresh link for the same file
shard versions page.html              # every version, each at its own /<id>/@<n>/ link
shard ls                              # live shards (--all: removed and expired too)
shard info page.html                  # one shard's details
shard ttl page.html none              # clear the expiry (or 30d, counted from now)
shard rm page.html                    # stop serving it, keep the files
shard restore page.html               # serve it again
shard rm page.html --purge            # delete it for good, after asking (--yes in a script)
```

A single HTML file brings along the files it references (`src`, `href`, `srcset`, `url()`, CSS
included) from anywhere inside its git repository, so relative links keep working untouched.
The link always shows the latest version. A shard is labelled with the file's or folder's name,
shown without the extension (`pricing`, `flow`; an `index.html` takes its folder's), never its
local path, since the label reaches guests on boards; `--label` gives another. On macOS the
link also goes to the clipboard when a person runs the CLI at a terminal, never under an agent
or a script (`--no-copy`: never). Purging is for the owner only.

Every push names the version it was made from, so a stale copy never replaces what came out
meanwhile. A push from an older copy is refused and the newer versions are merged into the local
files, three ways like git: look at the result and push again. Lines both sides changed are left
between conflict markers (exit 2; 1 when it merged cleanly), and `--force` replaces the newer
versions instead. `shard pull page.html` brings a local copy up to the latest version the same
way, before you start.

### Comments

Reviewers leave comments on any point of the page and reply to each other, Figma style. Comments
are off until a shard turns them on:

```bash
shard push page.html --comments       # turn them on: anyone with the link comments
shard invite page.html Mario          # a personal link: Mario's comments show as verified
shard reviewers page.html             # who has a personal link, revoked ones included
shard revoke page.html Mario          # Mario's link can no longer write
shard open page.html                  # open it in the browser as you, a team member
shard comments page.html off          # hide the overlay again, comments are kept (on: show it)
```

With comments on, a bar at the top shows the page, the version (with a picker), the threads and
the Comment button, and a first visit gets a one-time note on how to comment. Each thread has a
numbered pin on the point it is about, colored by its state: open, resolved, or written on
another version. The list of threads filters open and resolved ones. Inviting a guest turns
comments on too.

With the plain link, the browser generates its own key and the reviewer types a name, any name.
A personal link carries a key you issued for a name, valid from any device that opens it until
you revoke it. Either way a key edits and deletes only its own comments. Since a typed name
proves nothing, a thread is resolved by whoever opened it or by a verified name: the team, the
owner, a personal link. A thread's history sits among its messages, at its moment: resolutions,
reopenings, deletions with a way to bring the comment back, and a mark on an edited message that
opens what it said before (for its author and the team only). A long thread folds its middle
replies, a send that fails stays under its field with a Retry, and on a phone the thread opens
as a sheet from the bottom.

To hear about new comments elsewhere, set `WEBHOOK_URL` (and `WEBHOOK_SECRET` to sign the body,
`X-Webshard-Signature: sha256=<hmac>`) with `wrangler secret put`.

### With an agent

The agent reads the open threads, applies them, answers the ones it leaves out and publishes the
next version, closing the threads it fixed:

```bash
shard comments page.html              # open threads as Markdown, numbered (--all: resolved too)
shard reply page.html 2 -m "Kept the photo: it is the client's brand"
shard push page.html --resolves 1,3 -m "Bigger title, button CTA"
```

The threads in `--resolves` close with that version and that note, which their reviewers read on
the page. The whole cycle is written for the agent as a skill,
[skills/webshard/SKILL.md](skills/webshard/SKILL.md), in the `SKILL.md` format that Claude Code,
Codex, Pi and OpenCode read. `make skill` links it into the skills folder of each agent
installed on the machine:

| Agent        | Folder                      |
| ------------ | --------------------------- |
| Claude Code  | `~/.claude/skills/webshard` |
| Codex        | `~/.codex/skills/webshard`  |
| Pi, OpenCode | `~/.agents/skills/webshard` |

The link points into the repository, so a `git pull` updates the skill too. Then ask the agent
to "publish this mock", "what did they say on the mock" or "apply the comments".

### Proposals

A proposal is a version the team looks at before the client does: it sits on the same link for
the team, while everyone else keeps seeing the latest version until a member accepts it.

```bash
shard pull <link> [dir]               # someone else's shard into a new folder, to work on
shard push page.html --propose -m "Studio first" --resolves 3   # offer it to the team
shard push page.html --propose 2 -m "Thinner border"           # update proposal 2
shard push page.html --propose new -m "Cards instead"          # another one from the same copy
shard proposals page.html             # open and decided proposals, with their links
shard comments page.html --proposal 2 # the threads written on proposal 2
shard accept page.html 2              # publish it as the next version
shard discard page.html 2 -m "Not now"
```

A proposal has its own preview link, its own threads (team only), and a comparison with the
latest version in the review page. Accepting it publishes it and resolves the threads it
answers; two proposals on the same thread are alternatives to choose from. Proposing turns the
shard's comments on. A copy pulled from a shard whose latest version is someone else's proposes:
a plain push there is refused, since it would reach the client at once, and `--publish`
publishes anyway.

When a newer version comes out, the server merges every open proposal onto it. One whose changes
collide is marked as in conflict until whoever made it updates it: `shard pull page.html
--proposal 2` brings it here merged with the latest version, markers included, to resolve and
propose again with `--propose 2`. Guests and the plain link never see proposals, and the CLI
prints a preview link without copying it. The rules are in
[docs/features/PROPOSALS.md](docs/features/PROPOSALS.md).

### Boards

A board lays several pages of shards out on one plane, at a link of its own: the screens of a
flow, the variants of a proposal, one page at two widths.

```bash
shard board new "Variants" pricing.html --proposals        # the latest version and every open proposal
shard board new "Flow" app/ --pages --at 390 --at 1440     # every page, on a phone and on a desktop
shard board add <board> checkout.html --page pay.html --at 390
shard board push board.json           # any layout, declared in JSON; again: same link
shard board pull <board> board.json   # the current layout as JSON, to change and push again
shard board show <board>              # sections, frames, order, arrows; notes, drawings, threads
shard board note <board> "Too much text" --near f2
shard invite <board> Mario            # a personal link: his name is verified on the board and its pages
shard comments <board>                # the board's threads, as for a shard
shard board ls                        # live boards (--all: removed and expired too)
shard board title <board> "Checkout flow"
shard board rm <board>                # stop serving it (--purge: delete it for good)
shard board restore <board>
```

`<board>` is a board file pushed, a link or an id. A board is composed, by you or an agent, and the
server places it: sections in rows, notes next to the frame they are about, arrows from the links
between its pages. Afterwards the team changes the layout by operations (move, resize, add a page,
rename a section), each one a revision that can be brought back, while anyone with the link leaves
notes, drawings and comments on it, which stay theirs. `--order` makes the frames a sequence. In the
browser you move around it and zoom, click a frame to use it (comment, open a proposal, follow its
links), and play it in order when it has one; the toolbar at the bottom adds notes, pen strokes,
arrows and comments anywhere on the plane, and for the team moves and resizes frames, adds pages and
sections, sets the reading order and keeps a history to look at and restore. Each frame is the
shard's review page, so comments and proposals work inside it, and it shows the shard live: a new
version appears on the board unless the frame pins one. A frame holding a proposal, with whatever
hangs on it, is left out for whoever is not on the team, so a board for a client does not rely on
them; every other note is read by everyone with the link. Outside the team a board opens only the
pages it shows, each at the version it shows: it never gives the links of its shards, and access
ends with the board. A board file pushed again is refused when someone changed the board since it
was pushed or pulled: `shard board pull` gets the current layout (`--force` replaces it anyway); the
notes of a file count only when it makes a new board. The JSON layout and the operations are in
[docs/features/BOARDS.md](docs/features/BOARDS.md).

### Team

The team are the people who publish and review with you: each member has a key per device, no
account.

```bash
shard team add Anna                   # a one-time invite for Anna (owner)
shard team                            # the team and the devices of each member
shard team link [Anna]                # another invite: for a device of yours, or of Anna's (owner)
shard team rm Anna                    # her keys stop working, her comments stay (owner)
shard log [page.html] [--limit 50]    # who did what, on one shard or on all of them
```

Anna opens the invite in her browser, which lands on the management page, or installs the CLI
(`make install`) and pastes the invite into `shard login`; each invite works once, on one device.
Members comment with their name verified on every shard and can mark a thread "team only",
hidden from guests and from the plain link. They use the CLI, the API and the MCP server like
the owner, except for managing the team and purging.

### Management page

`/_app/` on your domain is for the owner and the members, not for reviewers: the same work as
the CLI, in the browser.

It lists the shards with their open threads and proposals (searchable, filtered, twenty to a
page), shows each one with its versions, proposals, link, settings and guests, lists the boards,
manages the team and reads the activity log. Dropping a file or a folder on it publishes a new
shard, or a new version or a proposal for the shard on screen. A browser gets in through a
one-time invite: `shard team link` makes one for a device of yours.

### MCP

`/mcp` serves the same work to Claude and any MCP client: list and read shards, read the
comments, comment, reply and resolve, propose a version, compose boards, and publish, accept or
discard only when asked. A proposal or a publish over MCP sends only the text files it changes;
the rest is kept from the version it starts from.

- **claude.ai, Claude Desktop, mobile**: your browser must be on the team first, so open an
  invite in it (`shard team link` makes one for the owner). Then add a custom connector with the
  URL `https://<your host>/mcp`. Connecting opens a page on your host that asks to connect Claude
  as you; the connection stops working when you leave the team or that browser's key is revoked.
- **Claude Code**: `claude mcp add --transport http webshard https://<your host>/mcp`, which goes
  through the same consent page, or with `--header "Authorization: Bearer <key>"` and the key
  `shard login` saved in `~/.config/webshard/config.json`.

### API

The CLI, the management page and the MCP server all use `/_api`, which scripts can call too, with
`Authorization: Bearer <token>`: the owner's token or a member's key.

`POST /_api/mocks` and `PUT /_api/mocks/<id>` take multipart fields `file:<path>`, plus optional
`entry`, `label`, `ttl`, `message`, `resolves` (`1,3`), and on a push `base` and `force`; `GET`,
`PATCH` and `DELETE` work on `/_api/mocks/<id>`. Under it, `comments` (`GET`, `DELETE` on one,
`POST comments/<n>/replies`), `reviewers` (`GET`, `POST {name}`, and `DELETE` on one to revoke),
`proposals` and the files of each version and proposal
([docs/features/PROPOSALS.md](docs/features/PROPOSALS.md)). Next to them `boards`
([docs/features/BOARDS.md](docs/features/BOARDS.md)), `team`, `activity` and `me`.

## Development

```bash
make dev        # the Worker on :4630, shards on <label>.localhost:4630, local R2 and D1
make check      # format, prose language, typecheck, tests
make types      # regenerate worker-configuration.d.ts after a change to wrangler.jsonc
make logs       # live logs of the deployed Worker
make help       # every target
```

## Status

In daily use by its author to share design concepts and documents with clients and colleagues,
on a single Cloudflare account. Built for a small team: one owner token, a key per member
device, no accounts.

- **Deployed** (2026-12-09): versions, comments and personal links, isolated origins, the team,
  the management page, live updates and the review loop with an agent.
- **Built on `main`, not deployed yet**: proposals (with pushes that name their base and
  `shard pull`), boards and the MCP server. This README describes `main`: they need a Worker
  deployed from it.

What comes next is in [docs/ROADMAP.md](docs/ROADMAP.md), and what may come after in
[docs/BACKLOG.md](docs/BACKLOG.md).

## License

[MIT](LICENSE)
