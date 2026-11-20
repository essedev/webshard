# Database schema

D1 database `mockbox`, binding `DB`, migrations in `migrations/` (`make db-migrate` applies them
to the remote database, `make dev` to the local one, the tests to theirs). It holds comments and
personal links only: what a mock is and whether it is served stays in the R2 manifest, so
`mock_id` points at `_meta/<id>.json`, not at a table.

## reviewers

A person invited to comment with a personal link (`/<id>/#r=<key>`).

| Column       | Type | Notes                                                            |
| ------------ | ---- | ---------------------------------------------------------------- |
| `id`         | TEXT | primary key, base62 like mock ids                                |
| `mock_id`    | TEXT | the mock the link opens                                          |
| `name`       | TEXT | given by the owner; shown as verified on the comments            |
| `role`       | TEXT | `owner` (the CLI's own link, `mock open`) or `reviewer`          |
| `key_hash`   | TEXT | unique, SHA-256 of the key; the key is returned once and dropped |
| `created_at` | TEXT | ISO 8601                                                         |
| `revoked_at` | TEXT | set by `mock revoke`: the key can no longer write                |

Two active reviewers of a mock cannot share a name (case-insensitive), so their comments can be
told apart; owners are exempt. The check is in the code, not an index, because revoked rows keep
their name.

## comments

| Column            | Type    | Notes                                                       |
| ----------------- | ------- | ----------------------------------------------------------- |
| `id`              | TEXT    | primary key                                                 |
| `mock_id`         | TEXT    | indexed with `created_at`                                   |
| `version`         | INTEGER | the version of the mock the comment was written on          |
| `page`            | TEXT    | a page of that version, `index.html` for example            |
| `anchor`          | TEXT    | JSON from the overlay: selector, offset, text of the target |
| `body`            | TEXT    | 1 to 4000 characters                                        |
| `author_key_hash` | TEXT    | SHA-256 of the key that wrote it: only that key edits it    |
| `author_name`     | TEXT    | the reviewer's name, or the one the browser user typed      |
| `reviewer_id`     | TEXT    | set when written through a personal link                    |
| `parent_id`       | TEXT    | the comment a reply answers; one level, so never a reply    |
| `resolved_at`     | TEXT    | anyone taking part can resolve or reopen                    |
| `created_at`      | TEXT    |                                                             |
| `updated_at`      | TEXT    | changes when the body does                                  |
| `deleted_at`      | TEXT    | soft delete, by the author or by the owner                  |

A reply copies `version`, `page` and `anchor` from the comment it answers, and only the comment
that opens a thread is resolved. A deleted thread opener with live replies is still listed, as a
placeholder without body or author.

`rm --purge` deletes the rows of the mock in both tables, like its files in R2.
