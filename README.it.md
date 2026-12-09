# webshard

[English](README.md) · **Italiano**

Artifact self-hosted per qualunque HTML. Un Worker di Cloudflare e una piccola CLI: carichi una
pagina dal terminale, mandi il link non indovinabile, raccogli i commenti nel punto esatto e la
aggiorni mentre la guardano.

```text
$ shard push docs/concepts/concept-b.html --ttl 30d
https://mock.example.com/1551V8egh8RAsGSRKcSARK/
  live, 23 files, "~/projects/app/docs/concepts/concept-b.html"
  updated 2026-11-01 19:41, expires 2026-12-01 19:32
  link copied
```

## Perché

Un concept di design è un file HTML con qualche immagine accanto. Condividerlo non dovrebbe
richiedere un deploy per mock, un progetto di hosting per cliente o un account per chi lo apre.
webshard serve ogni mock su `/<id>/`, dove l'id è di 128 bit casuali: chi ha il link vede il
mock, nessun altro ha un modo per trovarlo.

## Come funziona

- **Worker** (`src/`): serve i mock da un bucket R2 ed espone `/_api` protetta da un token.
- **CLI** (`cli/shard.ts`): carica un file o una cartella, ricorda quale file locale è quale
  mock e rimanda lo stesso file allo stesso link.
- Un file HTML singolo si porta dietro i file che usa (`src`, `href`, `srcset`, `url()`, CSS
  compreso) da qualunque punto del suo repository git, così i link relativi funzionano senza
  toccarli. I file che la pagina carica da JavaScript si aggiungono con `--with`.
- Ogni push aggiunge una versione: il link mostra sempre l'ultima, e `/<id>/@<n>/` tiene
  raggiungibile ogni versione precedente.
- Rimuovere un mock smette di servirlo e tiene i file; `--purge` li cancella per sempre.

I dettagli, e il perché delle scelte, sono in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Modello di sicurezza

Il link è l'unico segreto. È un compromesso voluto, e ha dei limiti:

- Gli id sono 22 caratteri base62 (più di 128 bit). Non esiste un indice: un id sconosciuto,
  un mock rimosso, uno scaduto e un file inesistente danno tutti lo stesso 404.
- Ogni risposta pubblica manda `Referrer-Policy: no-referrer`, così il link non arriva ai font
  e ai CDN che il mock carica, e `X-Robots-Tag: noindex` più un `robots.txt` che chiude tutto.
  Le risposte sono `private, no-cache`.
- Chi riceve un link lo può inoltrare. Per un mock che non deve circolare, metti Cloudflare
  Access davanti a un percorso dedicato invece di affidarti al link.
- Ogni mock gira in un frame su un nome host tutto suo, quindi il suo JavaScript non può
  leggere i dati di un altro mock, le chiavi dei commenti né la pagina di revisione intorno.
- Il token di upload si confronta in tempo costante. Gli upload hanno un limite di 200 file e
  50 MB.

## Installazione

Serve: un account Cloudflare con una zona (un dominio dedicato isola meglio, vedi sotto),
Workers, R2 e D1; Node 24 o successivo; pnpm.

```bash
git clone https://github.com/essedev/webshard && cd webshard
make install                      # dependencies, and the `shard` command in ~/.local/bin
pnpm exec wrangler login
pnpm exec wrangler r2 bucket create webshard     # its name goes in wrangler.jsonc
pnpm exec wrangler d1 create webshard    # put its id in wrangler.jsonc
```

Imposta i tuoi nomi host in `wrangler.jsonc`: le due `routes` (l'app come dominio
personalizzato, gli host dei mock come route), `APP_ORIGIN` e `CONTENT_ORIGIN`, e aggiungi alla
zona un record DNS wildcard (`*`) proxato. Ogni mock riceve un nome host un livello sotto il
dominio, la profondità che il certificato gratuito copre, in una di due forme:

| Assetto                  | `APP_ORIGIN`               | `CONTENT_ORIGIN`                   | Route dei mock         |
| ------------------------ | -------------------------- | ---------------------------------- | ---------------------- |
| Un dominio dedicato      | `https://webshard.example` | `https://{label}.webshard.example` | `*.webshard.example/*` |
| Accanto ad altri servizi | `https://mock.example.com` | `https://{label}-mock.example.com` | `*-mock.example.com/*` |

Un dominio dedicato isola meglio. Accanto ad altri servizi un mock è same-site con loro: il suo
JavaScript potrebbe impostare cookie per tutto il dominio, o leggere i loro se ne impostano uno
per tutto il dominio senza `HttpOnly`, e se un mock venisse segnalato come phishing la
segnalazione ricadrebbe sul dominio. Va bene quando pubblicate solo tu e il tuo team. Il record
wildcard fa anche rispondere da Cloudflare ogni nome inutilizzato della zona, invece di farlo
risultare inesistente. Nomi più profondi, come `{label}.mock.example.com`, richiedono l'Advanced
Certificate Manager di Cloudflare, a pagamento.

Poi crea il token, fai il deploy e collega la CLI. Il token passa per le pipe e non compare mai
a schermo:

