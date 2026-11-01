# Architettura

## Visione d'insieme

Un mock HTML deve arrivare a un cliente o a un collega con un link, senza un deploy per ogni
mock e senza account da creare. mockbox lo fa con un id non indovinabile nel path: chi ha il link
vede il mock, chi non ce l'ha non ha modo di trovarlo.

## Componenti

- **Worker** (`src/`), sulla custom domain `mock.esse.dev`; `workers.dev` e le preview URL sono
  spente, così non esiste un secondo ingresso agli stessi link.
- **R2**, bucket `mockbox`:
  - `m/<id>/<path>`: i file del mock;
  - `_meta/<id>.json`: il manifest con `label`, `entry`, `files`, `createdAt`, `updatedAt`,
    `expiresAt`, `deletedAt`.
- **CLI** (`cli/`), che parla con `/_api` e tiene in `~/.config/mockbox/registry.json` quale file
  locale corrisponde a quale id: rifare `push` dello stesso file aggiorna lo stesso link.

## Decisioni chiave

- **Id a 128 bit in base62 (22 caratteri)**: la sicurezza è la segretezza del link. Non esiste un
  indice pubblico. Un id sconosciuto, un mock rimosso, uno scaduto e un file inesistente danno lo
  stesso 404, e da fuori non si distinguono.
- **Header su ogni risposta pubblica**:
  - `Referrer-Policy: no-referrer`: il link non arriva come Referer ai font e ai CDN caricati dal
    mock;
  - `X-Robots-Tag: noindex` e un `robots.txt` che chiude tutto: i motori di ricerca non lo tengono;
  - `Cache-Control: private, no-cache` con ETag: nessuna cache condivisa, e un mock ricaricato si
    vede subito.
- **Soft delete**: `rm` valorizza `deletedAt` e il mock smette di essere servito, ma i file
  restano e `restore` lo riporta. Solo `rm --purge` cancella da R2.
- **Pagina d'ingresso (`entry`)**: un HTML singolo che usa file di cartelle sorelle (per esempio
  `../updates/x.png`) si carica dalla cartella comune a tutti i file, dentro il suo repository git.
  Così i link relativi funzionano senza riscrivere l'HTML, e `/<id>/` reindirizza alla pagina.
- **Token unico confrontato in tempo costante** (digest SHA-256 con `timingSafeEqual`): un solo
  utente, quindi nessun sistema di account.

## Limiti voluti

- Tutti i mock condividono l'origine `mock.esse.dev`: il JS di un mock può leggere il
  `localStorage` di un altro. Per mock statici va bene. Isolarli richiederebbe un sottodominio per
  mock con certificato wildcard.
- Chi riceve il link lo può inoltrare. Per un mock che non deve circolare serve Cloudflare Access
  su un percorso dedicato, non un id più lungo.
- Upload fino a 200 file e 50 MB per mock, nel limite del body di una richiesta Worker.

## Boundary

Il Worker non conosce i progetti: niente logica specifica di un progetto. Quale file è quale mock lo sa
solo la CLI, sulla macchina di chi carica.
