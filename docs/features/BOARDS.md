# Boards

A board lays several pages of shards out on one plane, to look at side by side: the screens of a
flow, the variants a proposal offers, one page on a phone and on a desktop. It has a link of its
own, `/<id>/`, as secret as a shard's. Each frame on it is the shard's review page, embedded, so
comments, pins, threads and proposals work inside a frame exactly as on the shard's link. For
anyone outside the team that link is all they get: [what a guest reaches](#what-a-guest-reaches).

A board holds two kinds of things, written by different people:

- **The layout**: title, sections, frames (which page, at what width, where), reading order. It
  belongs to the team: the owner and the members change it, from the board in the browser, the
  CLI, the MCP server or the API. It lives in R2 at `_boards/<id>.json`, and every change is a
  revision.
- **Marks and comments**: notes, strokes drawn by hand, arrows, and the board's comment threads.
  Anyone who may comment on the board makes them, guests included, under the same identities as
  a shard's comments, and each belongs to its author. They live in D1 (`board_marks`, and
  `comments` with the board's id as `mock_id`).

The layout is the argument the team presents; marks and comments are the discussion around it. A
guest cannot move the pages they were shown, but can circle them and write next to them.

## What a composer sends

```json
{
	"title": "Lancio listino 2027",
	"sections": [
		{
			"title": "Varianti per il thread #3",
			"frames": [
				{ "id": "now", "shard": "<id or link>" },
				{ "id": "p1", "shard": "<id or link>", "proposal": 1, "title": "Proposta di Anna" }
			]
		},
		{
			"title": "Da telefono",
			"frames": [
				{ "shard": "<id>", "width": 390 },
				{ "shard": "<id>", "page": "plans.html", "width": 390 }
			]
		}
	],
	"notes": [{ "text": "Una schermata sola per pagare", "near": "p1" }],
	"order": "sections"
}
```

- **Frames**: a shard by id or link; `version` pins one, `proposal` shows an open proposal (the
  team only), neither shows the latest version. `page` is a page of it (its entry when absent).
  `width` is the width the page renders at, 280 to 2560 (1440 by default); `height` defaults to
  a phone, tablet or desktop window for that width. `x` and `y` place a frame by hand; without
  them the server puts it after the previous one in its section.
- **Sections** stack from the top, each a row of frames in the order given.
- **Notes** are taken only when the board is made: each becomes a note of the composer, attached
  under the frame it is `near` (stacked, its section grown to hold them), or below the last
  section. Later notes are marks, like anyone else's.
- **Order**: `"sections"` reads the frames in the order the sections list them, a list of frame
  ids sets any order, nothing means the board is not a sequence. A sequence can be played.
- **Arrows** are not sent: the server draws one from a page to another page of the same shard in
  the same section when the first links to the second, and one from a version to a proposal of
  the same page beside it. A link to a page shown in another section draws nothing: the arrow
  would cross the board. They are drawn again whenever frames come, go or change page.
- **Limits**: 24 frames, 12 sections, 40 notes at creation.

## What a guest reaches

Outside the team, a frame opens its shard at the version it shows: every page of that version, not
only the one on the board, since the links between pages must work. A page a guest must not see does
not belong in that shard. Nothing else of the shard is reachable. A guest never receives a shard's
id: each frame is at `/<board>~<frame>/<path>`, and the same segment stands for the id on the
content host and under `/_c/` (`comments`, `live`). Through it there is only the version the frame
shows: no other version, no proposal, no list of versions beyond that one. It stops answering when
the board, the frame or the shard goes away. The team gets the shards' own links, since it can open
them anyway.

- **Identity** is the board's: the browser's key, or a personal link, made with
  `shard invite <board> <name>` or from the board's Ospiti tab in the management page, which gives
  the same verified name on the plane and in every frame. A revoked link is refused everywhere,
  boards and shards. A personal link of a shard gives no name on a board that shows it.
- **Threads**: the ones written on the version on show, and the guest's own from earlier ones. In
  them, the version and the note that closed a thread are told only when that version is the one on
  show, and the proposal a version came from never.
- **A new version while someone writes**: a frame that follows its shard moves on to the new
  version by itself once nothing is being written in it, on the shard's entry page when the page
  on show is gone. Until then a comment or an answer on the version before is still taken. A
  pinned frame takes comments on its version only.
- **Accepted limits**: the JavaScript of a shard can read the board's id in its own address, and
  whoever publishes a shard is on the team; a live connection already open on a frame goes on
  hearing "changed", with nothing else in it, after the frame is removed.

## Changing the layout

A change is a list of operations, applied in order on the latest revision:

| Operation          | Fields                                                                    |
| ------------------ | ------------------------------------------------------------------------- |
| `move_frame`       | `id`, `x`, `y`, `section` (to move it into another section, or `null`)    |
| `resize_frame`     | `id`, `w`, `h`                                                            |
| `add_frame`        | a frame as above, plus `section`; at the end of that row without `x`, `y` |
| `set_frame`        | `id`, and any of `page`, `version`, `proposal`, `title`                   |
| `remove_frame`     | `id`                                                                      |
| `bring_back_frame` | `id`: a frame removed lately, as it was and in its place in the order     |
| `add_section`      | `title`, `note`, `x`, `y`                                                 |
| `move_section`     | `id`, `x`, `y`: its frames move with it                                   |
| `rename_section`   | `id`, `title`, `note`                                                     |
| `remove_section`   | `id`: its frames stay, outside any section                                |
| `set_order`        | `order`                                                                   |
| `set_title`        | `title`                                                                   |
| `replace_layout`   | `layout`: a whole layout as above, without notes                          |
| `restore`          | `rev`: the layout of that revision, as a new one                          |

An operation that names a frame or section someone removed meanwhile fails alone, with `code:
"gone"` and who removed it; one past a limit fails with `code: "limit"`; the others apply. Two
people moving the same frame: the last one wins. A `set_order` leaves out the frames removed
meanwhile. A frame can be renamed or brought back even when its shard is gone. The board remembers
the latest 100 removals. A malformed batch is refused whole (400), and so is one that names a `rev`
the board has moved past (409). A `requestId` makes the batch safe to send again: the same answer
comes back and nothing is applied twice.

A frame moved or resized by hand fixes every frame of its section where it stands: the server no
longer lays that row out, so nothing moves under the hands of whoever arranges it. A section's
box follows its frames (80 of margin, the title above); an empty one keeps the box it was given.

**Revisions.** Each batch is a revision; the board keeps an index of the latest 200 (`history`),
and each one's layout at `_board-revs/<id>/<rev>.json`, outside `_boards/` so that listing boards
never reads them. Batches by the same person less than 10 seconds apart fold into one revision
(dragging a frame around for a minute is one step), except a restore or a whole new layout,
which are steps of their own. Restoring makes a new revision equal to an old one: the past is
never rewritten.

When a frame leaves the board (removed, or not in a restored layout), what hung on it stays where
it was seen: its marks and the ends of arrows on it become points of the plane, and so do the
board threads attached to it, which then say they were on a frame (`was: "frame"`).

## Marks

A mark is a note (`text`, `color`, `w`), a stroke (`points`, `color`, `width`) or an arrow (`from`,
`to`, `color`). Each sits on the plane or on a frame or a note (`on`), with its origin relative to
it, so it follows when that frame or note moves; an arrow's two ends attach each on its own. Any
of them may carry `over`, the element of the page it was drawn on (`{ selector, text }`, as the
frame names it), which is what an agent reads instead of the drawing. Colors are 1 to 4.

- Made by anyone who may comment on the board: a member, a guest with a personal link, a browser
  with its key and the name it typed. A member may mark a note or a drawing team-only.
- Moved, changed or deleted by its author or by the team. Deleting is soft and the history
  brings it back. Marks on a deleted note are detached where they were; threads on a deleted mark
  keep it as their anchor, with the point their pin stood at, so they come back with it. A mark
  that comes back after the frame or the note it was on has gone lands on the plane, where it was.
- For anyone outside the team, nothing attached to a frame holding a proposal exists, directly or
  through a note, and nothing team-only.
- Limits: 600 per board, 150 per author outside the team, 2,000 points per stroke, 4,000
  characters per note.

## Comments

A board's threads are comments with the board's id: numbered, answered, resolved, with their
history and the webhook, like a shard's. Their anchor is `{ board: { x, y, on } }`: a point of
the plane, of a frame (relative to it) or of a mark (the pin then stands at a note's top right
corner, a stroke's last point, an arrow's tip, and follows it). They have version 0 and no page.
A comment on a page inside a frame is the shard's, written in the frame as on the shard's link.

## API

| Route                                         | What it does                                                    |
| --------------------------------------------- | --------------------------------------------------------------- |
| `GET /_api/boards`                            | live boards (`?all=1`: removed and expired too)                 |
| `POST /_api/boards`                           | creates one from a layout, plus `ttl`                           |
| `GET /_api/boards/<id>`                       | the board as stored, with its `url`                             |
| `PUT /_api/boards/<id>`                       | replaces the layout, with an optional `rev`                     |
| `PATCH /_api/boards/<id>`                     | `title`, `ttl`, `restore`                                       |
| `DELETE /_api/boards/<id>`                    | removes it; `?purge=1` deletes it for good (owner)              |
| `POST /_api/boards/<id>/ops`                  | `ops`, optional `rev` and `requestId`                           |
| `GET /_api/boards/<id>/revs`                  | the revisions, newest first, and what marks went through        |
| `GET /_api/boards/<id>/revs/<rev>`            | the layout of a revision, with its `view` as a browser draws it |
| `POST /_api/boards/<id>/restore`              | `rev`: a new revision with that layout                          |
| `GET`, `POST /_api/boards/<id>/reviewers`     | the personal links; a new one (`name`), its key returned once   |
| `DELETE /_api/boards/<id>/reviewers/<rid>`    | revokes one                                                     |
| `GET`, `POST /_api/boards/<id>/marks`         | the marks; a new one, as the caller                             |
| `GET`, `POST /_api/boards/<id>/comments`      | the threads; a new one or a reply (`parent`)                    |
| `POST /_api/boards/<id>/comments/<n>/replies` | a reply to thread `n`                                           |
| `PATCH /_api/boards/<id>/comments/<n or id>`  | `resolved`, `body`                                              |
| `DELETE /_api/boards/<id>/comments/<id>`      | deletes a comment                                               |

In the browser, `/_c/<id>/board` gives, for whoever has the link, the layout with the address of
each frame (the review page with `?embed=1`, at the board's own address for a guest), its marks, its
threads, and how many threads are open on the page each frame shows (`threads`). Each frame has a
title: the composer's, or the shard's name (the last part of its label without the extension, or the
folder above an index page, never a local path) with the page when it is not the entry. For anyone
not on the team the frames holding a proposal are not there at all, nor their arrows, steps, marks
and threads, and the row closes the gap, its section narrowed to the frames it still holds; for the
team such a frame says whose proposal it is, whether it conflicts with the latest version, and once
accepted shows the version it became. `lastBy` names who made the latest change of layout.

`/_c/<id>/marks` (`GET`, `POST`, and `PATCH`, `DELETE` on `/<mark>`) and `/_c/<id>/comments`
(as a shard's, with `/<comment>/history`) take the same keys as a shard's comments; writes outside
the team share the comments' rate limit. `/_c/<id>/live` tells open pages what changed, as JSON:
`{ kind: "layout", rev }`, `{ kind: "marks" }`, `{ kind: "comments" }`, `{ kind: "board" }`; each
page reads that part again with its own key. The review page may be framed by its own origin only
(`frame-ancestors 'self'`), which is what lets a board embed it.

A board's notes from before notes were marks move to marks by its composer the first time the
board is read.

The activity log has `board.create`, `board.update` (a batch that starts a step of the history),
`board.edit`, `board.remove`, `board.restore` and `board.purge`.

## In the browser

`/<id>/` draws the board (`assets/board.js`): drag or scroll to move, pinch or ctrl and the wheel
to zoom, 0 to see it all, 1 for 100%. Below 35% a click on a frame zooms to it; closer, a click
uses it: the frame takes clicks and scrolling, comments and proposals work inside it, and Esc, the
Esci button or a click on the background leave it. Following a link inside a frame in use to a page
another frame shows moves the view there. At most 8 frames are loaded at once, the nearest; the
others keep their place with their title. A board with an order has Riproduci, which walks the
frames in that order.

The toolbar at the bottom holds the tools: select (V), note (N), pen (P), arrow (A) and comment (C),
undo and redo, and for the team Pagina, which adds one. A stroke, an arrow end or a comment made
over a loaded frame asks that frame's page which element lies under the point (`elementAt`, at most
300 ms) and keeps it as `over` or `element`, so the mark still says what it was about after the page
changes. Each drawing is a focusable button in Tab order after the frames and notes, so it can be
selected, commented on and deleted from the keyboard. Undo and redo are this person's, in this tab,
over layout operations and mark changes alike; a step whose object someone else changed in the
meantime is skipped with a message, and one the network cuts short goes on from where it stopped at
the next try. A guest names themselves once, at their first annotation (`webshard:name`).

For the team, frames move by their head and resize by the corner, with guides to their neighbours
(Alt turns them off); a move is applied at once and rolled back with a message when the server
refuses it. The board's menu makes a section and sets the reading order (Ordine di lettura); pages
are dragged into a section, by the pointer that holds them. A key held down to move something is one
change, sent when the keys rest. The side panel holds the comments, on the board and in its pages,
and the history: a past revision opens read-only behind a banner and Ripristina questa versione
restores it; a deleted mark can be restored from there too. Nascondi i risolti hides resolved pins
and the drawings whose threads are all resolved. Changes made by others arrive live and move into
place with the name of who made them; `?` lists the shortcuts.

Writes go out one at a time, and a read waits for them, so an older answer never takes back what
was just done. A write that fails for a passing reason (the network, a limit, the server) is taken
off the screen and offered again with Riprova, which does nothing over a newer change; a note that
could not be saved keeps its message, with its text, until it is dealt with. Offline, the writing
tools switch off and the page tries again by itself. `#i=` in the address accepts an invite to the
team, `#r=` a personal link, as on a shard.

Each frame is the review page with `?embed=1`: a compact bar without the mark, no first-visit
hint, no banner for an older version, links that keep `embed=1`, and Esc with nothing open hands
the frame back to the board.
