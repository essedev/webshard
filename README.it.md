<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.png">
    <img src="docs/images/logo-light.png" alt="webshard" width="276">
  </picture>
</h1>

[English](README.md) · **Italiano**

Artifact self-hosted per qualunque HTML. Un Worker di Cloudflare e una piccola CLI: pubblichi una
pagina dal terminale, mandi un link impossibile da indovinare, raccogli i commenti nel punto
esatto a cui si riferiscono e la aggiorni mentre gli altri la stanno guardando. Il giro intero lo
può fare anche un agent, che legge i commenti, li applica e pubblica la versione successiva. Prima
che una versione arrivi al cliente il team può proporla e discuterla, e più pagine si possono
mettere una accanto all'altra su una board.

```text
$ shard push pricing.html --comments
https://webshard.example/1551V8egh8RAsGSRKcSARK/
  live, version 1, 23 files, comments on, "pricing"
  updated 2026-12-09 19:41, expires -
  link copied
```

![Una pagina in revisione: la barra con la pagina, la sua versione e i commenti, i pin numerati sulla pagina e un commento aperto accanto al suo pin](docs/images/review.png)

## Perché

Un concept di design è un file HTML con qualche immagine accanto. Per condividerlo non dovrebbero
servire un deploy per ogni concept, un progetto di hosting per ogni cliente o un account per chi
lo apre. webshard lo pubblica come shard all'indirizzo `/<id>/`, dove l'id è fatto di 128 bit
casuali: chi ha il link vede lo shard, e nessun altro ha modo di trovarlo.

## Come funziona

- **Worker** (`src/`): serve ogni shard da un bucket R2, dentro un frame su un nome host tutto
  suo, tiene in D1 i commenti, il team e il registro delle attività, ed espone `/_api` a chi ha il
  token del proprietario o la chiave di un membro.
- **CLI** (`cli/shard.ts`): pubblica un file o una cartella, si ricorda a quale shard corrisponde
  ogni file locale e, quando lo ripubblichi, lo manda allo stesso link come versione nuova.
- **Skill per gli agent** (`skills/webshard/`): il giro di revisione per un agent di coding, dalla
  pubblicazione fino alla chiusura dei commenti risolti.
- **Pagina di gestione** su `/_app/` e **server MCP** su `/mcp`: lo stesso lavoro per chi non usa
  il terminale, dal browser o da Claude.

I dettagli, con il perché delle scelte, sono in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Modello di sicurezza

L'unico segreto è il link. È un compromesso voluto, con dei limiti precisi:

- Gli id sono 22 caratteri base62, cioè più di 128 bit. Non esiste un indice: un id sconosciuto,
  uno shard rimosso o scaduto e un file inesistente rispondono tutti con lo stesso 404, e la
  radice del dominio dice soltanto che le pagine si aprono dal loro link.
- Ogni risposta pubblica manda `Referrer-Policy: no-referrer`, così il link non arriva ai font e
  ai CDN che lo shard carica, e `X-Robots-Tag: noindex`, insieme a un `robots.txt` che chiude
  tutto. Le risposte sono `private, no-cache`.
- Chi riceve un link può inoltrarlo. Se uno shard non deve circolare, conviene mettere Cloudflare
  Access davanti a un percorso dedicato invece di contare sul link.
- Ogni shard gira in un frame su un nome host tutto suo, quindi il suo JavaScript non può leggere
  i dati salvati da un altro shard, le chiavi dei commenti o la pagina che lo contiene.
- Il token di upload viene confrontato in tempo costante. Un upload può contenere al massimo 200
  file e 50 MB.

## Installazione

Serve un account Cloudflare con una zona (un dominio dedicato isola meglio, vedi sotto), su cui il
Worker usa R2, D1, KV e un Durable Object; poi Node 24 o successivo e pnpm.

