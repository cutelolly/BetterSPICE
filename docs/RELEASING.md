# Releasing BetterSPICE

Step by step, from a tagged commit to published packages. Every script is in `scripts/release/`, takes the version and the commit as
arguments, and reads its paths from one local file, so nothing is renamed or copied per release. The scripts build and test; only
`release.py`, `nix_publish.py --upload`, `mac_assets.py` and the mirror scripts put anything online, and each of them is run by hand.

## 0. One-time setup on a build PC

1. Copy `scripts/release/release.env.example` to `scripts/release/release.env` and fill it in. The file is git-ignored. It holds paths
   only: the work folder (`BS_WORK`, 100 GB free), the key file's place, the unpacked oldest supported install (`BS_BASE_WINDOWS`), the
   oldest Linux packages (`BS_BASE_DEB`, `BS_BASE_ARCH`), the prerequisites folder, the library zip the flake expects. No key and no
   token is ever stored in it.
2. Tools: Git Bash, Python 3.12 with `truststore`, Rust (stable) with the wasm32 target, Node 22, 7-Zip, WSL2 (for Linux and Nix).
3. The signing key (below) and, while the repository is private, the update token. Both live in `~/.betterspice/`, outside the repo.
4. GitHub: `release.py` uses `GITHUB_TOKEN` or the login git already has for github.com. It never prints it.

## 1. The numbers and the notes

1. Set the version in `Cargo.toml` (workspace), `src-tauri/tauri.conf.json`, `ui/package.json`; commit. Build from that commit, not from
   a dirty tree.
2. Write `$BS_WORK/notes-<version>.txt`: this release's own changes only (never the previous notes).
3. Update the manual PDF, its pictures and the in-app guide (every release, not only USER_GUIDE).

## 2. Reproducible builds: a tag plus a named catalog

A release is built from **a commit and a catalog**, and both are named.

- The commit: the tag `betterspice-v<version>` (or the commit that will carry it). Every build script makes a clean `git worktree` of that
  commit; it never builds from the working tree.
- The catalog (`ui/public/catalog`, the generated model index). `BS_CATALOG_FROM` in `release.env` chooses where it comes from:
  - `tag` (default): the catalog committed in the tagged commit. What a contributor with a clean checkout gets.
  - `snapshot`: a named archive made once, kept with the release files, and checked by its sha256 and its tree hash:
    `python scripts/release/catalog_snapshot.py create --commit <commit> --out <dir>/catalog-<version>.tar.gz` and
    `BS_CATALOG_SNAPSHOT=<that file>`. Use it when the catalog is regenerated after the code is frozen.
  - `worktree`: the working tree's catalog. Allowed, but the build manifest says `reproducible_from_tag: false`.
- Every build writes `build-manifest-<version>.json` (`scripts/release/build_manifest.py`): the commit, where the catalog came from, its
  file count and tree hash, the ngspice file hashes and the tool versions. Put it on the release next to `SHA256SUMS.txt`.
- The untracked inputs (ngspice and other vendor files, the PSpice prerequisites, the library zip) are named in `release.env`; the manifest
  holds their hashes.
- Packages carry an `update.json` with an **empty** token. `release.py publish` and `add` stop when any file holds something that looks
  like a GitHub token or the token on this PC.

A person with a clean checkout of the tag builds the app with the commands in the README (Build from source); the scripts here make the
installers, patches and packages from the same commit.

## 3. Build

```
bash scripts/release/chain.sh <version> <commit>        # Windows, then Linux, then Nix; logs in $BS_WORK/logs
```

or one platform at a time: `build-windows.sh`, `build-linux.sh`, `build-nix.sh` (same two arguments). Windows and WSL builds are run one
after the other on purpose (together they crashed the WSL VM before).

