# Security policy

## Reporting a vulnerability

Report vulnerabilities privately through a [GitHub security advisory](https://github.com/nishanth-kj/Termix/security/advisories/new). Do not open a public issue for an unfixed vulnerability.

Include the version or commit, the platform, and steps to reproduce. Fixes are released as soon as they are ready and credited in the changelog unless you ask otherwise.

## Supported versions

Only the latest release receives security fixes.

## What Termix protects, and how

- **Host keys.** Unknown host keys are rejected. You confirm the SHA-256 fingerprint, and only that exact key is accepted afterwards. A changed key aborts the connection before any credentials are sent.
- **Saved credentials.** Passwords and private keys are encrypted with AES-256-GCM before they are written to SQLite. The 32-byte master key is a file in the app data folder, next to the database. On Unix it is created with mode `0600` and a looser file is refused. On Windows it relies on the permissions of your user profile.
- **Sync.** Sync bundles are encrypted with AES-256-GCM under a key derived from your passphrase with Argon2id (m=19456 KiB, t=2, p=1). The machine that stores the bundle sees only ciphertext and its size. See [docs/SYNC.md](docs/SYNC.md).
- **Port forwards** listen on loopback addresses only.
- **Logs** pass through redaction, which removes passwords, tokens, and credentials in URLs.

## Known limits

- The master key is not in an OS keychain. Anything running as your user, or a backup of the app data folder, can read the key and therefore the saved credentials. Do not save credentials if that is a concern.
- Including saved secrets in sync is optional. When it is used, their safety depends on the strength of your sync passphrase.
- There is no SSH certificate authority workflow, no SSH agent, and no jump-host support.
- The destructive-command check is a heuristic. It is not a sandbox.
- Clipboard clearing, biometric unlock, and secure wipe are not implemented.
- Release installers are not code-signed yet. Verify downloads against `SHA256SUMS.txt` in the release.

More detail on the design is in [docs/SECURITY.md](docs/SECURITY.md).
