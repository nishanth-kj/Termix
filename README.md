<div align="center">
  <img src="app/src-tauri/icons/128x128@2x.png" alt="Termix" width="128" height="128" />
  <h1>Termix</h1>
  <p><strong>Every machine. One control center.</strong></p>
  <p>A fast, secure SSH client and VPS manager for Android and desktop.</p>
  <p>
    <a href="https://github.com/nishanth-kj/Termix/actions/workflows/rust.yml"><img src="https://github.com/nishanth-kj/Termix/actions/workflows/rust.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/nishanth-kj/Termix/releases/latest"><img src="https://img.shields.io/github/v/release/nishanth-kj/Termix?include_prereleases&sort=semver" alt="Latest release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="License: Apache-2.0" /></a>
    <img src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android%20%7C%20iOS-555" alt="Platforms" />
  </p>
  <p>
    <a href="https://github.com/nishanth-kj/Termix/releases/latest">Download</a> ·
    <a href="#features">Features</a> ·
    <a href="docs/BUILDING.md">Build</a> ·
    <a href="SECURITY.md">Security</a>
  </p>
</div>

---

Termix is one [Tauri 2](https://v2.tauri.app/) app with a TypeScript UI for Windows, macOS, Linux, Android, and iOS. SSH, SFTP, encryption, sync, and the local database are shared Rust crates, used by both the app and the `termix` CLI. There is no separate mobile or Electron codebase and no Termix server.

## Features

### Machines

- Saved machines with add, edit, and delete; groups, tags, notes, and favorites.
- Search and filter across names, hosts, groups, and tags.

### Authentication and trust

- Password, private-key file (desktop), or pasted private key (all platforms, including Android and iOS).
- Credentials can be saved encrypted with AES-256-GCM under a local master key.
- Host keys are pinned to the exact SHA-256 fingerprint you verified. A changed key is refused.

### Terminals

- Interactive SSH terminals drawn with xterm.js: several tabs per machine, split view, copy and paste, reconnect.
- Extra-keys bar on mobile (Esc, Tab, sticky Ctrl and Alt, arrows, common symbols).
- Optional per-machine tmux attach (`tmux new-session -A -s termix`), so a session started on desktop continues on Android.
- Local terminal on desktop.

### Connections

- One pooled SSH connection per machine, shared by terminals, SFTP, metrics, and forwards. A dead connection is reopened automatically.
- Local port forwarding (`ssh -L`), bound to loopback only, saved per machine.

### VPS dashboard

- Every machine at a glance: CPU, memory, disk, network throughput, load average, uptime, OS, kernel, hostname, and reachability.
- Numbers come from the machine itself (`/proc`, `df`). Nothing is estimated or invented.

### Files

- SFTP file manager: browse, upload, download, rename, move, delete, new folder, new file, and edit text files.
- Uploads and downloads work on mobile too.
- Folder sync: plan first, then copy. It never deletes.

### Commands

- One-off commands with exit code and history.
- Commands that look destructive (`rm`, `mkfs`, `git clean`, `kubectl delete`, ...) need confirmation.

### Sync between Android and desktop

- Machines, groups, tags, pinned host keys, saved forwards, and optionally saved secrets, encrypted with your passphrase.
- Stored as one bundle file on a machine you choose, over SFTP. Also export and import as text.

### Interface

- VS Code-style layout with Dark+ and Light+ themes, a command palette, and a status bar.
- A phone layout for Android and iOS.

### Not implemented yet

Remote port forwarding, SOCKS / dynamic forwarding, jump hosts, SSH agent, OS keychain storage, RDP, VNC, Telnet, serial, Docker, Kubernetes, and live migration of a running shell between devices without tmux. These are not shown as working anywhere in the app.

## Download

Get installers from the [latest release](https://github.com/nishanth-kj/Termix/releases/latest).

| Platform | File |
| --- | --- |
| Windows 10 and 11 | `.msi` or `-setup.exe` |
| macOS (Apple silicon and Intel) | `.dmg` |
| Linux | `.deb`, `.rpm`, or `.AppImage` |
| Android 7.0+ | `.apk` |
| iOS | Build from source; see [docs/BUILDING.md](docs/BUILDING.md) |

Each release includes `SHA256SUMS.txt`. Installers are not code-signed yet, so Windows SmartScreen and macOS Gatekeeper will warn on first launch. If the Android file ends in `-android-debug.apk`, it is signed with a debug key and cannot be upgraded in place by a later signed build.

## Quick start

### App

Prerequisites are in [docs/BUILDING.md](docs/BUILDING.md). No NASM or CMake needed: SSH crypto uses `ring`.

```bash
cargo install tauri-cli --version "^2" --locked   # once
cd app
npm ci
npm run dev       # desktop app with hot reload
npm run app       # build the UI, then run the desktop app
npm run bundle    # build installers for this OS
```

From the repository root, `cargo app` runs the desktop app once the UI is built (`npm run build` in `app/`). The alias is defined in `.cargo/config.toml`.

For mobile: `cargo tauri android dev` from `app/`, or `cargo tauri ios dev` on macOS.

### CLI

`cargo run` at the repository root runs the `termix` CLI. With no arguments it prints help.

```bash
cargo run -- machine add --name edge --host 10.0.0.8 --username ops
cargo run -- probe edge
TERMIX_PASSWORD=... cargo run -- exec edge uname -a
```

The password comes from `TERMIX_PASSWORD` or `termix password save`, and private keys are passed with `--key`. Passwords are never accepted as arguments.

The first connection to a host fails and prints its fingerprint before any credentials are sent. Check it on the server, then re-run with `--trust SHA256:...`. Only that exact key is accepted. A key that differs from the pinned one is refused until you run `termix host forget`.

## How sync works

```text
 Android                    Your server (any SSH host)              Desktop
 -------                    --------------------------              -------
 local SQLite  --seal-->    ~/.termix/sync.bundle      <--seal--   local SQLite
               <--merge--   (ciphertext only)          --merge-->
```

Each device pulls the bundle over SFTP, decrypts it with your passphrase, merges it into its own database, then writes back the merged result. The newer edit to a machine wins, deletions carry over, and a pinned host key is never replaced by a different one from another device. The server only sees ciphertext. Details: [docs/SYNC.md](docs/SYNC.md).

Running shells do not move between devices. Turn on tmux for a machine and the same session is attached on every device.

## Security model

- Host keys are never trusted on first use. You confirm the SHA-256 fingerprint, and only that key is accepted afterwards.
- Saved passwords and keys are encrypted with AES-256-GCM. The 32-byte master key is a file next to the database, not an OS keychain; anything running as your user can read it.
- Sync bundles are encrypted with a key derived from your passphrase (Argon2id). A weak passphrase is the main risk.
- Port forwards listen on loopback only.
- Secrets are redacted before anything is logged.

Read [SECURITY.md](SECURITY.md) and [docs/SECURITY.md](docs/SECURITY.md) before saving credentials. Report vulnerabilities through a [private advisory](https://github.com/nishanth-kj/Termix/security/advisories/new).

## Architecture

| Crate | Purpose |
| --- | --- |
| `termix-core` | Domain types and the capability matrix |
| `termix-security` | AES-256-GCM secret storage, Argon2id passphrase sealing |
| `termix-storage` | SQLite: machines, host keys, forwards, history |
| `termix-ssh` | russh client, pooled connections, local forwarding |
| `termix-sftp` | SFTP operations |
| `termix-terminal` | VT screen and local PTY |
| `termix-monitor` | Metrics parsing and local sampling |
| `termix-network` | TCP reachability checks |
| `termix-sync` | Non-destructive folder sync plans |
| `termix-session` | Workflows shared by the CLI and the app, including config sync |
| `termix-automation` | Saved commands and destructive-command confirmation |
| `termix-logging` | Tracing setup and secret redaction |
| `termix-protocols` | Protocol support matrix |
| `termix-ffi` | C ABI for other hosts |
| `termix-cli` | The `termix` binary |
| `app/src-tauri` | The Tauri app for every platform |
| `app/ui` | TypeScript UI (Vite, xterm.js) |

The webview never opens its own sockets: Tauri commands call the same crates as the CLI. More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Building from source

You need Rust 1.95+, Node.js 24+, and the Tauri CLI 2. NASM and CMake are not needed: SSH crypto uses `ring`. Per-platform prerequisites, Android and iOS setup, tests, and lint are in [docs/BUILDING.md](docs/BUILDING.md).

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```

## Platform status

| Target | Status |
| --- | --- |
| Windows | Built and tested end to end by driving the real window |
| Android | Builds in CI; release APK published with each release |
| Linux, macOS | Built in CI and published with each release |
| iOS | Rust code compiles in CI; an installable build needs an Apple developer account |

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first; it also describes how releases are made. Changes are listed in [CHANGELOG.md](CHANGELOG.md), and planned work in [docs/ROADMAP.md](docs/ROADMAP.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
