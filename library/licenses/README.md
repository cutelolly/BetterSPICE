# Model licence ledger

`sources.json` lists every source of the model catalog (`ui/public/catalog/models-*.json`) with the licence status that decides what the hosted web app (`npm run build:web`, https://app.bspicesim.com) may publish. The desktop app and the Model library packages are not affected by it.

## What is a source

The catalog entry's `source` field and the top folder of its `file` give the key:

| catalog `source` | ledger `source` | example |
|---|---|---|
| `raw` | the top folder of `file` | `murata`, `gh-FOSSEE-eSim` |
| `rawfix` | `rawfix/<top folder>` | `rawfix/cat` |
| `kicad`, `ltspice` | the origin itself | `kicad` |

## Fields

| field | meaning |
|---|---|
| `source`, `origin` | the key above, and the catalog `source` value |
| `models` | models of this source in the catalog of the main working tree when the ledger was written. `models_in_committed_catalog` is the same count for the catalog committed then. `encrypted_models` are Cadence-encrypted entries, and the web build drops those whatever the status |
| `status` | `allowed`, `not-allowed` or `unknown` |
| `licence` | what the licence is, in a few words |
| `evidence` | the file (path relative to the repository root, under `library/raw/`, and the line) or the report that was read to reach the status |
| `allow_prefixes` | optional, only for `allowed`: only files whose path inside the source folder starts with one of these are allowed |
| `exclude_prefixes` | optional, only for `allowed`: files whose path inside the source folder starts with one of these are not allowed |
| `notice` | the attribution or notice duty that the web build's notices page must honour (copyleft and attribution licences) |

## Rules

* `allowed` needs a licence that permits redistribution (MIT, BSD, Apache-2.0, GPL, LGPL, CC0, CC-BY, public domain) read from the files themselves, and model files that the repository author made or that carry the same open licence. A repository licence file does not cover third-party maker models copied into the repository: such a source stays `unknown` or becomes `not-allowed` (or is `allowed` with `allow_prefixes` / `exclude_prefixes` for the part that is the author's own).
* `not-allowed` is for sources whose files say all rights reserved, nontransferable, confidential or restricted.
* `unknown` is the default and counts as not allowed. When in doubt, a source is not allowed.
* The ledger is a record of what was read, not legal advice.

## How the web build uses it

`ui/vite.config.ts` (mode `web`) reads this file and writes `ui/dist-web/catalog/` with only the models of `allowed` sources (and no encrypted model). A catalog source that is missing from the ledger is treated as `unknown`. The build prints how many models of each status it dropped, and lists sources that the ledger does not know.

## Reproducible catalog statistics (2026-12-05 check)

Run `node tools/model-index/catalog-stats.mjs` from the repository root. It reads the current `ui/public/catalog/models-*.json` shards, recomputes source counts without changing any status or prefix, and calls the same `buildWebCatalog` filter as the Web build. Use `--write` to refresh [`catalog-stats.json`](catalog-stats.json) and `--check` to compare the committed snapshot.

Current snapshot (`categories.json` generated 2026-11-07): **160,784** catalog entries, **109,562** with a non-empty description, **102** ledger sources (**9 allowed / 22 not-allowed / 71 unknown**), and no catalog source missing from the ledger. Separately, the UI loads **23** supported built-in `.bspart` entries, so its combined library count is **160,807 = 160,784 + 23**. The stats JSON lists all 38 `.bspart` files and the 15 unsupported-by-`KIND_MAP` entries rather than treating them as vendor catalog records. The Web filter keeps **583** and excludes **160,201**. It reports `web.unknownSources=[]`, which means “catalog keys absent from the ledger”, **not** that the 71 `status:"unknown"` sources became allowed. Their names remain in `sources.unknownStatusSources` and they are still excluded. There are **598** entries from allowed sources before path-prefix filtering. **15** are excluded by `allow_prefixes` / `exclude_prefixes`, leaving **583**. `encryptedAfterPath` is **0**, so no entry that passes those path rules is dropped by the encrypted filter in this snapshot. Thus the build's `dropped.encrypted=0` must not be read as “the catalog has no encrypted models”, nor does it assert that no remaining entry has a `p` status.

The current shards contain **66 `st=b`** and **2,938 `st=p`**; **2,935** carry `encrypted:true`, with overlap between those sets. `retired.json` has **3,094** records. Separately, `library/broken/README.md` records **10,952** retirements on 2026-10-24. These are different dates/scopes and must not be added together or used as verification-pass totals. The older `categories.json.status_counts` also differs slightly from the current shard fields, so the stats JSON retains both rather than silently rewriting history.

## Packaged legal notices and remaining audit gaps

`node tools/model-index/third-party-notices.mjs` copies the repository's actual main `LICENSE`, pxfm-fma dual-licence texts, the ngspice 47 `COPYING` snapshot (verified identical at the `ngspice-47` tag on 2026-12-05), font licences and Preact/signals/Tauri-JS licences into `ui/public/legal/`, then mirrors them to `src-tauri/resources/notices/`. The Tauri bundle maps that directory to `notices/`. The same files are frontend assets, so the desktop About dialog does not need the network. `--check` is read-only and compares fixed texts, the manifest, the model ledger and the Rust summary. `scripts/prepare-bundle.mjs` regenerates the Rust summary for the current target before packaging.

For the Windows-host snapshot, `cargo metadata --locked --all-features --filter-platform x86_64-pc-windows-msvc` records the exact normal/build desktop package count, registry count and target in `manifest.json` / `RUST-CRATES.txt`. This README deliberately does not hard-code a count that changes with `Cargo.lock`. The 2026-12-05 generation found **7** packages without a LICENSE/COPYING/LICENCE file in the local crate package: `alloc-stdlib`, `rhai_codegen`, `selectors`, `tauri-plugin`, `webview2-com`, `webview2-com-macros`, and `webview2-com-sys` (versions and repositories are in the manifest). Their SPDX declarations and repositories are recorded in `manifest.json` and `RUST-CRATES.txt`. This is **not** a complete copyright-line audit or proof that their upstream texts have been obtained. The Rust closure is also not a separate WebAssembly dependency audit. No missing `.claude/agent-reports/license-audit.md` or third-party inventory is fabricated. The pre-existing files in this model-licence directory are evidence only. Copying them does not change any source status.

## Files and folders

| Name | Purpose |
|---|---|
| `refresh-counts.mjs` | Recomputes source counts from the catalog and adds newly discovered sources as `unknown` without granting permission. |
| `texts/` | Licence and notice evidence grouped by model source. These files are copied verbatim into the offline legal resources. |

## Changing a status

1. Edit the entry in `sources.json`: set `status`, fill `licence` and `evidence` (the licence file and line, or the vendor's terms page and the date, or the vendor's written permission and its date). A vendor's written permission flips a source to `allowed`. Keep the letter (or a reference to where it is kept) as the evidence.
2. For a copyleft or attribution licence write the duty in `notice`.
3. Run `node library/licenses/refresh-counts.mjs [catalog dir]` to update the counts and to add new catalog sources as `unknown`.
4. Rebuild: `cd ui && npm run build:web`. The notices page of the web build (`/notices.html`) lists every `allowed` source with its licence and notice.
