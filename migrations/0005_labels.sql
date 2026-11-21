-- The subdomain label of each mock: random and short, made unique by the primary key when the mock
-- is created. The manifest keeps a copy, so serving a file never reads this table.

CREATE TABLE labels (
	label TEXT PRIMARY KEY,
	mock_id TEXT NOT NULL UNIQUE,
	created_at TEXT NOT NULL
);
