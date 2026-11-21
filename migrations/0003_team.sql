-- The team: members with a key per device, one-time invites that hand those keys out, and a log of
-- who did what. Guests stay in `reviewers`, tied to one mock.

CREATE TABLE members (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
	created_at TEXT NOT NULL,
	removed_at TEXT
);

CREATE TABLE member_keys (
	id TEXT PRIMARY KEY,
	member_id TEXT NOT NULL REFERENCES members (id),
	-- SHA-256 of the key; the key itself is returned once, when an invite is used.
	key_hash TEXT NOT NULL UNIQUE,
	device TEXT NOT NULL CHECK (device IN ('browser', 'cli')),
	created_at TEXT NOT NULL,
	revoked_at TEXT
);

CREATE INDEX member_keys_member ON member_keys (member_id);

CREATE TABLE invites (
	id TEXT PRIMARY KEY,
	member_id TEXT NOT NULL REFERENCES members (id),
	code_hash TEXT NOT NULL UNIQUE,
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	used_at TEXT
);

CREATE TABLE activity (
	id TEXT PRIMARY KEY,
	at TEXT NOT NULL,
	-- The name at the time, so the log still reads right after a member leaves.
	actor TEXT NOT NULL,
	member_id TEXT REFERENCES members (id),
	action TEXT NOT NULL,
	mock_id TEXT,
	detail TEXT
);

CREATE INDEX activity_at ON activity (at);

-- A comment by a member belongs to the member, not to one of their keys: any of their devices
-- edits it. Team-only threads are hidden from guests and plain links.
ALTER TABLE comments ADD COLUMN member_id TEXT REFERENCES members (id);
ALTER TABLE comments ADD COLUMN team_only INTEGER NOT NULL DEFAULT 0;
