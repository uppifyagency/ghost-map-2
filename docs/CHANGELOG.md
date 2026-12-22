# Ghost Map 2 release notes

[Italiano](../README.md) · [User guide](USAGE.md) · [Development](DEVELOPMENT.md) · [Privacy](PRIVACY.md) · [Informativa italiana](PRIVACY.it.md)

## Unreleased

- The area filter keeps a business that a second search or an import touched later. Rows without coordinates are handled the same way in every export.
- An area search that meets a missing connection continues by itself when the network returns. The pause Google asks for survives a restart, and the panel says what a search is waiting for.
- A review download stopped half way is completed by the next normal run, without duplicates.
- An email run always ends, even when a website never answers. Slow request rates no longer lose addresses, and stopping a retry leaves its websites available for the next one.
- Exports, backups and restores have no 64 MB limit any more. An incomplete backup file says how many rows are missing, and a restore never replaces a newer website check.
- **Analyze reviews** shows ratings, owner replies, the trend over time and common words for one business or for the filtered library, from reviews already downloaded.
- **Find emails** reaches websites that answer only on `www.` and websites whose saved page is gone, keeps addresses read before a slow website runs out of time, and offers **Ask again** for websites that gave nothing.
- An optional **Automatic backup**, daily or weekly. Backups and **Clean up** protect notes, statuses and tags, and a restore names anything a newer version wrote that it cannot read.
- **Save search** keeps an area or a Maps view for later. A search started during another one waits in a queue. **CSV columns** chooses what the places CSV contains.
- The panel refreshes several times faster on large libraries.
- Businesses in the library have a contact status, a note and tags, on one or on several at once, with filters and new columns at the end of the places CSV.
- Selecting businesses no longer moves the list, so quick ticks land on the business you aimed at.
- **Changes** in the business details lists what later searches found different, with the date, and **Recently changed** filters those businesses. Name, rating, review count, phone and open state now follow the latest Maps answer.

## 0.2.0

[ZIP](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/ghost-map-2-v0.2.0.zip) · [SHA-256](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/ghost-map-2-v0.2.0.zip.sha256) · [MP4 demo](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/demo.mp4)

### Browse saved results

- Switch the panel between English and Italian independently of Maps language and country.
- Search saved places, combine filters and preview export counts across all matching pages. Revisit tracked area searches with current listing details.
- Explore the filtered set on a local geographic grid. Inspect grouped markers and records without coordinates.
- See website check outcomes, address classification, source pages when available and export eligibility. Places JSON includes metadata for selected contacts.

### Update existing data

- Review history can continue past known reviews. The limit includes previously saved reviews. Incremental downloads still stop at the first known review.
- Refresh Maps details across the library. **Back up before refreshing.** A website domain change clears contact and tax data from the previous site.
- CSV phone formatting uses the listing country for supported Italian, German, Spanish and US numbers. JSON retains the saved phone.
- Full backups retain contact metadata when available and include places outside the export area. Older backups may lack source pages. Restoring places and reviews does not recreate search history.

For an unpacked installation, stop active work, save a backup, replace the files in the same folder and reload the extension in Chrome.
