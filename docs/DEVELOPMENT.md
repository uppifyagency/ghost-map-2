# Building the public extension

[User guide](USAGE.md) · [Italiano](../README.md) · [Changes](CHANGELOG.md) · [Privacy](PRIVACY.md) · [Informativa italiana](PRIVACY.it.md)

## Verify the download

Save the [compiled ZIP](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/ghost-map-2-v0.2.0.zip) and [checksum](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/ghost-map-2-v0.2.0.zip.sha256) together. In that directory run the following command on macOS.

~~~sh
shasum -a 256 -c ghost-map-2-v0.2.0.zip.sha256
~~~

On Linux use `sha256sum --check ghost-map-2-v0.2.0.zip.sha256`. Expect `ghost-map-2-v0.2.0.zip: OK`. On Windows compare `(Get-FileHash .\ghost-map-2-v0.2.0.zip -Algorithm SHA256).Hash` in PowerShell with the first value in the checksum file, ignoring case. If the values differ, stop before extracting. A matching digest checks file integrity. It cannot authenticate the publisher. The [demo MP4](https://github.com/uppifyagency/ghost-map-2/releases/download/v0.2.0/demo.mp4) is a separate download.

## Build from source

Use Node.js 22.18 or later (CI uses 24), npm, Git and Python 3.10+ in a clean public checkout. From its root run

~~~sh
python3 scripts/release.py --audit
npm ci
npm run verify
python3 scripts/test_release.py
~~~

Verify runs TypeScript, Vitest with simulated inputs and fake-indexeddb, esbuild and the unpacked package checks. Load extension/ in Chrome. The temporary dist/ directory includes source maps. For a separate offline check, set E2E_CHROME to the executable of a locally installed Chrome for Testing and run npm run smoke. It uses a disposable profile with host resolution blocked and checks panel startup, import, export and deletion. It cannot verify live services.

## Changing behavior

Read src/contract first. The panel sends commands and renders snapshots. The worker starts the core, which leases jobs and commits steps in IndexedDB. Keep request handling behind the network gate for jobs and test export selection in src/export. Use synthetic fixtures only. Run npm run typecheck and npm test -- scripts/manifest.test.mjs for a focused manifest check, then repeat verify.

## Offline checks for 0.2.0

In a disposable profile try the [sample import](USAGE.md#install-and-try-it-offline). Switch the panel language and reopen it. Check that the Maps language and country stayed unchanged. Under **Browse library**, filter by **Imported** and **Website**. Both sample domains should appear under **without coordinates** on the local grid. Filter by one domain and save a one-row Places CSV. Save a full backup from **Export** and restore it in a second empty profile. Expect both domains. Keep website and Maps jobs off during this exercise.

For automated tests use synthetic listings and fake-indexeddb. Cover filtered exports across page boundaries, distinct review IDs across overlapping pages, contact source retention after restore, domain changes during refresh and CSV phone formatting independent of the search country.

## Release rehearsal

After verify, in a clean checkout, build the local assets without creating a tag.

~~~sh
tag="v$(node -p "require('./package.json').version")"
python3 scripts/release.py "$tag"
shasum -a 256 -c "ghost-map-2-$tag.zip.sha256"
unzip -l "ghost-map-2-$tag.zip"
~~~

Move generated files outside the checkout before the next audit. Check that package and manifest versions match 0.2.0. The archive and checksum are generated locally. Review the video separately for sensitive material.

The source audit checks tracked and non-ignored untracked paths and common private markers. The ZIP check accepts eleven runtime files, rejects links and unexpected email literals and checks icon dimensions. Review diffs, sample data, images and history manually before making anything public. CI starts after a push and cannot prevent a leak in that push. GitHub's automatic source downloads expose the tagged source independently of the ZIP.
