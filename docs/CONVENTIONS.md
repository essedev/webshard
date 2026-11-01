# Convenzioni di codice

Regole di questo repo; gli standard trasversali stanno nel CLAUDE.md globale.

- TypeScript strict ovunque; Prettier con tab, apici singoli, riga a 100.
- Commenti, identificatori e messaggi della CLI in inglese; doc in italiano.
- Il Worker non lancia eccezioni per input sbagliati: `BadRequest` diventa un 400 JSON con il
  motivo; il resto propaga e finisce nei log di Workers.
- Ogni risposta pubblica passa da `PUBLIC_HEADERS`; ogni risposta non servita passa da
  `notFound()`, così il 404 resta identico in tutti i casi.
- Test: integrazione contro R2 locale via `SELF.fetch`, niente mock del bucket. La logica pura
  della CLI sta in `cli/lib.ts` e si testa lì.
