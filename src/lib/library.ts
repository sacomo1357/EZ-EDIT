import { create } from "zustand";
import type { AspectPreset, Project } from "../types";
import { getMedia, projectDuration } from "./project";
import { uid } from "./time";
import { _t } from "./i18n";

/** A project the start screen knows about (the .ezproj file itself lives wherever the user saved it). */
export interface LibProject {
  path: string;
  name: string;
  aspect: AspectPreset;
  width: number;
  height: number;
  /** timeline length, seconds */
  duration: number;
  /** cached frame / image path for the card */
  thumb?: string;
  /** last time it was saved or opened (ms) */
  touchedAt: number;
  /** user folder in the library; unset = only under "전체" */
  folder?: string;
}

/** A folder (보관함) the user made on the start screen. */
export interface LibFolder {
  id: string;
  name: string;
}

interface LibraryState {
  projects: LibProject[];
  folders: LibFolder[];
  /** folder a project created from the start screen goes into once it is first saved */
  pendingFolder: string | null;
}

const KEY = "ez-library-v1";

function load(): Pick<LibraryState, "projects" | "folders"> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "");
    return {
      projects: Array.isArray(raw.projects) ? raw.projects : [],
      folders: Array.isArray(raw.folders) ? raw.folders : [],
    };
  } catch {
    return { projects: [], folders: [] };
  }
}

export const useLibrary = create<LibraryState>()(() => ({ ...load(), pendingFolder: null }));

useLibrary.subscribe((s, prev) => {
  if (s.projects === prev.projects && s.folders === prev.folders) return;
  localStorage.setItem(KEY, JSON.stringify({ projects: s.projects, folders: s.folders }));
});

const lib = () => useLibrary.getState();
const samePath = (a: string, b: string) => a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();

/** Frame for the project card: the first visual clip on the main track, else any visual clip, else any media. */
function pickThumb(p: Project) {
  const main = p.tracks.find((t) => t.kind === "main")?.id;
  const visual = p.clips
    .filter((c) => c.mediaId && c.type !== "audio")
    .sort((a, b) => Number(b.trackId === main) - Number(a.trackId === main) || a.start - b.start);
  for (const c of visual) {
    const t = getMedia(p, c.mediaId)?.thumbnail;
    if (t) return t;
  }
  return p.media.find((m) => m.thumbnail)?.thumbnail;
}

/** Adds or refreshes a project after it was saved or opened. */
export function recordProject(path: string, p: Project) {
  const s = lib();
  const old = s.projects.find((x) => samePath(x.path, path));
  const entry: LibProject = {
    path,
    name: p.name,
    aspect: p.aspect,
    width: p.width,
    height: p.height,
    duration: projectDuration(p),
    thumb: pickThumb(p),
    touchedAt: Date.now(),
    folder: old ? old.folder : (s.pendingFolder ?? undefined),
  };
  if (entry.folder && !s.folders.some((f) => f.id === entry.folder)) entry.folder = undefined;
  useLibrary.setState({
    projects: [entry, ...s.projects.filter((x) => x !== old)],
    pendingFolder: old ? s.pendingFolder : null,
  });
}

export function forgetProject(path: string) {
  useLibrary.setState({ projects: lib().projects.filter((x) => !samePath(x.path, path)) });
}

export function moveToFolder(path: string, folder: string | undefined) {
  useLibrary.setState({
    projects: lib().projects.map((x) => (samePath(x.path, path) ? { ...x, folder } : x)),
  });
}

export function createFolder(name: string) {
  const f: LibFolder = { id: uid("f_"), name: name.trim() || _t("새 보관함") };
  useLibrary.setState({ folders: [...lib().folders, f] });
  return f;
}

export function renameFolder(id: string, name: string) {
  if (!name.trim()) return;
  useLibrary.setState({ folders: lib().folders.map((f) => (f.id === id ? { ...f, name: name.trim() } : f)) });
}

/** Deletes the folder only; its projects stay in the library under "전체". */
export function deleteFolder(id: string) {
  const s = lib();
  useLibrary.setState({
    folders: s.folders.filter((f) => f.id !== id),
    projects: s.projects.map((x) => (x.folder === id ? { ...x, folder: undefined } : x)),
    pendingFolder: s.pendingFolder === id ? null : s.pendingFolder,
  });
}

export function setPendingFolder(id: string | null) {
  useLibrary.setState({ pendingFolder: id });
}

/** "방금 전", "3시간 전", "어제", "5일 전", else a date. */
export function relativeTime(ms: number) {
  const diff = Date.now() - ms;
  const min = Math.floor(diff / 60_000);
  if (min < 1) return _t("방금 전");
  if (min < 60) return _t("{0}분 전", min);
  const h = Math.floor(min / 60);
  if (h < 24) return _t("{0}시간 전", h);
  const d = Math.floor(h / 24);
  if (d === 1) return _t("어제");
  if (d < 7) return _t("{0}일 전", d);
  return new Date(ms).toLocaleDateString();
}

export function formatLength(sec: number) {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(r).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
