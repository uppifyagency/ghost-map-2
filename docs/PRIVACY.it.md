# Informativa privacy di Ghost Map 2

[English](PRIVACY.md) · Versione pubblica 0.2.0, 15 dicembre 2026

Ghost Map 2 consente di creare ed esportare un archivio di attività nel profilo Chrome. La versione pubblica non prevede account presso l'editore, telemetria, servizi pubblicitari o archivi sui suoi server. Non vende i dati e non invia messaggi promozionali. Le funzioni online effettuano richieste dal browser.

## Dati trattati e finalità

- Ricerche, parole chiave, luoghi, confini della mappa, impostazioni, importazioni, ripristini, avanzamento, orari, errori e attività servono a raccogliere i dati, evitare duplicati e riprendere i lavori. Per leggere la vista di Maps si usano URL, dimensioni e stato attivo o ultimo accesso della scheda. L'estensione identifica la scheda di lavoro e ne controlla i reindirizzamenti.
- Le schede possono contenere identificativi, nomi, categorie, indirizzi, coordinate, telefoni, siti, email e PEC, profili social, dati fiscali, informazioni sul titolare, link a foto, valutazioni ed estratti. Le recensioni possono comprendere identificativi, testo, date, voti e risposte. Il salvataggio dei nomi dei recensori è disattivato di default. Disattivarlo non rimuove nomi già presenti, nei backup o nel testo libero.
- Watch si applica a tutte le schede compatibili di www.google.com/maps. Lo script attende conferma che il monitoraggio sia attivo prima di leggere le risposte delle ricerche manuali. Se Watch è già attivo al primo controllo, legge anche i risultati iniziali presenti nella pagina. Se lo attivi dopo, ripeti la ricerca o ricarica la pagina per includerli. I dati passano tra gli script tramite un canale nella pagina, accessibile al codice della pagina. Quando la scheda riceve lo stato disattivato, scarta le segnalazioni in attesa. Le ricerche per area e gli altri lavori avviati separatamente possono continuare in background anche con Watch spento.

## Destinatari delle richieste

- Google riceve ricerche Maps, coordinate, impostazioni locali quando previste, identificativi e richieste di pagine per attività e recensioni. La scheda Maps utilizza la sessione del browser, inclusi i cookie applicabili. Google può associare le richieste all'account connesso. Vedi [privacy Google](https://policies.google.com/privacy).
- Nominatim di OpenStreetMap Foundation riceve il testo del luogo da convertire in coordinate. Coordinate valide evitano questa richiesta. Il worker del profilo raggruppa richieste equivalenti, conserva in memoria per 60 secondi i nomi e i risultati trovati e attende almeno un secondo dopo ogni risposta prima della richiesta successiva. La cache si perde al riavvio del worker. Evita indirizzi sensibili. Vedi [privacy OSMF](https://osmfoundation.org/wiki/Privacy_Policy).
- La ricerca email contatta siti aziendali, inclusi domini importati, pagine di contatto, file robots, sitemap e destinazioni dei reindirizzamenti. Le richieste a Nominatim e ai siti aziendali omettono le credenziali. Ogni servizio contattato può vedere IP, URL richiesto e metadati del browser e conservare propri registri.

## Conservazione e controllo

IndexedDB conserva localmente archivio, lavori, attività e impostazioni anche dopo il riavvio. L'archivio non ha una scadenza automatica prefissata. Chrome conserva l'ID della scheda di lavoro nella memoria di sessione e un valore temporale per le richieste nella memoria locale. Gli stati, le note e le etichette che scrivi restano in IndexedDB ed escono dal browser solo nei file che salvi: Places CSV, Places JSON e backup. Una nota non salvata resta nella memoria locale finché non la salvi, la scarti o usi Delete everything. Le note possono contenere dati personali di altri: scrivi solo ciò che hai diritto di conservare. Chiudere il pannello lascia proseguire i lavori. Usa Stop e poi Settings → Clean up per una pulizia selettiva oppure Delete everything per eliminare archivio e cronologia dei lavori. L'opzione di ripristino delle impostazioni elimina anche le preferenze. La cancellazione non agisce sui registri di terzi, sui file scaricati o sulle copie ripristinate in seguito.

Esportazioni e backup sono file leggibili senza cifratura applicativa. I backup includono anche le attività fuori area. Limita gli accessi ed elimina le copie superflue. Tratta solo dati che hai diritto di usare. Per dati conservati da altri utenti rivolgiti a chi gestisce quell'archivio. Per domande sul prodotto consulta il [repository del progetto](https://github.com/uppifyagency/ghost-map-2). Non allegare dati personali alle segnalazioni pubbliche.