```bash
git clone https://github.com/essedev/webshard && cd webshard
make install                      # dipendenze, e il comando `shard` in ~/.local/bin
pnpm exec wrangler login
pnpm exec wrangler r2 bucket create webshard            # i file degli shard
pnpm exec wrangler d1 create webshard                   # commenti, team, registro delle attività
pnpm exec wrangler kv namespace create webshard-oauth   # le autorizzazioni OAuth del server MCP
```

Il file `wrangler.jsonc` descrive l'installazione dell'autore, quindi va adattato: il nome del
bucket, gli id di D1 e KV stampati dai comandi qui sopra, le `routes` (l'app come dominio
personalizzato, gli host degli shard come route), `APP_ORIGIN` e `CONTENT_ORIGIN`. La route del
vecchio host dell'autore va tolta e `LEGACY_ORIGINS` va svuotato: servono solo a reindirizzare i
link di prima. Infine si aggiunge alla zona un record DNS wildcard (`*`) con il proxy attivo. Ogni
shard riceve un nome host un livello sotto il dominio, la profondità coperta dal certificato
gratuito, in una di queste due forme:

| Assetto                  | `APP_ORIGIN`                | `CONTENT_ORIGIN`                    | Route degli shard       |
| ------------------------ | --------------------------- | ----------------------------------- | ----------------------- |
| Un dominio dedicato      | `https://webshard.example`  | `https://{label}.webshard.example`  | `*.webshard.example/*`  |
| Accanto ad altri servizi | `https://shard.example.com` | `https://{label}-shard.example.com` | `*-shard.example.com/*` |

Il dominio dedicato isola meglio. Accanto ad altri servizi, invece, uno shard è same-site con
loro: il suo JavaScript potrebbe impostare cookie validi per tutto il dominio, o leggere quelli
che gli altri servizi impostano per tutto il dominio senza `HttpOnly`, e se uno shard venisse
segnalato come phishing la segnalazione colpirebbe il dominio. Va bene finché a pubblicare siete
solo tu e il tuo team. Con il record wildcard, poi, ogni nome inutilizzato della zona risponde da
Cloudflare invece di non esistere. Per nomi più profondi, come `{label}.shard.example.com`, serve
l'Advanced Certificate Manager di Cloudflare, che è a pagamento.

A questo punto si crea il token, si fa il deploy e si collega la CLI. Il token passa solo per le
pipe e non compare mai a schermo:

```bash
TOKEN=$(openssl rand -hex 32)
printf %s "$TOKEN" | pnpm exec wrangler secret put UPLOAD_TOKEN
make deploy                       # i controlli, le migrazioni di D1, poi il Worker
printf %s "$TOKEN" | shard login --url https://webshard.example --name "Il tuo nome"
unset TOKEN
```

La CLI salva host e token in `~/.config/webshard/config.json` con permessi 600, e
`WEBSHARD_URL` e `WEBSHARD_TOKEN` hanno la precedenza sul file. Con `--name` scegli il nome con
cui il team e gli ospiti ti vedono come proprietario, sulle versioni, sulle risposte e nel
registro delle attività. Se manca, la CLI usa lo `user.name` di git; se manca anche quello, resti
"owner" finché non ti dai un nome. Il primo nome scelto non cambia più, e per darlo in un secondo
momento senza ripassare il token basta `shard login --name "Il tuo nome" < /dev/null`.

## Uso

### Pubblicare

Un comando pubblica un file o una cartella e stampa il link; ripubblicando lo stesso file si
aggiunge una versione allo stesso link.

```bash
shard push page.html                  # pubblica e stampa il link
shard push page.html -m "Titolo più grande"  # di nuovo: stesso link, versione nuova con un messaggio
shard push ./dist --ttl 30d           # una cartella con un index.html, che scade fra 30 giorni
shard push page.html --with img/      # anche i file che la pagina carica da JavaScript (li ricorda)
shard push page.html --new            # un link nuovo per lo stesso file
shard versions page.html              # tutte le versioni, ognuna al suo link /<id>/@<n>/
shard ls                              # gli shard attivi (--all: anche rimossi e scaduti)
shard info page.html                  # i dettagli di uno shard
shard ttl page.html none              # toglie la scadenza (o 30d, contati da adesso)
shard rm page.html                    # smette di servirlo ma tiene i file
shard restore page.html               # torna a servirlo
shard rm page.html --purge            # lo elimina per sempre, dopo averlo chiesto (--yes in uno script)
```

