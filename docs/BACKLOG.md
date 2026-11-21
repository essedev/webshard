# Backlog

What may come after the milestones in [ROADMAP.md](ROADMAP.md), by area and in no order. Most of
it belongs to the direction described there and waits for the same decisions.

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
  email mockbox does not send.
- The author of a comment can reopen it after it was resolved.
- Keyboard: comment, cancel, previous and next version, send.

## Agents

- **MCP server** on the same Worker, for clients without a shell: publish, list, read comments,
  resolve, invite, on the same functions as `/_api`. To check first: how claude.ai connectors
  authenticate; if they need OAuth it costs a full authorization flow in front of the keys.
- **Agents as labelled members**: a key of their own, shown as "agent of" a person in the review
  page and the activity log, revocable without touching the person's key.
- **No comment without an outcome**: `mock reply <n> -m "..."`, so a comment the agent does not
  apply gets the reason instead of silence.

## Housekeeping

- Periodic cleanup (Cron Trigger) of the files of mocks removed or expired more than N days ago,
  once R2 storage starts to matter.
