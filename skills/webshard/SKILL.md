---
name: webshard
description: Use when the user wants to share an HTML page, mock, prototype or document for feedback, publish or update a mock, send a link to a client or colleague, read the comments left on a mock, apply the feedback, or answer and resolve comments. Also when they say "push the mock", "what did they say on the mock", "apply the comments", "propose a change", "propose a version", "make a variant", "pull the mock", "accept the proposal", "put the variants side by side", "make a board", "show the flow", "compare on a board".
---

# webshard: the review loop

webshard serves an HTML page at a link where people comment on any point of it. The `shard` CLI
publishes, reads the comments and closes them. One round of the loop:

1. **Publish.** `shard push <file.html|dir> --comments` prints the link. Pushing the same file
   again makes a new version at the same link. A page that loads files from JavaScript needs
   `--with <path>` once; it is remembered. To give someone a verified name:
   `shard invite <file> <name>` (a personal link); anyone with the plain link can comment too.
   A shard someone else published: `shard pull <link>` makes a local folder to propose from (a
   plain push there is refused while the latest version is someone else's).
2. **Read.** `shard comments <file>` prints the open threads as Markdown, grouped by page and
   version, each with its number (`#3`), the element it points at and its replies. Threads marked
   `team only` are the team's: never quote them to a client. A thread marked "Answered by
   proposal N" is already being handled: leave it alone.
3. **Apply.** Change the HTML for each thread you act on. A thread asks for one change; do not
   fold in others nobody asked for.
4. **Answer what you leave out.** `shard reply <file> <n> -m "<why>"` for each thread you do not
   apply, in the language the thread is written in. A comment never stays without an outcome.
5. **Push the fix.** `shard push <file> --resolves 1,3 -m "<what changed>"`: one push per round,
   resolving exactly the threads the change addresses, with a message the reviewers will read on
   each thread ("Resolved in version 4: ..."). An unknown number stops the push before anything
   is written.

Then wait for the next round: `shard comments <file>` again when the user says so.

## Push or propose

A push reaches everyone at once, the client included. A proposal is offered to the team on the
same link and goes out only when someone accepts it. Push on shards the user carries alone.
Propose instead when the user asks for it ("propose", "make a variant", "show an alternative"),
when the latest version was pushed by someone else (`shard versions <file>` says who), or when
others have open proposals (`shard proposals <file>`).

- **Propose:** `shard push <file> --propose -m "<what changed>" --resolves 1,3`. It prints the
  proposal's number and preview link, which is for the team: never send it to a client.
  `--propose <n>` updates proposal n; a copy holding a proposal needs `<n>`, or `new` for
  another. A proposal is one round of work, answering one or more threads, not one per comment.
- **Variants:** two proposals from the same base, each message saying how it differs from the
  other ("variant A: dense table", "variant B: cards"). The user picks.
- **Threads on a proposal** are the team's: read them with `shard comments <file> --proposal <n>`
  and close them by updating the proposal with `--propose <n> --resolves <threads>`.
- **Never accept or discard on your own initiative**: `shard accept <file> <n>` and
  `shard discard <file> <n> -m "<why>"` only when the user says so.

## When the shard moved on

- **A push refused as behind** (someone published meanwhile): the CLI has already merged the
  newer version into the local files and printed what came out. Look at the result, then push
  again. Never `--force` unless the user says so: it throws away the other person's work.
- **`shard pull <file>`** brings a local copy to the latest version, keeping local changes;
  `--proposal <n>` takes a proposal's files to work on top of it, already merged with the latest
  version (markers included) when it is in conflict with it.
- **Conflicts** (exit code 2): the files hold `<<<<<<<` / `=======` / `>>>>>>>` blocks. Resolve
  each keeping the intent of both sides, guided by the two messages (yours and the other
  version's, which the CLI prints). Never drop a side silently; when the two intents cannot
  coexist, ask the user which wins. Then look at the page and push (or `--propose <n>`) again.
  A push with markers left is refused.

## Boards

A board lays pages of shards side by side at one link. Make one when the user wants to compare or
walk through several pages: the variants of a proposal, the screens of a flow, one page on a phone
and on a desktop. Send the board's link instead of several shard links.

- **Variants:** `shard board new "<title>" <file> --proposals` puts every open proposal next to the
  latest version.
- **A flow:** `shard board new "<title>" <file> --pages --order` shows every page of the shard in
  a sequence, with an arrow where a page links to another.
- **Two widths:** `shard board new "<title>" <file> --at 390 --at 1440`, a section per width.
- **One more frame:** `shard board add <board> <file> [--page p] [--proposal n] [--section "..."]`.
- **Anything else:** write the layout as JSON and `shard board push <board.json>`:

  ```json
  {
  	"title": "Checkout",
  	"sections": [
  		{
  			"title": "Phone",
  			"frames": [
  				{ "id": "now", "shard": "shop.html", "width": 390 },
  				{ "id": "p2", "shard": "shop.html", "proposal": 2, "width": 390, "title": "Anna's" },
  				{ "shard": "shop.html", "page": "pay.html", "version": 3, "width": 390 }
  			]
  		}
  	],
  	"notes": [{ "text": "One screen to pay", "near": "p2" }],
  	"order": "sections"
  }
  ```

  A frame's `shard` is a pushed path (relative to the file), a link or an id; no `version` or
  `proposal` means the latest version, no `page` the entry page, no `width` 1440. Pushing the same
  file again keeps the link; if someone changed the board meanwhile it is refused:
  `shard board pull <board> <board.json>` writes the current layout over the file, then redo the
  change there. To change a board you did not compose, start from `shard board pull` too.

A board shows the shards live: a new version of a shard appears on it, so it never needs pushing
again for that; a frame pinned to a version (`--version n`) stays on it. Proposal frames, with
whatever hangs on them, are seen by the team only: a client opening the board does not see them,
so a board for a client never relies on them. Notes are public: everyone with the link reads
them, so never put in a note what a client must not read.

A client who gets the board's link reaches the shards on it only at the version shown, without
their own links, other versions or proposals: send that link alone. They can open every page of
that version, not only the ones on the board, so never leave in a shard a page they must not
see. `shard invite <board> <name>` makes a personal link, so their name is verified on the board
and in its frames; a personal link of a shard does not count on a board.

People change a board in the browser too: the team moves and adds pages, anyone with the link
leaves notes, drawings and comments. Before changing a board, read it with
`shard board show <board>`: its notes and drawings say which frame and which element of the page
they are on, and its threads what they are attached to. A drawing without a thread is a mark whose
meaning you do not know: do not guess it, ask. Answer a board's threads like a shard's:
`shard comments <board>`, `shard reply <board> <n> -m "..."`. A note of your own:
`shard board note <board> "..." --near <frame>`. Notes in a JSON file count only when the push
makes a new board.

Other commands: `shard versions <file>` (every version, who pushed it, the proposal it came from),
`shard log <file>` (who did what), `shard open <file>` (open it in the browser as you, a team
member), `shard comments <file> --all` (resolved threads too, with how they were resolved).

The owner, logged in with the token, names themselves once with
`shard login --name "<name>"`: until then their versions and replies read "owner" to everyone,
clients included.
