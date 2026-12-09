<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.png">
    <img src="docs/images/logo-light.png" alt="webshard" width="276">
  </picture>
</h1>

[English](README.md) · **Italiano**

Artifact self-hosted per qualunque HTML. Un Worker di Cloudflare e una piccola CLI: carichi una
pagina dal terminale, mandi il link non indovinabile, raccogli i commenti nel punto esatto e la
aggiorni mentre la guardano. Il giro intero lo può fare un agent: legge i commenti, li applica e
pubblica la versione successiva.

```text
$ shard push pricing.html --comments
https://webshard.example/1551V8egh8RAsGSRKcSARK/
  live, version 1, 23 files, comments on, "pricing"
  updated 2026-12-09 19:41, expires -
  link copied
```

![Una pagina in revisione: la barra con la pagina, la sua versione e i thread, i pin numerati sulla pagina e un thread aperto accanto al suo pin](docs/images/review.png)

## Perché

Un concept di design è un file HTML con qualche immagine accanto. Condividerlo non dovrebbe
richiedere un deploy per concept, un progetto di hosting per cliente o un account per chi lo apre.
webshard lo pubblica come shard su `/<id>/`, dove l'id è di 128 bit casuali: chi ha il link vede
lo shard, nessun altro ha un modo per trovarlo.

## Come funziona

- **Worker** (`src/`): serve gli shard da un bucket R2 ed espone `/_api` protetta da un token.
- **CLI** (`cli/shard.ts`): carica un file o una cartella, ricorda quale file locale è quale
  shard e rimanda lo stesso file allo stesso link.
- **Skill per gli agent** (`skills/webshard/`): il giro di review per un agent di coding. Pubblica
  la pagina, legge i commenti, li applica, risponde a quelli che lascia fuori e pubblica la
  versione successiva chiudendo i thread che ha risolto.
- Un file HTML singolo si porta dietro i file che usa (`src`, `href`, `srcset`, `url()`, CSS
  compreso) da qualunque punto del suo repository git, così i link relativi funzionano senza
  toccarli. I file che la pagina carica da JavaScript si aggiungono con `--with`.
- Ogni push aggiunge una versione: il link mostra sempre l'ultima, e `/<id>/@<n>/` tiene
  raggiungibile ogni versione precedente. Un push dice da quale versione parte, così una copia
  vecchia non sostituisce mai quello che è uscito nel frattempo: prima `shard pull` lo unisce.
- Chi è nel team può **proporre** una versione invece di pubblicarla: la proposta sta sullo
  stesso link per il team, il cliente continua a vedere l'ultima versione, e accettarla la
  pubblica e chiude i thread a cui risponde ([docs/features/PROPOSALS.md](docs/features/PROPOSALS.md)).
- Le **board** mettono più pagine di shard su un piano solo, a un link loro: le schermate di un
  flusso, le varianti di una proposta, una pagina a due larghezze. Ogni frame è la review page
  dello shard, quindi commenti e proposte funzionano anche lì dentro ([docs/features/BOARDS.md](docs/features/BOARDS.md)).
- **Server MCP** su `/mcp`, per Claude e gli altri client senza terminale: gli stessi shard,
  commenti e proposte, con OAuth per claude.ai.
- Rimuovere uno shard smette di servirlo e tiene i file; `--purge` li cancella per sempre.

I dettagli, e il perché delle scelte, sono in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Modello di sicurezza

Il link è l'unico segreto. È un compromesso voluto, e ha dei limiti:

- Gli id sono 22 caratteri base62 (più di 128 bit). Non esiste un indice: un id sconosciuto,
  uno shard rimosso, uno scaduto e un file inesistente danno tutti lo stesso 404. La radice del
  dominio spiega soltanto che le pagine si aprono dal loro link.
- Ogni risposta pubblica manda `Referrer-Policy: no-referrer`, così il link non arriva ai font
  e ai CDN che lo shard carica, e `X-Robots-Tag: noindex` più un `robots.txt` che chiude tutto.
  Le risposte sono `private, no-cache`.
