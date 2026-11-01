# mockbox

Ospita mock HTML su `https://mock.esse.dev/<id>/`, dove l'id è casuale a 128 bit. Generico, per
qualunque progetto: un mock si carica dal terminale e il link si manda a chi deve vederlo.

## Stack

- Cloudflare Worker in TypeScript, file su R2 (bucket `mockbox`)
- CLI `mock` in TypeScript, eseguita da Node senza build
- Test con `@cloudflare/vitest-plugin` contro un R2 locale

## Uso

```bash
mock push docs/concepts/concept-a.html        # carica, stampa il link e lo copia
mock push docs/concepts/concept-a.html        # di nuovo: stesso link, file aggiornati
mock push ./dist --ttl 30d --label "demo"     # una cartella con index.html, scade fra 30 giorni
mock push concept.html --with img/bottiglie  # più file che la pagina carica da JavaScript (ricordati)
mock ls                                       # i mock serviti (--all: anche rimossi e scaduti)
mock ttl concept-a.html none                  # toglie la scadenza
mock rm concept-a.html                        # non lo serve più, i file restano
mock restore concept-a.html                   # lo serve di nuovo
mock rm concept-a.html --purge                # cancella i file per sempre
```

## Setup

```bash
make install    # dipendenze e symlink ~/.local/bin/mock
make check      # format, typecheck, test
make deploy     # dopo il giro verde
```

Il token sta nel secret `UPLOAD_TOKEN` del Worker e in `~/.config/mockbox/config.json` (permessi
600). Per cambiarlo: `wrangler secret put UPLOAD_TOKEN` e poi `mock login` con lo stesso valore da
stdin.

## Documentazione

- [Architettura](docs/ARCHITECTURE.md)
- [Convenzioni](docs/CONVENTIONS.md)
- [Roadmap](docs/ROADMAP.md)
