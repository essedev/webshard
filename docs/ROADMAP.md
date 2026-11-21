# Roadmap

## Current state

Deployed and in daily use: uploads of files and folders, a stable link across pushes, expiry,
soft delete and purge, extra files with `--with`. Built, not yet deployed: versions, comments
with personal links and one-level threads.

## Next

- [ ] Deploy versions and comments: create the D1 database, `make deploy`, then
      `POST /_api/migrate-versions` once and drop the endpoint in the next commit.

## Direction under evaluation: a review loop for any HTML

Not committed. It is the shape mockbox takes if it grows from a single-user sharing tool into
something a small team uses with its clients. The milestones below start once the open decisions
are settled.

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

1. **Isolated origins.** The page with the bar and the comments stays on the main host; the mock
   runs in an iframe on its own subdomain of a dedicated content domain, served from the root of
   that subdomain. The two talk through `postMessage`, each checking the other's origin. Keys
   move to the origin of the bar, which gets a strict Content Security Policy. It comes first
   because it moves where the keys live, and everything after builds on that. It also lets a
   build with absolute paths work unchanged.
2. **Team and roles.** Owner, members and guests. A member has one key for the CLI and the
   browser, valid on every mock; a guest keeps today's personal link, tied to one mock.
   `mock team add|rm|ls`, and an activity log of pushes, invites, revocations and removals with
   their author.
3. **Management page** at `/_app/`, for whoever does not use a terminal: the list of mocks with
   open comments and expiry, one mock with its versions, links and guests, the team, the
   activity log, and publishing by dropping a file or a folder. Plain JavaScript on the same
   `/_api` routes as the CLI; without a key it answers the usual 404.
4. **Live updates.** One Durable Object per mock that only signals "something changed" over a
   hibernating WebSocket; browsers read the comments again. Data stays in D1 and permissions
   stay in the read. Reading again when the tab comes back to the foreground is the fallback.
5. **Closing the loop with the agent.** Short stable comment numbers,
   `mock push --resolves 1,2 -m "..."` that gives the version a message and resolves those
   comments with the version and a note, the Markdown export shaped around them, an agent skill
   with the whole cycle (it replaces the earlier idea of suggesting `mock push` from the skill
   that writes mocks), and a webhook on new comments.

What comes after is in [BACKLOG.md](BACKLOG.md).

### Open decisions

- **The content domain.** A domain of its own on Cloudflare, not a subdomain of one that hosts
  other services: their cookies would reach every mock. Milestone 1 cannot start without it.
- **The plain link becomes read-only.** Commenting would take a name someone assigned. It
  removes the identity the browser generates, which is already built, and simplifies the app.
- **Threads only the team sees.** Without them the team cannot review a mock before the client
  does on the same link.
- **One-time invites for members.** The key in the link is exchanged for one bound to that
  browser. Not for guests, who must be able to reopen the same link from another device.

### To check in the Cloudflare docs first

- Wildcard routes on Workers and the certificate that covers `*.<content-domain>`.
- Durable Objects and WebSocket hibernation on the free plan.

### Out on purpose

Live cursors and presence, editing the HTML in the browser, a login of its own (a team that
wants one puts Cloudflare Access in front), email and mentions, reactions, deploy targets other
than Cloudflare, and hosting anything that needs a server of its own.
