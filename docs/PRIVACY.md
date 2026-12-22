# Ghost Map 2 privacy notice

[Italiano](PRIVACY.it.md) · [User guide](USAGE.md) · Public extension 0.2.0, 15 December 2026

Ghost Map 2 helps you assemble and export a business directory in your Chrome profile. The public build has no publisher account, analytics endpoint, advertising service or publisher-hosted archive. It does not sell records or send marketing. Its online features make requests from your browser.

## What is processed

- Searches, keywords, locations, map bounds, settings, import and restore inputs, run progress, times, failures and activity support collection, deduplication and recovery. Reading a map view uses tab URL, dimensions and focus or recency. The extension tracks its work tab and checks redirects.
- Maps and website records can include IDs, names, categories, addresses, coordinates, phone numbers, websites, email and certified email, social links, tax identifiers, owner details, photo links, ratings and snippets. Reviews include identifiers, text, dates, ratings and replies where available. Saving reviewer names is off by default. Switching it off does not redact old entries, backups or free text.
- Watch applies across matching www.google.com/maps tabs. The script waits for confirmation that Watch is on before reading manual search responses. If Watch is on at the first check, it also reads initial results available on the page. If you turn it on later, repeat the search or reload the page to include those results. Data passes between scripts through a channel in the page, accessible to page code. When the tab learns that Watch is off, it discards pending sightings. Area searches and other jobs started separately can continue in the background with Watch off.

## Network recipients

- Google receives Maps searches, map coordinates, locale where applicable, place identifiers and page requests for listings and reviews. The Maps tab uses browser session credentials, including applicable cookies. Requests may be associated with your signed-in account. See [Google privacy](https://policies.google.com/privacy).
- The OpenStreetMap Foundation's Nominatim service receives location text for geocoding. Valid coordinate input skips that request. The profile worker combines equivalent requests, caches successful names and results in memory for 60 seconds and waits at least one second after each response before the next request. The cache is lost when the worker restarts. Avoid sensitive addresses. See [OSMF privacy](https://osmfoundation.org/wiki/Privacy_Policy).
- Email discovery requests business sites, including imported domains, contact pages, robots files, sitemaps and redirect destinations. Nominatim and business-site fetches omit credentials. Each contacted service can see your IP address, requested URL and browser request metadata and may keep its own logs.

## Control and retention

IndexedDB stores the archive, jobs, activity and settings locally across restarts without a fixed automatic expiry for the archive. Chrome session storage holds the work tab ID and local storage holds a request timing value. The archive also keeps up to 50 past values per business (name, rating, review count, phone, website and open state) with the date they changed; they leave the browser only in backups and go away with the business. The statuses, notes and tags you write stay in IndexedDB and leave the browser only in files you save: Places CSV, Places JSON and backups. An unsaved note stays in local storage until you save it, discard it or use Delete everything. Notes can hold personal data about other people: write only what you are entitled to keep. Closing the panel allows ongoing work to continue. Use Stop, then Settings → Clean up for selective removal or Delete everything to clear the archive and run history. The reset option also clears preferences. Removing records does not erase third-party logs, downloaded files or copies restored later.

Exports and backups are readable files without application-level encryption. Backups include places outside the export area. Restrict access and delete copies when no longer needed. Only process information you are entitled to use. For a record held by another user, contact the person or organisation operating that archive. For product questions use the [project repository](https://github.com/uppifyagency/ghost-map-2). Never attach personal records to public reports.
