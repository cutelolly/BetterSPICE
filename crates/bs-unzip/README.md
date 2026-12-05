# Model library unzip tool (`crates/bs-unzip/`)

`bs-unzip` unpacks the model library zip inside the Windows setups. Windows' own `tar.exe` converts each name to the system code page, skips names that do not fit and cannot write paths over 260 characters. This program writes every name as it is in the zip, through a `\\?\` path, and counts every failure. Usage: `bs-unzip <zip> <dest> [--strip N] [--max-entry-bytes N] [--max-total-bytes N] [--max-files N]`. The NSIS script `scripts/installer/model-library.nsi` bundles and calls it. It depends only on the `zip` crate and links the Visual C++ runtime statically (`build.rs`), because the setup may run on a PC without the redistributable. Build it with `cargo build -p bs-unzip --release`.

The defaults are 2 GiB per file, 12 GiB total expanded content and 500,000 files. Declared central-directory sizes and actual bytes read are both checked. Each file is fully read and CRC-checked in a temporary file before it is renamed to its final path. A path traversal, symbolic-link entry, corrupt entry or ordinary filesystem error is counted as a failed entry and processing continues (exit 1). Exceeding a resource limit is fatal (exit 2) and no later entry is processed. The current temporary file is removed, while already committed files remain. `--strip` is applied only after the original path has passed component validation, so skipping a leading `..` cannot bypass traversal checks.

## Files

| File | What it does |
|---|---|
| `Cargo.toml` | Crate manifest: the `zip` crate with deflate, and `static_vcruntime` as a build dependency. |
| `build.rs` | Links the Visual C++ runtime statically (a no-op on other targets). |

## Folders

| Folder | What it holds |
|---|---|
| `src/` | The program: `main.rs`. |
