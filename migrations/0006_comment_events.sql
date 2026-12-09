-- What happened to the comments of a thread after they were written: edits with the text they
-- replaced, deletions, restorations, resolutions and reopenings with the resolution they undid.
-- Writing a comment is not an event: the comment row says who wrote what and when. Rows are only
-- ever added; a purge deletes them with the mock.

CREATE TABLE comment_events (
	id TEXT PRIMARY KEY,
	mock_id TEXT NOT NULL,
	thread_id TEXT NOT NULL,
	comment_id TEXT NOT NULL,
	at TEXT NOT NULL,
	kind TEXT NOT NULL,
	actor TEXT,
	verified INTEGER NOT NULL DEFAULT 0,
	detail TEXT
);

CREATE INDEX comment_events_thread ON comment_events (mock_id, thread_id, at);
