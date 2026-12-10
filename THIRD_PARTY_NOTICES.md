# Third-party notices

## FFmpeg (bundled)

EZ EDIT ships the `ffmpeg` and `ffprobe` command-line programs next to its own executable and runs them as
separate processes for importing, previewing helpers (thumbnails, proxies, waveforms) and exporting video.

* Project: FFmpeg — https://ffmpeg.org
* Build: an official Windows build published by gyan.dev (https://www.gyan.dev/ffmpeg/builds/, the "release essentials"
  or "full" package), configured with `--enable-gpl --enable-version3`. It is therefore licensed under the **GNU General Public License
  v3** (the full text is at https://www.gnu.org/licenses/gpl-3.0.html; FFmpeg's own licensing notes are at
  https://ffmpeg.org/legal.html).
* Source code: FFmpeg's source is available from https://ffmpeg.org/download.html, and the exact build scripts and
  source of the bundled build from https://www.gyan.dev/ffmpeg/builds/ . EZ EDIT does not modify FFmpeg.
* The build includes libraries such as x264 and x265 (GPL). Using them in a video editor can require patent licences in
  some countries; that is the user's responsibility.

EZ EDIT itself is licensed under the AGPL-3.0 (see `LICENSE`), which is compatible with GPL-3.0.

Other open-source components used by the app (Tauri, React, Zustand, lucide-react and others) are listed with their
licences in `package.json` / `src-tauri/Cargo.toml` and in the respective packages.
