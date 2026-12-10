# Bundled FFmpeg sidecar binaries

Tauri packs `binaries/ffmpeg` and `binaries/ffprobe` into the app and its installers (`externalBin` in
`tauri.conf.json`). At run time they sit **next to the app's executable** (`ffmpeg.exe`, `ffprobe.exe`) and the backend
finds them there first (`src/media.rs`); Preferences → Plugins → Advanced / developer settings → FFmpeg engine shows which copy is in use.

The executables are large (100–230 MB each) and are excluded from Git (`.gitignore`). Each file must carry the Rust
target triple of the build, because Tauri looks for `<name>-<triple>[.exe]`:

| Target | Files |
|---|---|
| Windows (GNU toolchain) | `ffmpeg-x86_64-pc-windows-gnu.exe`, `ffprobe-x86_64-pc-windows-gnu.exe` |
| Windows (MSVC toolchain) | `ffmpeg-x86_64-pc-windows-msvc.exe`, `ffprobe-x86_64-pc-windows-msvc.exe` |
| macOS (Apple Silicon) | `ffmpeg-aarch64-apple-darwin`, `ffprobe-aarch64-apple-darwin` |
| Linux (x64) | `ffmpeg-x86_64-unknown-linux-gnu`, `ffprobe-x86_64-unknown-linux-gnu` |

## Getting them there (pick one)

1. **`npm run ffmpeg:fetch`** — downloads the official gyan.dev build, verifies its SHA-256 and copies the two
   executables here under the right names (Windows; `-Force` replaces, `-Triple <t>` picks another target).
2. **Already installed?** `cargo build` / `tauri build` (`build.rs`) links the first ffmpeg / ffprobe it finds —
   `EZEDIT_FFMPEG` / `EZEDIT_FFPROBE`, a copy already in this folder, `PATH`, or the winget package `Gyan.FFmpeg` — to the
   right name. It prints a `cargo:warning` when nothing is found.
3. By hand: copy the files here with the names above.

Then `npm run tauri build` produces an installer that contains FFmpeg; users need nothing installed. The installer also
carries `THIRD_PARTY_NOTICES.md` and `LICENSE` (FFmpeg here is a GPL-3.0 build; EZ EDIT is AGPL-3.0).

## Resolution order at run time

Preferences path → `EZEDIT_FFMPEG` / `EZEDIT_FFPROBE` → the bundled copy beside the executable (or `binaries/` beside it,
or `Contents/Resources` on macOS) → `PATH`.
