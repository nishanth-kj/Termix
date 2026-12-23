# Features

Implemented means a caller can exercise the behavior in this repository today. This list describes version 0.2.0.

## Machines

- Machine records with add, edit, and delete.
- Groups, tags, notes, and favorites.
- Search and filtering in the app.

## Authentication and trust

- Password sign-in on every platform.
- Private-key file sign-in on desktop and in the CLI.
- Pasted private key on every platform, including Android and iOS.
- Credentials optionally saved as AES-256-GCM ciphertext under a local master key file. The database column is ciphertext.
- Host keys pinned per host and port to the exact SHA-256 fingerprint the user verified. A changed key is refused.

## Terminals

- Interactive SSH terminals drawn with xterm.js.
- Several tabs per machine, split view, copy and paste, reconnect.
- Extra-keys bar on mobile.
- Optional per-machine tmux attach (`tmux new-session -A -s termix`). The same session can be continued from another device.
- Local terminal on desktop.

## Connections

- One pooled SSH connection per machine, shared by terminals, SFTP, metrics, and forwards.
- A pooled connection that dies is reopened on next use.
- Local port forwarding (`ssh -L`). The listener binds to loopback only. Forwards are saved per machine.
- TCP reachability probe. It only means the port accepted a connection.

## Dashboard and metrics

- A dashboard of every machine: CPU, memory, disk, network throughput, load average, uptime, OS, kernel, hostname, and reachability.
- Linux metrics come from `/proc` and `df -P` over SSH. Local metrics come from the OS.
- Nothing is synthesized: a missing value is shown as missing.

## Files

- SFTP browse, streaming upload and download, rename, move, delete, new folder, new file, and editing text files.
- Uploads and downloads on mobile, transferred as base64 through the app.
- Folder sync: plans report copies, conflicts, and extra files. Applying a plan copies files. Nothing is deleted.

## Commands

- One remote command at a time, with exit code. Activity is logged redacted.
- Command history.
- Destructive-looking commands need confirmation (`--yes` in the CLI). This is a heuristic, not a sandbox.

## Sync between devices

- Machines, groups, tags, pinned host keys, saved forwards, and optionally saved secrets, sealed with a passphrase.
- Stored as one file on a machine you choose, over SFTP, or exported and imported as text.
- Per-machine last-writer-wins with deletion tombstones. See [SYNC.md](SYNC.md).

## Interface

- VS Code-style layout with Dark+ and Light+ themes, a command palette, and a status bar.
- A mobile layout for Android and iOS.

## Not implemented, and not presented as working

- Remote and dynamic port forwards, SOCKS, jump hosts, proxy commands.
- SSH agent and agent forwarding.
- Moving a running shell between devices without tmux.
- Deleting files during folder sync.
- Docker and Kubernetes.
- RDP, VNC, Telnet, serial.
- Windows Credential Manager, macOS Keychain, Android Keystore, iOS Keychain.
- Biometric unlock.
