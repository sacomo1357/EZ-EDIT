import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import type { MediaItem, Project } from "../types";
import { MEDIA_EXTENSIONS, backend, basename, extOf } from "./backend";
import { parseSubtitleFile } from "./subtitleImport";
import { createProject, normalizeTrackOrder } from "./project";
import { recordProject, setPendingFolder } from "./library";
import type { AspectPreset } from "../types";
import { uid } from "./time";
import { settings } from "./settings";
import { _t } from "./i18n";

const store = () => useStore.getState();

/** `file` inside the folder chosen in Preferences (or just `file` when none is set). */
export function inDir(dir: string, file: string) {
  if (!dir.trim()) return file;
  const sep = dir.includes("\\") ? "\\" : "/";
  return `${dir.replace(/[\\/]+$/, "")}${sep}${file}`;
}

const SUBTITLE_EXTENSIONS = ["srt", "lrc", "ass", "ssa"];

export async function importPaths(paths: string[]) {
  const s = store();
  const subtitles = paths.filter((p) => SUBTITLE_EXTENSIONS.includes(extOf(p)));
  const projects = paths.filter((p) => extOf(p) === "ezproj");
  const media = paths.filter((p) => MEDIA_EXTENSIONS.includes(extOf(p)));
  const rejected = paths.length - subtitles.length - projects.length - media.length;

  if (projects.length) await openProject(projects[0]);
  if (subtitles.length) await importSubtitle(subtitles[0]);

  let added = 0;
  for (const path of media) {
    if (store().project.media.some((m) => m.path === path)) continue;
    try {
      const info = await backend.probe(path);
      let thumbnail: string | undefined;
      if (info.kind === "image") thumbnail = path;
      else if (info.kind === "video") {
        thumbnail = await backend
          .thumbnail(path, Math.min(1, info.duration / 3))
          .catch(() => undefined);
      }
      const item: MediaItem = {
        id: uid("m_"),
        path,
        name: basename(path),
        kind: info.kind,
        duration: info.kind === "image" ? 0 : info.duration,
        width: info.width,
        height: info.height,
        fps: info.fps,
        hasAudio: info.hasAudio,
        hasVideo: info.hasVideo,
        thumbnail,
      };
      store().edit((p) => {
        p.media.push(item);
      });
      added++;
      if (item.kind === "video") {
        ensureFilmstrip(item);
        void ensureProxy(item);
      }
    } catch (e) {
      s.notify(`${basename(path)}: ${String(e)}`, "error");
    }
  }
  if (added) s.notify(_t("미디어 {0}개를 불러왔습니다", added));
  if (rejected > 0) s.notify(_t("지원하지 않는 형식의 파일 {0}개를 건너뛰었습니다", rejected), "error");
}

/** About one frame every 3 s, between 6 and 120 frames. */
function filmstripCount(duration: number) {
  return Math.max(6, Math.min(120, Math.round(duration / 3)));
}

/**
 * Generates the timeline filmstrip in the background and attaches it to the media item without
 * touching undo history (it's a cache, not an edit).
 */
export function ensureFilmstrip(m: MediaItem) {
  if (m.kind !== "video" || m.offline || !m.duration) return;
  const count = filmstripCount(m.duration);
  const build = () =>
    backend
      .filmstrip(m.path, m.duration, count)
      .then((path) => store().patchMediaQuiet(m.id, { filmstrip: path, filmstripCount: count }))
      .catch(() => {});
  if (m.filmstrip && m.filmstripCount === count) {
    // the cache may have been cleared since the project was saved: rebuild a vanished file
    void backend.pathExists(m.filmstrip).then((ok) => {
      if (!ok) void build();
    }).catch(() => {});
    return;
  }
  void build();
}