- Chi riceve un link lo può inoltrare. Per uno shard che non deve circolare, metti Cloudflare
  Access davanti a un percorso dedicato invece di affidarti al link.
- Ogni shard gira in un frame su un nome host tutto suo, quindi il suo JavaScript non può
  leggere i dati di un altro shard, le chiavi dei commenti né la pagina di revisione intorno.
- Il token di upload si confronta in tempo costante. Gli upload hanno un limite di 200 file e
  50 MB.

## Installazione

Serve: un account Cloudflare con una zona (un dominio dedicato isola meglio, vedi sotto),
Workers, R2 e D1; Node 24 o successivo; pnpm.

```bash
git clone https://github.com/essedev/webshard && cd webshard
make install                      # dipendenze, e il comando `shard` in ~/.local/bin
pnpm exec wrangler login
pnpm exec wrangler r2 bucket create webshard     # il nome va in wrangler.jsonc
pnpm exec wrangler d1 create webshard    # il suo id va in wrangler.jsonc
pnpm exec wrangler kv namespace create webshard-oauth   # l'OAuth del server MCP: anche il suo id
```

Imposta i tuoi nomi host in `wrangler.jsonc`: le due `routes` (l'app come dominio
personalizzato, gli host degli shard come route), `APP_ORIGIN` e `CONTENT_ORIGIN`, e aggiungi alla
zona un record DNS wildcard (`*`) proxato. Ogni shard riceve un nome host un livello sotto il
dominio, la profondità che il certificato gratuito copre, in una di due forme:

| Assetto                  | `APP_ORIGIN`                | `CONTENT_ORIGIN`                    | Route degli shard       |
| ------------------------ | --------------------------- | ----------------------------------- | ----------------------- |
| Un dominio dedicato      | `https://webshard.example`  | `https://{label}.webshard.example`  | `*.webshard.example/*`  |
| Accanto ad altri servizi | `https://shard.example.com` | `https://{label}-shard.example.com` | `*-shard.example.com/*` |

Un dominio dedicato isola meglio. Accanto ad altri servizi uno shard è same-site con loro: il suo
JavaScript potrebbe impostare cookie per tutto il dominio, o leggere i loro se ne impostano uno
per tutto il dominio senza `HttpOnly`, e se uno shard venisse segnalato come phishing la
segnalazione ricadrebbe sul dominio. Va bene quando pubblicate solo tu e il tuo team. Il record
wildcard fa anche rispondere da Cloudflare ogni nome inutilizzato della zona, invece di farlo
risultare inesistente. Nomi più profondi, come `{label}.shard.example.com`, richiedono l'Advanced
Certificate Manager di Cloudflare, a pagamento.

Poi crea il token, fai il deploy e collega la CLI. Il token passa per le pipe e non compare mai
a schermo:

```bash
TOKEN=$(openssl rand -hex 32)
printf %s "$TOKEN" | pnpm exec wrangler secret put UPLOAD_TOKEN
make deploy                       # prima lancia i controlli
printf %s "$TOKEN" | shard login --url https://webshard.example --name "Il tuo nome"
unset TOKEN
```

La CLI salva host e token in `~/.config/webshard/config.json` con permessi 600;
`WEBSHARD_URL` e `WEBSHARD_TOKEN` hanno la precedenza. `--name` è il nome con cui il
proprietario compare al team e agli ospiti, su versioni, risposte e registro delle attività;
senza, la CLI prende lo `user.name` di git, e senza nessuno dei due il proprietario resta
"owner". Il primo nome dato resta; per darlo più tardi senza ripassare il token,
`shard login --name "Il tuo nome" < /dev/null`.

## Uso