| Script | Output in `$BS_WORK/out` |
|---|---|
| `build-windows.sh` | `BetterSPICE-<v>-Windows-Setup.exe`, `BetterSPICE-<v>-Windows-Patch.exe`, `bs-patch.exe` |
| `build-linux.sh` (runs `wsl-ubuntu.sh`, `wsl-arch.sh` in clean distros) | `...-Linux-deb-Patch`, `...-Linux-x86_64.AppImage`, `...-Arch-Patch` |
| `build-nix.sh` (runs `nix-build-inside.sh`, `nix-import-inside.sh`) | in `$BS_WORK/nix-<v>/out`: flake tarball, closure, store paths |
| macOS | `python scripts/release/codemagic_build.py start`, then `python scripts/release/mac_assets.py fetch-mac <v>` |

The full installers (with the model library), the debs and the Arch packages are made by the project's installer scripts in
`scripts/installer/`; add them to the release with `mac_assets.py upload-extra` (below).

## 4. Test

```
python scripts/release/test_windows_patch.py <v> --new-tree <tree> --base <oldest unpacked install> [--base <another>]
bash   scripts/release/test_linux_patch.sh deb|arch <v> <base package> <patch> <other platform's patch> [patterns file]
python tools/test/linux-smoke.py --appimage <AppImage> --version <v> --rootfs <Ubuntu build distro exported with wsl --export>
python tools/qa/update-local-exe.py --old <harness exe> --new <harness exe built with HARNESS_VERSION=<next>> --bs-patch <bs-patch>
       --from-version <v> --to-version <next> --work D:/BetterSPICE-temp/update-local
```

The Linux smoke run unpacks the AppImage in a throwaway WSL distro, checks the CLI's numbers and starts the app on Xvfb, then
shuts the WSL VM down (it keeps gigabytes of page cache otherwise). The Mac build runs the same checks itself (codemagic.yaml,
"Smoke test", tools/qa/mac-smoke.sh). The local update test runs a whole update, a failed install and a cut-off install against
a test server on this PC with a key made for the run: never the release key or the update token.

The Windows test patches copies of real older installs and checks that every file equals the new version while a copy's own
`update.json`, notes and models stay. The Linux test does the same in a clean distro. Also run, on the commit: `cargo test --workspace`,
`cargo test -p bs-update --features net`, `bspice verify verification/circuits`, the UI tests, and a start of each installed build.
Install the previous release, run **Help > Check for updates**, install the new one, and check the version and that circuits and settings
are untouched. A release that has not done this on a clean machine per system is not shipped.

## 5. Publish

Order matters: packages first, the signed list last.

```
python scripts/release/release.py publish --version <v> --commit <commit> --dir <folder with every package> --notes-file <notes>
python scripts/release/mac_assets.py upload-extra <v> --dir <folder> <full installers, debs, Arch packages...>
python scripts/release/nix_publish.py <v> --upload
python scripts/release/release.py add --version <v> --commit <commit> --dir <folder>    # when packages arrive later (macOS)
python scripts/release/release.py web --live                                           # the hosted web app, from the same commit
```

`publish` makes a draft, uploads every package, `SHA256SUMS.txt`, `app.json` and `app.json.sig`, then makes it public. It also writes
`<folder>/site-update/latest.json` and `latest.json.sig` (not for a pre-release): the signed file of section 7. Never delete or replace a
published package; ship a new patch release instead.

## 6. Key custody: the signing key, its backup, and a second key slot

The update chain rests on one Ed25519 key. Its public half is `PUBLIC_KEY` in `crates/bs-update/src/sign.rs`; every installed copy trusts
only what that key signed (`app.json`, `latest.json`, every patch). **If the private key is lost, no installed copy accepts a new patch**
(users would have to install a new setup by hand). If it leaks, anyone can sign an update. So:

**Where it is.** `~/.betterspice/release_signing.key`, or the file named by `BETTERSPICE_KEY_FILE` / `BS_KEY_FILE`. One hex line. The key is
created once by `bs-patch keygen <file>`, which refuses to overwrite an existing file. Never commit it, paste it into a chat, put it in
`release.env`, or let an agent read it.

**Backup (the owner does this by hand).**
1. Copy the key file to two offline places that are not on the build PC and not in a cloud-synced folder: for example an encrypted USB
   stick in a drawer and a second one somewhere else, or a password manager's secure-note attachment.
