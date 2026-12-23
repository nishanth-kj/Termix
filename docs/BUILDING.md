# Building

## Prerequisites

Everyone needs:

- Rust 1.95 or newer (`rustup`) and a C compiler.
- Node.js 24 or newer, for the TypeScript UI.
- Tauri CLI 2 for the app: `cargo install tauri-cli --version "^2" --locked`.

No NASM or CMake is needed on any platform: SSH crypto uses `ring`, which builds with the normal C compiler toolchain.

| Platform | Also needed |
| --- | --- |
| Windows | Visual Studio Build Tools (C++ workload), WebView2 (included with Windows 11) |
| macOS | Xcode command line tools |
| Linux | `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `librsvg2-dev`, `libayatana-appindicator3-dev`, `patchelf` |
| Android | Android SDK, NDK 27 (`27.1.12297006`), JDK 17 or 21 |
| iOS | A Mac with Xcode |

On Debian or Ubuntu:

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev patchelf
```

## Running

From `app/`:

```bash
npm ci
npm run dev       # desktop app with hot reload, through the Tauri CLI
npm run app       # build the UI, then run the desktop app with `cargo app`
npm run bundle    # build installers for this OS
```

From the repository root:

```bash
cargo run         # the termix CLI; with no arguments it prints help
cargo app         # the desktop app, once the UI is built (npm run build in app/)
```

`cargo app` is an alias in `.cargo/config.toml` for `cargo run -p termix-app --bin termix-desktop`. The app embeds the built UI, so build the UI before compiling `termix-app` directly. `cargo tauri` and the npm scripts do this for you.

The CLI and libraries need no UI build:

```bash
cargo build -p termix-cli
```

## Desktop installers

From `app/`, `npm run bundle` (or `cargo tauri build`) writes installers to `target/release/bundle/`: `.msi` and `.exe` on Windows, `.dmg` and `.app` on macOS, `.deb`, `.rpm`, and `.AppImage` on Linux. They are not code-signed.

## Android

Install the Rust targets:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

Set `ANDROID_HOME`, `NDK_HOME`, and `ANDROID_NDK_ROOT`. Gradle 8 needs JDK 17 or 21, not 25.

On Windows, also put the SDK's `cmake/<version>/bin` on `PATH` and set `CMAKE_GENERATOR=Ninja`. Otherwise CMake picks Visual Studio, which cannot build the crypto library for Android.

The Android project is committed in `app/src-tauri/gen/android`. Every class in this app is Java, in `app/src/main/java/com/termix/app/`. `src/main/java/**/generated` is excluded from compilation: an Android Rust build may write Kotlin there, and `stripGeneratedKotlin` deletes it. Do not re-run `cargo tauri android init`.

```bash
cd app
cargo tauri android dev
cargo tauri android build --debug --apk
```

Release builds (`cargo tauri android build --apk --aab`) are unsigned. The release workflow signs them with `apksigner` and `jarsigner`; see [CONTRIBUTING.md](../CONTRIBUTING.md#android-signing).

## iOS

From `app/`, run `cargo tauri ios init` once, then `cargo tauri ios dev`. Installing on a device needs an Apple developer account.

## Tests

```bash
cargo test --workspace
```

Tests use an in-process SSH and SFTP server, so no machine is needed. To try the app or CLI against that server, run `cargo run -p termix-session --example test_server`.

On Windows, this drives the real window and CLI using temporary data:

```bash
npm --prefix app ci && npm --prefix app run build:e2e
cargo build -p termix-cli -p termix-app
cargo build -p termix-session --example test_server
node scripts/e2e-windows.mts screenshots
```

`build:e2e` adds test hooks, so rebuild with `npm run build` afterwards.

## Lint and format

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
npm --prefix app run typecheck
```

## UI build

```bash
cd app
npm ci
npm run build     # strict type check, then a Vite production build into app/dist
```

## Continuous integration

- `rust.yml` formats, lints, builds the UI, and tests on Windows, macOS, and Linux, runs the Windows end-to-end test, and audits dependencies.
- `desktop.yml`, `android.yml`, and `ios.yml` build artifacts on pull requests that touch the app and on demand.
- `release.yml` runs on `v*` tags and publishes a draft release. See [CONTRIBUTING.md](../CONTRIBUTING.md#releasing).
