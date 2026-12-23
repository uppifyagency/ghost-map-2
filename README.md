![Ghost Map 2, dalla mappa al tuo archivio](docs/assets/ghost-map.svg)

# Ghost Map 2

Cerca attività su Google Maps, trova i recapiti pubblicati sui loro siti e scarica le recensioni. Dal pannello laterale di Chrome puoi seguire la copertura di una zona, mettere in pausa il lavoro e salvare i risultati sul computer.

**[Scarica Ghost Map 2 per Chrome · ZIP v0.2.0](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/ghost-map-2-v0.2.0.zip)** · [SHA-256](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/ghost-map-2-v0.2.0.zip.sha256) · [Guarda la demo MP4](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/demo.mp4)

[English guide](docs/USAGE.md) · [Novità 0.2.0](docs/CHANGELOG.md) · [Informativa privacy](docs/PRIVACY.it.md) · [Privacy notice](docs/PRIVACY.md)

[Installazione](#installazione) · [Pannello](#pannello) · [Archivio e mappa](#archivio-e-mappa) · [Ricerca](#prima-ricerca) · [Maps](#vista-di-maps) · [Siti](#importazione-di-siti) · [Email](#ricerca-email) · [Recensioni](#recensioni) · [Esportazione](#esportazione) · [Backup](#backup-e-ripristino) · [Sviluppo](#sviluppo)

## Installazione

![Scarica lo ZIP, estrailo e carica in Chrome la cartella che contiene manifest.json](docs/assets/installa.svg)

Serve **Chrome 120 o successivo**. Il pacchetto della release è già compilato. Per installarlo bastano Chrome e un programma per estrarre file ZIP.

1. Scarica **[ghost-map-2-v0.2.0.zip](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/ghost-map-2-v0.2.0.zip)**. I file chiamati *Source code* contengono i sorgenti per sviluppatori.
2. Salva il file SHA-256 accanto allo ZIP e [verifica il download](docs/DEVELOPMENT.md#verify-the-download). Se il risultato non corrisponde, fermati prima di estrarre i file. Estrai tutti i file in una cartella stabile, per esempio `Documenti/Ghost Map 2`. Verifica che al suo interno ci siano `manifest.json` e `panel.html`.
3. Apri `chrome://extensions` in Chrome e attiva **Modalità sviluppatore**.
4. Premi **Carica estensione non pacchettizzata** e seleziona la cartella che contiene `manifest.json`.
5. Dal menu delle estensioni fissa **Ghost Map 2** nella barra degli strumenti. Fai clic sull’icona per aprire il pannello.

**Per aggiornare** salva un [backup](#backup-e-ripristino), chiudi le ricerche attive, sostituisci i file nella stessa cartella e premi il pulsante di ricarica dell’estensione in `chrome://extensions`. Conserva la cartella finché utilizzi l’estensione.

## Pannello

![Now mostra il lavoro corrente, Next le azioni disponibili, Library i totali e Recent activity gli eventi](docs/assets/pannello.svg)

Il pannello si apre in inglese. Per passare all’italiano scegli **Settings → Interface language → Italiano → Save**. Per tornare all’inglese usa **Impostazioni → Lingua dell’interfaccia → English → Salva**. Le preferenze di Google Maps sono separate. Qui usiamo i nomi inglesi dei comandi. Alcuni controlli dell’archivio e della mappa restano in inglese anche con il pannello in italiano.

Al primo avvio puoi cercare su Maps, [importare un file di prova](#importazione-di-siti) o ripristinare un backup. Quando ci sono dati, **New** apre il menu delle attività.

| Sezione | Cosa controllare |
| --- | --- |
| **Now** | Quale ricerca è attiva, quanta area ha coperto e se richiede un intervento |
| **Next** | Quali siti hanno ancora bisogno di una verifica e quali operazioni puoi avviare |
| **Library** | Quante schede hanno telefono, sito o email e quante recensioni hai salvato |
| **Recent activity** | Gli ultimi risultati, i problemi incontrati e le ricerche terminate |

Le illustrazioni sono esempi semplificati. Se hai attivato la riduzione del movimento nel sistema, gli schemi rimangono leggibili da fermi.

## Archivio e mappa

Apri **Library → Browse library** (**Archivio → Sfoglia archivio**). Per trovare, ad esempio, le attività con un sito ma senza email esportabile, seleziona **Website** e **No export email**. Aggiungi una città in **Search saved places**. Tutte le parole devono comparire nella scheda, anche in campi diversi. Puoi combinare origine, telefono e recensioni scaricate. **Reset** azzera i filtri.

- **Area search history** mostra le ricerche per zona. Selezionane una per vedere le attività osservate allora con i dati attuali e i confini di quella ricerca. **Not tracked** indica che manca l’elenco associato. **All saved places** torna all’intero archivio mantenendo gli altri filtri.
- **Show map** disegna su una griglia locale i risultati di tutte le pagine, senza scaricare mappe stradali. Trascina la griglia, usa **+** e **−** oppure **Fit all**. Apri un gruppo numerato o **without coordinates**, poi scegli un’attività per tornare alla sua riga. **Show table** riapre la tabella.
- Premi il nome dell’attività per leggere dettagli e recapiti. Per esportare scegli il formato nell’anteprima e premi **Save**. La tabella mostra 20 schede per pagina. Il conteggio comprende tutte le pagine filtrate. Le righe **Outside area** rimangono consultabili ma sono escluse dai file ordinari. Lo zoom e la selezione di un gruppo non cambiano l’esportazione.

## Prima ricerca

![Esempio con tre bar entro due chilometri e tre righe nel CSV](docs/assets/percorso.svg)

Per provare, inserisci `Modena` in **Where**, `2` in **Radius** e `bar` in **What to search, one per line**. Premi **Start area search**. Quando la ricerca termina, apri **Export** e scegli **Save Places CSV**. Il numero di attività dipende dai risultati che Maps restituisce.

### Ricerca per raggio

![Sette celle per due parole chiave corrispondono a quattordici ricerche pianificate](docs/assets/area.svg)

Con **New → Search an area** scegli il centro, un raggio da 1 a 200 km e una o più parole chiave, una per riga. Un nome di luogo viene inviato a Nominatim di OpenStreetMap. Inserendo coordinate valide eviti questa richiesta. Prima di premere **Start search**, leggi il piano sotto il modulo.

Se il piano indica sette celle e hai scritto `bar` e `pasticceria` su due righe, il lavoro iniziale comprende 14 ricerche. Una singola attività può comparire in più risultati. **Searches done** conta le ricerche completate e **Places found** le attività trovate. **Area covered** descrive l’avanzamento sulla griglia. Anche al 100% Maps potrebbe non aver restituito tutte le attività esistenti.

## Vista di Maps

![Tre punti dentro il rettangolo e due fuori. Il comando Read the view again aggiorna i confini](docs/assets/vista.svg)

Per seguire i confini di un quartiere, apri `www.google.com/maps` in modalità mappa standard e inquadra la zona. Seleziona **Search this Maps view**. Il pannello ricava il rettangolo dalla posizione, dallo zoom e dalle dimensioni della scheda.

Controlla le dimensioni mostrate, aggiungi le parole chiave e premi **Start search**. Se sposti la mappa prima di partire, premi **Read the view again**. Se il pannello non legge la posizione, esci da Street View o dalla vista satellitare e attendi che la mappa finisca di caricarsi.

### Raccolta manuale

![Scorrendo le schede di Maps, le attività rilevate compaiono in Library](docs/assets/manuale.svg)

Usa **Watch Google Maps while I scroll** al primo avvio o **New → Watch Google Maps** in seguito. Se la scheda Maps era già aperta, dopo aver attivato il monitoraggio ripeti la ricerca o ricarica la pagina. Scorri i risultati per raccogliere le attività. Verifica gli inserimenti in **Recent activity** e il totale in **Library**. Il monitoraggio può riguardare più schede Maps compatibili. Fermalo prima di altre ricerche. Questa modalità segue i risultati che scorri e non calcola una griglia di copertura.

## Importazione di siti

![Tre URL di esempio corrispondono a due domini distinti](docs/assets/importa.svg)

Hai già un elenco di siti? Scegli **Import a list of websites** oppure **New → Import websites**, poi **Choose a file**. Puoi usare TXT, CSV o Markdown. Questo esempio CSV serve a provare l’importazione con domini fittizi.

```csv
nome,sito
Bar Luna,https://luna.example
Menu Luna,https://www.luna.example/menu
Bar Porto,https://porto.example
```

L’anteprima conta due siti. Il percorso `/menu` e il prefisso `www.` non creano una seconda attività per lo stesso dominio. Controlla i duplicati e le righe ignorate prima di confermare con **Import**. I domini `.example` servono solo per la dimostrazione e non forniscono recapiti reali.

## Ricerca email

![Il controllo della pagina Contatti associa un indirizzo alla scheda di Bar Luna](docs/assets/email.svg)

Apri **New → Find emails** oppure scegli **Find emails on … sites** in **Next**. Controlla quanti siti verranno visitati e conferma con **Check … sites**. L’estensione esamina le pagine disponibili, incluse le pagine di contatto che riesce a individuare.

- **With email** conta le attività con almeno un indirizzo. **Email list** conta gli indirizzi distinti esportabili.
- **Sites with no email** permette di esaminare i siti rimasti senza recapito. Se compare **Retry**, puoi riprovare i casi indicati.
- Un sito può mostrare un recapito soltanto dopo l’esecuzione di JavaScript. Un risultato vuoto non esclude che il sito contenga un indirizzo.

In **Browse library**, apri un’attività e leggi **Email check**. Distingue un sito non controllato, una visita senza risultati, un blocco e un errore. **Source** indica la pagina di origine quando disponibile, senza parametri o frammenti. Le categorie **Generic**, **Likely personal**, **PEC** e **Uncertain** sono stime. Un indirizzo **Saved only** rimane in archivio ma viene escluso dall’esportazione. Una PEC è separata dall’email ordinaria.

### Aggiornare le schede

Prima crea un [backup](#backup-e-ripristino). **New → Refresh Maps details** (**Nuova → Aggiorna dettagli Maps**) avvia subito l’aggiornamento di tutte le schede Maps, anche quelle complete e fuori dai filtri. I soli domini importati restano esclusi. I nuovi dettagli possono sostituire i precedenti. Un valore mancante nella risposta conserva quello già noto.

Se cambia il dominio del sito, vengono rimossi email, PEC, fonti, profili social e dati fiscali del vecchio sito. Usa di nuovo **Find emails** per controllare il nuovo sito. Le recensioni si aggiornano a parte.

## Recensioni

![Due recensioni nuove vengono salvate prima di incontrare la prima già nota](docs/assets/recensioni.svg)

Apri **New → Download reviews**. Imposta **Reviews per business** da 1 a 500. Il valore iniziale è 50 per attività. Occorre una scheda con identificativo Maps. Un dominio importato da solo non basta.

| Scelta | Quando usarla |
| --- | --- |
| **Only those without reviews yet** | Vuoi iniziare dalle attività per cui non hai ancora salvato recensioni |
| **All, adding only newer reviews** | Vuoi aggiornare anche le attività già visitate |
| **All, including older reviews up to the limit** | Vuoi recuperare anche recensioni precedenti, oltre quelle già salvate |

L’aggiornamento delle sole novità parte dalle più recenti e si ferma alla prima già nota o al limite. Lo storico prosegue oltre quelle note e conta ogni identificativo distinto, inclusi quelli già salvati. Se hai le prime 10 e scegli 50, senza nuove pubblicazioni puoi aggiungerne fino a 40. Il risultato dipende da ciò che Maps rende disponibile. Le recensioni note non vengono riscritte.

I dati possono includere stelle, testo, lingua, date e risposta del titolare. Il nome dell’autore è disattivato per impostazione iniziale.

## Pausa e ripresa

![Esempio di una ricerca sospesa dopo otto passaggi e ripresa fino al dodicesimo](docs/assets/ripresa.svg)

Chiudere il pannello lascia il lavoro al motore dell’estensione. Riaprilo per leggere lo stato salvato. Per interrompere le richieste scegli esplicitamente **Pause** oppure **Stop**.

| Situazione | Azione |
| --- | --- |
| Vuoi proseguire più tardi | Premi **Pause** e poi **Resume** quando sei pronto |
| Vuoi concludere prima del termine | Conferma **Stop run**. Rimangono i risultati salvati |
| Compare **Needs you** | Usa **Open the Maps tab** e verifica la richiesta di consenso o il controllo mostrato da Maps. Riprendi solo quando è risolto |
| Ci sono ricerche mancanti | Controlla le celle interessate. Usa **Retry … missing searches** quando disponibile |

## Esportazione

![Esempio di archivio con 75 schede e 600 recensioni. Dopo il filtro vengono esportate 35 schede e 200 recensioni](docs/assets/export.svg)

Apri **Export** o **Export files** e controlla il conteggio accanto al formato. **Library** comprende l’archivio. I file delle attività e delle recensioni escludono le schede con coordinate fuori dal cerchio o dal rettangolo della ricerca. Le schede senza coordinate verificabili possono restare incluse.

| Voce del pannello | Formato | Cosa contiene |
| --- | --- | --- |
| **Places CSV** | CSV | Una riga per attività, adatta a un foglio di calcolo |
| **Places JSON** | JSON | Le schede con i relativi campi per elaborazioni successive |
| **Email list** | Markdown | Un indirizzo distinto per riga |
| **Reviews CSV** | CSV | Una recensione per riga con il riferimento all’attività |
| **Reviews JSON Lines** | JSONL | Un oggetto per recensione, leggibile riga per riga |
| **Sites with no email** | CSV | I casi senza recapito e il relativo esito |
| **Backup** | JSONL | Tutte le schede e le recensioni, senza filtro geografico |

Nei file **Places CSV** e **Sites with no email**, il prefisso internazionale viene aggiunto ai numeri nazionali riconosciuti per Italia, Germania, Spagna e Stati Uniti in base al paese della scheda. Se il paese manca o il formato è ambiguo, il prefisso non viene dedotto. Per il telefono originale usa **Places JSON**, che include anche tipo e fonte dei recapiti selezionati. Importa come testo le colonne CSV di provenienza esterna.

## Impostazioni

![Valori iniziali per Maps e recensioni, con raccolta dei nomi disattivata](docs/assets/impostazioni.svg)

Apri l’ingranaggio **Settings** e premi **Save** per applicare le modifiche dal prossimo lavoro. **Cancel** scarta la bozza.

- **Email search** regola le richieste complessive al minuto, i siti controllati contemporaneamente e il tempo massimo per pagina. I valori iniziali sono 30 richieste al minuto, 5 siti e 30 secondi.
- **Google Maps** regola la pausa tra le ricerche e le schede simultanee. **Language** indica la lingua richiesta per ricerche e dettagli. I valori iniziali sono italiano e Italia. **Country** indica il paese da privilegiare. Per limitare geograficamente la ricerca usa il raggio o la vista.
- **Reviews** imposta il limite predefinito e **Save reviewer names**. Anche con i nomi disattivati, il testo libero può contenere dati personali.

## Backup e ripristino

![Restore mantiene il nome presente e recupera dal backup il campo email mancante](docs/assets/backup.svg)

1. In **Settings → Storage** premi **Back up** e conserva il file JSONL in una cartella protetta.
2. Per recuperare i dati scegli **Restore → Choose a backup** e seleziona il file generato da **Backup**. Il JSONL delle sole recensioni ha un formato diverso.
3. Conferma con **Restore**. Il ripristino aggiunge quanto manca e mantiene i valori già presenti. Controlla i totali in **Library**.

Il backup comprende anche le schede fuori zona e i metadati dei contatti disponibili. Non ripristina preferenze, lavori o storico delle ricerche. Se una riga è danneggiata può essere saltata. Conserva l’originale e confronta i conteggi dopo il ripristino.

**Clean up** rimuove le attività in base ai giorni trascorsi dal primo salvataggio, insieme alle relative recensioni. Con **Only places that already have an email** selezionato, le attività senza recapito rimangono. Impostare zero giorni include ogni età. **Delete everything** richiede di digitare `DELETE` in inglese o `ELIMINA` in italiano. I file già scaricati restano sul computer.

## Dati e permessi

L’archivio risiede in IndexedDB nel profilo Chrome. Durante le ricerche l’estensione contatta Maps, il servizio di geocodifica e i siti richiesti. Esportazioni e backup sono file leggibili, senza cifratura applicativa. Usa solo dati e fonti che sei autorizzato a trattare. Consulta l’[informativa in italiano](docs/PRIVACY.it.md) o in [inglese](docs/PRIVACY.md).

## Sviluppo

![Il pannello invia comandi al worker, che usa IndexedDB per lo stato e Gate per le richieste](docs/assets/motore.svg)

Il pannello invia un comando e si aggiorna leggendo un’istantanea del registro. Il worker prende in carico un lavoro e salva il risultato insieme allo stato del lavoro in una transazione. Prima del salvataggio controlla che la ricerca sia ancora attiva. Le richieste passano da **Gate**, che gestisce attese, scadenze e interruzioni.

Per compilare dai sorgenti e provare l’estensione con dati di esempio, segui la [guida per sviluppatori](docs/DEVELOPMENT.md). Per le modifiche della versione 0.2.0 leggi il [registro delle novità](docs/CHANGELOG.md).

## Licenza

[MIT](LICENSE).