```bash
TOKEN=$(openssl rand -hex 32)
printf %s "$TOKEN" | pnpm exec wrangler secret put UPLOAD_TOKEN
make deploy                       # runs the checks first
printf %s "$TOKEN" | shard login --url https://webshard.example
unset TOKEN
```

La CLI salva host e token in `~/.config/webshard/config.json` con permessi 600;
`WEBSHARD_URL` e `WEBSHARD_TOKEN` hanno la precedenza.

## Uso

```bash
shard push page.html                  # upload, print the link, copy it
shard push page.html                  # again: same link, a new version
shard versions page.html              # every version, each at its own /<id>/@<n>/ link
shard push page.html --new            # a fresh link for the same file
shard push ./dist --ttl 30d           # a folder with an index.html, expiring in 30 days
shard push page.html --with img/      # also files the page loads from JavaScript (remembered)
shard ls                              # live mocks (--all: removed and expired too)
shard ttl page.html none              # clear the expiry
shard rm page.html                    # stop serving it, keep the files
shard restore page.html               # serve it again
shard rm page.html --purge            # delete the files for good
```

### Commenti

Chi rivede lascia commenti in qualunque punto della pagina e risponde agli altri, come su Figma.
Con i commenti accesi, una barra in alto mostra la pagina, la versione (con il selettore), i thread
e il bottone Commenta, e alla prima visita compare una volta sola una nota su come si commenta.
Sono spenti finché un mock non li accende:

```bash
shard push page.html --comments       # turn them on: anyone with the link comments
shard invite page.html Mario          # a personal link: Mario's comments show as verified
shard open page.html                  # open it with your own personal link
shard comments page.html              # open comments as Markdown, ready for an agent
shard revoke page.html Mario          # Mario's link can no longer write
shard comments page.html off          # hide the overlay again, comments are kept
```

Con il link normale il browser genera una sua chiave e chi rivede scrive un nome: chiunque può
scrivere qualunque nome. Un link personale porta una chiave che hai emesso tu per un nome, da
qualunque dispositivo lo apra, finché non la revochi. In entrambi i casi una chiave modifica e
cancella solo i propri commenti.

### Team

```bash
shard team add Anna                   # a one-time invite: Anna opens it, or pastes it in shard login
shard team                            # the team and the devices of each member
shard team link                       # an invite for another device of your own
shard team rm Anna                    # her keys stop working, her comments stay
shard log page.html                   # who did what on this mock
```

I membri commentano con il nome verificato su ogni mock e possono segnare un thread "solo team",
nascosto agli ospiti e al link normale. Usano l'API e la CLI come l'owner, tranne per il team,
e le eliminazioni definitive.

### Pagina di gestione

`/_app/` sul tuo dominio elenca i mock con i thread aperti, mostra ognuno con versioni, link e
ospiti, gestisce il team e legge il registro delle attività. Trascinarci sopra un file o una
cartella pubblica un mock nuovo, o una nuova versione del mock aperto. Si entra con un invito
monouso: `shard team link` ne crea uno per un tuo dispositivo.

### Con un agent

`shard comments` stampa i thread aperti in Markdown, numerati. L'agent li applica, risponde a
quelli che lascia fuori con `shard reply page.html 2 -m "..."` e pubblica la correzione con
`shard push page.html --resolves 1,3 -m "Titolo più grande, CTA a bottone"`: quei thread si
chiudono con quella versione e quella nota, che chi li ha scritti legge sulla pagina. Il ciclo è
scritto per l'agent in [skills/webshard/SKILL.md](skills/webshard/SKILL.md); per Claude Code
collegalo con `ln -s "$PWD/skills/webshard" ~/.claude/skills/webshard`.

Per sapere dei commenti nuovi altrove, imposta `WEBHOOK_URL` (e `WEBHOOK_SECRET` per firmare il
corpo, `X-Webshard-Signature: sha256=<hmac>`) con `wrangler secret put`.

L'API sottostante, per gli script: `POST /_api/mocks` e `PUT /_api/mocks/<id>` accettano campi
multipart `file:<path>`, più `entry`, `label`, `ttl`, `message` e `resolves` (`1,3`)
facoltativi; `GET`, `PATCH` e `DELETE` lavorano su `/_api/mocks/<id>`. Sotto, `comments`
(`GET`, `DELETE` su uno, `POST comments/<n>/replies`) e `reviewers` (`GET`, `POST {name}`, e
`DELETE` su uno per revocarlo). Accanto, `team`, `activity` e `me`. Tutte vogliono
`Authorization: Bearer <token>`, il token dell'owner o la chiave di un membro.

## Sviluppo

```bash
make dev        # the Worker on :4630, mocks on <label>.localhost:4630, local R2 and D1
make check      # format, prose language, typecheck, tests
make logs       # live logs of the deployed Worker
```

## Stato

Usato ogni giorno dal suo autore per condividere concept di design con clienti e colleghi.
Pensato per un piccolo team: un token dell'owner, una chiave per ogni dispositivo dei membri,
nessun account.

C'è una direzione in valutazione: da strumento di condivisione per una persona a giro di review
che un piccolo team usa con i suoi clienti, per qualunque HTML scritto da un agent. È descritta,
con le decisioni ancora aperte, in [docs/ROADMAP.md](docs/ROADMAP.md).

## Licenza

[MIT](LICENSE)