Un file HTML pubblicato da solo si porta dietro i file a cui rimanda (`src`, `href`, `srcset`,
`url()`, anche dentro il CSS), da qualunque punto del suo repository git, così i link relativi
continuano a funzionare senza toccarli. Il link mostra sempre l'ultima versione. Come etichetta
lo shard prende il nome del file o della cartella, mostrato senza estensione (`pricing`, `flow`;
un `index.html` prende quello della sua cartella), e mai il percorso locale, perché sulle board
l'etichetta la vedono anche gli ospiti; con `--label` se ne sceglie un'altra. Su macOS il link
finisce anche negli appunti, ma solo quando la CLI la usa una persona al terminale, mai quando
la lancia un agent o uno script (con `--no-copy` mai). L'eliminazione definitiva spetta solo al
proprietario.

Ogni push dichiara da quale versione è partito, così una copia vecchia non può cancellare quello
che è uscito nel frattempo. Se la copia locale è indietro, il push viene rifiutato e le versioni
più nuove vengono unite ai file locali a tre vie, come fa git: si guarda il risultato e si
ripubblica. Le righe cambiate da entrambe le parti restano fra i marcatori di conflitto (codice
di uscita 2, oppure 1 se l'unione è andata liscia), mentre `--force` sovrascrive le versioni più
nuove. Per mettersi in pari prima di cominciare, `shard pull page.html` porta la copia locale
all'ultima versione nello stesso modo.

### Commenti

Chi rivede la pagina lascia commenti in qualunque punto e risponde agli altri, come su Figma. I
commenti restano spenti finché non li accendi su uno shard:

```bash
shard push page.html --comments       # li accende: chiunque abbia il link può commentare
shard invite page.html Mario          # un link personale: i commenti di Mario risultano verificati
shard reviewers page.html             # chi ha un link personale, anche revocato
shard revoke page.html Mario          # il link di Mario non può più scrivere
shard open page.html                  # lo apre nel browser a tuo nome, come membro del team
shard comments page.html off          # nasconde di nuovo i commenti, senza cancellarli (on: li rimostra)
```

Con i commenti accesi compare in alto una barra con la pagina, la versione (che si può cambiare),
l'elenco dei commenti e il bottone Commenta, e alla prima visita una nota spiega, una volta sola,
come si commenta. Ogni commento ha un pin numerato sul punto di cui parla, colorato secondo lo
stato: aperto, risolto o scritto su un'altra versione, e l'elenco separa gli aperti dai risolti.
Anche invitare un ospite accende i commenti.

Con il link semplice il browser si genera una chiave e chi commenta scrive un nome, uno
qualsiasi. Un link personale invece contiene una chiave che hai emesso tu per quel nome, e vale
da qualunque dispositivo lo apra finché non la revochi. In tutti e due i casi una chiave può
modificare e cancellare solo i propri commenti. Siccome un nome scritto a mano non prova niente,
un commento lo risolve chi l'ha aperto oppure un nome verificato: il team, il proprietario, un
link personale. La storia di ogni commento compare fra le risposte, nel punto in cui è successa:
risoluzioni, riaperture, eliminazioni con la possibilità di ripristinare, e un segno sui messaggi
modificati che mostra cosa dicevano prima (solo all'autore e al team). Nei commenti lunghi le
risposte centrali si comprimono, un invio non riuscito resta sotto il campo con Riprova, e sul
telefono il commento si apre come un pannello dal basso.

Per ricevere altrove l'avviso dei commenti nuovi si imposta `WEBHOOK_URL` con
`wrangler secret put`, più `WEBHOOK_SECRET` se si vuole il corpo firmato
(`X-Webshard-Signature: sha256=<hmac>`).

### Con un agent

L'agent legge i commenti aperti, li applica, risponde a quelli che lascia fuori e pubblica la
versione successiva, chiudendo i commenti che ha sistemato:

```bash
shard comments page.html              # i commenti aperti in Markdown, numerati (--all: anche i risolti)
shard reply page.html 2 -m "La foto resta: fa parte del marchio del cliente"
shard push page.html --resolves 1,3 -m "Titolo più grande, CTA a bottone"
```

I commenti elencati in `--resolves` si chiudono con quella versione e con quella nota, che chi li
aveva scritti legge sulla pagina. Il ciclo intero è descritto per l'agent in una skill,
[skills/webshard/SKILL.md](skills/webshard/SKILL.md), nel formato `SKILL.md` che leggono Claude
Code, Codex, Pi e OpenCode. `make skill` la collega nella cartella delle skill di ogni agent
installato sulla macchina:

| Agent        | Cartella                    |
| ------------ | --------------------------- |
| Claude Code  | `~/.claude/skills/webshard` |
| Codex        | `~/.codex/skills/webshard`  |
| Pi, OpenCode | `~/.agents/skills/webshard` |

Il collegamento punta dentro il repository, quindi con un `git pull` si aggiorna anche la skill.
A quel punto basta chiedere all'agent di "pubblicare questo mock", "vedere cosa hanno detto sul
mock" o "applicare i commenti".

### Proposte

Una proposta è una versione che il team vede prima del cliente: sta sullo stesso link, ma solo
per il team, mentre tutti gli altri continuano a vedere l'ultima versione finché un membro non la
accetta.

```bash
shard pull <link> [cartella]          # lo shard di qualcun altro in una cartella nuova, per lavorarci
shard push page.html --propose -m "Prima Studio" --resolves 3   # la propone al team
shard push page.html --propose 2 -m "Bordo più sottile"        # aggiorna la proposta 2
shard push page.html --propose new -m "Card al posto della lista"  # un'altra dalla stessa copia
shard proposals page.html             # le proposte aperte e decise, con i loro link
shard comments page.html --proposal 2 # i commenti scritti sulla proposta 2
shard accept page.html 2              # la pubblica come versione successiva
shard discard page.html 2 -m "Non ora"
```

Ogni proposta ha un link di anteprima, commenti propri (solo team) e, nella pagina di revisione,
il confronto con l'ultima versione. Accettarla vuol dire pubblicarla e risolvere i commenti a cui
risponde; due proposte che rispondono allo stesso commento sono alternative fra cui scegliere.
Proporre accende i commenti dello shard. Se l'ultima versione dello shard che hai preso con
`shard pull` è di qualcun altro, dalla tua copia si propone: un push normale viene rifiutato,
perché arriverebbe subito al cliente, e solo `--publish` pubblica comunque.

Quando esce una versione nuova, il server ci unisce sopra tutte le proposte aperte. Se le
modifiche di una proposta si scontrano con la versione nuova, la proposta resta in conflitto
finché chi l'ha fatta non la aggiorna: `shard pull page.html --proposal 2` la porta in locale già
unita all'ultima versione, marcatori compresi, da risolvere e riproporre con `--propose 2`. Gli
ospiti e il link semplice non vedono mai le proposte, e la CLI stampa il link di anteprima senza
copiarlo negli appunti. Le regole complete sono in
[docs/features/PROPOSALS.md](docs/features/PROPOSALS.md).

### Board

Una board mette più pagine di shard su un unico piano, a un link tutto suo: le schermate di un
flusso, le varianti di una proposta, una stessa pagina a due larghezze.

```bash
shard board new "Varianti" pricing.html --proposals        # l'ultima versione e ogni proposta aperta
shard board new "Flusso" app/ --pages --at 390 --at 1440   # ogni pagina, su telefono e su desktop
shard board add <board> checkout.html --page pay.html --at 390
shard board push board.json           # qualunque disposizione, descritta in JSON; di nuovo: stesso link
shard board pull <board> board.json   # la disposizione attuale in JSON, da modificare e ripubblicare
shard board show <board>              # sezioni, riquadri, ordine, frecce; note, disegni, thread
shard board note <board> "Troppo testo" --near f2
shard invite <board> Mario            # un link personale: il suo nome è verificato sulla board e nelle sue pagine
shard comments <board>                # i thread della board, come per uno shard
shard board ls                        # le board attive (--all: anche rimosse e scadute)
shard board title <board> "Flusso di pagamento"
shard board rm <board>                # smette di servirla (--purge: la elimina per sempre)
shard board restore <board>
```

`<board>` è un file di board già pubblicato, un link o un id. La board la compone una persona o
un agent, e il server la dispone: le sezioni in righe, le note accanto al riquadro a cui si
riferiscono, le frecce ricavate dai link fra le pagine. Dopo, il team cambia la disposizione con
delle operazioni (spostare, ridimensionare, aggiungere una pagina, rinominare una sezione),
ognuna una revisione che si può ripristinare, mentre chiunque abbia il link ci lascia note,
disegni e commenti, che restano suoi. Con `--order` i riquadri diventano una sequenza. Nel
browser ci si sposta e si fa zoom, si clicca un riquadro per usarlo (commentare, aprire una
proposta, seguirne i link) e, se la board ha un ordine, la si riproduce dall'inizio; la barra in
basso aggiunge note, tratti a penna, frecce e commenti in qualunque punto del piano, e a chi è
nel team permette di spostare e ridimensionare i riquadri, aggiungere pagine e sezioni,
scegliere l'ordine di lettura e guardare o ripristinare la cronologia. Ogni riquadro è la pagina
di revisione dello shard, quindi commenti e proposte funzionano anche lì dentro, e mostra lo
shard dal vivo: una versione nuova compare subito sulla board, a meno che il riquadro non ne
fissi una. I riquadri con una proposta, con tutto quello che c'è sopra, non compaiono a chi non
è nel team, per cui una board pensata per un cliente non deve contarci; tutte le altre note le
legge chiunque abbia il link. A chi non è nel team la board apre solo le pagine che mostra,
ognuna nella versione mostrata: non dà mai i link dei suoi shard, e l'accesso finisce con la
board. Se qualcuno ha modificato la board dopo il tuo ultimo push o pull, ripubblicare il file
viene rifiutato: `shard board pull` scarica la disposizione attuale (con `--force` la si
sovrascrive comunque); le note di un file contano solo quando crea una board nuova. Il formato
JSON e le operazioni sono descritti in [docs/features/BOARDS.md](docs/features/BOARDS.md).

### Team

Il team è fatto delle persone che pubblicano e rivedono con te: ogni membro ha una chiave per
dispositivo, senza account.

```bash
shard team add Anna                   # un invito monouso per Anna (proprietario)
shard team                            # il team, con i dispositivi di ogni membro
shard team link [Anna]                # un altro invito: per un tuo dispositivo, o di Anna (proprietario)
shard team rm Anna                    # le sue chiavi smettono di funzionare, i commenti restano (proprietario)
shard log [page.html] [--limit 50]    # chi ha fatto cosa, su uno shard o su tutti
```

Anna apre l'invito nel browser, che la porta nella pagina di gestione, oppure installa la CLI
(`make install`) e incolla l'invito in `shard login`: ogni invito funziona una volta sola, su un
solo dispositivo. I membri commentano con il nome verificato su tutti gli shard e possono
segnare un commento come "solo team", nascosto agli ospiti e al link semplice. Per il resto usano
la CLI, l'API e il server MCP come il proprietario, tranne la gestione del team e l'eliminazione
definitiva.

### Pagina di gestione

`/_app/` sul tuo dominio serve al proprietario e ai membri, non a chi commenta: è lo stesso lavoro
della CLI, fatto dal browser.

Elenca gli shard con i commenti e le proposte aperte (con ricerca, filtri e venti per pagina),
mostra di ognuno versioni, proposte, link, impostazioni e ospiti, elenca le board, gestisce il
team e mostra il registro delle attività. Trascinandoci sopra un file o una cartella si pubblica
uno shard nuovo, oppure una versione o una proposta per lo shard aperto. Un browser entra con un
invito monouso, e `shard team link` ne crea uno per un tuo dispositivo.

### MCP

`/mcp` porta lo stesso lavoro a Claude e a qualunque client MCP: elencare e leggere gli shard,
leggere i commenti, commentare, rispondere e risolvere, proporre una versione, comporre board, e
pubblicare, accettare o scartare una proposta solo quando glielo chiedi. Quando propone o
pubblica via MCP, il client manda solo i file di testo che ha cambiato; il resto viene preso dalla
versione di partenza.

- **claude.ai, Claude Desktop, mobile**: prima il tuo browser deve far parte del team, quindi ci
  apri un invito (per il proprietario lo crea `shard team link`). Poi aggiungi un connettore
  personalizzato con l'URL `https://<il tuo host>/mcp`. Al collegamento si apre una pagina sul
  tuo host che chiede se collegare Claude a tuo nome; il collegamento smette di funzionare quando
  esci dal team o quando la chiave di quel browser viene revocata.
- **Claude Code**: `claude mcp add --transport http webshard https://<il tuo host>/mcp`, che passa
  dalla stessa pagina di consenso, oppure con `--header "Authorization: Bearer <chiave>"` e la
  chiave che `shard login` ha salvato in `~/.config/webshard/config.json`.

### API

La CLI, la pagina di gestione e il server MCP passano tutti da `/_api`, che si può chiamare anche
dagli script con `Authorization: Bearer <token>`, cioè il token del proprietario o la chiave di un
membro.

`POST /_api/mocks` e `PUT /_api/mocks/<id>` accettano campi multipart `file:<path>`, più i campi
facoltativi `entry`, `label`, `ttl`, `message`, `resolves` (`1,3`) e, in un push, `base` e
`force`; su `/_api/mocks/<id>` funzionano anche `GET`, `PATCH` e `DELETE`. Sotto ci sono
`comments` (`GET`, `DELETE` su uno, `POST comments/<n>/replies`), `reviewers` (`GET`,
`POST {name}` e `DELETE` su uno per revocarlo), `proposals` e i file di ogni versione e proposta
([docs/features/PROPOSALS.md](docs/features/PROPOSALS.md)). Accanto ci sono `boards`
([docs/features/BOARDS.md](docs/features/BOARDS.md)), `team`, `activity` e `me`.

## Sviluppo

```bash
make dev        # il Worker su :4630, gli shard su <label>.localhost:4630, R2 e D1 locali
make check      # format, lingua della prosa, typecheck, test
make types      # rigenera worker-configuration.d.ts dopo una modifica a wrangler.jsonc
make logs       # i log in tempo reale del Worker in produzione
make help       # tutti i target
```

## Stato

L'autore lo usa ogni giorno per condividere concept di design e documenti con clienti e colleghi,
su un solo account Cloudflare. È pensato per un piccolo team: un token del proprietario, una
chiave per ogni dispositivo dei membri, nessun account.

- **In produzione** (dal 9 dicembre 2026): versioni, commenti e link personali, origini isolate,
  il team, la pagina di gestione, gli aggiornamenti dal vivo e il giro di revisione con un agent.
- **Pronto su `main` ma non ancora in produzione**: le proposte (con i push che dichiarano la
  versione di partenza e `shard pull`), le board e il server MCP. Questo README descrive `main`:
  per usarli serve un Worker pubblicato da lì.

Cosa viene adesso è in [docs/ROADMAP.md](docs/ROADMAP.md), cosa potrebbe venire dopo in
[docs/BACKLOG.md](docs/BACKLOG.md).

## Licenza

[MIT](LICENSE)
