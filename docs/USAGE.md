# Ghost Map 2 for Chrome · 0.2.0

[Italiano](../README.md) · [Changes](CHANGELOG.md) · [Development](DEVELOPMENT.md) · [Privacy](PRIVACY.md) · [Informativa italiana](PRIVACY.it.md) · [Video demo](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/demo.mp4)

## Install and try it offline

1. Download the compiled [ghost-map-2-v0.2.0.zip](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/ghost-map-2-v0.2.0.zip) and its [SHA-256 file](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/ghost-map-2-v0.2.0.zip.sha256). [Check the download](DEVELOPMENT.md#verify-the-download). GitHub’s source archives require a build.
2. Extract into a permanent folder. In Chrome 120 or later open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select the folder containing `manifest.json`. Pin Ghost Map 2 and click its icon.
3. In an empty library choose **Import a list of websites → Choose a file**. With existing records use **New → Import websites**. TXT, CSV and Markdown work. Try this text file.

   ~~~text
   https://luna.example
   https://www.luna.example/menu
   https://porto.example
   ~~~

4. Check the preview and click **Import**. The first two URLs share a domain. In a fresh library **Export → Save Places CSV** gives two data rows. Skip **Find emails** for this exercise. These are sample domains.

To switch the panel from English to Italian choose **Settings → Interface language → Italiano → Save**. Switch back with **Impostazioni → Lingua dell’interfaccia → English → Salva**. Some library and map controls stay in English. Under **Google Maps**, **Language** and **Country** default to Italian and Italy. These preferences affect searches and details. Use a radius or map view to set geographic boundaries.

## Search and monitor progress

Use only sources you are allowed to access and reuse. Review the [privacy notice](PRIVACY.md) before starting online work.

- **New → Search an area** opens the form shown at first use. Enter a place or coordinates in **Where**, a **Radius** from 1 to 200 km and keywords under **What to search, one per line**. A place name goes to OpenStreetMap’s Nominatim service. Valid coordinates skip this lookup. Choose **Start area search** at first use or **Start search** in the form opened from **New**. Seven cells and two keywords mean 14 initial searches. Coverage measures grid progress. Even 100% cannot guarantee a complete directory.
- **Search this Maps view** reads the rectangle from a standard `www.google.com/maps` tab. Leave satellite mode or Street View if the position is unavailable. After moving the map use **Read the view again**, enter keywords and click **Start search**.
- **Save search** keeps an area or a Maps view under a name. Start it again from **New → Saved searches**, where you can also rename or delete it. A saved Maps view keeps the rectangle it had. Saved searches stay after **Delete everything**, unless you also reset the settings, and they are not in the backup.
- An area search started while another one runs or is paused waits under **Queued** and starts by itself when that one ends. Remove it from the list to cancel it.
- **Watch Google Maps while I scroll** or **New → Watch Google Maps** saves listings as you browse. For Maps tabs that were already open, repeat the search or reload the page after turning on Watch. Watching can apply across matching tabs. Stop before unrelated searches.
- Closing the panel leaves jobs running. Use **Pause → Resume** for a break or **Stop → Stop run** to end work and keep saved results. Under **Needs you**, follow the prompt. Use **Open the Maps tab** for consent or a challenge, and wait when rate limited. Check missing searches and retry when offered.

## Filter, map and save

Open **Library → Browse library**. For businesses with websites but no exportable email, select **Website** and **No export email**. Narrow by source, **Phone** or **Downloaded reviews**. In **Search saved places** all words must match, even across fields such as business name and city. **Reset** clears all filters.

### Contacts

Open a business to set its **Contact status**, add **Tags** and write a **Note**. A note you have not saved stays as a draft and the row says so. To change several businesses at once, tick them or use **Select all in this filter**, then set a status or add and remove a tag. A business that leaves the filter is unselected. Filter by status or tag: the list, the map, the counts and filtered exports all follow. Places CSV ends with **Contact Status**, **Note** and **Tags**. If you chose your CSV columns before, turn them on under **Export → CSV columns**.

### What changed

When a later search or a refresh finds a different name, rating, review count, phone or open state, the business keeps the new value and its details list the change under **Changes** with the date, the old value and the new one. The website changes only with **Refresh Maps details**. **Recently changed** shows the businesses that changed in the last 30 days. Values that are only written differently, such as a phone number with and without spaces, do not count. Each business keeps its latest 50 changes, and backups include them.

**Area search history** selects businesses observed in a particular search. You see current details with the observation time and that search’s boundaries. **Not tracked** means the membership list is unavailable. **All saved places** removes the area selection while keeping the other filters.

**Show map** plots all matching pages on a local coordinate grid without downloading street maps. Drag or use arrow keys, zoom with + or − and use **Fit all** to reset the view. Open a numbered group or **without coordinates** to inspect its list. Select a business to open its table row, or use **Show table**.

Choose a format in the preview and click **Save** for all matching pages (20 places per table page). Zoom and group selection do not narrow the file. **Outside area** rows remain visible but are excluded from ordinary exports. Missing coordinates alone do not exclude a row. Use the main **Export** for the whole library subject to the same geographic rules.

## Check contacts and update listings

**New → Find emails** visits unchecked business websites. Open a business in the table for **Email check**, the check time when available and reasons for missing results. A blocked request or a page requiring JavaScript can leave you without an address.

When websites gave no address or answered 404 or 403, the same sheet offers **Ask again**. It runs only when you click it and never as part of a normal check. If a saved page is gone, Ghost Map tries the root of the domain once. Websites that answer only on `http` are not visited, because the extension asks Chrome for `https` access only.

**Source** shows the page when known, without query parameters or fragments. **Generic**, **Likely personal**, **PEC** (certified email) and **Uncertain** are estimates. Check **Exportable email**, **Exportable PEC** or **Saved only** before counting addresses. A saved address may be excluded by email or area rules.

Back up first. **New → Refresh Maps details** immediately checks all saved Maps listings, including complete ones, regardless of library filters. Imported domains alone are skipped. New details can replace existing values. Missing values leave earlier details intact. A domain change clears the old site’s emails, PEC, contact sources, social links and tax identifiers. Run **Find emails** again for the new site.

## Download reviews

Use **New → Download reviews** for businesses with a Maps feature identifier. Set **Reviews per business** from 1 to 500 (default 50). Choose a scope.

| Option | Effect |
| --- | --- |
| **Only those without reviews yet** | Starts with businesses with no saved reviews. |
| **All, adding only newer reviews** | Reads newest first up to the limit or the first known review. |
| **All, including older reviews up to the limit** | Continues past known reviews. Each distinct review counts towards the limit, including saved ones. |

With the newest 10 saved and no newer posts, a history limit of 50 can add up to 40 older reviews if available. Known reviews are kept, so edits may be missed. **Settings → Reviews → Save reviewer names** is off by default. Turning it off leaves previous records and free text intact.

A download stopped half way is completed by the next normal run.

To read what customers say, open **Library → Browse library** and click **Analyze reviews** for the filtered set, or open one business and click it there. The analysis shows ratings, owner replies, the trend over time and the most common words in low and high reviews. It is computed on this computer from reviews already downloaded, and each section states how many reviews it is based on. Words are read only in Italian and English reviews.

## Export and recover data

- **Places CSV** and **Sites with no email** add international prefixes for recognized national phone formats in Italy, Germany, Spain and the US using the business country. Ambiguous numbers and missing country codes get no inferred prefix. Import untrusted columns as text.
- **Export → CSV columns** chooses which columns the places CSV has and in which order. The choice also applies to filtered exports. **Reset to all** brings back every column.
- **Places JSON** retains the original phone and includes type and source metadata for selected contacts. **Email list** gives distinct ordinary addresses in Markdown. **Reviews CSV** and **Reviews JSON Lines** contain one row per review.
- **Settings → Storage → Back up** or **Export → Save Backup** saves every place and review, including out-of-area records and available contact metadata. Keep the unencrypted JSONL private. Use **Restore → Choose a backup → Restore** with this file. Review-only JSONL cannot restore the library. Restore merges missing data, preserves known values and skips damaged records. Check totals afterwards. Preferences, jobs and area search history are excluded.
- **Settings → Storage → Automatic backup** saves the same file every day or every week. It is off at first, runs only while the panel is open and only when something changed, and shows the date of the last one. The file goes to your Chrome downloads: check that it is there, because the extension cannot confirm that Chrome finished writing it.
- To update, stop active work, back up, replace files in the same folder and click **Reload** in `chrome://extensions`. **Clean up** removes places by age since first save and their reviews. Zero days includes all ages. It shows how many places it would remove before you confirm, and keeps the ones with your notes, status or tags unless you tick the box. **Delete everything** requires `DELETE` in English or `ELIMINA` in Italian. Remove downloaded copies separately.
