-- Replies: a comment with a parent belongs to that comment's thread. One level only, so the
-- parent is always a comment without a parent of its own; the code checks it.

ALTER TABLE comments ADD COLUMN parent_id TEXT REFERENCES comments (id);

CREATE INDEX comments_parent ON comments (parent_id);
