-- Comments left on a mock and the people invited to leave them. Mock ids point at the R2
-- manifests: there is no mocks table, R2 stays the source of truth on what is served.

CREATE TABLE reviewers (
	id TEXT PRIMARY KEY,
	mock_id TEXT NOT NULL,
	name TEXT NOT NULL,
	role TEXT NOT NULL CHECK (role IN ('owner', 'reviewer')),
	-- SHA-256 of the key in the personal link; the key itself is never stored.
	key_hash TEXT NOT NULL UNIQUE,
	created_at TEXT NOT NULL,
	revoked_at TEXT
);

CREATE INDEX reviewers_mock ON reviewers (mock_id);

CREATE TABLE comments (
	id TEXT PRIMARY KEY,
	mock_id TEXT NOT NULL,
	version INTEGER NOT NULL,
	page TEXT NOT NULL,
	-- JSON: where on the page the comment points (selector, offset, text), see overlay.js.
	anchor TEXT NOT NULL,
	body TEXT NOT NULL,
	-- SHA-256 of the key that wrote it: a personal link key, or a key the browser generated.
	author_key_hash TEXT NOT NULL,
	author_name TEXT NOT NULL,
	-- Set when the author came through a personal link: the name is then verified.
	reviewer_id TEXT REFERENCES reviewers (id),
	resolved_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	deleted_at TEXT
);

CREATE INDEX comments_mock ON comments (mock_id, created_at);
