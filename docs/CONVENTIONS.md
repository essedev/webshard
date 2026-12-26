# Code conventions

The rules of this repository.

- TypeScript strict everywhere; Prettier with tabs, single quotes, 100 columns.
- The Worker never throws for bad input: a `BadRequest` becomes a JSON 400 with the reason;
  anything else propagates and ends up in the Workers logs.
- Every public response goes through `PUBLIC_HEADERS`; every response for something that is not
  served goes through `notFound()`, so the 404 stays identical in every case.
- Tests: integration against a local R2 through `SELF.fetch`, never a mocked bucket. The pure
  logic of the CLI lives in `cli/lib.ts` and is tested there.
- What only a browser can tell (gestures, undo, a network that fails, live updates) is tested in
  `e2e/` with Playwright, on a Worker of its own with its own data (`make e2e`). A test makes what
  it needs through the API, opens pages with `visit`, and fails on any error in the console it did
  not declare with `provoked`.
- The review page's overlay (`assets/review.css`) has one scale, set as tokens on `:root`:
  controls 32px high with radius 8, as in the bar; boxes padded 12 with radius 20, so inner
  corners run parallel to outer ones. A thread's number in the overlay takes the state color of
  its pin in `assets/frame.js`. Type and color are inherited from `.chrome`, never set with a
  font shorthand on every element. Where the pointer is coarse the controls of the boxes grow to
  40px and their fields to 16px (iOS zooms below that): the one exception to the scale.
- The board (`assets/board.css`) takes the same tokens from `review.css`; its tools, used without
  looking, are 40px, and 48 where the pointer is coarse.
- The management page (`assets/app.css`) shares the overlay's tokens and its 32px controls with
  radius 8; its cards are padded 16 with radius 12. Choices are a button with a list
  (`menuButton`) or a `button[role=switch]`, never a native select or checkbox, and a
  destructive action confirms in its row, never with `confirm()`. The list of mocks stacks its
  rows by a container query on the list, not by the screen width.
- A box of the overlay has one region that scrolls, between a head and a composer that stay. An
  error that belongs to a field shows under it; the toast is only for the page.
- The CLI runs on Node's type stripping: no `enum`, no parameter properties, imports with the
  `.ts` extension (enforced by `erasableSyntaxOnly` in `cli/tsconfig.json`).

## Language

| Level                              | Language                                  |
| ---------------------------------- | ----------------------------------------- |
| Identifiers, file names, branches  | English                                   |
| Comments, doc comments, test names | English                                   |
| `README.md`                        | English, canonical                        |
| `README.it.md`                     | Italian, translation of the canonical one |
| `docs/*`, `CLAUDE.md`              | English                                   |
| CLI messages and API errors        | English                                   |
| Commit messages                    | English, Conventional Commits             |

`scripts/check-prose.py` enforces it and runs in `make lint`. A path that is Italian on purpose
goes in `.prose-allow` (one glob per line); a single line opts out with the marker `prose-allow`.

## Glossary

| Italian              | English    | Notes                                                |
| -------------------- | ---------- | ---------------------------------------------------- |
| mock                 | mock       | any uploaded static HTML with its files              |
| link                 | link       | `https://<host>/<id>/`, the only secret              |
| pagina d'ingresso    | entry page | the page `/<id>/` opens, `entry` in the manifest     |
| scadenza             | expiry     | `expiresAt`, set with `--ttl`                        |
| rimosso              | removed    | soft deleted: `deletedAt` set, files kept            |
| eliminato per sempre | purged     | files and manifest deleted with `--purge`            |
| registro             | registry   | `~/.config/webshard/registry.json`, local file to id |
