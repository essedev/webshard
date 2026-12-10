# Boards

A board lays several pages of shards out on one plane, to look at side by side: the screens of a
flow, the variants a proposal offers, one page on a phone and on a desktop. It has a link of its
own, `/<id>/`, as secret as a shard's. Each frame on it is the shard's review page, embedded, so
comments, pins, threads and proposals work inside a frame exactly as on the shard's link.

A board is composed, not drawn: a person or an agent declares its sections, frames and notes
through the API, the CLI or the MCP server, and the server places them. Nobody drags things on it
in the browser; the browser is for looking, using one frame at a time, and commenting.

## What a composer sends

```json
{
	"title": "Lancio listino 2027",
	"sections": [
		{
			"title": "Varianti per il thread #3",
			"frames": [
				{ "id": "now", "shard": "<id or link>" },
				{ "id": "p1", "shard": "<id or link>", "proposal": 1, "title": "Proposta di Alessandro" }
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
- **Notes** sit under the frame they are `near`, stacked, and their section grows to hold them;
  notes near no frame go below the last section.
- **Order**: `"sections"` reads the frames in the order the sections list them, a list of frame
  ids sets any order, nothing means the board is not a sequence. A sequence can be played.
- **Arrows** are not sent: the server draws one from a page to another page of the same shard in
  the same section when the first links to the second, and one from a version to a proposal of
  the same page beside it. A link to a page shown in another section draws nothing: the arrow
  would cross the board.
- **Limits**: 24 frames, 12 sections, 40 notes per board.

Every change of layout replaces it whole and bumps `rev`; a writer that names the `rev` it read is
refused (409) when someone changed the board since. Boards are stored at `_boards/<id>.json` in R2
and written through the same conditional write as manifests.

## API

| Route                      | What it does                                       |
| -------------------------- | -------------------------------------------------- |
| `GET /_api/boards`         | live boards (`?all=1`: removed and expired too)    |
| `POST /_api/boards`        | creates one from a layout, plus `ttl`              |
| `GET /_api/boards/<id>`    | the board as stored, with its `url`                |
| `PUT /_api/boards/<id>`    | replaces the layout, with an optional `rev`        |
| `PATCH /_api/boards/<id>`  | `title`, `ttl`, `restore`                          |
| `DELETE /_api/boards/<id>` | removes it; `?purge=1` deletes it for good (owner) |

In the browser, `/_c/<id>/board` gives the layout with the address of each frame (the review page
with `?embed=1`) for whoever has the link, and a title for each frame: the composer's, or the
shard's name (the last part of its label without the extension, or the folder above an index
page, never a local path) with the page when it is not the entry. For anyone not on the team the
frames holding a proposal are not there at all, nor their notes, arrows and steps, and the row
closes the gap, its section narrowed to the frames it still holds; for the team such a frame says whose proposal it is, whether it conflicts with the
latest version, and once accepted shows the version it became. `/_c/<id>/live` signals a change
of layout to open pages. The review page may be framed by its own origin only
(`frame-ancestors 'self'`), which is what lets a board embed it.

The activity log has `board.create`, `board.update`, `board.edit`, `board.remove`,
`board.restore` and `board.purge`.

## In the browser

`/<id>/` draws the board (`assets/board.js`): drag or scroll to move, pinch or ctrl and the wheel
to zoom, 0 to see it all, 1 for 100%. Below 35% a click on a frame zooms to it; closer, a click
uses it: the frame takes clicks and scrolling, comments and proposals work inside it, and Esc, the
Esci button or a click on the background leave it. Following a link inside a frame in use to a page
another frame shows moves the view there. At most 8 frames are loaded at once, the nearest; the
others keep their place with their title. A board with an order has Riproduci, which walks the
frames in that order. The layout follows changes live.

Each frame is the review page with `?embed=1`: a compact bar without the mark, no first-visit
hint, no banner for an older version, links that keep `embed=1`, and Esc with nothing open hands
the frame back to the board.
