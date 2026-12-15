![Ghost Map 2, dalla mappa al tuo archivio](docs/assets/ghost-map.svg)

# Ghost Map 2

Cerca attività in una zona di Google Maps, trova i recapiti pubblicati sui loro siti e scarica le recensioni. Il pannello laterale di Chrome mostra quali zone hai già controllato e quante righe troverai nei file.

[Installazione](#installazione) · [Prima ricerca](#prima-ricerca) · [Esportazione](#esportazione) · [Dati e permessi](docs/DATI.md) · [Sviluppo](#sviluppo)

## Installazione

Servono **Chrome 120 o successivo**, **Node.js 22.18 o successivo**, npm e Git.

```sh
git clone https://github.com/uppifyagency/ghost-map-2.git
cd ghost-map-2
npm ci
npm run package -- --no-check
```

1. Apri `chrome://extensions` e attiva **Modalità sviluppatore**.
2. Scegli **Carica estensione non pacchettizzata** e seleziona la cartella **`extension/`** appena generata.
3. Fissa Ghost Map 2 nella barra di Chrome e fai clic sull’icona. I comandi del pannello sono in inglese.

Per aggiornare, salva un backup, esegui `git pull --ff-only`, ripeti gli ultimi due comandi npm e premi il pulsante di ricarica dell’estensione in Chrome. Mantieni lo stesso percorso della cartella.

## Prima ricerca

![Esempio illustrativo con tre bar entro due chilometri e tre righe nel CSV](docs/assets/percorso.svg)

1. In **New → Search an area** inserisci una città in **Where**, un raggio in km in **Radius** e una categoria per riga in **What to search**. Prova con `Modena`, `2` e `bar`.
2. Leggi la stima delle celle da visitare e premi **Start search**. Se hai già inquadrato la zona in Google Maps, usa **Search this Maps view** per cercare nel rettangolo visibile.
3. Segui la copertura nel pannello. Se Maps chiede il consenso o una verifica, apri **Open the Maps tab** e controlla la richiesta prima di riprendere.
4. Apri **Export** e scegli **Save Places CSV**. Il filtro geografico esclude le schede fuori area. L’illustrazione usa dati di esempio.

### Contatti e recensioni

- **Find emails** cerca indirizzi sui siti associati alle schede. Puoi anche partire da un file con **Import a list of websites**. Una pagina che carica i contatti solo via JavaScript può restare senza risultati.
- **Download reviews** permette di scegliere quante recensioni salvare per attività. Il limite iniziale è 50 e la raccolta del nome dell’autore è disattivata. Per aggiornare l’archivio scegli **All, adding only newer reviews**.
- In **Settings** puoi scegliere lingua e paese per le richieste a Maps. I valori iniziali sono italiano e Italia.

## Esportazione

| File | Contenuto |
| --- | --- |
| Places CSV / JSON | Una riga o un oggetto per attività inclusa |
| Email list | Indirizzi distinti in Markdown, uno per riga |
| Reviews CSV / JSON Lines | Una recensione per riga, con riferimento all’attività |
| Sites with no email | Siti senza recapito trovato, da ricontrollare |
| Backup | Archivio JSON Lines per il ripristino in Ghost Map 2 |

Il numero di indirizzi può superare quello delle attività con email. Un sito può pubblicare più recapiti. Conserva il backup prima di cancellare l’archivio o rimuovere l’estensione.

## Dati e permessi

L’archivio risiede in IndexedDB nel profilo Chrome. Durante le ricerche l’estensione contatta Maps, il servizio di geocodifica e i siti richiesti. [Consulta i permessi, i limiti e le precauzioni per i file esportati](docs/DATI.md).

## Sviluppo

```sh
npm ci
npm run verify
```

La verifica pubblica esegue TypeScript, Vitest, la compilazione e il controllo del pacchetto. Per provare il pacchetto con Chrome for Testing, imposta `E2E_CHROME` sul percorso dell’eseguibile e lancia `npm run smoke` dopo la verifica. In un profilo temporaneo il test apre il pannello, importa tre URL di esempio, controlla i due siti distinti nel CSV e svuota l’archivio.

| Percorso | Responsabilità |
| --- | --- |
| [src/contract](src/contract) | Comandi, risposte e tipi condivisi |
| [src/core](src/core) | Registro IndexedDB, coda dei lavori e gestione delle richieste |
| [src/maps](src/maps) e [src/email](src/email) | Ricerca geografica, recensioni e contatti |
| [src/ui](src/ui) | Pannello laterale e stato visibile |
| [src/export](src/export) | Selezione delle righe, formati e ripristino |

Questa versione pubblica contiene l’estensione standard e i test con dati di esempio. Le acquisizioni reali di Maps, i test che le richiedono e le integrazioni native dedicate restano fuori dal repository. [Ghost Map Pro](https://github.com/uppifyagency/ghost-map-pro) rimane un progetto separato.
