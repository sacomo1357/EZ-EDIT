import { convertFileSrc, invoke } from "@tauri-apps/api/core";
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

export const backend = {
  checkFfmpeg: () => invoke<string>("check_ffmpeg"),
  probe: (path: string) => invoke<ProbeResult>("probe_media", { path }),
  thumbnail: (path: string, time: number) => invoke<string>("make_thumbnail", { path, time }),
  filmstrip: (path: string, duration: number, count: number) =>
    invoke<string>("make_filmstrip", { path, duration, count }),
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
