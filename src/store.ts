import { create } from "zustand";
import { produce } from "immer";
import type { AspectPreset, Clip, Ease, KfProp, MediaItem, PreviewZoom, Project, TextProps, Tool, Track, TrackKind, Transform } from "./types";
import {
  ASPECTS,
  DEFAULT_IMAGE_DURATION,
  DEFAULT_TEXT_DURATION,
  addTrack,
  clipEnd,
  createProject,
  defaultText,
  findFreeTrack,
  getMedia,
  newClip,
  overlaps,
  packMain,
  projectDuration,
  rippleTrim,
  splitClip,
  subtitleText,
  TEXT_STYLE_KEYS,
  trackAccepts,
} from "./lib/project";
import { snapFrame, uid } from "./lib/time";
import { allKeyTimes, newKey, propAt, segmentKey, sortedKeys, writeProp } from "./lib/keyframes";
import type { Cue } from "./lib/srt";

const HISTORY_LIMIT = 200;
const COALESCE_MS = 600;

export interface MediaDrag {
  mediaId: string;
  x: number;
  y: number;
}

interface EditorState {
  project: Project;
  projectPath: string | null;
  dirty: boolean;
  lastSavedAt: number | null;

  past: Project[];
  future: Project[];
  lastKey: string | null;
  lastKeyAt: number;

  /** primary selection (drives the inspector and player handles) */
  selectedClipId: string | null;
  /** every selected clip, primary included */
  selectedIds: string[];
  playhead: number;
  playing: boolean;
  /** shuttle speed: 1 normal, 2/4/8 fast forward, negative = reverse (J/K/L) */
  rate: number;
  /** In / Out range on the timeline (I / O); not saved with the project */
  inPoint: number | null;
  outPoint: number | null;
  /** hover scrubbing (S): preview follows the pointer over the timeline without moving the playhead */
  hoverScrub: boolean;
  hoverTime: number | null;
  /** visible timeline width in px, for "fit timeline" */
  timelineViewW: number;
  zoom: number; // px per second
  tool: Tool;
  magnet: boolean;
  snap: boolean;
  previewZoom: PreviewZoom;

  fonts: string[];
  ffmpegVersion: string | null | false;
  /** GPU encoders that work on this machine (null while detecting) */
  hwEncoders: string[] | null;
  toast: { text: string; kind: "info" | "error" } | null;
  mediaDrag: MediaDrag | null;
  exportOpen: boolean;
}

interface EditorActions {
  /** Applies a mutation to the project and records history. Calls with the same key in quick succession merge. */
  edit: (recipe: (p: Project) => void, key?: string) => void;
  undo: () => void;
  redo: () => void;

  setPlayhead: (t: number) => void;
  setPlaying: (v: boolean) => void;
  togglePlay: () => void;
  stepFrames: (n: number) => void;
  select: (id: string | null) => void;
  /** Ctrl/Shift-click: add or remove a clip from the selection */
  toggleSelect: (id: string) => void;
  selectIds: (ids: string[]) => void;
  selectAll: () => void;
  /** select every clip left ([) or right (]) of the playhead */
  selectSide: (side: "left" | "right") => void;
  /** J / K / L shuttle */
  shuttle: (dir: -1 | 0 | 1) => void;
  /** jump to the previous / next edit point (↑ / ↓) */
  gotoCut: (dir: -1 | 1) => void;
  setInPoint: () => void;
  setOutPoint: () => void;
  rangeFromSelection: () => void;
  clearRange: () => void;
  toggleHoverScrub: () => void;
  setHoverTime: (t: number | null) => void;
  fitTimeline: () => void;
  addMarker: () => void;
  gotoMarker: (dir: -1 | 1) => void;
  splitAllAtPlayhead: () => void;
  toggleClipsEnabled: () => void;
  copySelection: () => void;
  cutSelection: () => void;
  paste: () => void;
  /** extract audio from the selected video, or restore it if already extracted */
  toggleDetachAudio: () => void;
  nudgeVolume: (deltaDb: number) => void;
  setZoom: (z: number) => void;
  setTool: (t: Tool) => void;
  toggleMagnet: () => void;
  toggleSnap: () => void;
  setPreviewZoom: (z: PreviewZoom) => void;
  setAspect: (a: AspectPreset) => void;
  notify: (text: string, kind?: "info" | "error") => void;

