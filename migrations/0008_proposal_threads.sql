-- Threads written on a proposal instead of a version: always team-only, since only the team sees
-- proposals. Null for threads on a version, and for every comment written before proposals.
-- `version` keeps the version the proposal was made from, so the anchors stay comparable.

ALTER TABLE comments ADD COLUMN proposal INTEGER;
