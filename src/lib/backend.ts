import { convertFileSrc, invoke as tauriInvoke } from "@tauri-apps/api/core";
import { _tm } from "./i18n";

/** Tauri invoke whose error strings (written in Korean by the Rust side) are translated. */
async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await tauriInvoke<T>(cmd, args);
  } catch (e) {
    throw typeof e === "string" ? _tm(e) : e;
  }
}
import type { MediaKind } from "../types";

export interface ProbeResult {
  kind: MediaKind;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  hasVideo: boolean;
}

export interface PluginEntry {
  dir: string;
  folder: string;
  manifest: string;
  mainPath: string;
  stamp: number;
  error: string | null;
}

/** One of ffmpeg / ffprobe as the backend will run it. */
export interface BinStatus {
  path: string;
  /** "bundled" (shipped inside the app) | "custom" (Preferences) | "env" | "path" (looked up on PATH) */
  source: "bundled" | "custom" | "env" | "path";
  /** first line of `-version`; null when it does not run */
  version: string | null;
  error: string | null;
}

export interface FfmpegStatus {
  ffmpeg: BinStatus;
  ffprobe: BinStatus;
}

export const backend = {
  checkFfmpeg: () => invoke<string>("check_ffmpeg"),
  ffmpegStatus: () => invoke<FfmpegStatus>("ffmpeg_status"),
  probe: (path: string) => invoke<ProbeResult>("probe_media", { path }),
  thumbnail: (path: string, time: number) => invoke<string>("make_thumbnail", { path, time }),
  filmstrip: (path: string, duration: number, count: number) =>
    invoke<string>("make_filmstrip", { path, duration, count }),
  peaks: (path: string) => invoke<number[]>("make_peaks", { path }),
  proxy: (path: string, shortSide?: number) => invoke<string>("make_proxy", { path, shortSide: shortSide ?? null }),
  scrub: (path: string) => invoke<string>("make_scrub", { path }),
  saveRecording: (name: string, dataB64: string) => invoke<string>("save_recording", { name, dataB64 }),
  pathExists: (path: string) => invoke<boolean>("path_exists", { path }),
  findFiles: (dir: string, names: string[]) => invoke<[string, string][]>("find_files", { dir, names }),
  detectHwEncoders: () => invoke<string[]>("detect_hw_encoders"),
  exportTextFile: (path: string, contents: string) => invoke<void>("export_text_file", { path, contents }),
  listFonts: () => invoke<string[]>("list_fonts"),
  readText: (path: string) => invoke<string>("read_text_file", { path }),
  writeText: (path: string, contents: string) => invoke<void>("write_text_file", { path, contents }),
  autosavePath: () => invoke<string>("autosave_path"),
  writeExportAsset: (name: string, dataB64: string) =>
    invoke<string>("write_export_asset", { name, dataB64 }),
  startExport: (args: string[], totalSeconds: number) =>
    invoke<void>("start_export", { args, totalSeconds }),
  cancelExport: () => invoke<void>("cancel_export"),
  setDirs: (cache: string | null, proxy: string | null) => invoke<void>("set_dirs", { cache, proxy }),
  setBinaries: (ffmpeg: string | null, ffprobe: string | null) => invoke<void>("set_binaries", { ffmpeg, ffprobe }),
  cacheInfo: () => invoke<{ bytes: number; files: number; dir: string }>("cache_info"),
  pruneCache: (maxGb: number, maxDays: number, all: boolean) => invoke<number>("prune_cache", { maxGb, maxDays, all }),
  writeBackup: (name: string, stamp: string, contents: string, keep: number) =>
    invoke<void>("write_backup", { name, stamp, contents, keep }),
  backupsDir: () => invoke<string>("backups_dir"),
  listExtensionFiles: (dir: string) => invoke<[string, string][]>("list_extension_files", { dir }),
  logDir: () => invoke<string>("log_dir"),
  appendLog: (line: string) => invoke<void>("append_log", { line }),
  listPlugins: async (dir: string) =>
    (await invoke<PluginEntry[]>("list_plugins", { dir })).map((e) => ({ ...e, error: e.error ? _tm(e.error) : null })),
  pluginsDir: () => invoke<string>("plugins_dir"),
  deletePlugin: (dir: string, folder: string) => invoke<void>("delete_plugin", { dir, folder }),
  makeDir: (path: string) => invoke<void>("make_dir", { path }),
  openTarget: (target: string) => invoke<void>("open_target", { target }),
};

/** False when the UI runs in a plain browser (e.g. `npm run dev` without Tauri). */
export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const srcCache = new Map<string, string>();
/** Converts a local path into a URL the webview can load (Tauri asset protocol). */
export function fileUrl(path: string) {
  let u = srcCache.get(path);
  if (!u) {
    if (!inTauri) return "";
    u = convertFileSrc(path);
    srcCache.set(path, u);
  }
  return u;
}

export function basename(path: string) {
  return path.split(/[\\/]/).pop() ?? path;
}

export function extOf(path: string) {
  const b = basename(path);
  const i = b.lastIndexOf(".");
  return i >= 0 ? b.slice(i + 1).toLowerCase() : "";
}

export const MEDIA_EXTENSIONS = [
  "mp4", "mov", "m4v", "mkv", "webm", "avi",
  "png", "jpg", "jpeg", "webp", "bmp", "gif",
  "mp3", "wav", "aac", "m4a", "flac", "ogg",
];
