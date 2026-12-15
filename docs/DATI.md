# Dati e permessi di Ghost Map 2

## Cosa esce dal browser

Quando inserisci una località, il geocodificatore Nominatim può ricevere la ricerca per ricavare le coordinate. Google Maps riceve le ricerche, la zona e le richieste per schede e recensioni. Quando cerchi email, i siti visitati ricevono le normali richieste web del browser. Un sito può registrare la visita.

## Cosa rimane nel profilo

Il registro IndexedDB contiene le attività, gli esiti, i recapiti trovati, le recensioni scaricate e lo stato delle ricerche. Il pannello legge questi dati anche dopo la riapertura. Disattivare la raccolta dei nomi degli autori lascia intatto il testo delle recensioni, che può contenere nomi o altri dati personali.

## Perché Chrome chiede questi permessi

| Permesso del [manifest](../static/manifest.json) | Uso |
| --- | --- |
| `sidePanel` | Apre il pannello accanto alla pagina |
| `tabs` | Legge la vista di Maps e gestisce la scheda di lavoro |
| `alarms` | Risveglia il worker per gestire le attività in corso |
| `storage`, `unlimitedStorage` | Gestiscono la persistenza e lo spazio per l’archivio |
| `https://*/*` | Permette di visitare i siti HTTPS delle attività, i cui domini cambiano a ogni ricerca |

L’accesso HTTPS è ampio. Gli script di pagina dichiarati nel manifest sono limitati agli indirizzi Maps indicati nel file. Puoi installare l’estensione in un profilo separato per tenere distinto l’archivio.

## Prima di condividere un file

- Verifica di avere titolo a raccogliere e usare i dati e rispetta le condizioni dei servizi consultati.
- Esporta solo le colonne e le righe necessarie. Controlla in particolare recensioni, recapiti e risposte dei titolari.
- Conserva i backup in una cartella protetta. Cancellare l’archivio dall’estensione lascia sul disco i file già scaricati.
- Se segnali un problema, usa esempi inventati e rimuovi dati personali, cookie e URL di sessione dai materiali allegati.