  addMediaClip: (mediaId: string, trackId?: string, start?: number) => void;
  addText: () => void;
  addSubtitles: (cues: Cue[]) => void;
  splitAtPlayhead: () => void;
  splitAt: (clipId: string, t: number) => void;
  deleteSelected: () => void;
  rippleDelete: (side: "left" | "right") => void;
  detachAudio: (clipId: string) => void;
  updateClip: (id: string, patch: Partial<Clip>, key?: string) => void;
  updateTransform: (id: string, patch: Partial<Transform>, key?: string) => void;
  updateAudio: (id: string, patch: Partial<Clip["audio"]>, key?: string) => void;
  updateText: (id: string, patch: Partial<TextProps>, key?: string) => void;
  /** ◇ button: add a keyframe at the playhead with the current value, or remove the one there. */
  toggleKeyframe: (clipId: string, props: KfProp[]) => void;
  /** Sets the easing of the segment at the playhead (or of a specific keyframe). */
  setKeyEase: (clipId: string, prop: KfProp, ease: Ease, bezier?: [number, number, number, number], keyId?: string) => void;
  clearKeyframes: (clipId: string, prop: KfProp) => void;
  /** Jump to the previous/next keyframe of a clip (one property, or any). */
  gotoKeyframe: (clipId: string, dir: -1 | 1, prop?: KfProp) => void;
  /** Bezier graph editor target */
  graphEdit: { clipId: string; prop: KfProp; keyId: string } | null;
  /** Copies a text clip's style (not its content) and Y position to every other text clip on its track. */
  applyTextStyleToTrack: (clipId: string) => void;
  updateTrack: (id: string, patch: Partial<Pick<Track, "hidden" | "muted" | "locked" | "name">>) => void;
  addTrack: (kind: TrackKind) => void;
  removeTrack: (id: string) => void;
  removeMedia: (id: string) => void;
  /** Updates cached media info (filmstrips) in the project and all history snapshots, without an undo step. */
  patchMediaQuiet: (id: string, patch: Partial<MediaItem>) => void;

  loadProject: (p: Project, path: string | null) => void;
  newProject: () => void;
  markSaved: (path: string | null) => void;
}

export type Store = EditorState & EditorActions;

const initialProject = createProject();