const dirOf = (p: string) => p.slice(0, Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")));

/** Points a media item at `newPath` (re-probing it) and refreshes its thumbnail / filmstrip. */
async function relinkTo(m: MediaItem, newPath: string): Promise<boolean> {
  try {
    const info = await backend.probe(newPath);
    if (info.kind !== m.kind) {
      store().notify(_t("{0}: 원본과 종류가 다른 파일입니다", basename(newPath)), "error");
      return false;
    }
    let thumbnail = m.thumbnail;
    if (info.kind === "image") thumbnail = newPath;
    else if (info.kind === "video") {
      thumbnail = await backend.thumbnail(newPath, Math.min(1, info.duration / 3)).catch(() => m.thumbnail);
    }
    store().relinkMedia(m.id, {
      path: newPath,
      name: basename(newPath),
      duration: info.kind === "image" ? 0 : info.duration,
      width: info.width,
      height: info.height,
      fps: info.fps,
      hasAudio: info.hasAudio,
      hasVideo: info.hasVideo,
      thumbnail,
      filmstrip: undefined,
      filmstripCount: undefined,
      proxy: undefined,
    });
    const updated = store().project.media.find((x) => x.id === m.id);
    if (updated) ensureFilmstrip(updated);
    return true;
  } catch (e) {
    store().notify(`${basename(newPath)}: ${String(e)}`, "error");
    return false;
  }
}

/** Lets the user pick the file a media item should point to. Other missing files in that folder are re-linked too. */
export async function relinkMedia(id: string) {
  const m = store().project.media.find((x) => x.id === id);
  if (!m) return;
  const picked = await open({
    multiple: false,
    filters: [{ name: _t("미디어"), extensions: MEDIA_EXTENSIONS }],
    title: _t("“{0}” 원본 위치 지정", m.name),
  });
  if (!picked || Array.isArray(picked)) return;
  if (!(await relinkTo(m, picked))) return;
  store().notify(_t("미디어를 다시 연결했습니다"));
  // siblings of the same folder: other offline files with a matching name are fixed in one go
  const others = store().project.media.filter((x) => x.offline && x.id !== id);
  if (others.length) await relinkInFolder(dirOf(picked), others, true);
}

/** Searches `dir` (and two levels below) for the offline media by file name and re-links what it finds. */
async function relinkInFolder(dir: string, items: MediaItem[], quiet = false) {
  const names = items.map((m) => basename(m.path));
  const found = await backend.findFiles(dir, names).catch(() => [] as [string, string][]);
  let n = 0;
  for (const m of items) {
    const hit = found.find(([name]) => name.toLowerCase() === basename(m.path).toLowerCase());
    if (hit && (await relinkTo(m, hit[1]))) n++;
  }
  if (n) store().notify(_t("미디어 {0}개를 다시 연결했습니다", n));
  else if (!quiet) store().notify(_t("선택한 폴더에서 일치하는 파일을 찾지 못했습니다"), "error");
}

/** "폴더에서 찾기": pick a folder and re-link every missing file found in it. */
export async function relinkMissingFromFolder() {
  const missing = store().project.media.filter((m) => m.offline);
  if (!missing.length) return;
  const dir = await open({ directory: true, multiple: false, title: _t("누락된 파일이 있는 폴더 선택") });
  if (!dir || Array.isArray(dir)) return;
  await relinkInFolder(dir, missing);
}

/** Videos at 4K and above get a proxy automatically. */
const PROXY_MIN_SIDE = 3000;
export const needsProxy = (m: MediaItem) =>
  settings().proxyAuto && m.kind === "video" && !m.offline && Math.max(m.width, m.height) >= PROXY_MIN_SIDE;

/**
 * Builds the low-resolution proxy of a video in the background and attaches it (cache data, no undo step).
 * `force` also does it for small videos (manual "make proxy").
 */
export async function ensureProxy(m: MediaItem, force = false) {
  if (m.kind !== "video" || m.offline) return;
  const busy = store().proxyBusy;
  if (busy.includes(m.id)) return;
  // a known proxy whose cache file vanished (cache cleared) is dropped and rebuilt
  if (m.proxy) {
    if (await backend.pathExists(m.proxy).catch(() => true)) return;
    store().patchMediaQuiet(m.id, { proxy: undefined });
  } else if (!force && !needsProxy(m)) return;
  useStore.setState({ proxyBusy: [...store().proxyBusy, m.id] });
  try {
    const path = await backend.proxy(m.path, settings().proxySide);
    store().patchMediaQuiet(m.id, { proxy: path });
    store().notify(_t("프록시를 만들었습니다: {0}", m.name));
  } catch (e) {
    store().notify(_t("{0}: 프록시 생성 실패 ({1})", m.name, String(e)), "error");
  } finally {
    useStore.setState({ proxyBusy: store().proxyBusy.filter((id) => id !== m.id) });
  }
}

const scrubAsked = new Set<string>();

/**
 * Builds the all-intra scrub copy of a video in the background (once per session unless its file vanished).
 * Until it exists the preview keeps stepping through the original, which is slow on long-GOP files.
 */
export async function ensureScrub(m: MediaItem) {
  if (m.kind !== "video" || m.offline || scrubAsked.has(m.id)) return;
  scrubAsked.add(m.id);
  try {
    // ".scrub2." = current format (540p); older copies are rebuilt
    if (m.scrub?.includes(".scrub2.") && (await backend.pathExists(m.scrub).catch(() => true))) return;
    store().notify(_t("역재생·고속 미리보기용 파일을 만드는 중: {0}", m.name));
    const path = await backend.scrub(m.path);
    store().patchMediaQuiet(m.id, { scrub: path });
    store().notify(_t("미리보기 파일을 만들었습니다: {0}", m.name));
  } catch (e) {
    scrubAsked.delete(m.id);
    store().notify(_t("{0}: 미리보기 파일 생성 실패 ({1})", m.name, String(e)), "error");
  }
}

/** After the cache was emptied: forget the paths of deleted cache files and rebuild what the open project needs. */
export function afterCacheCleared() {
  scrubAsked.clear();
  for (const m of store().project.media) {
    if (m.kind !== "video") continue;
    store().patchMediaQuiet(m.id, { proxy: undefined, filmstrip: undefined, filmstripCount: undefined, scrub: undefined });
    const fresh = store().project.media.find((x) => x.id === m.id);
    if (!fresh) continue;
    ensureFilmstrip(fresh);
    void ensureProxy(fresh);
  }
}

/** Asks the backend which ffmpeg / ffprobe it uses (bundled, custom path, PATH) and whether they run. */
export async function refreshFfmpegStatus() {
  try {
    useStore.setState({ ffmpegStatus: await backend.ffmpegStatus() });
  } catch {
    useStore.setState({ ffmpegStatus: null });
  }
}

/** Looks for ffmpeg again (after the path in Preferences changed) and re-detects the GPU encoders. */
export async function recheckFfmpeg() {
  void refreshFfmpegStatus();
  try {
    const v = await backend.checkFfmpeg();
    useStore.setState({ ffmpegVersion: v });
    backend
      .detectHwEncoders()
      .then((hwEncoders) => useStore.setState({ hwEncoders }))
      .catch(() => useStore.setState({ hwEncoders: [] }));
  } catch {
    useStore.setState({ ffmpegVersion: false, hwEncoders: [] });
  }
}

export function removeProxy(id: string) {
  store().patchMediaQuiet(id, { proxy: undefined });
}

export function setProxyMode(on: boolean) {
  localStorage.setItem("ez-proxy-mode", on ? "on" : "off");
  useStore.setState({ proxyMode: on });
}

export async function pickAndImportMedia() {
  const picked = await open({
    multiple: true,
    filters: [
      { name: _t("미디어"), extensions: MEDIA_EXTENSIONS },
      { name: _t("자막"), extensions: SUBTITLE_EXTENSIONS },
    ],
  });
  if (!picked) return;
  await importPaths(Array.isArray(picked) ? picked : [picked]);
}

export async function importSubtitle(path?: string) {
  let file = path;
  if (!file) {
    const picked = await open({
      multiple: false,
      filters: [{ name: _t("자막 파일 (.srt, .lrc, .ass)"), extensions: SUBTITLE_EXTENSIONS }],
    });
    if (!picked || Array.isArray(picked)) return;
    file = picked;
  }
  try {
    const text = await backend.readText(file);
    const parsed = parseSubtitleFile(text, basename(file));
    const count =
      parsed.format === "ass"
        ? parsed.assCues.length
        : parsed.format === "lrc"
          ? parsed.lrcEntries.filter((e) => e.text.trim()).length
          : parsed.srtCues.length;
    if (!count) {
      store().notify(_t("자막 항목을 찾지 못했습니다"), "error");
      return;
    }
    useStore.setState({ subtitleImport: parsed });
  } catch (e) {
    store().notify(_t("자막 불러오기 실패: {0}", e), "error");
  }
}

function serialize(p: Project) {
  return JSON.stringify({ ...p, savedWith: "EZ EDIT 0.1.0" }, null, 2);
}

export async function saveProject(saveAs = false): Promise<boolean> {
  const s = store();
  let path = s.projectPath;
  if (!path || saveAs) {
    const picked = await save({
      defaultPath: inDir(settings().projectDir, `${s.project.name}.ezproj`),
      filters: [{ name: _t("EZ EDIT 프로젝트"), extensions: ["ezproj"] }],
    });
    if (!picked) return false;
    path = picked.toLowerCase().endsWith(".ezproj") ? picked : `${picked}.ezproj`;
  }
  try {
    const name = basename(path).replace(/\.ezproj$/i, "");
    if (s.project.name !== name) s.edit((p) => void (p.name = name));
    await backend.writeText(path, serialize(store().project));
    store().markSaved(path);
    recordProject(path, store().project);
    store().notify(_t("프로젝트를 저장했습니다"));
    return true;
  } catch (e) {
    store().notify(_t("저장 실패: {0}", e), "error");
    return false;
  }
}

export async function confirmDiscard(): Promise<boolean> {
  if (!store().dirty) return true;
  return ask(_t("저장하지 않은 변경 사항이 있습니다. 계속하면 사라집니다. 계속할까요?"), {
    title: "EZ EDIT",
    kind: "warning",
  });
}

/** Opens a project file (asks for one when no path is given). Resolves true once it is loaded. */
export async function openProject(path?: string): Promise<boolean> {
  if (!(await confirmDiscard())) return false;
  let file = path;
  if (!file) {
    const picked = await open({
      multiple: false,
      defaultPath: settings().projectDir || undefined,
      filters: [{ name: _t("EZ EDIT 프로젝트"), extensions: ["ezproj"] }],
    });
    if (!picked || Array.isArray(picked)) return false;
    file = picked;
  }
  try {
    const raw = JSON.parse(await backend.readText(file));
    if (raw.version !== 1 || !Array.isArray(raw.tracks) || !Array.isArray(raw.clips)) {
      throw new Error(_t("올바른 .ezproj 파일이 아닙니다"));
    }
    delete raw.savedWith;
    const project = raw as Project;
    normalizeTrackOrder(project);
    // files saved before per-axis scale existed
    for (const c of project.clips) {
      c.transform.scaleX ??= 1;
      c.transform.scaleY ??= 1;
    }
    // flag media whose source disappeared
    let relinked = 0;
    for (const m of project.media) {
      m.offline = false;
      try {
        await backend.probe(m.path);
      } catch {
        m.offline = true;
        // the project folder (e.g. the whole folder was moved) is the first place to look
        const near = `${dirOf(file)}/${basename(m.path)}`;
        if (await backend.pathExists(near).catch(() => false)) {
          try {
            await backend.probe(near);
            m.path = near;
            m.offline = false;
            m.filmstrip = undefined;
            m.filmstripCount = undefined;
            m.proxy = undefined;
            relinked++;
          } catch {
            /* stays offline */
          }
        }
      }
    }
    store().loadProject(project, file);
    setPendingFolder(null);
    recordProject(file, project);
    useStore.setState({ view: "editor" });
    for (const m of project.media) {
      ensureFilmstrip(m);
      void ensureProxy(m);
    }
    const missing = project.media.filter((m) => m.offline).length;
    if (missing) store().notify(_t("원본을 찾을 수 없는 미디어 {0}개가 있습니다 — 미디어 패널에서 다시 연결하세요", missing), "error");
    else store().notify(relinked ? _t("프로젝트를 열었습니다 (미디어 {0}개 자동 재연결)", relinked) : _t("프로젝트를 열었습니다"));
    return true;
  } catch (e) {
    store().notify(_t("열기 실패: {0}", e), "error");
    return false;
  }
}

export async function newProject() {
  if (!(await confirmDiscard())) return;
  store().newProject();
  setPendingFolder(null);
}

/* ---------- start screen ---------- */

/** Starts an empty project from the start screen; `folder` is the library folder it joins on first save. */
export async function createFromHome(aspect: AspectPreset, folder: string | null): Promise<boolean> {
  if (!(await confirmDiscard())) return false;
  store().loadProject(createProject(aspect), null);
  setPendingFolder(folder);
  useStore.setState({ view: "editor" });
  return true;
}

/** Opens a library project, or just returns to it when it is the one already in the editor. */
export async function openFromHome(path: string) {
  const cur = store().projectPath;
  const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
  if (cur && norm(cur) === norm(path)) {
    useStore.setState({ view: "editor" });
    return;
  }
  await openProject(path);
}

export function goHome() {
  // persist first so the start screen's card (thumbnail, length, time) is current
  if (settings().autosaveOn) void autosave();
  useStore.setState({ view: "home", playing: false });
}

/** Saves to the project file if it has one, otherwise to the app's autosave slot; also keeps rolling backups. */
export async function autosave() {
  const s = store();
  if (!s.dirty) return;
  try {
    const text = serialize(s.project);
    if (s.projectPath) {
      await backend.writeText(s.projectPath, text);
      store().markSaved(s.projectPath);
      recordProject(s.projectPath, s.project);
    } else if (s.project.clips.length || s.project.media.length) {
      const path = await backend.autosavePath();
      await backend.writeText(path, text);
      useStore.setState({ lastSavedAt: Date.now() });
    }
    const keep = settings().backupKeep;
    if (keep > 0 && (s.projectPath || s.project.clips.length || s.project.media.length)) {
      const d = new Date();
      const p2 = (n: number) => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
      await backend.writeBackup(s.project.name, stamp, text, keep);
    }
  } catch {
    /* autosave failures are non-fatal */
  }
}
