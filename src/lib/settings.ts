import { create } from "zustand";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { AspectPreset } from "../types";
import { backend, inTauri } from "./backend";
import { _t } from "./i18n";

/** App-wide preferences (환경설정). Stored as one JSON blob in localStorage. */
export interface Settings {
  // ---- general ----
  uiScale: number; // percent: 100 | 110 | 125 | 150
  accent: AccentId;
  projectDir: string; // default folder of the save / open dialogs
  exportDir: string; // default folder of the export dialog
  autosaveOn: boolean;
  autosaveMin: number;
  backupKeep: number; // autosave backups kept per project (0 = none)
  startup: "home" | "last" | "new";
  // ---- performance ----
  hwAccel: boolean; // use GPU decoding & encoding when exporting
  hwVendor: "auto" | "nvenc" | "qsv" | "amf";
  cacheDir: string;
  cacheMaxGB: number; // 0 = no limit
  cacheMaxDays: number; // 0 = never purge by age
  proxyAuto: boolean; // build proxies for 4K clips on import
  proxySide: 540 | 720 | 1080;
  proxyDir: string;
  // ---- editing ----
  newRes: 1080 | 2160; // short side of a new project
  newFps: 24 | 25 | 30 | 50 | 60;
  newAspect: AspectPreset;
  imageSec: number;
  textSec: number;
  transSec: number;
  magnetDefault: boolean;
  snapDefault: boolean;
  follow: "page" | "smooth" | "off"; // timeline follows the playhead while playing
  wheel: "scroll" | "zoom"; // what a plain mouse wheel does over the timeline
  audioDevice: string; // "" = system default
  sampleRate: 0 | 44100 | 48000; // 0 = system default
  // ---- plugins ----
  extDir: string;
  extDisabled: string[]; // full paths of extension files switched off
  pluginsOn: string[]; // ids of the plugins the user switched on
  pluginDev: boolean; // reload plugins automatically when their files change
  ffmpegPath: string;
  ffprobePath: string;
  // ---- program ----
  updateCheck: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  uiScale: 100,
  accent: "cream",
  projectDir: "",
  exportDir: "",
  autosaveOn: true,
  autosaveMin: 1,
  backupKeep: 5,
  startup: "home",
  hwAccel: true,
  hwVendor: "auto",
  cacheDir: "",
  cacheMaxGB: 0,
  cacheMaxDays: 0,
  proxyAuto: true,
  proxySide: 540,
  proxyDir: "",
  newRes: 1080,
  newFps: 30,
  newAspect: "16:9",
  imageSec: 5,
  textSec: 3,
  transSec: 0.8,
  magnetDefault: true,
  snapDefault: true,
  follow: "page",
  wheel: "scroll",
  audioDevice: "",
  sampleRate: 0,
  extDir: "",
  extDisabled: [],
  pluginsOn: [],
  pluginDev: false,
  ffmpegPath: "",
  ffprobePath: "",
  updateCheck: true,
};

/* ---------- accent colours ---------- */

export type AccentId = "cream" | "mint" | "sky" | "lavender" | "rose" | "lime" | "amber";

export const ACCENTS: Record<AccentId, { label: string; main: string; strong: string; rgb: string }> = {
  cream: { label: _t("크림"), main: "#f6ecd0", strong: "#e8d9a8", rgb: "246, 236, 208" },
  mint: { label: _t("민트"), main: "#22d3c5", strong: "#14b8a6", rgb: "34, 211, 197" },
  sky: { label: _t("하늘"), main: "#7cb8ff", strong: "#5a9dec", rgb: "124, 184, 255" },
  lavender: { label: _t("라벤더"), main: "#b7a4ff", strong: "#9a85f0", rgb: "183, 164, 255" },
  rose: { label: _t("로즈"), main: "#ff9db1", strong: "#f0788f", rgb: "255, 157, 177" },
  lime: { label: _t("라임"), main: "#c4ec6a", strong: "#a8d34c", rgb: "196, 236, 106" },
  amber: { label: _t("앰버"), main: "#ffc361", strong: "#f0a53a", rgb: "255, 195, 97" },
};

/* ---------- store ---------- */

const KEY = "ez-settings-v1";

function load(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (raw && typeof raw === "object") {
      // keep only known keys with the right type, so an old or hand-edited file can't break the app
      const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
      for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
        if (k in raw && typeof raw[k] === typeof DEFAULT_SETTINGS[k] && Array.isArray(raw[k]) === Array.isArray(DEFAULT_SETTINGS[k])) out[k] = raw[k];
      }
      if (!Object.prototype.hasOwnProperty.call(ACCENTS, String(out.accent))) out.accent = DEFAULT_SETTINGS.accent;
      return out as unknown as Settings;
    }
  } catch {
    /* corrupt value: defaults */
  }
  return { ...DEFAULT_SETTINGS };
}

export const useSettings = create<Settings>()(() => load());
export const settings = () => useSettings.getState();

useSettings.subscribe((s) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable */
  }
});

export function patchSettings(patch: Partial<Settings>) {
  useSettings.setState(patch);
}

/** Back to defaults (shortcuts and the project library are separate and stay). */
export function resetSettings() {
  useSettings.setState({ ...DEFAULT_SETTINGS }, true);
}

/* ---------- applying ---------- */

export function applyAccent(id: AccentId = settings().accent) {
  const a = ACCENTS[id] ?? ACCENTS.cream;
  const st = document.documentElement.style;
  st.setProperty("--accent", a.main);
  st.setProperty("--accent-strong", a.strong);
  st.setProperty("--accent-rgb", a.rgb);
}

let appliedScale = 100;
export async function applyScale(pct: number = settings().uiScale) {
  if (!inTauri || pct === appliedScale) return;
  try {
    await getCurrentWebview().setZoom(pct / 100);
    appliedScale = pct;
  } catch {
    /* zoom not permitted: leave the UI at 100% */
  }
}

/** Pushes the settings the Rust side needs (cache / proxy folders, ffmpeg paths). */
export async function syncBackend() {
  if (!inTauri) return;
  const s = settings();
  await Promise.all([
    backend.setDirs(s.cacheDir || null, s.proxyDir || null).catch(() => {}),
    backend.setBinaries(s.ffmpegPath || null, s.ffprobePath || null).catch(() => {}),
  ]);
}

let lastBackendKey = "";
/** Applies appearance now and keeps the backend and the look in step with later changes. */
export function startSettingsEffects() {
  const run = () => {
    const s = settings();
    applyAccent(s.accent);
    void applyScale(s.uiScale);
    const key = [s.cacheDir, s.proxyDir, s.ffmpegPath, s.ffprobePath].join("|");
    if (key !== lastBackendKey) {
      lastBackendKey = key;
      void syncBackend();
    }
  };
  run();
  return useSettings.subscribe(run);
}
