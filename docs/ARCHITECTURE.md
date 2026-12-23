# Architecture

```text
Tauri app with a TypeScript UI (Windows, macOS, Linux, iOS, Android)
        |                                   termix CLI / termix-ffi
        v                                           |
        +--------------------+----------------------+
                             |
termix-session (trust, credentials, commands, metrics, folder sync, config sync)
        |
        +-- termix-ssh -------- russh: sessions, connection pool, local forwards
        +-- termix-sftp ------- russh-sftp
        +-- termix-storage ---- SQLite: machines, host keys, forwards, history, tombstones
        +-- termix-security --- AES-256-GCM vault, Argon2id passphrase sealing
        +-- termix-monitor ---- sysinfo or parsed command output
        +-- termix-terminal --- VT screen + local PTY
        +-- termix-sync ------- non-destructive folder sync plans
        +-- termix-network ---- TCP reachability
        +-- termix-logging ---- tracing and redaction
```

## Principles

- The webview does not open its own sockets. Tauri commands call the same crates as the CLI. There is no second SSH stack for mobile.
- Tauri uses the operating system webview on every target.
- Secrets are encrypted before they reach SQLite and are never returned to the UI in logs or errors.

## Connections

The app keeps one authenticated SSH connection per machine in a pool. Terminals, SFTP, metrics, and port forwards open channels on that connection instead of connecting again. If the connection dies, the next user of the pool reconnects, verifying the pinned host key again.

A local forward binds a loopback listener and opens a `direct-tcpip` channel on the pooled connection for each accepted socket.

## Terminals and session continuity

A terminal is an SSH channel with a PTY, drawn by xterm.js. When tmux is enabled for a machine, the channel runs `tmux new-session -A -s termix`, which attaches to the existing session or creates it. Closing the app, or opening the same machine on another device, leaves the session running on the server.

## Sync

`termix-session::config_sync` builds a snapshot of the local database, seals it with the passphrase, and merges snapshots from other devices. The design is in [SYNC.md](SYNC.md).

## Crates

| Crate | Purpose |
| --- | --- |
| `termix-core` | Domain types and the capability matrix. No I/O. |
| `termix-security` | AES-256-GCM secret storage and passphrase sealing |
| `termix-storage` | SQLite persistence |
| `termix-ssh` | SSH client, connection pool, local forwarding |
| `termix-sftp` | SFTP operations on an authenticated session |
| `termix-terminal` | VT screen and local PTY |
| `termix-monitor` | Metric parsing and local sampling |
| `termix-network` | TCP reachability checks |
| `termix-sync` | Folder sync planning |
| `termix-session` | Workflows shared by the CLI and the app |
| `termix-automation` | Saved commands |
| `termix-logging` | Tracing setup and redaction |
| `termix-protocols` | Protocol support matrix |
| `termix-ffi` | C ABI for other hosts |
| `termix-cli` | The `termix` binary |
| `app/src-tauri` | The Tauri app (`termix-app`) |
| `app/ui` | TypeScript UI built with Vite |