```bash
shard push page.html                  # carica, stampa il link (copiato se sei al terminale)
shard push page.html                  # di nuovo: stesso link, una versione nuova
shard versions page.html              # ogni versione, ciascuna al suo link /<id>/@<n>/
shard push page.html --new            # un link nuovo per lo stesso file
shard push ./dist --ttl 30d           # una cartella con un index.html, scade fra 30 giorni
shard push page.html --with img/      # anche i file che la pagina carica da JavaScript (ricordati)
shard ls                              # gli shard attivi (--all: anche rimossi e scaduti)
shard ttl page.html none              # toglie la scadenza
shard rm page.html                    # smette di servirlo, tiene i file
shard restore page.html               # lo serve di nuovo
shard rm page.html --purge            # lo elimina per sempre, dopo averlo chiesto (--yes in uno script)
shard pull <link> [cartella]          # lo shard di qualcun altro in una cartella, per proporre da lì
shard pull page.html                  # porta una copia locale all'ultima versione, unendo
```

Uno shard prende come etichetta il nome del file o della cartella (`pricing.html`, `flow`), mai
il percorso locale, perché l'etichetta compare sulle board; `--label` ne dà un'altra. Il link
finisce negli appunti solo quando una persona usa la CLI al terminale, mai sotto un agent o uno
script (`--no-copy`: mai); il link di anteprima di una proposta e un invito al team vengono
soltanto stampati.

Un push da una copia più vecchia dell'ultima versione viene rifiutato e unito ai file locali, a
tre vie come fa git: guarda il risultato e ripubblica. Le righe cambiate da entrambe le parti
restano fra i marcatori di conflitto, e `--force` sostituisce invece le versioni più nuove. Una
copia presa con pull da uno shard la cui ultima versione è di qualcun altro propone: lì un push
semplice viene rifiutato, perché arriverebbe subito al cliente, e `--publish` pubblica lo
stesso.

### Proposte

```bash
shard push page.html --propose -m "Prima Studio" --resolves 3   # la offre al team
shard push page.html --propose 2 -m "Bordo più sottile"        # aggiorna la proposta 2
shard push page.html --propose new -m "Card invece"            # un'altra dalla stessa copia
shard proposals page.html             # le proposte aperte e decise, con i loro link
shard comments page.html --proposal 2 # i thread del team sulla proposta 2
shard accept page.html 2              # la pubblica come versione successiva
shard discard page.html 2 -m "Non ora"
```

Una proposta è una versione che il team guarda prima del cliente: ha un suo link, i suoi thread
(solo team) e, nella review page, il confronto con l'ultima versione. Accettarla la pubblica e
risolve i thread a cui risponde; due proposte sullo stesso thread sono alternative fra cui
scegliere. Quando esce una versione nuova, il server ci unisce ogni proposta aperta; quella le
cui modifiche si scontrano resta segnata in conflitto finché chi l'ha fatta non la aggiorna;
`shard pull <cartella> --proposal <n>` di una proposta in conflitto la unisce qui, marcatori
compresi, da risolvere e riproporre. Gli ospiti e il link normale non vedono mai le proposte: il
link di anteprima di una proposta è per il team, mai per il cliente.

### Commenti

Chi rivede lascia commenti in qualunque punto della pagina e risponde agli altri, come su Figma.
Con i commenti accesi, una barra in alto mostra la pagina, la versione (con il selettore), i thread
e il bottone Commenta, e alla prima visita compare una volta sola una nota su come si commenta.
Ogni thread ha un pin numerato sul punto di cui parla, colorato secondo il suo stato: aperto,
risolto, o scritto su un'altra versione. L'elenco dei thread separa quelli aperti dai risolti. I
commenti sono spenti finché uno shard non li accende:

```bash
shard push page.html --comments       # li accende: chiunque abbia il link commenta
shard invite page.html Mario          # un link personale: i commenti di Mario risultano verificati
shard open page.html                  # lo apre nel browser come te, membro del team
shard comments page.html              # i commenti aperti in Markdown, pronti per un agent
shard revoke page.html Mario          # il link di Mario non può più scrivere
shard comments page.html off          # nasconde di nuovo l'overlay, i commenti restano
```

