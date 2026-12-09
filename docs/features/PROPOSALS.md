# Proposals

A member of the team offers a changed shard on the same link without publishing it: the link
keeps serving the latest version until a member accepts the proposal, which then becomes the next
version and resolves the threads it answers. `push` publishes for everyone, the client included;
`propose` publishes for the team.

## Rules

- **Who**: the owner and the members propose, accept and discard; the person who proposed may
  accept their own (picking between two variants of their own is a use). A guest or a plain link
  never sees a proposal: `/_c/` leaves them out, and threads written on a proposal are team-only.
- **Base**: every proposal and every push names the version it was made from. The server merges
  a proposal made from an older version onto the latest one, three ways (base, proposal, latest),
  with the merge in `src/merge.ts`: text files by lines as git does, any other file whole. A clean
  merge moves the proposal onto the latest version; a conflict stores nothing and answers 409 with
  the files carrying conflict markers, for whoever proposed to resolve.
- **Every new version carries the open proposals along**: after a push or an acceptance, each open
  proposal made from an older version is merged onto the new one (`mergeOpen`). Clean, it moves
  there (a new `rev`); otherwise its state becomes `conflict`, Accept is refused, and whoever made
  it updates it. So accepting never merges: a proposal in state `open` is always on the latest
  version.
- **A push stays strict**: one made from an older version is refused even when it would merge
  cleanly, because a push reaches the client at once and a merge nobody looked at must not. The
  CLI merges on the author's machine instead (`shard pull`) and the author pushes again; `force`
  replaces the newer versions, and the activity log says so.
- **Conflict markers never go out**: a push (unless forced) and a proposal holding a conflict
  block are refused, whichever path they come from (CLI, MCP, a drop in the browser).
- **Threads**: a proposal lists the threads it answers (`resolves`); accepting resolves them with
  the new version and the proposal's message. Threads written on the proposal itself are resolved
  by the update that answers them. Discarding leaves the answered threads open.
- **Comments on**: proposing turns the shard's comments on, as inviting a guest does: the review
  page, where a proposal is compared and decided, shows its bar only with them.
- **Limits**: 20 open proposals per shard, the same sizes as a push. Proposals live and die with
  their shard.

## Storage

The manifest lists `proposals`, each with `n`, `token`, `rev`, `base`, `dir`, `from`, `entry`,
`files`, `message`, `resolves`, `by`, `state` (`open`, `conflict`, `accepted`, `discarded`),
`conflicts`, and once decided `decidedBy`, `decidedAt`, `acceptedAs` or `reason`. Each update
writes its files to a new directory; accepting turns the proposal's files into the version's
without copying them. A file a proposal sends unchanged, or inherits from its base (`inherit`),
points at the bytes already stored (`from`).

A proposal is served at `/<id>/~<token>/` on the shard's own origin and in the review page: the
token is a secret the team gets through the API, like the shard's id: the review page shows a
notice instead of the proposal to a browser without a member key, and the CLI prints the link
marked as the team's preview and never copies it. Once decided, it is no
longer served.

## API

Under `/_api/mocks/<id>`, with the owner's token or a member's key:

| Route                             | What it does                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| `PUT /`                           | the push, with `base` and `force`; 409 with `latest` and `since` when behind          |
| `GET /versions/<n>/files/<path>`  | one file of a version                                                                 |
| `GET /proposals`                  | every proposal, with its preview `url`                                                |
| `POST /proposals`                 | creates one: an upload with `base`, `message`, `resolves`, `inherit`                  |
| `GET`, `PUT /proposals/<n>`       | reads or updates one; an update without `resolves` keeps the threads it answers       |
| `GET /proposals/<n>/files/<path>` | one file of a proposal                                                                |
| `POST /proposals/<n>/accept`      | publishes it as the next version: `{ version, proposal }`; 409 in conflict or decided |
| `POST /proposals/<n>/discard`     | `{ reason? }`                                                                         |

The webhook gets `proposal.created`, `proposal.updated`, `proposal.conflict`,
`proposal.accepted` and `proposal.discarded`, each with the proposal and who acted. The activity
log has `proposal.create`, `proposal.update`, `proposal.accept` and `proposal.discard`, and a
forced push carries `forced` with the base it replaced from.

## Surfaces

- **Review page**: for members, "N proposals" in the bar and a group above the versions in the
  picker; on a proposal, a second row with who made it, where it starts, what it resolves, a
  comparison with the latest version (alone or side by side) and Discard / Accept. A thread shows
  the proposals that answer it; threads written on a proposal show only on it. Nothing of this
  reaches a guest.
- **Management page**: the count and a filter in the list, a Proposals section in a shard with
  accept and discard, and dropping files to publish or propose; a publish from a page that fell
  behind shows what came out meanwhile and replaces it only after a confirmation.
- **CLI**: `push` sends the base it keeps in `bases.json` and, when refused, merges the newer
  versions into the local files with the same `src/merge.ts` (exit 2 on conflicts, 1 when it
  merged cleanly and nothing was published); `pull` brings a shard into a folder or a local copy
  up to date; `push --propose [n]`, `proposals`, `accept`, `discard`, `comments --proposal n`.
  A push from a copy that holds an open proposal, or with conflict markers left, is refused.
- **Skill**: when to propose instead of publishing, variants, resolving a conflict without
  dropping a side, and never deciding a proposal on the agent's own initiative.
- **MCP** (`/mcp`): `list_shards`, `get_shard`, `read_files`, `read_comments`, `propose`,
  `publish` (with a mandatory base, never forced), `accept_proposal` and `discard_proposal` (only
  when the user asks), `comment`, `reply`, `resolve`. A proposal or a publish over MCP sends only
  the text files it changes; the others come from its base.

Accepting a proposal moves the threads written on it to the version it became. A drop in the
management page sends only the files dropped, with `inherit`: the other pages stay as the latest
version has them.
