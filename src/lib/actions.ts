import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import type { MediaItem, Project } from "../types";
import { MEDIA_EXTENSIONS, backend, basename, extOf } from "./backend";
import { parseSrt } from "./srt";
import { normalizeTrackOrder } from "./project";
import { uid } from "./time";

const store = () => useStore.getState();

export async function importPaths(paths: string[]) {
  const s = store();
  const subtitles = paths.filter((p) => extOf(p) === "srt");
  const projects = paths.filter((p) => extOf(p) === "ezproj");
  const media = paths.filter((p) => MEDIA_EXTENSIONS.includes(extOf(p)));
  const rejected = paths.length - subtitles.length - projects.length - media.length;

  if (projects.length) await openProject(projects[0]);
  for (const p of subtitles) await importSubtitle(p);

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
      if (item.kind === "video") ensureFilmstrip(item);
    } catch (e) {
      s.notify(`${basename(path)}: ${String(e)}`, "error");
    }
  }
  if (added) s.notify(`미디어 ${added}개를 불러왔습니다`);
  if (rejected > 0) s.notify(`지원하지 않는 형식의 파일 ${rejected}개를 건너뛰었습니다`, "error");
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
  if (m.filmstrip && m.filmstripCount === count) return;
  backend
    .filmstrip(m.path, m.duration, count)
    .then((path) => store().patchMediaQuiet(m.id, { filmstrip: path, filmstripCount: count }))
    .catch(() => {});
}

export async function pickAndImportMedia() {
  const picked = await open({
    multiple: true,
    filters: [
      { name: "미디어", extensions: MEDIA_EXTENSIONS },
      { name: "자막", extensions: ["srt"] },
    ],
  });
  if (!picked) return;
  await importPaths(Array.isArray(picked) ? picked : [picked]);
}

export async function importSubtitle(path?: string) {
  let file = path;
  if (!file) {
    const picked = await open({ multiple: false, filters: [{ name: "SubRip 자막", extensions: ["srt"] }] });
    if (!picked || Array.isArray(picked)) return;
    file = picked;
  }
  try {
    const text = await backend.readText(file);
    const cues = parseSrt(text);
    if (!cues.length) {
      store().notify("자막 항목을 찾지 못했습니다", "error");
      return;
    }
    store().addSubtitles(cues);
    store().notify(`자막 ${cues.length}개를 배치했습니다`);
  } catch (e) {
    store().notify(`자막 불러오기 실패: ${e}`, "error");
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
      defaultPath: `${s.project.name}.ezproj`,
      filters: [{ name: "EZ EDIT 프로젝트", extensions: ["ezproj"] }],
    });
    if (!picked) return false;
    path = picked.toLowerCase().endsWith(".ezproj") ? picked : `${picked}.ezproj`;
  }
  try {
    const name = basename(path).replace(/\.ezproj$/i, "");
    if (s.project.name !== name) s.edit((p) => void (p.name = name));
    await backend.writeText(path, serialize(store().project));
    store().markSaved(path);
    store().notify("프로젝트를 저장했습니다");
    return true;
  } catch (e) {
    store().notify(`저장 실패: ${e}`, "error");
    return false;
  }
}

export async function confirmDiscard(): Promise<boolean> {
  if (!store().dirty) return true;
  return ask("저장하지 않은 변경 사항이 있습니다. 계속하면 사라집니다. 계속할까요?", {
    title: "EZ EDIT",
    kind: "warning",
  });
}

export async function openProject(path?: string) {
  if (!(await confirmDiscard())) return;
  let file = path;
  if (!file) {
    const picked = await open({ multiple: false, filters: [{ name: "EZ EDIT 프로젝트", extensions: ["ezproj"] }] });
    if (!picked || Array.isArray(picked)) return;
    file = picked;
  }
  try {
    const raw = JSON.parse(await backend.readText(file));
    if (raw.version !== 1 || !Array.isArray(raw.tracks) || !Array.isArray(raw.clips)) {
      throw new Error("올바른 .ezproj 파일이 아닙니다");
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
    for (const m of project.media) {
      m.offline = false;
      try {
        await backend.probe(m.path);
      } catch {
        m.offline = true;
      }
    }
    store().loadProject(project, file);
    for (const m of project.media) ensureFilmstrip(m);
    const missing = project.media.filter((m) => m.offline).length;
    if (missing) store().notify(`원본을 찾을 수 없는 미디어 ${missing}개가 있습니다`, "error");
    else store().notify("프로젝트를 열었습니다");
  } catch (e) {
    store().notify(`열기 실패: ${e}`, "error");
  }
}

export async function newProject() {
  if (!(await confirmDiscard())) return;
  store().newProject();
}

/** Saves to the project file if it has one, otherwise to the app's autosave slot. */
export async function autosave() {
  const s = store();
  if (!s.dirty) return;
  try {
    if (s.projectPath) {
      await backend.writeText(s.projectPath, serialize(s.project));
      store().markSaved(s.projectPath);
    } else if (s.project.clips.length || s.project.media.length) {
      const path = await backend.autosavePath();
      await backend.writeText(path, serialize(s.project));
      useStore.setState({ lastSavedAt: Date.now() });
    }
  } catch {
    /* autosave failures are non-fatal */
  }
}
