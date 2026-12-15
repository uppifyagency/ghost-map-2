# Export per ricerca, versione 1

Il chiamante verifica la corrispondenza persistente tra richiesta e ricerca prima di chiamare
`await exportAreaRun(core.ledger, { requestId, runId })` da `src/export/index.ts`.
Il registro decide quali schede appartengono alla ricerca. Il campo `requestId`
identifica il lotto per il chiamante e deve essere una stringa non vuota.
Il pannello continua a esportare l'intero archivio con i filtri abituali.

```json
{
  "version": 1,
  "requestId": "lotto-1",
  "runId": "r22",
  "status": "done",
  "count": 1,
  "places": [{
    "key": "cid:123",
    "name": "Hotel Test",
    "website": "https://hotel.test",
    "emails": ["info@hotel.test"],
    "source": "maps",
    "observedAt": 1800000000000,
    "emailStatus": "found",
    "city": "Roma",
    "countryCode": "IT"
  }]
}
```

Solo `done` consente di segnare il lotto come concluso. Anche una ricerca vuota
restituisce tutti i campi di primo livello con `count: 0` e `places: []`.
`incomplete` indica una ricerca terminata con lavori falliti. `stopped` indica
un arresto esplicito. Entrambi conservano i risultati già acquisiti.
Il registro rifiuta una ricerca in corso o sospesa (`conflict`), inesistente
(`not_found`), senza registro delle osservazioni o di altro tipo (`invalid`).

Ogni cella salva le osservazioni insieme alle schede e allo stato del lavoro.
La coppia `runId, key` identifica una sola osservazione. Due ricerche possono
includere la stessa azienda. `source` indica la provenienza dell'osservazione
Maps, anche quando la scheda era già in archivio. `observedAt` è il primo
salvataggio di quella chiave nella ricerca in millisecondi Unix.
Nome, sito, città e paese possono essere nulli. I campi riflettono la scheda
al momento della lettura, compresi gli arricchimenti successivi. La pulizia
rimuove le osservazioni delle aziende eliminate.

Il filtro comune usa il cerchio o rettangolo della ricerca richiesta. Mantiene
le schede prive di coordinate verificabili. Le email seguono la selezione
pubblica, con esclusione anche degli indirizzi presenti nella colonna PEC.
`emailStatus` riporta l'esito originale della verifica del sito, quindi
`found` può accompagnare un elenco vuoto dopo i filtri.