export const useStore = create<Store>()((set, get) => ({
  project: initialProject,
  projectPath: null,
  dirty: false,
  lastSavedAt: null,
  past: [],
  future: [],
  lastKey: null,
  lastKeyAt: 0,
  selectedClipId: null,
  selectedIds: [],
  playhead: 0,
  playing: false,
  rate: 1,
  inPoint: null,
  outPoint: null,
  hoverScrub: false,
  hoverTime: null,
  timelineViewW: 1000,
  zoom: 60,
  tool: "select",
  magnet: true,
  snap: true,
  previewZoom: "fit",
  fonts: [],
  ffmpegVersion: null,
  hwEncoders: null,
  toast: null,
  mediaDrag: null,
  exportOpen: false,

  edit: (recipe, key) => {
    const s = get();
    const now = performance.now();
    const coalesce = key != null && key === s.lastKey && now - s.lastKeyAt < COALESCE_MS;
    const next = produce(s.project, (draft) => {
      recipe(draft);
      if (s.magnet) packMain(draft);
    });
    if (next === s.project) return;
    set({
      project: next,
      past: coalesce ? s.past : [...s.past.slice(-HISTORY_LIMIT + 1), s.project],
      future: [],
      dirty: true,
      lastKey: key ?? null,
      lastKeyAt: now,
    });
  },

  undo: () => {
    const s = get();
    const prev = s.past[s.past.length - 1];
    if (!prev) return;
    set({
      project: prev,
      past: s.past.slice(0, -1),
      future: [s.project, ...s.future],
      dirty: true,
      lastKey: null,
      ...keepExisting(s, prev),
    });
  },

  redo: () => {
    const s = get();
    const next = s.future[0];
    if (!next) return;
    set({
      project: next,
      past: [...s.past, s.project],
      future: s.future.slice(1),
      dirty: true,
      lastKey: null,
      ...keepExisting(s, next),
    });
  },

  setPlayhead: (t) => {
    const p = get().project;
    const max = Math.max(projectDuration(p), 0);
    set({ playhead: Math.min(Math.max(0, t), max) });
  },
  setPlaying: (v) => set({ playing: v }),
  togglePlay: () => {
    const s = get();
    if (!s.playing && s.playhead >= projectDuration(s.project) - 1e-3) set({ playhead: 0 });
    set({ playing: !s.playing, rate: 1 });
  },
  stepFrames: (n) => {
    const s = get();
    set({ playing: false, rate: 1 });
    s.setPlayhead(snapFrame(s.playhead, s.project.fps) + n / s.project.fps);
  },
  select: (id) => set({ selectedClipId: id, selectedIds: id ? [id] : [] }),
  toggleSelect: (id) => {
    const s = get();
    const has = s.selectedIds.includes(id);
    const ids = has ? s.selectedIds.filter((x) => x !== id) : [...s.selectedIds, id];
    set({ selectedIds: ids, selectedClipId: has ? (ids[ids.length - 1] ?? null) : id });
  },
  selectIds: (ids) => set({ selectedIds: ids, selectedClipId: ids[ids.length - 1] ?? null }),
  selectAll: () => get().selectIds(get().project.clips.map((c) => c.id)),
  selectSide: (side) => {
    const s = get();
    const t = s.playhead;
    s.selectIds(
      s.project.clips.filter((c) => (side === "left" ? c.start < t - 1e-6 : clipEnd(c) > t + 1e-6)).map((c) => c.id),
    );
  },

  shuttle: (dir) => {
    const s = get();
    if (dir === 0) return set({ playing: false, rate: 1 });
    const sameWay = s.playing && Math.sign(s.rate) === dir;
    // pressing the same direction again doubles the speed (1 → 2 → 4 → 8)
    const rate = sameWay ? Math.max(-8, Math.min(8, s.rate * 2)) : dir;
    const end = projectDuration(s.project);
    if (dir > 0 && s.playhead >= end - 1e-3) set({ playhead: 0 });
    set({ playing: true, rate });
  },
  gotoCut: (dir) => {
    const s = get();
    const pts = new Set<number>([0]);
    for (const c of s.project.clips) {
      pts.add(snapFrame(c.start, s.project.fps));
      pts.add(snapFrame(clipEnd(c), s.project.fps));
    }
    const sorted = [...pts].sort((a, b) => a - b);
    const eps = 0.5 / s.project.fps;
    const t = dir > 0 ? sorted.find((x) => x > s.playhead + eps) : [...sorted].reverse().find((x) => x < s.playhead - eps);
    if (t != null) {
      set({ playing: false, rate: 1 });
      s.setPlayhead(t);
    }
  },
  setInPoint: () => {
    const s = get();
    const t = snapFrame(s.playhead, s.project.fps);
    set({ inPoint: t, outPoint: s.outPoint != null && s.outPoint <= t ? null : s.outPoint });
  },
  setOutPoint: () => {
    const s = get();
    const t = snapFrame(s.playhead, s.project.fps);
    set({ outPoint: t, inPoint: s.inPoint != null && s.inPoint >= t ? null : s.inPoint });
  },
  rangeFromSelection: () => {
    const s = get();
    const sel = s.project.clips.filter((c) => s.selectedIds.includes(c.id));
    if (!sel.length) return;
    set({ inPoint: Math.min(...sel.map((c) => c.start)), outPoint: Math.max(...sel.map(clipEnd)) });
  },
  clearRange: () => set({ inPoint: null, outPoint: null }),
  toggleHoverScrub: () => {
    const on = !get().hoverScrub;
    set({ hoverScrub: on, hoverTime: null });
    get().notify(`미리보기 축(호버 스크러빙) ${on ? "켜짐" : "꺼짐"}`);
  },
  setHoverTime: (t) => set({ hoverTime: t }),
  fitTimeline: () => {
    const s = get();
    const total = projectDuration(s.project);
    if (total <= 0) return;
    s.setZoom((s.timelineViewW - 168 - 48) / total);
  },
  addMarker: () => {
    const s = get();
    const t = snapFrame(s.playhead, s.project.fps);
    s.edit((p) => {
      p.markers ??= [];
      const i = p.markers.findIndex((m) => Math.abs(m.time - t) < 0.5 / p.fps);
      // M on an existing marker removes it
      if (i >= 0) p.markers.splice(i, 1);
      else p.markers.push({ id: uid("mk_"), time: t });
    });
  },
  gotoMarker: (dir) => {
    const s = get();
    const times = (s.project.markers ?? []).map((m) => m.time).sort((a, b) => a - b);
    const eps = 0.5 / s.project.fps;
    const t = dir > 0 ? times.find((x) => x > s.playhead + eps) : [...times].reverse().find((x) => x < s.playhead - eps);
    if (t != null) {
      set({ playing: false, rate: 1 });
      s.setPlayhead(t);
    }
  },
  splitAllAtPlayhead: () => {
    const s = get();
    const t = snapFrame(s.playhead, s.project.fps);
    const locked = new Set(s.project.tracks.filter((x) => x.locked).map((x) => x.id));
    const targets = s.project.clips.filter((c) => t > c.start && t < clipEnd(c) && !locked.has(c.trackId)).map((c) => c.id);
    if (targets.length) s.edit((p) => targets.forEach((id) => splitClip(p, id, t)));
  },
  toggleClipsEnabled: () => {
    const s = get();
    const ids = editableSelection(s);
    if (!ids.length) return;
    // if any selected clip is enabled, disable them all; otherwise enable them all
    const anyOn = s.project.clips.some((c) => ids.includes(c.id) && !c.disabled);
    s.edit((p) => {
      for (const c of p.clips) if (ids.includes(c.id)) c.disabled = anyOn;
    });
  },
  copySelection: () => {
    const s = get();
    const clips = s.project.clips.filter((c) => s.selectedIds.includes(c.id));
    if (!clips.length) return;
    clipboard = structuredClone(clips);
    s.notify(`클립 ${clips.length}개를 복사했습니다`);
  },
  cutSelection: () => {
    const s = get();
    const ids = editableSelection(s);
    if (!ids.length) return;
    clipboard = structuredClone(s.project.clips.filter((c) => ids.includes(c.id)));
    s.deleteSelected();
  },
  paste: () => {
    const s = get();
    if (!clipboard.length) return;
    const base = Math.min(...clipboard.map((c) => c.start));
    const t0 = snapFrame(s.playhead, s.project.fps);
    const created: string[] = [];
    s.edit((p) => {
      for (const src of clipboard) {
        if (src.mediaId && !getMedia(p, src.mediaId)) continue;
        const c: Clip = structuredClone(src);
        c.id = uid("c_");
        c.start = t0 + (src.start - base);
        delete c.linkedVideoId;
        let track = p.tracks.find((x) => x.id === src.trackId && !x.locked && trackAccepts(x.kind, c.type));
        if (!track || (track.kind !== "main" && overlaps(p, track.id, c.start, c.duration))) {
          const kind = c.type === "audio" ? "audio" : track?.kind === "main" ? "main" : "overlay";
          track = kind === "main" ? p.tracks.find((x) => x.kind === "main")! : findFreeTrack(p, kind, c.start, c.duration);
        }
        if (track.kind === "main") {
          // ripple-insert at the playhead on the main track
          const under = p.clips.find((x) => x.trackId === track!.id && c.start > x.start && c.start < clipEnd(x));
          if (under) c.start = clipEnd(under) - 1e-6;
        }
        c.trackId = track.id;
        p.clips.push(c);
        created.push(c.id);
      }
    });
    if (created.length) get().selectIds(created);
  },
  toggleDetachAudio: () => {
    const s = get();
    const c = s.project.clips.find((x) => x.id === s.selectedClipId);
    if (!c) return;
    const videoId = c.type === "audio" ? c.linkedVideoId : c.type === "video" ? c.id : undefined;
    const video = s.project.clips.find((x) => x.id === videoId);
    if (!video) return;
    if (!video.audioDetached) {
      s.detachAudio(video.id);
      s.notify("오디오를 분리했습니다");
      return;
    }
    s.edit((p) => {
      p.clips = p.clips.filter((x) => x.linkedVideoId !== video.id);
      const v = p.clips.find((x) => x.id === video.id);
      if (v) v.audioDetached = false;
    });
    s.select(video.id);
    s.notify("오디오를 원래 클립으로 복원했습니다");
  },
  nudgeVolume: (delta) => {
    const s = get();
    const ids = editableSelection(s);
    if (!ids.length) return;
    s.edit((p) => {
      for (const c of p.clips) {
        if (!ids.includes(c.id) || (c.type !== "audio" && c.type !== "video")) continue;
        c.audio.volumeDb = Math.round(Math.min(20, Math.max(-60, c.audio.volumeDb + delta)) * 10) / 10;
      }
    }, "nudge-volume");
    const first = get().project.clips.find((c) => c.id === ids[0]);
    if (first) s.notify(`볼륨 ${first.audio.volumeDb.toFixed(1)} dB`);
  },
  setZoom: (z) => set({ zoom: Math.min(600, Math.max(4, z)) }),
  setTool: (t) => set({ tool: t }),
  toggleMagnet: () => {
    const on = !get().magnet;
    set({ magnet: on });
    if (on) get().edit(() => {}, "magnet");
  },
  toggleSnap: () => set({ snap: !get().snap }),
  setPreviewZoom: (z) => set({ previewZoom: z }),
  setAspect: (a) =>
    get().edit((p) => {
      p.aspect = a;
      p.width = ASPECTS[a].width;
      p.height = ASPECTS[a].height;
    }),
  notify: (text, kind = "info") => {
    set({ toast: { text, kind } });
    const cur = get().toast;
    setTimeout(() => {
      if (get().toast === cur) set({ toast: null });
    }, kind === "error" ? 6000 : 2600);
  },

  addMediaClip: (mediaId, trackId, start) => {
    const s = get();
    let createdId: string | null = null;
    s.edit((p) => {
      const m = getMedia(p, mediaId);
      if (!m) return;
      const type = m.kind;
      const dur = m.kind === "image" ? DEFAULT_IMAGE_DURATION : Math.max(1 / p.fps, m.duration);
      let t = snapFrame(start ?? s.playhead, p.fps);
      let track = trackId ? p.tracks.find((x) => x.id === trackId) : undefined;
      if (track && (!trackAccepts(track.kind, type) || track.locked)) track = undefined;
      if (!track) {
        if (type === "audio") track = findFreeTrack(p, "audio", t, dur);
        else {
          const main = p.tracks.find((x) => x.kind === "main")!;
          const mainEmpty = !p.clips.some((c) => c.trackId === main.id);
          track = mainEmpty || start === undefined ? main : findFreeTrack(p, "overlay", t, dur);
          if (track.kind === "main" && start === undefined) {
            // insert after the main clip under the playhead
            const under = p.clips.find((c) => c.trackId === main.id && t > c.start && t < clipEnd(c));
            if (under) t = clipEnd(under) - 1e-6;
          }
        }
      } else if (track.kind !== "main" && overlaps(p, track.id, t, dur)) {
        track = findFreeTrack(p, track.kind, t, dur);
      }
      const c = newClip(type, track.id, t, dur, m.id);
      c.name = m.name;
      p.clips.push(c);
      createdId = c.id;
    });
    if (createdId) get().select(createdId);
  },

  addText: () => {
    const s = get();
    let createdId: string | null = null;
    s.edit((p) => {
      const t = snapFrame(s.playhead, p.fps);
      const track = findFreeTrack(p, "overlay", t, DEFAULT_TEXT_DURATION);
      const c = newClip("text", track.id, t, DEFAULT_TEXT_DURATION);
      c.text = defaultText(pickFont(s.fonts));
      c.name = "텍스트";
      p.clips.push(c);
      createdId = c.id;
    });
    if (createdId) get().select(createdId);
  },

  addSubtitles: (cues) => {
    const s = get();
    if (!cues.length) return;
    s.edit((p) => {
      const track = addTrack(p, "overlay");
      track.name = "자막";
      const font = pickFont(s.fonts);
      for (const cue of cues) {
        const start = snapFrame(cue.start, p.fps);
        const dur = Math.max(1 / p.fps, snapFrame(cue.end, p.fps) - start);
        const c = newClip("text", track.id, start, dur);
        c.text = subtitleText(cue.text, font);
        c.transform.y = p.height / 2 - p.height * 0.12;
        c.name = cue.text.split("\n")[0].slice(0, 24);
        p.clips.push(c);
      }
    });
  },

  splitAtPlayhead: () => {
    const s = get();
    const t = snapFrame(s.playhead, s.project.fps);
    const sel = s.project.clips.find((c) => c.id === s.selectedClipId);
    const locked = new Set(s.project.tracks.filter((x) => x.locked).map((x) => x.id));
    const targets =
      sel && t > sel.start && t < clipEnd(sel) && !locked.has(sel.trackId)
        ? [sel.id]
        : s.project.clips.filter((c) => t > c.start && t < clipEnd(c) && !locked.has(c.trackId)).map((c) => c.id);
    if (!targets.length) return;
    s.edit((p) => targets.forEach((id) => splitClip(p, id, t)));
  },

  splitAt: (clipId, t) => {
    const s = get();
    s.edit((p) => {
      splitClip(p, clipId, snapFrame(t, p.fps));
    });
  },

  deleteSelected: () => {
    const s = get();
    const ids = editableSelection(s);
    if (!ids.length) return;
    // deleting an extracted-audio clip gives the sound back to its video
    const restore = new Set(
      s.project.clips.filter((c) => ids.includes(c.id) && c.linkedVideoId).map((c) => c.linkedVideoId!),
    );
    s.edit((p) => {
      p.clips = p.clips.filter((x) => !ids.includes(x.id));
      for (const c of p.clips) if (restore.has(c.id)) c.audioDetached = false;
    });
    get().select(null);
  },

  rippleDelete: (side) => {
    const s = get();
    const t = snapFrame(s.playhead, s.project.fps);
    const p0 = s.project;
    const locked = new Set(p0.tracks.filter((x) => x.locked).map((x) => x.id));
    const under = (c: Clip) => t > c.start && t < clipEnd(c) && !locked.has(c.trackId);
    const sel = p0.clips.find((c) => c.id === s.selectedClipId);
    const main = p0.tracks.find((x) => x.kind === "main");
    const target = sel && under(sel) ? sel : p0.clips.find((c) => c.trackId === main?.id && under(c));
    if (!target) return;
    const newPlayhead = side === "left" ? target.start : t;
    s.edit((p) => {
      rippleTrim(p, target.id, t, side);
    });
    s.setPlayhead(newPlayhead);
  },

  detachAudio: (clipId) => {
    const s = get();
    s.edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      const m = c && getMedia(p, c.mediaId);
      if (!c || c.type !== "video" || !m?.hasAudio || c.audioDetached) return;
      const track = findFreeTrack(p, "audio", c.start, c.duration);
      const a = newClip("audio", track.id, c.start, c.duration, c.mediaId);
      a.in = c.in;
      a.audio = { ...c.audio };
      a.name = `${m.name} (오디오)`;
      a.linkedVideoId = c.id;
      c.audioDetached = true;
      p.clips.push(a);
    });
  },

  updateClip: (id, patch, key) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === id);
      if (c) Object.assign(c, patch);
    }, key),
  updateTransform: (id, patch, key) => {
    const u = get().playhead;
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === id);
      if (!c) return;
      // animated properties get a keyframe at the playhead instead of a new static value
      const local = snapFrame(u - c.start, p.fps);
      for (const [k, v] of Object.entries(patch) as [keyof Transform, number][]) {
        if (!writeProp(c, k as KfProp, v, local, p.fps)) (c.transform as unknown as Record<string, number>)[k] = v;
      }
    }, key);
  },
  updateAudio: (id, patch, key) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === id);
      if (!c) return;
      if (patch.volumeDb != null && writeProp(c, "volumeDb", patch.volumeDb, snapFrame(get().playhead - c.start, p.fps), p.fps)) {
        const { volumeDb: _ignored, ...rest } = patch;
        void _ignored;
        patch = rest;
      }
      Object.assign(c.audio, patch);
      c.audio.fadeIn = Math.max(0, Math.min(c.audio.fadeIn, c.duration));
      c.audio.fadeOut = Math.max(0, Math.min(c.audio.fadeOut, c.duration));
    }, key),
  updateText: (id, patch, key) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === id);
      if (c?.text) Object.assign(c.text, patch);
    }, key),
  graphEdit: null,
  toggleKeyframe: (clipId, props) => {
    const s = get();
    const c0 = s.project.clips.find((c) => c.id === clipId);
    if (!c0) return;
    const fps = s.project.fps;
    const u = Math.min(c0.duration, Math.max(0, snapFrame(s.playhead - c0.start, fps)));
    const near = (k: { t: number }) => Math.abs(k.t - u) < 0.5 / fps;
    // grouped props (position X+Y): if any has a key here remove them, otherwise key them all
    const removing = props.some((pr) => c0.keyframes?.[pr]?.some(near));
    s.edit((p) => {
      const c = p.clips.find((x) => x.id === clipId)!;
      c.keyframes ??= {};
      for (const prop of props) {
        const value = propAt(c, prop, u);
        const ks = (c.keyframes[prop] ??= []);
        const i = ks.findIndex(near);
        if (removing) {
          if (i < 0) continue;
          ks.splice(i, 1);
        } else if (i < 0) {
          ks.push(newKey(u, value));
        }
        // the last key removed: keep the value it had as the static value
        if (!ks.length) {
          delete c.keyframes[prop];
          if (prop === "volumeDb") c.audio.volumeDb = value;
          else (c.transform as unknown as Record<string, number>)[prop] = value;
        }
      }
    });
  },
  setKeyEase: (clipId, prop, ease, bezier, keyId) => {
    const s = get();
    s.edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      if (!c) return;
      const k = keyId
        ? c.keyframes?.[prop]?.find((x) => x.id === keyId)
        : segmentKey(c, prop, s.playhead - c.start, p.fps);
      if (!k) return;
      k.ease = ease;
      if (ease === "custom" && bezier) k.bezier = bezier;
      else delete k.bezier;
    }, keyId ? `ease-${keyId}` : undefined);
  },
  clearKeyframes: (clipId, prop) => {
    const s = get();
    s.edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      if (!c?.keyframes?.[prop]) return;
      const value = propAt(c, prop, s.playhead - c.start);
      delete c.keyframes[prop];
      if (prop === "volumeDb") c.audio.volumeDb = value;
      else (c.transform as unknown as Record<string, number>)[prop] = value;
    });
  },
  gotoKeyframe: (clipId, dir, prop) => {
    const s = get();
    const c = s.project.clips.find((x) => x.id === clipId);
    if (!c) return;
    const times = (prop ? sortedKeys(c, prop).map((k) => k.t) : allKeyTimes(c)).map((t) => c.start + t);
    const eps = 0.5 / s.project.fps;
    const t = dir > 0 ? times.find((x) => x > s.playhead + eps) : [...times].reverse().find((x) => x < s.playhead - eps);
    if (t != null) {
      set({ playing: false, rate: 1 });
      s.setPlayhead(t);
    }
  },
  applyTextStyleToTrack: (clipId) => {
    const s = get();
    const src = s.project.clips.find((c) => c.id === clipId);
    if (!src?.text) return;
    let count = 0;
    s.edit((p) => {
      const from = p.clips.find((c) => c.id === clipId)!;
      for (const c of p.clips) {
        if (c.id === clipId || c.trackId !== from.trackId || c.type !== "text" || !c.text) continue;
        for (const key of TEXT_STYLE_KEYS) (c.text as unknown as Record<string, unknown>)[key] = from.text![key];
        c.transform.y = from.transform.y;
        count++;
      }
    });
    if (count) get().notify(`텍스트 ${count}개에 스타일을 적용했습니다`);
  },
  updateTrack: (id, patch) =>
    get().edit((p) => {
      const t = p.tracks.find((x) => x.id === id);
      if (t) Object.assign(t, patch);
    }),
  addTrack: (kind) =>
    get().edit((p) => {
      addTrack(p, kind);
    }),
  removeTrack: (id) => {
    const s = get();
    const track = s.project.tracks.find((t) => t.id === id);
    if (!track || track.kind === "main") return;
    s.edit((p) => {
      p.tracks = p.tracks.filter((t) => t.id !== id);
      p.clips = p.clips.filter((c) => c.trackId !== id);
    });
    set(keepExisting(get(), get().project));
  },
  removeMedia: (id) => {
    get().edit((p) => {
      p.media = p.media.filter((m) => m.id !== id);
      p.clips = p.clips.filter((c) => c.mediaId !== id);
    });
    set(keepExisting(get(), get().project));
  },

  patchMediaQuiet: (id, patch) => {
    const fix = (p: Project) =>
      p.media.some((m) => m.id === id)
        ? produce(p, (d) => {
            const m = d.media.find((x) => x.id === id);
            if (m) Object.assign(m, patch);
          })
        : p;
    const s = get();
    set({ project: fix(s.project), past: s.past.map(fix), future: s.future.map(fix) });
  },

  loadProject: (p, path) =>
    set({
      project: p,
      projectPath: path,
      dirty: false,
      past: [],
      future: [],
      selectedClipId: null,
      selectedIds: [],
      playhead: 0,
      playing: false,
      rate: 1,
      inPoint: null,
      outPoint: null,
      lastSavedAt: null,
    }),
  newProject: () => get().loadProject(createProject(get().project.aspect), null),
  markSaved: (path) => set({ dirty: false, projectPath: path, lastSavedAt: Date.now() }),
}));

