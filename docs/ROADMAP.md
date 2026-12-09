# Roadmap

## Current state

Deployed on 2026-12-09 at `webshard.esse.dev`, mocks on `<label>-webshard.esse.dev`: everything
below, from versions and comments to the five milestones of the review loop. The mocks stored
before were moved to version 1 and given a label by a one-off endpoint, removed after its run.

## Next

- [ ] Deploy proposals, boards and the MCP server (built 2026-12-09, not deployed yet), then
      connect claude.ai once and check that the connector sends its token after OAuth, and name
      the owner with `shard login --name`.
- [ ] After the first real round with a client, decide what comes next from
      [BACKLOG.md](BACKLOG.md).

## Boards

Asked for on 2026-12-09: a "canvas" mode where pages are pieces on a plane instead of the whole
screen. Three directions were drawn in a concept (an agent-composed board, a flow with an order,
a whiteboard people edit by dragging); chosen and built the same day: the agent-composed board
with an optional reading order that can be played, in [features/BOARDS.md](features/BOARDS.md).

## The persona round

On 2026-12-09, after proposals, boards and the MCP server, five testers impersonating users (the
owner from the terminal, a member proposing over the CLI and the MCP server, a client on a phone,
a member using only the browser) and a coherence audit went through every surface. What they
found is fixed in the commits that follow it; the rules it left are in the decisions below.

## Proposals and the MCP server

Asked for by a colleague on 2026-12-09: to propose changes to a shard instead of only commenting,
with more than one version, from an MCP client too. Built the same day, in
[features/PROPOSALS.md](features/PROPOSALS.md): proposals on the link for the team only,
answering threads, merged on the server onto every new version; pushes that name their base;
`shard pull`; the review page's comparison; the management page; the MCP server with OAuth.

## The review loop for any HTML

Chosen and built on 2026-11-21, all five milestones, to be deployed together. It is the shape webshard takes as it grows from a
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
(versions, no comments). webshard does not aim to do more than they do. What it keeps for itself:
a verified name without an account (the personal link), a version that says which comments it
resolves, and a size one person can read in an hour.

### Milestones, in order

1. **Isolated origins** (built). The page with the bar and the comments stays on the main host; the mock
   runs in an iframe on a host of its own, `<label>.<domain>/<id>/` or `<label>-webshard.<domain>/<id>/`. The label is random but
   not secret: hostnames often travel in clear in DNS queries even where ECH hides them in TLS, so
   the id stays in the path. The two sides talk through `postMessage`, each checking the other's
   origin; anchoring runs in a script inside the frame, the bar and the keys outside it, under a
   strict Content Security Policy. It comes first because it moves where the keys live, and
   everything after builds on that. Absolute paths stay unsupported: the id has to be in the path.
2. **Team and roles** (built). Owner, members and guests. A member has one key for the CLI and the
   browser, valid on every mock; a guest keeps today's personal link, tied to one mock.
   `shard team add|rm|ls`, and an activity log of pushes, invites, revocations and removals with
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
   `shard push --resolves 1,2 -m "..."` that gives the version a message and resolves those
   comments with the version and a note, the Markdown export shaped around them, an agent skill
   with the whole cycle (it replaces the earlier idea of suggesting `shard push` from the skill
   that writes mocks), and a webhook on new comments.

What comes after is in [BACKLOG.md](BACKLOG.md).

### Decisions

- **The name.** webshard, from 2026-12-08, with the `shard` command; it was mockbox with `mock`.
  A published page is any HTML, not only a mock, and the name says what it is: a piece of the web
  that stands on its own, the meaning of "artifact". The description is "self-hosted artifacts
  for any HTML": "artifact" explains, it is not a name, since open-artifacts is a similar
  project and Artifacts a feature of Claude. In code and in the API a published page is still a
  mock (`/_api/mocks`, `mock_id`). The R2 bucket of this install keeps the name `mockbox`.
- **The host names.** Mocks one level below a domain, the only depth Universal SSL covers for
  free; deeper names need the paid Advanced Certificate Manager. Two shapes, chosen in
  `CONTENT_ORIGIN`: `<label>.<domain>` on a domain of its own, `<label>-webshard.<domain>` beside
  other services. On 2026-12-09 webshard moves to `webshard.esse.dev` with the second, and `mock.esse.dev` only
  redirects there for good (`LEGACY_ORIGINS`), so the links sent before keep working: no domain to
  buy and nothing lost in the mocks, against being same-site with the other esse.dev services
  (ARCHITECTURE, "Deliberate limits"). A domain of its own is a change of configuration away.
  Serving mocks on the path with a CSP sandbox was weighed and kept for later (BACKLOG): no
  subdomains at all, but no storage in the mocks.
- **The plain link keeps commenting.** A personal link is an option for a verified name, never
  the only way in; the identity the browser generates stays.
- **Threads only the team sees**, so the team reviews a mock before the client does on the same
  link.
- **One-time invites for members**: the key in the link is exchanged for one bound to that
  browser. Not for guests, who must be able to reopen the same link from another device.
- **Proposals, not suggestions per comment** (2026-12-09). A comment carrying its own patch was
  weighed: several comments of one round would have made several versions, none with all the
  changes, and merging whole pages afterwards is fragile. A proposal is one round of work, a
  whole set of files, answering any number of threads; two proposals on one thread are the
  variants. Editing in the browser stays out.
- **The merge runs on the server** (2026-12-09), not only in the CLI: an MCP client has no git,
  and an author should never wait for whoever proposed to rebase by hand. A proposal that merges
  cleanly follows every new version; only a conflict goes back to whoever made it. A push stays
  strict, refused when behind even if it would merge, because it reaches the client at once.
- **Any member accepts** (2026-12-09): webshard has no author of a shard, members do everything
  on every shard, and adding one only for this would be a permission to manage.
- **Boards are composed, not drawn** (2026-12-09). A whiteboard people edit by dragging was
  weighed: it needs board-level comments with coordinates, concurrent edits of one layout and a
  toolbar, for a team whose pages an agent already writes. The agent declares the board, the
  server places it, the browser is for looking and commenting. Dragging stays in the backlog.
- **A frame is the shard's review page, embedded** (2026-12-09), not the shard's page alone:
  comments, pins and proposals work inside a frame without a second implementation. The cost is
  two documents per frame, hence at most 8 frames loaded at once.
- **Nothing local or internal reaches a guest** (2026-12-09): labels default to a name, every page
  names a shard by the same rule, an unnamed owner reads "il proprietario", a guest's board has no
  trace of proposals, and conflict markers are refused on the server, not only in the CLI.
- **The CLI touches the clipboard only for a person** (2026-12-09): it copies at a terminal only,
  never an invite or a proposal's preview, since agents and scripts run it too.
- **MCP with OAuth** (2026-12-09): a remote connector of claude.ai that needs authentication
  wants OAuth, and a token may not travel in the URL. The consent page reuses the member key the
  browser already holds, so there is no login of its own.

### Out on purpose

Live cursors and presence, editing the HTML in the browser, a login of its own (a team that
wants one puts Cloudflare Access in front), email and mentions, reactions, deploy targets other
than Cloudflare, and hosting anything that needs a server of its own.
