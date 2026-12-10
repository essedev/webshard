# Cycles

What each unit of work delivered, newest first. The decisions it left are in
[DECISIONS.md](DECISIONS.md), what comes next in [ROADMAP.md](ROADMAP.md).

## 2026-12-10: the board becomes a workspace

Built on `main`, not deployed yet. Goal: a board people work on, not only one an agent composes
([features/BOARDS.md](features/BOARDS.md)).

- **Layout by operations**: move, resize, add a page, sections, order, restore, applied on the
  latest revision, so two people moving two frames never refuse each other. Each batch is a
  revision, folded with the same person's quick changes, the latest 200 kept and restorable.
- **Marks and board threads**: notes, strokes and arrows are marks in D1 (migration 0009), owned
  by their author and open to anyone who may comment, guests included; a board's threads are
  comments with the board's id. What hung on a frame that went away stays where it was.
- **The page**: a toolbar for notes, pen, arrows and comments anywhere on the plane, each
  attached to the frame or note under it and to the page element there (the review page in the
  frame asks the shard's frame what lies under a point); frames moved and resized with guides,
  pages added, the history browsed and restored; undo and redo per person, others' changes live,
  drawings reachable from the keyboard, bottom sheets on phones.
- MCP, CLI and the management page read and write the new model. Decision: #11 rewritten (the
  layout is the team's, the marks everyone's).

## 2026-12-09: proposals, boards, the MCP server, and a round with simulated users

Built on `main`, not deployed yet.

- **Proposals** ([features/PROPOSALS.md](features/PROPOSALS.md)), asked for by a colleague: a team
  member offers a version on the same link, answering comments; the server merges it onto every
  new version; accepting publishes it and resolves those comments. Pushes now name the version
  they start from, `shard pull` brings someone else's shard or merges a stale copy, and every
  manifest write is conditional, so two pushes at once never lose a version.
- **Boards** ([features/BOARDS.md](features/BOARDS.md)), from a "canvas" idea drawn as three
  directions in a concept: pages of shards on one plane, composed by a person or an agent, each
  frame the shard's review page embedded; Riproduci for a board with an order.
- **MCP server** at `/mcp`, on the same functions as `/_api`: a member key as bearer, or OAuth for
  claude.ai with a consent page.
- **A round with simulated users**: five agents acted as the owner at the terminal, a member
  proposing over the CLI and MCP, a client on a phone, a member using only the browser, and a
  coherence audit. What they found is fixed: local paths shown to clients on boards, conflict
  markers publishable over MCP, a browser drop deleting the other pages, a stale cached page, the
  clipboard overwritten by agents, one glossary across surfaces.
- Lucide icons replace the hand-drawn ones.

## 2026-12-09: deploy of the review loop

At `webshard.esse.dev`, shards on `<label>-webshard.esse.dev`; `mock.esse.dev` redirects there.
The shards stored before were moved to version 1 and given a label by a one-off endpoint, removed
after its run.

## 2026-12-08: mockbox becomes webshard

The `mock` command became `shard`; everything a person reads says shard.

## 2026-11-21: the review loop for any HTML

Five milestones, in order: isolated origins, team and roles, the management page, live updates,
and closing the loop with an agent (short comment numbers, `push --resolves`, the Markdown export,
the skill, the webhook).
