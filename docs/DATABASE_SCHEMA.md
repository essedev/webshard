# Database schema

D1 database `webshard`, binding `DB`, migrations in `migrations/` (`make db-migrate` applies them
to the remote database, `make dev` to the local one, the tests to theirs). It holds comments and
personal links, the marks people leave on boards, the team and its activity log: what a mock is
and whether it is served stays in the R2 manifest, so `mock_id` points at `_meta/<id>.json`, not
at a table, and a board's id at `_boards/<id>.json`.

## labels

The host of each mock: `CONTENT_ORIGIN` with the label filled in.

| Column       | Type | Notes                                                           |
| ------------ | ---- | --------------------------------------------------------------- |
| `label`      | TEXT | primary key: 8 random base32 characters, unique by construction |
| `mock_id`    | TEXT | unique; the manifest keeps a copy, read when serving            |
| `created_at` | TEXT |                                                                 |

A label already taken is drawn again; a mock that holds one keeps it, so claiming twice is safe.
A purge frees the label.

## members

The owner and the members of the team.

| Column       | Type | Notes                                                       |
| ------------ | ---- | ----------------------------------------------------------- |
| `id`         | TEXT | primary key                                                 |
| `name`       | TEXT | unique among active members (case-insensitive, in the code) |
| `role`       | TEXT | `owner` (one, made by the owner's first invite) or `member` |
| `created_at` | TEXT |                                                             |
| `removed_at` | TEXT | soft delete: their keys stop, their comments stay           |

## member_keys

One key per device of a member, handed out by an invite.

| Column       | Type | Notes                                                |
| ------------ | ---- | ---------------------------------------------------- |
| `id`         | TEXT | primary key                                          |
| `member_id`  | TEXT |                                                      |
| `key_hash`   | TEXT | unique, SHA-256 of the key                           |
| `device`     | TEXT | `browser` or `cli`                                   |
| `created_at` | TEXT |                                                      |
| `revoked_at` | TEXT | set when the member leaves or the device joins again |

## invites

| Column       | Type | Notes                                                   |
| ------------ | ---- | ------------------------------------------------------- |
| `id`         | TEXT | primary key                                             |
| `member_id`  | TEXT | who the key will belong to                              |
| `code_hash`  | TEXT | unique, SHA-256 of the code in the link                 |
| `created_at` | TEXT |                                                         |
| `expires_at` | TEXT | a week after `created_at`                               |
| `used_at`    | TEXT | set in the same statement that accepts it: one use only |

## activity

| Column      | Type | Notes                                                 |
| ----------- | ---- | ----------------------------------------------------- |
| `id`        | TEXT | primary key                                           |
| `at`        | TEXT | indexed                                               |
| `actor`     | TEXT | the name at the time; `owner` for the bare token      |
| `member_id` | TEXT | the member behind it, if any                          |
| `action`    | TEXT | `mock.push`, `guest.invite`, `team.add`, `team.join`… |
| `mock_id`   | TEXT | the mock it concerns, if any                          |
| `detail`    | TEXT | JSON: the version, the name, the fields changed       |

## reviewers

A person invited to comment with a personal link (`/<id>/#r=<key>`), on a mock or on a board and
the pages it shows.

| Column       | Type | Notes                                                            |
| ------------ | ---- | ---------------------------------------------------------------- |
| `id`         | TEXT | primary key, base62 like mock ids                                |
| `mock_id`    | TEXT | the mock or the board the link opens                             |
| `name`       | TEXT | given by the owner; shown as verified on the comments            |
| `role`       | TEXT | `owner` (the CLI's own link, `shard open`) or `reviewer`         |
| `key_hash`   | TEXT | unique, SHA-256 of the key; the key is returned once and dropped |
| `created_at` | TEXT | ISO 8601                                                         |
| `revoked_at` | TEXT | set by `shard revoke`: the key can no longer write               |

Two active reviewers of a mock cannot share a name (case-insensitive), so their comments can be
told apart; owners are exempt. The check is in the code, not an index, because revoked rows keep
their name. Purging a mock or a board deletes its reviewers, except those who signed a comment
elsewhere (a board's guest, on a shard it shows): those stay, revoked, for the comment's name.

## comments

| Column             | Type    | Notes                                                                                                                            |
| ------------------ | ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `id`               | TEXT    | primary key                                                                                                                      |
| `mock_id`          | TEXT    | indexed with `created_at`                                                                                                        |
| `version`          | INTEGER | the version of the mock the comment was written on; on a proposal, the one it starts from                                        |
| `page`             | TEXT    | a page of that version, `index.html` for example                                                                                 |
| `anchor`           | TEXT    | JSON from the overlay: selector, offset, text of the target                                                                      |
| `body`             | TEXT    | 1 to 4000 characters                                                                                                             |
| `author_key_hash`  | TEXT    | SHA-256 of the key that wrote it: only that key edits it                                                                         |
| `author_name`      | TEXT    | the reviewer's name, or the one the browser user typed                                                                           |
| `reviewer_id`      | TEXT    | set when written through a guest's personal link                                                                                 |
| `member_id`        | TEXT    | set when written by a member: any of their keys edits it                                                                         |
| `team_only`        | INTEGER | 1: hidden from guests and plain links; replies inherit it                                                                        |
| `parent_id`        | TEXT    | the comment a reply answers; one level, so never a reply                                                                         |
| `number`           | INTEGER | the thread's number in its mock, from 1, never reused; null on replies                                                           |
| `resolved_at`      | TEXT    | set by the thread's author or a verified name; reopening clears it                                                               |
| `resolved_by`      | TEXT    | the name of whoever resolved it                                                                                                  |
| `resolved_version` | INTEGER | the version that resolved it (a push or an accepted proposal); null when an update of a proposal resolved a thread written on it |
| `resolved_note`    | TEXT    | that version's message; reopening clears the three                                                                               |
| `created_at`       | TEXT    |                                                                                                                                  |
| `updated_at`       | TEXT    | changes when the body does                                                                                                       |
| `deleted_at`       | TEXT    | soft delete, by the author or by the owner; the author or the team restores                                                      |
| `request_id`       | TEXT    | the review page's id for the send; unique per mock when set, so a retry finds the comment                                        |
| `proposal`         | INTEGER | the proposal it was written on, null on a version; such threads are always team-only                                             |

A board's threads are comments too, with the board's id as `mock_id`, `version` 0, `page` empty
and an anchor `{ board: { x, y, on } }` (docs/features/BOARDS.md).

A thread takes `MAX(number) + 1` of its mock in the statement that inserts it, so two threads
never share a number; a unique partial index on `(mock_id, number)` holds it. A reply copies
`version`, `page` and `anchor` from the comment it answers, and only the comment
that opens a thread is resolved. A deleted thread opener with live replies is still listed, as a
placeholder without body or author.

## comment_events

What happened to a thread's comments after they were written. Rows are only added.

| Column       | Type    | Notes                                                                                                                                  |
| ------------ | ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `id`         | TEXT    | primary key                                                                                                                            |
| `mock_id`    | TEXT    | indexed with `thread_id` and `at`                                                                                                      |
| `thread_id`  | TEXT    | the comment that opens the thread                                                                                                      |
| `comment_id` | TEXT    | the comment the event is about: the opener or a reply                                                                                  |
| `at`         | TEXT    | ISO 8601                                                                                                                               |
| `kind`       | TEXT    | `edit`, `delete`, `restore`, `resolve` or `reopen`                                                                                     |
| `actor`      | TEXT    | the name at the time; `owner` for the bare token; null when unknown                                                                    |
| `verified`   | INTEGER | 1 when the name is verified (member, personal link, owner)                                                                             |
| `detail`     | TEXT    | JSON: `before` (edit), `text` (delete), `version` and `note` (resolve), `by`, `version` and `note` of the resolution a reopening undid |

An event is written in the same batch as the change to the comment. Writing a comment is not an
event: the comment row already records it.

`rm --purge` deletes the mock's rows in `comments`, `comment_events`, `reviewers` (with the exception
above) and `labels`, like its files in R2.

## board_marks

Notes, strokes and arrows on a board. The board's layout stays in R2; a mark belongs to whoever
made it, like a comment.

| Column            | Type    | Notes                                                                                                                             |
| ----------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `id`              | TEXT    | primary key                                                                                                                       |
| `board_id`        | TEXT    | indexed with `created_at`                                                                                                         |
| `kind`            | TEXT    | `note`, `ink` or `arrow`                                                                                                          |
| `data`            | TEXT    | JSON: a note's `text`, `color`, `w`; a stroke's `points`, `color`, `width`; an arrow's `from`, `to`, `color`; any may have `over` |
| `x`, `y`          | REAL    | the origin, relative to what `on` names, or to the plane; 0 on arrows, whose ends say it                                          |
| `on`              | TEXT    | the frame or note it is attached to; null on the plane                                                                            |
| `author_key_hash` | TEXT    | SHA-256 of the key that made it                                                                                                   |
| `author_name`     | TEXT    | the verified name, or the one the browser user typed                                                                              |
| `reviewer_id`     | TEXT    | set when made through a personal link                                                                                             |
| `member_id`       | TEXT    | set when made by a member: any of their keys changes it                                                                           |
| `team_only`       | INTEGER | 1: hidden from anyone outside the team                                                                                            |
| `request_id`      | TEXT    | the page's id for the send; unique per board when set, so a retry finds the mark                                                  |
| `created_at`      | TEXT    |                                                                                                                                   |
| `updated_at`      | TEXT    | changes when it moves or its data does                                                                                            |
| `deleted_at`      | TEXT    | soft delete, by its author or the team; the history brings it back                                                                |

## board_mark_events

What happened to a mark after it was made: `edit` (a note's text, with the text it replaced in
`detail.before`), `delete`, `restore`. Moves are not events. Columns as `comment_events`, with
`board_id` and `mark_id` instead of `mock_id`, `thread_id` and `comment_id`.

Purging a board deletes its rows here and its comments, with its layouts in R2.
