-- Stable numbers for threads, and how a thread was resolved: the agent reads "#3", fixes it, and
-- the version it pushes says which numbers it resolves and how.

ALTER TABLE comments ADD COLUMN number INTEGER;
ALTER TABLE comments ADD COLUMN resolved_by TEXT;
ALTER TABLE comments ADD COLUMN resolved_version INTEGER;
ALTER TABLE comments ADD COLUMN resolved_note TEXT;

-- Threads that exist already get numbers in the order they were opened.
UPDATE comments SET number = (
	SELECT n FROM (
		SELECT id, ROW_NUMBER() OVER (PARTITION BY mock_id ORDER BY created_at, id) AS n
		FROM comments WHERE parent_id IS NULL
	) AS numbered WHERE numbered.id = comments.id
) WHERE parent_id IS NULL;

CREATE UNIQUE INDEX comments_number ON comments (mock_id, number) WHERE number IS NOT NULL;
