# mockbox - Istruzioni per Claude

Public repository: code, comments, docs and commits in English; README.md is mirrored in README.it.md in the same commit.

## Cos'è

Worker Cloudflare generico che serve mock HTML su `mock.esse.dev/<id>/` (id casuale a 128 bit, il
link è l'unico segreto) e CLI `mock` per caricarli e gestirli. Progetto personale, trunk su `main`.

## Mappa

- `src/index.ts`: serving pubblico, header di privacy, 404 identico per tutto ciò che non è servito.
- `src/api.ts`: `/_api/mocks` dietro bearer token (POST, PUT, PATCH, DELETE).
- `src/mocks.ts`: layout su R2, id, validazione dei path, content type.
- `cli/mock.ts` + `cli/lib.ts`: la CLI; `lib.ts` resta senza filesystem per essere testabile.

## Comandi

`make help` per l'elenco. `make dev` (Worker su :4630), `make check` (format, typecheck, test),
`make deploy` (lancia prima `check`), `make logs`.

## Gotcha

- Le API di Workers e R2 cambiano: prima di usarne una nuova leggi la doc corrente
  (developers.cloudflare.com) o il server MCP `https://docs.mcp.cloudflare.com/mcp`.
- Dopo un cambio a `wrangler.jsonc` lancia `make types`: `worker-configuration.d.ts` è generato.
- La CLI gira con il type stripping di Node: niente `enum`, niente parameter properties, import con
  estensione `.ts` (lo fa rispettare `erasableSyntaxOnly` in `cli/tsconfig.json`).
- In `wrangler dev` `request.url` ha come host la route di produzione: i link che l'API restituisce
  puntano a `mock.esse.dev` anche in locale. Per provare usa `http://localhost:4630/<id>/`.
- Il manifest decide cosa si serve: un file su R2 senza un manifest vivo non esce mai. Per questo
  `writeVersion` scrive prima i file, poi il manifest, e solo dopo cancella i file vecchi.
- Il token non va mai stampato: si passa a `wrangler secret put` e a `mock login` via stdin.
