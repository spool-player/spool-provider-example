# Open Movies: an example Spool provider

A [Spool](https://github.com/spool-player/spool) provider for Blender's open films and trailers,
streamed from `download.blender.org` and, where Blender publishes a film only as an archive, from
Wikimedia Commons (`upload.wikimedia.org`). The example code is 0BSD and can be copied into your own
provider. See [NOTICE](NOTICE) for the film licenses and [sdk/LICENSE](sdk/LICENSE) for the SDK license.

## Provider contract

| File | Role |
| --- | --- |
| `manifest.json` | Format 3 package identity, the approved HTTPS origins, the picker and declared capabilities |
| `logic/provider.mjs` | Account-scoped `createSource`, catalogue operations, Direct Play and Original download negotiation |
| `logic/films.mjs` | Four catalogue entries, the server folders each entry may use and fixed film files |
| `logic/listing.mjs` | Bounded parsing of directory indexes and edition-specific subtitle matching |
| `ui/Files.qml` | The file picker shared by playback and downloads |

[`sdk/provider.d.ts`](sdk/provider.d.ts) defines the operations and result shapes.
[`sdk/README.md`](sdk/README.md) covers runtime limits, screens and packaging. `sdk.lock.json` records
the exact upstream revision and each vendored file's SHA-256. Use `tools/check-sdk.py` to verify the
vendored files and the manifest format offline.

The manifest declares `search` and `downloads`, and `describe()` offers both with boolean values.
Capabilities do not grant network access; the host still enforces the declared origin. Spool can
add this public source directly. It needs neither account setup nor a settings screen.
For a service with authenticated accounts or editable settings, see the SDK's `ScreenContext` contract.

- **Catalogue.** Browse provides an exact total and supports cursors, offsets, title/year/runtime
  sorting, and genre/year filters. Search returns matching titles for trimmed, nonblank queries.
- **Film editions.** Only files from an entry's film folders become its variants. Trailers appear in
  the picker under their own kind and play only when chosen there. An entry with no film file shows
  its details as `virtual`, so Spool does not offer to play it, and playback fails with `nothing_to_play`.
  Sintel and Big Buck Bunny use fixed Wikimedia Commons files, since Blender now offers those films
  only as archives; their sizes are not listed.
- **Directory listings.** Requests stay within the entry's configured folders. A malformed link is
  skipped and request failures surface as short error codes. An available folder can supply choices
  while another folder is unavailable. Only successful directory reads are cached, for five minutes
  per account, so concurrent requests retain independent cancellation and failed reads can be retried.
- **Playback and downloads.** `resolve` and `download` accept the SDK's `variantId`. Without one
  they request a picker, which completes with the selected ID. An ID must match a file in the
  entry's listing. Direct Play reports the selected file's exact byte count as both source and delivery
  metadata when available. Resolution labels come from filenames. Bitrate, dimensions and edition
  duration require media analysis, so those facts remain unknown. Original downloads transfer the
  whole selected file, using `ogg` as the local container for `.ogv`. Diagnostic logs include the
  container and, when known, byte count.
- **Subtitles and timeline.** Playback can return same-directory SRT, WebVTT, ASS and SSA files
  when their name identifies the edition, such as `film.mp4.en-US.forced.vtt`. With a shared stem
  such as `film.mp4` and `film.mkv`, use the complete media filename in the subtitle filename.
  The SDK supports segment and trickplay descriptors when the service has that data. This directory
  source supplies neither. The pinned SDK has no separate chapter operation. Spool can read chapters
  embedded in a media file during playback.

## Local checks

The tests use scripted directory responses and local package files. They require Node.js (18 or
newer), CMake, Ninja, a C++20 compiler, Qt 6 Core and Qml development files, Python 3, and `zstd` if
using Python older than 3.14. On NixOS, enter
`nix-shell -p nodejs cmake ninja qt6.qtbase qt6.qtdeclarative python3 zstd` first.

```sh
python3 tools/check-sdk.py
node --test tests/contract.test.mjs
cmake -S sdk -B build/sdk -G Ninja && cmake --build build/sdk
timeout 20s build/sdk/provider-contract-runner tests/contract.mjs
QV4_FORCE_INTERPRETER=1 timeout 20s build/sdk/provider-contract-runner tests/contract.mjs
python3 -m unittest discover -s tests -v
```

For the picker, use `qmlformat` with the project's `.qmlformat.ini` and run `qmllint` against the
generated `Spool` QML module from a local host build. Use the same Qt version for the host test
runner and its imports. `SPOOL_QML_DIR` should name the directory containing `Spool/qmldir`, and
`SPOOL_QML_TEST_RUNNER` should point to the built `spool-qml-tests` executable.
These picker checks are local; the release workflows don't build the Spool host.

```sh
qmlformat -i ui/Files.qml tests/qml/tst_Files.qml
qmllint --max-warnings 0 -I "$SPOOL_QML_DIR" ui/Files.qml tests/qml/tst_Files.qml
QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software \
  "$SPOOL_QML_TEST_RUNNER" -input "$PWD/tests/qml/tst_Files.qml"
```

If your Qt distribution puts its QML modules outside the default search path, pass their directory
to `qmllint` with a second `-I` and set `QML_IMPORT_PATH` for the host test runner.

## Trying it in Spool

In Settings → Providers → Add from a link, paste this repository's URL. Spool reads
`spool-provider.json` from the latest release, verifies the package's SHA-256 and installs it.
Subsequent releases provide updates through the same feed.

## Releasing

Use an unreleased `version` in `manifest.json` and push a matching tag `v<version>`.
`.github/workflows/release.yml` runs the Node and Qt contracts (including interpreter-only Qt),
checks packaging, and attaches the `.szo` package and `spool-provider.json` to the GitHub release.
The pinned packager writes to `dist/` by default and produces identical archives for identical
files with the same toolchain. Don't replace the archive or URL for an already published version.

```sh
VERSION=$(python3 -c 'import json; print(json.load(open("manifest.json"))["version"])')
PACKAGE="dist/example.open-movies-$VERSION.szo"
python3 sdk/spool-provider.py build .
python3 sdk/spool-provider.py validate "$PACKAGE"
```

### On GitLab

`.gitlab-ci.yml` does the same: on a `v*` tag it uploads the package and `spool-provider.json` to the
project's generic package registry and creates a release whose asset links use `filepath`, so
`https://gitlab.com/<group>/<project>/-/releases/permalink/latest/downloads/spool-provider.json`
always serves the newest feed. Paste the project URL into Spool, as on GitHub. The project (or at least
its packages) must be public so Spool can download without signing in.

### Anywhere else

Serve the package and a `spool-provider.json` (from `spool-provider.py feed`, with `--url` set to
where the package lives) from any static site, and add it in Spool with a link to the site: Spool
looks for `/spool-provider.json` at the address given.

## Listing it in the store

Providers in the store show up in Spool under Community, without anyone needing a link.

1. Release it as above.
2. Fork [spool-player/spool-providers](https://github.com/spool-player/spool-providers) and add
   `providers/<your id>.json`: the `spool-provider.json` from your release, unchanged.
3. Open a pull request. Its check downloads your package, compares it with the entry and runs the
   same validation Spool does; a maintainer then reviews the code.
4. For each later release, open a pull request updating that file.

IDs starting with `spool.` are reserved for first-party providers. Give your provider an ID such as
`yourname.provider`.
