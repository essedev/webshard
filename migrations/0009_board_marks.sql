-- What people draw and write on a board: notes, strokes and arrows. The board's layout (sections,
-- frames, order) stays in R2 and belongs to the team; marks belong to whoever made them, like
-- comments, and anyone who may comment on the board may make one. Board ids point at R2 like mock
-- ids do. Comments on a board live in `comments`, with the board's id as `mock_id`.

CREATE TABLE board_marks (
	id TEXT PRIMARY KEY,
	board_id TEXT NOT NULL,
	kind TEXT NOT NULL CHECK (kind IN ('note', 'ink', 'arrow')),
	-- JSON: a note's text, color and width; a stroke's color, width and points; an arrow's color
	-- and its two ends, each free or attached to a frame or a note.
	data TEXT NOT NULL,
	-- The origin, relative to the frame or note named by `on`, or to the plane when it is null.
	x REAL NOT NULL,
	y REAL NOT NULL,
	"on" TEXT,
	author_key_hash TEXT NOT NULL,
	author_name TEXT NOT NULL,
	reviewer_id TEXT,
	member_id TEXT,
	team_only INTEGER NOT NULL DEFAULT 0,
	request_id TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	deleted_at TEXT
);

CREATE INDEX board_marks_board ON board_marks (board_id, created_at);

CREATE UNIQUE INDEX board_marks_request ON board_marks (board_id, request_id)
	WHERE request_id IS NOT NULL;

-- What happened to a mark after it was made: edits of a note's text with the text they replaced,
-- deletions, restorations. Moves are not events: the mark says where it is.
CREATE TABLE board_mark_events (
	id TEXT PRIMARY KEY,
	board_id TEXT NOT NULL,
	mark_id TEXT NOT NULL,
	at TEXT NOT NULL,
	kind TEXT NOT NULL,
	actor TEXT,
	verified INTEGER NOT NULL DEFAULT 0,
	detail TEXT
);

CREATE INDEX board_mark_events_board ON board_mark_events (board_id, at);
