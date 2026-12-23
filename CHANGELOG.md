# Changelog

All notable changes to Termix are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - Unreleased

### Added

- New app design built around machines, with a real file browser, metrics meters, and a phone layout.
- Interactive SSH and local terminals, SFTP, remote metrics, folder sync, and saved passwords in the app.
- Folder sync can copy files. It never deletes.
- Integration tests against a real SSH and SFTP server, and end-to-end tests of the real Windows window.
- Saved machines can be added, edited, and deleted, with groups, tags, notes, favorites, search, and filtering.
- Pasted private keys as a sign-in method on every platform, including Android and iOS. Private-key files remain available on desktop.
- Several terminal tabs per machine, split view, copy and paste, reconnect, and an extra-keys bar on mobile.
- Persistent terminals: an optional per-machine tmux attach (`tmux new-session -A -s termix`), so a session started on one device can be continued on another.
- Pooled SSH connections: one connection per machine is shared by terminals, SFTP, metrics, and forwards, and is reopened automatically when it dies.
- Local port forwarding (`ssh -L`), bound to loopback only and saved per machine.
- VPS dashboard showing every machine with CPU, memory, disk, network throughput, load average, uptime, OS, kernel, hostname, and reachability.
- SFTP file manager: move, new folder, new file, and editing text files, in addition to browse, upload, download, rename, and delete. Uploads and downloads now work on mobile.
- Command history for one-off commands.
- Encrypted sync between Android and desktop. Machines, groups, tags, pinned host keys, saved forwards, and optionally saved secrets are sealed with a passphrase and stored as one bundle file on a machine you choose, over SFTP. Bundles can also be exported and imported as text. See [docs/SYNC.md](docs/SYNC.md).
- VS Code-style interface with Dark+ and Light+ themes, a command palette, and a status bar, plus a mobile layout.
- Release workflow that builds Windows, macOS (universal), Linux, and Android packages for a version tag and attaches them, with `SHA256SUMS.txt`, to a draft GitHub Release.
- Issue forms, a pull request template, and categorized release notes.

### Changed

- The UI is now TypeScript, built with Vite.
- `--trust` now takes the exact fingerprint. **Breaking:** `--trust` with no value no longer works.
- Destructive-command detection parses commands instead of matching substrings.
- The connect timeout now covers the SSH handshake and login. Keepalives replace the idle cutoff.
- Minimum Rust is now 1.95, which the dependencies already required.
- SSH crypto uses `ring` instead of `aws-lc-rs`, so no platform needs NASM or CMake and clean builds are faster.
- Release builds use LTO, one codegen unit, and stripped symbols; dev builds keep only line tables, so `target/` is several times smaller.
- `cargo run` at the repository root runs the `termix` CLI, and `cargo app` runs the desktop app.
- Desktop, Android, and iOS CI builds run on pull requests and on demand instead of on tags, so a tag is built once by the release workflow.
- CI caches Rust builds and cancels superseded runs.

### Fixed

- Integration tests compile again after the russh 0.65 update changed the `auth_publickey` signature.

### Security

- Redaction covers `--password value`, tokens, URLs with credentials, and quoted values.
- The master key file is created with its final permissions and never overwritten.
- Sync bundles are encrypted with AES-256-GCM under a key derived from the passphrase with Argon2id (m=19456 KiB, t=2, p=1). The sync host only sees ciphertext and its size.
- A pinned host key is never replaced by sync. A different fingerprint from another device is reported as a conflict.
- Port forwards listen only on loopback addresses.

## [0.1.0]

Initial version. It was not published as a release.

- Cargo workspace and shared Rust core.
- SQLite machine database and encrypted secret blobs.
- SSH client that rejects unknown host keys.
- SFTP file operations.
- Local metrics and Linux `/proc` parsers.
- Tauri 2 shell shared by Windows, macOS, iOS, and Android.
- `termix` CLI.

[0.2.0]: https://github.com/nishanth-kj/Termix/releases/tag/v0.2.0