Con il link normale il browser genera una sua chiave e chi rivede scrive un nome: chiunque può
scrivere qualunque nome. Un link personale porta una chiave che hai emesso tu per un nome, da
qualunque dispositivo lo apra, finché non la revochi. In entrambi i casi una chiave modifica e
cancella solo i propri commenti. Un thread lo risolve chi l'ha aperto o un nome verificato (il
team, l'owner, un link personale), perché con il link normale chiunque può scrivere qualunque
nome. La cronologia di un thread sta fra i suoi messaggi, al suo momento: risoluzioni, riaperture,
eliminazioni con il modo di ripristinare il commento, e un segno sul messaggio modificato che apre
cosa diceva prima (solo per il suo autore e il team). Un thread lungo comprime le risposte di mezzo,
un invio che non riesce resta sotto il suo campo con Riprova, e sul telefono il thread si apre come
un foglio dal basso.

### Con un agent

`shard comments` stampa i thread aperti in Markdown, numerati. L'agent li applica, risponde a
quelli che lascia fuori con `shard reply page.html 2 -m "..."` e pubblica la correzione con
`shard push page.html --resolves 1,3 -m "Titolo più grande, CTA a bottone"`: quei thread si
chiudono con quella versione e quella nota, che chi li ha scritti legge sulla pagina.

Il ciclo intero è scritto per l'agent come skill, [skills/webshard/SKILL.md](skills/webshard/SKILL.md),
nel formato `SKILL.md` che leggono Claude Code, Codex, Pi e OpenCode. `make skill` la collega
nella cartella delle skill di ogni agent installato sulla macchina:

| Agent        | Cartella                    |
| ------------ | --------------------------- |
| Claude Code  | `~/.claude/skills/webshard` |
| Codex        | `~/.codex/skills/webshard`  |
| Pi, OpenCode | `~/.agents/skills/webshard` |

Il collegamento punta dentro il repository, quindi un `git pull` aggiorna anche la skill. Poi chiedi
all'agent di "pubblicare questo mock", "cosa hanno detto sul mock" o "applicare i commenti".

Per sapere dei commenti nuovi altrove, imposta `WEBHOOK_URL` (e `WEBHOOK_SECRET` per firmare il
corpo, `X-Webshard-Signature: sha256=<hmac>`) con `wrangler secret put`.

L'API sottostante, per gli script: `POST /_api/mocks` e `PUT /_api/mocks/<id>` accettano campi
multipart `file:<path>`, più `entry`, `label`, `ttl`, `message`, `resolves` (`1,3`) e, in un
push, `base` e `force` facoltativi; `GET`, `PATCH` e `DELETE` lavorano su `/_api/mocks/<id>`.
Sotto, `comments` (`GET`, `DELETE` su uno, `POST comments/<n>/replies`), `reviewers` (`GET`,
`POST {name}`, e `DELETE` su uno per revocarlo), `proposals` e i file di ogni versione e
proposta ([docs/features/PROPOSALS.md](docs/features/PROPOSALS.md)). Accanto, `team`,
`activity` e `me`. Tutte vogliono `Authorization: Bearer <token>`, il token dell'owner o la
chiave di un membro.

### Board

```bash
shard board new "Varianti" pricing.html --proposals   # l'ultima versione e ogni proposta aperta
shard board new "Flusso" app/ --pages --at 390 --at 1440   # ogni pagina, su telefono e su desktop
shard board add <board> checkout.html --page pay.html --at 390
shard board push board.json           # qualunque disposizione, dichiarata in JSON; di nuovo: stesso link
shard board pull <board> board.json   # la disposizione attuale in JSON, da cambiare e ripubblicare
shard board show <board>              # sezioni, riquadri, note, ordine
shard board ls                        # le board (--all: anche quelle rimosse)
```

