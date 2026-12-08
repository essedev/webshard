---
name: webshard
description: Use when the user wants to share an HTML page, mock, prototype or document for feedback, publish or update a mock, send a link to a client or colleague, read the comments left on a mock, apply the feedback, or answer and resolve comments. Also when they say "push the mock", "what did they say on the mock", "apply the comments".
---

# webshard: the review loop

webshard serves an HTML page at a link where people comment on any point of it. The `shard` CLI
publishes, reads the comments and closes them. One round of the loop:

1. **Publish.** `shard push <file.html|dir> --comments` prints the link and copies it. Pushing the
   same file again makes a new version at the same link. A page that loads files from JavaScript
   needs `--with <path>` once; it is remembered. To give someone a verified name:
   `shard invite <file> <name>` (a personal link); anyone with the plain link can comment too.
2. **Read.** `shard comments <file>` prints the open threads as Markdown, grouped by page and
   version, each with its number (`#3`), the element it points at and its replies. Threads marked
   `team only` are the team's: never quote them to a client.
3. **Apply.** Change the HTML for each thread you act on. A thread asks for one change; do not
   fold in others nobody asked for.
4. **Answer what you leave out.** `shard reply <file> <n> -m "<why>"` for each thread you do not
   apply, in the language the thread is written in. A comment never stays without an outcome.
5. **Push the fix.** `shard push <file> --resolves 1,3 -m "<what changed>"`: one push per round,
   resolving exactly the threads the change addresses, with a message the reviewers will read on
   each thread ("Resolved in version 4: ..."). An unknown number stops the push before anything
   is written.

Then wait for the next round: `shard comments <file>` again when the user says so.

Other commands: `shard versions <file>` (every version, with its message), `shard log <file>` (who
did what), `shard open <file>` (open it in the browser as yourself), `shard comments <file> --all`
(resolved threads too, with how they were resolved).
