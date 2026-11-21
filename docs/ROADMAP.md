# Roadmap

## Current state

Deployed and in daily use: uploads of files and folders, a stable link across pushes, expiry,
soft delete and purge, extra files with `--with`. Built, not yet deployed: everything below,
from versions and comments to the five milestones of the review loop.

## Next

- [ ] Register the domain: the name stays mockbox; on 2026-11-21 RDAP found no registration for
      `mockbox.dev` or `mockbox.page` (`mockbox.app` is taken). A zone that hosts nothing else.
- [ ] Deploy: set the domain and the D1 id in `wrangler.jsonc` (`make deploy` refuses the
      examples), add the proxied wildcard DNS record, `make deploy`, then
      `POST /_api/migrate-versions` once (versions and subdomain labels for the mocks stored
      before) and drop the endpoint in the next commit. Keep `mock.esse.dev` as a permanent
      redirect to the new domain, so the links already sent keep working.
- [ ] After the first real round with a client, decide what comes next from
      [BACKLOG.md](BACKLOG.md).

## The review loop for any HTML

Chosen and built on 2026-11-21, all five milestones, to be deployed together. It is the shape mockbox takes as it grows from a
single-user sharing tool into something a small team uses with its clients.

The loop: an agent writes an HTML page (a prototype, a document, a demo without a backend), one
command publishes it, colleagues and clients comment on the exact spot without creating an
account, the agent reads the comments, publishes the next version and closes them. Three rules
keep it small: one identity mechanism (a random key per person, for the CLI and the browser), no
accounts, everything inside one Cloudflare account.

Similar open source projects exist, as their READMEs described them in November 2026:
[sharehtml](https://github.com/jonesphillip/sharehtml) (comments and live presence, no
versions), [artifact-server](https://github.com/plannotator/artifact-server) (versions, comments,
team login, many deploy targets) and [open-artifacts](https://github.com/coda0HQ/open-artifacts)
(versions, no comments). mockbox does not aim to do more than they do. What it keeps for itself:
a verified name without an account (the personal link), a version that says which comments it
resolves, and a size one person can read in an hour.

### Milestones, in order

1. **Isolated origins** (built). The page with the bar and the comments stays on the main host; the mock
   runs in an iframe at `<label>.<domain>/<id>/`, one subdomain per mock. The label is random but
   not secret: hostnames often travel in clear in DNS queries even where ECH hides them in TLS, so
   the id stays in the path. The two sides talk through `postMessage`, each checking the other's
   origin; anchoring runs in a script inside the frame, the bar and the keys outside it, under a
   strict Content Security Policy. It comes first because it moves where the keys live, and
   everything after builds on that. Absolute paths stay unsupported: the id has to be in the path.
2. **Team and roles** (built). Owner, members and guests. A member has one key for the CLI and the
   browser, valid on every mock; a guest keeps today's personal link, tied to one mock.
   `mock team add|rm|ls`, and an activity log of pushes, invites, revocations and removals with
   their author.
3. **Management page** (built) at `/_app/`, for whoever does not use a terminal: the list of mocks with
   open comments and expiry, one mock with its versions, links and guests, the team, the
   activity log, and publishing by dropping a file or a folder. Plain JavaScript on the same
   `/_api` routes as the CLI; the page holds no data, and without a key it shows only how to get
   in (a static page cannot know about a key kept in the browser).
4. **Live updates** (built). One Durable Object per mock that only signals "something changed" over a
   hibernating WebSocket; browsers read the comments again. Data stays in D1 and permissions
   stay in the read. Reading again when the tab comes back to the foreground is the fallback.
5. **Closing the loop with the agent** (built). Short stable comment numbers,
   `mock push --resolves 1,2 -m "..."` that gives the version a message and resolves those
   comments with the version and a note, the Markdown export shaped around them, an agent skill
   with the whole cycle (it replaces the earlier idea of suggesting `mock push` from the skill
   that writes mocks), and a webhook on new comments.

What comes after is in [BACKLOG.md](BACKLOG.md).

### Decisions

- **The domain.** One domain for the product, hosting nothing else and setting no cookies: the
  bar at its apex, mocks one level below (`<label>.<domain>`), the only depth Universal SSL
  covers for free; deeper names need the paid Advanced Certificate Manager. A Worker route
  `*.<domain>/*` with a proxied wildcard DNS record; Custom Domains take no wildcards. The name
  of the product, and so the domain, is open and needed only for the deploy: in code it is
  configuration, and `<label>.localhost` in development.
- **The plain link keeps commenting.** A personal link is an option for a verified name, never
  the only way in; the identity the browser generates stays.
- **Threads only the team sees**, so the team reviews a mock before the client does on the same
  link.
- **One-time invites for members**: the key in the link is exchanged for one bound to that
  browser. Not for guests, who must be able to reopen the same link from another device.

### Out on purpose

Live cursors and presence, editing the HTML in the browser, a login of its own (a team that
wants one puts Cloudflare Access in front), email and mentions, reactions, deploy targets other
than Cloudflare, and hosting anything that needs a server of its own.