Una board si compone, da te o da un agent, e il server la dispone: le sezioni in righe, le note
accanto al riquadro di cui parlano, le frecce dai link fra le sue pagine. Nel browser ti sposti e
fai zoom, clicchi un riquadro per usarlo (commentare, aprire una proposta, seguire i suoi link) e
la riproduci in ordine quando ne ha uno. Mostra ogni shard dal vivo: una versione nuova compare
sulla board, a meno che il riquadro non ne fissi una. Un riquadro con una proposta, con le sue
note e frecce, non c'è per chi non è nel team, quindi una board per un cliente non ci conta; ogni
altra nota la legge chiunque abbia il link. Un file di board ripubblicato viene rifiutato quando
qualcuno ha cambiato la board dopo il push o il pull: `shard board pull` prende la disposizione
attuale.

### MCP

`/mcp` offre lo stesso lavoro a Claude e a qualunque client MCP: elencare e leggere gli shard,
leggere i commenti, proporre una versione, pubblicarne una, commentare e rispondere, e accettare
o scartare una proposta quando lo chiedi. Una proposta via MCP manda solo i file di testo che
cambia; il resto si tiene dalla versione da cui parte.

- **claude.ai, Claude Desktop, mobile**: apri una volta `/_app/` nel tuo browser (con un invito
  dell'owner), poi aggiungi un connector personalizzato con l'URL `https://<il tuo host>/mcp`.
  Collegandolo si apre una pagina sul tuo host che chiede di collegare Claude a tuo nome; il
  collegamento smette di funzionare quando esci dal team.
- **Claude Code**: `claude mcp add --transport http webshard https://<il tuo host>/mcp --header
"Authorization: Bearer <chiave>"`, con la tua chiave di membro, oppure senza l'intestazione per
  passare dalla stessa pagina di consenso.

### Team

```bash
shard team add Anna                   # un invito monouso: Anna lo apre, o lo incolla in shard login
shard team                            # il team e i dispositivi di ogni membro
shard team link                       # un invito per un altro tuo dispositivo
shard team rm Anna                    # le sue chiavi smettono di funzionare, i commenti restano
shard log page.html                   # chi ha fatto cosa su questo shard
```

I membri commentano con il nome verificato su ogni shard e possono segnare un thread "solo team",
nascosto agli ospiti e al link normale. Usano l'API e la CLI come l'owner, tranne per il team,
e le eliminazioni definitive.

### Pagina di gestione

`/_app/` sul tuo dominio è per l'owner e i membri del team, non per chi commenta: elenca gli shard
con i thread aperti e le proposte (con ricerca, filtri e venti per pagina), mostra ognuno con
versioni, proposte, link, impostazioni e ospiti, gestisce il team e legge il registro delle
attività. Trascinarci sopra un file o una cartella pubblica uno shard nuovo, o una nuova versione
o una proposta per lo shard aperto. Si entra con un invito
monouso: `shard team link` ne crea uno per un tuo dispositivo.

## Sviluppo

```bash
make dev        # il Worker su :4630, gli shard su <label>.localhost:4630, R2 e D1 locali
make check      # format, lingua della prosa, typecheck, test
make logs       # i log dal vivo del Worker in produzione
```

## Stato

Usato ogni giorno dal suo autore per condividere concept di design e documenti con clienti e
colleghi, su un solo account Cloudflare. Il giro di review descritto in
[docs/ROADMAP.md](docs/ROADMAP.md) è costruito e in produzione: origini isolate, un team con i
ruoli, la pagina di gestione, gli aggiornamenti dal vivo e il ciclo con un agent. Le proposte e
il server MCP vengono dopo. Quello che può
venire dopo è in [docs/BACKLOG.md](docs/BACKLOG.md).

Pensato per un piccolo team: un token dell'owner, una chiave per ogni dispositivo dei membri,
nessun account.

## Licenza

[MIT](LICENSE)