2. Encrypt the copies (a passphrase you also keep offline), for example `age`, `gpg -c` or a VeraCrypt volume.
3. Write down, next to the copy, the date. Check the backup by restoring it to a scratch place and running
   `bs-patch pubkey <restored file>`: it prints the public key and says whether this build trusts it. Compare the first line with
   `PUBLIC_KEY` in `crates/bs-update/src/sign.rs`. Repeat once a year and after every PC change.
4. Never keep the only copy on the PC that builds.

**A second key slot (rotation without losing old copies).** `sign::verify` accepts a comma separated list of public keys:
`PUBLIC_KEY = "<current>,<next>"` trusts a signature from either. To rotate or to prepare for a lost key:
1. Make the next key on an offline PC: `bs-patch keygen <next.key>`; note its public half. Back it up like the first.
2. Put both public halves in `PUBLIC_KEY` (`"<current>,<next>"`), release that version signed with the **current** key. Installed copies
   now trust both keys.
3. Later releases may be signed with the next key (`BS_KEY_FILE` / `BETTERSPICE_KEY_FILE` points at it). If the current key is lost or
   leaked, copies that took step 2 still accept the next key.
4. Once nearly everyone has updated past step 2, a release may drop the old key from the list.
Do step 2 **before** the key is needed: copies that never trusted the second key cannot be reached by it.

## 7. The update path: the signed site file, then GitHub

Automatic checks are opt-in and off by default; **Help > Check for updates** always works when explicitly chosen. After a user enables
the automatic setting, the app asks at most once a day. It reads `https://bspicesim.com/update/latest.json` and `latest.json.sig` first (same key as `app.json`),
and asks GitHub's API only when that fails. GitHub allows 60 anonymous requests an hour per address, so this keeps shared networks from
failing. The file is `app.json` of the newest stable release plus `download_base` (the release's folder on github.com); the packages
still come from GitHub release storage and are checked against the sizes and hashes in the signed file.

After `release.py publish` (or `add`), upload `<folder>/site-update/latest.json` and `latest.json.sig` to the website's `/update/` folder.
The website session owns that deploy. Rules: both files together; never a pre-release; the signature is over the exact bytes, so do not
reformat the file; serve it with `Cache-Control: max-age=300` and `Content-Type: application/json`. Check with a clean profile that the
app (or `curl`) sees the new version, and keep the GitHub release working, since it is the fallback. The **Check for updates automatically**
switch wins over the daily schedule: with it off the app never asks on its own, while a manual **Check for updates** still works.

## 8. The public mirror

The repository on GitHub is a filtered copy of the local one (`public_push.sh`: removes excluded paths and private text from every commit,
checks the result, only then pushes with a lease; `qpush.sh` pushes one or two commits quickly). The rule files, and above all
`public-check.txt` (the private patterns it protects), live in `BS_MIRROR_RULES`, **outside** this repository. Run `public_push.sh`
without `--push` first and read its checks. Tags go on the commit the packages were built from.

## 9. After the release

1. `python scripts/release/organize_installers.py` files the installers in the archive folder.
2. Check the live site and the update path like a visitor: reload with a warm cache; run the previous version's **Check now**.
3. Update README (Get BetterSPICE, versions, sizes), the website's download page and `docs/INSTALL.md` when something changed.
4. Delete scratch: `$BS_WORK/target-*`, `src-*`, `wsl/` (the build distros are unregistered by the scripts; check `wsl -l`).

## Troubleshooting

- `release: BS_... is not set`: add it to `scripts/release/release.env`.
- The setup is not found after `tauri build`: the version in `src-tauri/tauri.conf.json` is not the version you passed.
- A Windows build fails in the unpack step: the fresh setup is locked by a virus scan; the script retries six times.
- `PGO CHANGED A RESULT BIT`: the optional profile-guided build changed a numerical result; build without it (unset `BS_PGO_SCRIPT`).
- WSL runs out of memory: build one platform at a time; lower `BS_JOBS`.
