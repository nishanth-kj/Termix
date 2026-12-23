# Contributing

Thanks for helping. Bug reports, fixes, and focused features are welcome. For a large change, open an issue first so the design can be agreed before you write it.

## Ground rules

- Keep SSH, SFTP, crypto, sync, and storage in the Rust crates. Do not reimplement them in the UI.
- Do not mark a protocol implemented in `termix_core::Capability` until a real backend exists.
- Do not log passwords, passphrases, or private keys. Run text through `termix_logging::redact`.
- Unknown SSH host keys stay rejected until the user trusts that exact fingerprint.
- Never show invented data. A metric, status, or list must come from the machine.

## Before you open a pull request

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
npm --prefix app run build      # UI changes: strict type checks and a production build
```

- Tests that need SSH use the in-process server in `crates/termix-session/tests/support`, so they run everywhere. Tests that need a live SSH server should be `#[ignore]`.
- On Windows, UI changes should also pass `scripts/e2e-windows.mts`; see [docs/BUILDING.md](docs/BUILDING.md#tests).
- Update `CHANGELOG.md` under the unreleased version, and the docs in `docs/` when behavior changes.
- Label the pull request (`enhancement`, `bug`, `security`, `dependencies`) so it lands in the right section of the release notes.

## Releasing

Maintainers only.

1. Bump the version in all three places:
   - `Cargo.toml`, `[workspace.package] version`
   - `app/package.json`, `version` (then run `npm install` in `app/` so `package-lock.json` matches)
   - `app/src-tauri/tauri.conf.json`, `version`
2. In `CHANGELOG.md`, replace `Unreleased` with today's date for that version.
3. Commit, then tag and push the tag:

   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```

4. The [Release workflow](.github/workflows/release.yml) builds Windows, macOS (universal), Linux, and Android packages, uploads them with `SHA256SUMS.txt`, and leaves a **draft** release named "Termix v0.2.0". To rebuild an existing tag, run the workflow by hand from the Actions tab and enter the tag.
5. Check the draft: every platform is present, the notes read well, and the checksums file is attached. Then publish it.

### Android signing

Without signing secrets the release contains `termix-<tag>-android-debug.apk`, signed with a throwaway debug key. To publish a signed APK and AAB, add these repository secrets (Settings, Secrets and variables, Actions):

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | The release keystore (`.jks`), base64 encoded: `base64 -w0 release.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Alias of the signing key inside the keystore |
| `ANDROID_KEY_PASSWORD` | Password of that key |

Keep a backup of the keystore. An app signed with a different key cannot update an installed one.

Desktop installers are not code-signed. Signing them needs a Windows code-signing certificate and an Apple Developer ID, which this repository does not have yet.