if (import.meta.env.DEV) (window as unknown as { __ez: typeof useStore }).__ez = useStore;

/** In-app clip clipboard (Ctrl+C / Ctrl+X / Ctrl+V). */
let clipboard: Clip[] = [];

/** Drops selected ids that no longer exist in `p`. */
function keepExisting(s: EditorState, p: Project): Pick<EditorState, "selectedIds" | "selectedClipId"> {
  const ids = s.selectedIds.filter((id) => p.clips.some((c) => c.id === id));
  return { selectedIds: ids, selectedClipId: ids.includes(s.selectedClipId ?? "") ? s.selectedClipId : (ids[ids.length - 1] ?? null) };
}

/** Selected clips that are not on locked tracks. */
function editableSelection(s: EditorState) {
  const locked = new Set(s.project.tracks.filter((t) => t.locked).map((t) => t.id));
  return s.project.clips.filter((c) => s.selectedIds.includes(c.id) && !locked.has(c.trackId)).map((c) => c.id);
}

function pickFont(fonts: string[]) {
  for (const f of ["Malgun Gothic", "맑은 고딕", "Pretendard", "Segoe UI"]) if (fonts.includes(f)) return f;
  return fonts[0] ?? "Malgun Gothic";
}

export function newId() {
  return uid("m_");
}
