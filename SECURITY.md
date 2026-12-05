# Security policy

## Reporting a vulnerability

Please report it privately, not in a public issue. Use GitHub's private vulnerability reporting: open the repository's
**Security** tab and choose **Report a vulnerability** (https://github.com/arwidcool/BetterSPICE/security/advisories/new).
Say what you found, the version (Help > About), how to reproduce it and what it lets an attacker do. You will get an answer
within a few days, and a fix or a decision within weeks; please keep it private until a fixed version is out.

## What is in scope

- The desktop app and its update path (signature checks, download and install of updates and patches).
- The local agent interface: the MCP server and control API listen on `127.0.0.1` only and require a token; browser mode
  (`betterspice --browser`) serves the app on the loopback address with a token.
- File parsing: `.bsc`, `.bspart`, `.bssym`, and the importers (LTspice, KiCad, EasyEDA, SPICE and vendor model files). A file
  that crashes, hangs or runs code is a bug worth reporting.
- The web app at app.bspicesim.com and its share Worker (short links, Connect Claude pairing).

## What is out of scope

- Wrong simulation results: report those as an ordinary issue (Help > Report a problem).
- Attacks that need an already-compromised PC or a stolen token file.
- Findings in third-party services (GitHub, Cloudflare) that are not caused by this project.

## Dependency handling record (5 December 2026)

This is a point-in-time disposition, not a claim that every OSV advisory is clear.

- `ws` is a UI development dependency used by the browser-mode QA tooling. `ui/package.json` and its lock file move
  from `8.22.0` to `8.23.1`; `npm audit --registry=https://registry.npmjs.org` reported **0 vulnerabilities**.
  A clean `npm ci` in a temporary directory and the actual exit code are recorded with the task verification output.
- `url 2.5.9`, `cookie 0.18.3` and `rustix 1.1.6` replace `2.5.8`, `0.18.2` and `1.1.5` in `Cargo.lock`. These are
  the published patch fixes for RUSTSEC-2026-0592, RUSTSEC-2026-0594 / GHSA-8wcq-xq25-7fhm and RUSTSEC-2026-0486.
  No public API or Ed25519 dependency was deliberately changed.
- `zip` moved from `2.6.1` to `9.9.0` in `bs-unzip` and `bs-update` on 6 December 2026. The major-version migration
  explicitly handles `entry.name()` returning a `Result`, `data_start()` returning `Option<u64>`, and zip 9's early
  rejection of output beyond the central-directory uncompressed size. The size inconsistency remains a fatal resource
  limit in `bs-unzip`; malformed names and ordinary CRC/path errors still fail only the affected entry. Actual tests:
  `bs-unzip` 11/11, `bs-update` 20/20 (17 unit + 1 entry-size + 2 lock), and final-lockfile `bs-import`
  131 passed / 6 ignored (59 unit + integration/doc tests) on 6 December 2026.
  These tests preserve manual entry iteration, unsafe-path/symlink rejection, signed-patch size checks and rollback
  behavior. The application does **not** call the convenience `ZipArchive::extract` / `ZipStreamReader::extract`
  methods. The subsequent OSV batch query no longer returned any `zip` package advisory; this does not prove that
  arbitrary malicious archives are safe or replace the regression/resource-limit tests.
- OSV batch query on 6 December 2026 covered all **557 registry packages** in the final `Cargo.lock` and returned
  **7 affected packages / 8 advisory IDs**. The complete response is retained outside the repository as
  `%TEMP%\bs-osv-final-lock.json`. `zip 2.6.1` advisories no longer appear. `chrono 0.4.45` has
  RUSTSEC-2026-0543 (`unmaintained`, no fixed version); Windows-filtered `cargo metadata` shows it through
  `schemars`, `serde_with`, `winreg` and `zip`. No vulnerability or arbitrary-code execution is asserted by that
  maintenance advisory, and replacing it would require coordinated upstream migration.
  `glib 0.18.5` (GHSA-wrw7-89jp-8q8g / RUSTSEC-2024-0429), `proc-macro-error 1.0.4`, `zbus_names 4.3.5`,
  `zvariant 5.15.1` and `zvariant_derive 5.15.1` remain in the cross-platform lockfile but are **not present** in
  `cargo metadata --filter-platform x86_64-pc-windows-msvc`; the glib unsoundness is therefore not part of the
  Windows release dependency graph. This platform filtering does not claim that Linux/macOS builds are audited clear.
- `curve25519-dalek 4.1.3` remains because RUSTSEC-2026-0620 is fixed only in `5.1.0`, while `ed25519-dalek 2.2.0`
  requires the 4.x API. The advisory affects only the nightly-selected AVX-512 backend on CPUs with `avx512ifma`
  and `avx512vl`; serial/fiat/AVX2 and stable builds are not affected. Release scripts do not select that backend.
  Stable `bs-update` tests cover valid signatures, either trusted key slot and rejection of a foreign signature.
  A major `curve25519-dalek`/`ed25519-dalek` migration must not replace the update verifier without equivalent
  signature and rollback tests.

## ngspice archive verification status

`scripts/fetch-ngspice.ps1` requires the SHA-256 of **both** `ngspice-47_dll_64.7z` and `ngspice-47_64.7z`, supplied
with `-DllSha256` / `-ConsoleSha256` or `NGSPICE47_DLL_SHA256` / `NGSPICE47_CONSOLE_SHA256`. On 2026-12-05 the
SourceForge file page exposed sizes but no SHA-256, and repeated GET downloads stalled or timed out in this
environment. The official hashes therefore remain **unconfirmed/blocked**; no hash has been fabricated and the script
stops before downloading or replacing vendor files when values are absent. Once verified from the official release
artifact, pass the two hashes explicitly. `-SelfTest` tests wrong-hash rejection and Chinese-path UTF-8 spinit writing
without network access or execution of downloaded programs.

## Supported versions

The latest 1.x release gets fixes, through the same signed update path. See docs/PRIVACY.md for what the app sends.
