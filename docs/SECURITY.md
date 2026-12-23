# Security design

See the repository [SECURITY.md](../SECURITY.md) for reporting and known limits.

## Secrets at rest

Secrets are encrypted with AES-256-GCM before `INSERT`, under a 32-byte master key stored as a file in the app data folder. Activity rows store redacted command text. The master key is not in an OS keychain yet.

## Host key trust

Host keys are not trusted on first use. Trust is bound to one fingerprint: the caller names the SHA-256 fingerprint it verified, the connection accepts only that key, and it is pinned after authentication succeeds. No credentials are sent to an unverified key. A fingerprint that does not match the stored one aborts the connection. Pooled connections that reconnect check the pinned key again.

## Connections and forwards

Local port forwards bind to loopback addresses only, so other machines on the network cannot use them.

## Files

Names in a remote directory listing must be a single path component, and folder sync paths are checked again before writing, so a hostile server cannot write outside the chosen folder. Folder sync never deletes.

## Device sync

Sync bundles are sealed with a key derived from the user's passphrase with Argon2id (m=19456 KiB, t=2, p=1) and a fresh random 16-byte salt, then encrypted with AES-256-GCM. The machine that stores the bundle sees only ciphertext and its size. A pinned host key is never replaced by sync: a conflicting fingerprint is reported and the local key is kept. Saved secrets travel only when the user asks, and never overwrite a secret already saved on the device. Details are in [SYNC.md](SYNC.md).

## Commands

Commands that look destructive need explicit confirmation. Detection parses the command line; it is a heuristic, not a sandbox.
