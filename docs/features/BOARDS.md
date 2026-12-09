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
- **Notes** sit to the right of the frame they are `near`, or below the last section.
- **Order**: `"sections"` reads the frames in the order the sections list them, a list of frame
  ids sets any order, nothing means the board is not a sequence. A sequence can be played.
- **Arrows** are not sent: the server draws one from a page to another page of the same shard
  shown on the board when the first links to the second (in the same section when the second is
  shown twice), and one from a version to a proposal of the same page beside it.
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
with `?embed=1`) for whoever has the link. A frame holding a proposal keeps its place but has no
address, no title and no arrows for anyone who is not on the team. `/_c/<id>/live` signals a change
of layout to open pages. The review page may be framed by its own origin only
(`frame-ancestors 'self'`), which is what lets a board embed it.

The activity log has `board.create`, `board.update`, `board.edit`, `board.remove`,
`board.restore` and `board.purge`.
