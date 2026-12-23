# Device sync

Termix keeps machines in step across Android, iOS, and desktop without a Termix server. Each device stores one encrypted file on a machine you already reach over SSH, or you move the same data by hand as text.

## What is synced

- Machines, with their groups, tags, notes, and favorites
- Deletions (tombstones), so a machine removed on one device is removed on the others
- Pinned host keys
- Saved local port forwards
- Saved passwords and private keys, only if you choose to include them

Running terminals are not synced. To continue a shell on another device, enable tmux for the machine: every device then attaches to the same `termix` tmux session on the server.

## Where the bundle lives

By default the bundle is `.termix/sync.bundle`, relative to the SFTP home folder of the sync machine you pick. A sync run:

1. Downloads the bundle, if it exists, and decrypts it with your passphrase.
2. Merges it into the local database.
3. Seals a fresh snapshot of the merged result.
4. Writes it to `sync.bundle.part`, then renames it over `sync.bundle`, so an interrupted upload never leaves a truncated bundle.

Export and import use the same armored text, so a bundle can also be moved by copy and paste.

## Bundle format

```text
TERMIX-SYNC-1
<base64, wrapped at 76 characters>
```

The base64 body decodes to:

| Bytes | Content |
| --- | --- |
| 16 | Random Argon2id salt, new for every bundle |
| 12 | AES-256-GCM nonce |
| rest | AES-256-GCM ciphertext and 16-byte tag |

The plaintext is JSON:

```json
{
  "format": 1,
  "exported_at": "2026-12-01T10:00:00Z",
  "machines": [],
  "deleted": [{ "id": "...", "deleted_at": "..." }],
  "known_hosts": [],
  "forwards": [],
  "secrets": []
}
```

The key is Argon2id (version 0x13) with m=19456 KiB, t=2, p=1, producing 32 bytes. A wrong passphrase fails authentication and is reported as such. A bundle with a higher `format` than the device understands is refused with a request to update Termix.

## Merge rules

| Data | Rule |
| --- | --- |
| Machines | Matched by machine id. The copy with the newer `updated_at` wins. |
| Deletions | A tombstone wins if it is newer than the local edit. An edit made after the deletion keeps the machine. |
| Pinned host keys | Union. A host this device has not pinned is added. A different fingerprint for a host already pinned here is never written; it is reported as a conflict and the local key is kept. |
| Forwards | Union by forward id, for machines that exist on this device. |
| Secrets | Added only if this device has no secret of that kind for the machine. An existing secret is never overwritten. |

Merging is idempotent: syncing the same bundle twice changes nothing the second time.

## Threat model

- **The sync machine** sees only ciphertext and the file size. It cannot read or silently modify the bundle: any change fails AES-GCM authentication. It can delete the file or serve an older copy; an older copy loses to newer local edits under the merge rules.
- **The passphrase** is the main risk. Anyone with the bundle can try passphrases offline. Argon2id slows each guess, but a short or reused passphrase is still guessable. Use a long, unique passphrase, especially when secrets are included.
- **Host keys** cannot be replaced through sync, so a tampered or mistaken bundle cannot make a device trust a different server key.
- **The sync connection** itself uses the same pinned host-key checks as any other connection.
- **Devices** that know the passphrase are fully trusted. Remove a lost device by changing the passphrase and syncing again from a trusted device.
