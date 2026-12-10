# Decisions

What binds the project's future, with the alternative it ruled out. Each entry says what it binds;
the how lives in the file it points to. An entry that changes is rewritten, and one that no longer
holds is marked superseded.

## 1. A review loop that stays small

Active, 2026-11-21. webshard is the loop where an agent writes an HTML page, one command publishes
it, people comment on the exact spot without an account, and the agent applies the comments and
publishes the next version. Three rules keep it small: one identity mechanism (a random key per
person, for the CLI and the browser), no accounts, everything inside one Cloudflare account.
Similar projects (sharehtml, artifact-server, open-artifacts) were read in November 2026; webshard
does not aim to do more than they do, and keeps for itself a verified name without an account, a
version that says which comments it resolves, and a size one person can read in an hour.

## 2. Each shard on an origin of its own

Active, 2026-11-21. The page with the bar, the comments and the keys stays on the app's host; the
shard runs in a frame on `<label>.<domain>` or `<label>-webshard.<domain>`, and the two talk only
through `postMessage`, under a strict Content Security Policy. A shard's script can never reach a
key. The label is random but not secret, so the id stays in the path, and absolute paths in a
shard stay unsupported. Serving shards on the path with a CSP sandbox was weighed and kept for
later: no subdomains, but no storage in the shards ([ARCHITECTURE.md](ARCHITECTURE.md)).

## 3. The host names

Active, 2026-12-09. Shards sit one level below a domain, the only depth Universal SSL covers for
free. This install moved to `webshard.esse.dev` with `<label>-webshard.esse.dev`, and
`mock.esse.dev` only redirects there for good (`LEGACY_ORIGINS`), so the links sent before keep
working: no domain to buy, against being same-site with the other esse.dev services. A domain of
its own is a change of configuration away.

## 4. The name

Active, 2026-12-08. webshard, with the `shard` command; it was mockbox with `mock`. A published
page is any HTML, and a shard is a piece of the web that stands on its own. "Self-hosted artifacts
for any HTML" describes it without being a name, since Artifacts is a feature of Claude. In code,
in the API and in the activity log a published page is still a mock, and this install's R2 bucket
keeps the name `mockbox`.

## 5. The plain link keeps commenting

Active, 2026-11-21. A personal link is the way to a verified name, never the only way in: whoever
has the plain link comments with a key their browser generates and a name they type.

## 6. Threads only the team sees

Active, 2026-11-21. A thread can be the team's, so the team reviews a shard before the client does
on the same link. Threads written on a proposal are always the team's.

## 7. One-time invites for members, not for guests

Active, 2026-11-21. A member's invite is exchanged once for a key bound to that browser or CLI, so a
forwarded invite is worth nothing once used. A guest's personal link stays reusable, since a
client must be able to reopen it from another device.

## 8. Proposals, not suggestions per comment

Active, 2026-12-09. A comment carrying its own patch was weighed: several comments of one round
would have made several versions, none with all the changes, and merging whole pages afterwards
is fragile. A proposal is one round of work, a whole set of files, answering any number of
threads; two proposals on one thread are the variants. Proposals are the team's: a guest never
sees one ([features/PROPOSALS.md](features/PROPOSALS.md)).

## 9. The merge runs on the server, a push stays strict

Active, 2026-12-09. A proposal made from an older version is merged onto the latest one on the
server, with the same three-way merge the CLI uses: an MCP client has no git, and an author should
never wait for whoever proposed to rebase by hand. Only a conflict goes back to whoever made it. A
push from an older version is refused even when it would merge, because it reaches the client at
once; the CLI merges on the author's machine and the author pushes again.

## 10. Any member accepts a proposal

Active, 2026-12-09. webshard has no author of a shard: members do everything on every shard, and
adding an author only for this would be a permission to manage. The activity log says who accepted.

## 11. Boards are composed, not drawn

Active, 2026-12-09. A whiteboard people edit by dragging was weighed: it needs comments on the board
itself, concurrent edits of one layout and a toolbar, for a team whose pages an agent already
writes. A person or an agent declares the board, the server places it, the browser is for looking
and commenting. Dragging stays in the backlog ([features/BOARDS.md](features/BOARDS.md)).

## 12. A board's frame is the shard's review page, embedded

Active, 2026-12-09. Comments, pins and proposals work inside a frame with no second implementation.
The review page may therefore be framed by its own origin (`frame-ancestors 'self'`) and by nothing
else. The cost is two documents per frame, hence at most 8 frames loaded at once.

## 13. Nothing local or internal reaches a guest

Active, 2026-12-09. Labels default to a name, never a local path, and every surface names a shard
by the same rule; an owner without a name reads "the owner"; a guest's board has no trace of
proposals; conflict markers are refused on the server, whatever path the files take.

## 14. The CLI touches the clipboard only for a person

Active, 2026-12-09. It copies a link only at a terminal, never an invite or a proposal's preview,
since agents and scripts run it too and must not overwrite what the person copied.

## 15. MCP with OAuth, on the member's key

Active, 2026-12-09. A remote connector of claude.ai that needs authentication wants OAuth, and a
token may not travel in the URL. The consent page reuses the member key the browser already
holds, so there is no login of its own, and every request checks that key again: removing the
member stops the connection.

## 16. Out on purpose

Active, 2026-11-21. Live cursors and presence, editing the HTML in the browser, a login of its own
(a team that wants one puts Cloudflare Access in front), email and mentions, reactions, deploy
targets other than Cloudflare, and hosting anything that needs a server of its own.
