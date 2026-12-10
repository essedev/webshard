# Backlog

What may come after the work in [ROADMAP.md](ROADMAP.md), by area and in no order. Most of
it follows the direction in [DECISIONS.md](DECISIONS.md) and waits for the same choices.

## Documents and demos

A mock is any static HTML, and the three common kinds ask different things of comments.

- **Comment on a sentence.** In a document the natural gesture is selecting text. Today's anchor
  takes the whole element, so a whole paragraph. The anchor would keep the selected words with
  what comes before and after them.
- **The screen inside the anchor.** A demo, or a document with pages, shows different screens at
  one link. The comment keeps the inner address (path and hash) and opening it goes back there.
  State that is not in the address, like an open dialog, is not restored.
- **Fallback to the entry page**, as an option per mock: a demo that changes the address without
  reloading gives a 404 when reloaded on an inner screen.
- **Absolute paths.** A build that loads `/assets/...` finds nothing, since the id must stay in
  the path (milestone 1). A Service Worker on the mock's subdomain could add the prefix; whether
  one registers inside a cross-site frame in every browser is to be checked first.
- **Comments only from personal links**, as a switch per mock and off by default.
- **Clean link**: the same mock without the bar and the comments, to present a demo or send a
  finished document.

## Review page

- Width presets (desktop, tablet, phone) for the mock, and the width a comment was written at
  kept in its anchor.
- Scroll position kept when switching version, so before and after compare at a glance.
- One line of welcome the first time a guest opens a personal link, with who invited them and
  the one gesture to learn.
- "New since your last visit" for guests, remembered by the browser: the substitute for the
  email webshard does not send.
- A name for the owner: the owner's token has none, so a thread the owner resolves reads
  "resolved by the owner".
- Keyboard: comment, cancel, previous and next version, send.

## Agents

- **OAuth grants in the management page**: the connections each member gave Claude, and a way
  to revoke one without removing the member or their browser key.
- **Agents as labelled members**: a key of their own, shown as "agent of" a person in the review
  page and the activity log, revocable without touching the person's key.

## Boards

- **The board as the access perimeter for guests**: today a board's link hands out the links of
  its shards. For anyone outside the team, frames would be served through the board
  (`/<board>/~f/<frame>/`), without the shard's id or its list of versions, only the pages of
  that version, and access would end when the board or the frame goes away; a personal link for
  the board (`shard board invite`) would hold in all its frames. To decide before a board goes to
  a client.
- **Do guests draw?** Give a board to two real clients and count strokes and comments; if they
  draw little, the pen goes away for guests without touching the rest.
- **Sections and reading order from the browser**: the page moves, renames and removes sections,
  but a new section and the order still come from the CLI, the MCP server or the API.
- **Previews of frames far away** as images instead of live frames: a frame of another origin
  cannot be captured in the browser, so it needs Cloudflare's Browser Rendering (paid).

## Access

- **A PIN per mock**, to see it at all: a short code asked once per browser, on top of the link.
  It guards against a link that leaks without its message (a screenshot, a forwarded chat), and
  changing it cuts everyone out without changing the link. It costs a gate on the mock's own host
  too, where the frame loads files without a key (a cookie set there after the PIN), and a rate
  limit on attempts. For a mock that must stay private, Cloudflare Access in front already works.
- **A small store per mock** for demos without a backend (a form that stays filled, a cart):
  `get` and `set` on a key, scoped to the mock. The mock's JavaScript is untrusted and anyone with
  the link could write, so it needs limits on size and rate; worth it once a real demo asks.

## Install

- **Mocks on the path, for installs without subdomains**, like a Worker on `workers.dev`, which
  takes no wildcard names. The mock's files would be served under the app host with
  `Content-Security-Policy: sandbox` without `allow-same-origin`, which gives them an opaque
  origin even when opened outside the frame. What it costs: localStorage, sessionStorage,
  IndexedDB and cookies throw in the mock (an in-memory stand-in injected before the page's
  scripts keeps simple pages working, but forgets on reload, and whether it can be installed in
  time in every browser is to be checked), files fetched by the mock need
  `Access-Control-Allow-Origin`, and the review page must check frame messages by window, since
  the origin is `null`. A second way of serving to keep tested; worth it once someone needs it.

## Housekeeping

- Periodic cleanup (Cron Trigger) of the files of mocks removed or expired more than N days ago,
  once R2 storage starts to matter.
