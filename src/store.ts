import { create } from "zustand";
import { produce } from "immer";
import type {
  AspectPreset,
  Clip,
  ClipFx,
  ClipColor,
  ClipMask,
  ClipSpeed,
  ClipTransition,
  Ease,
  KfProp,
  MediaItem,
  PreviewZoom,
  Project,
  TextProps,
  Tool,
  Track,
  TrackKind,
  Transform,
  TransitionType,
} from "./types";
import {
  aspectSize,
  addTrack,
  clipEnd,
  createProject,
  defaultText,
  findFreeTrack,
  getMedia,
  isFreeze,
  newClip,
  overlaps,
  packMain,
  projectDuration,
  rippleTrim,
  sourceTime,
  speedOf,
  splitClip,
  subtitleText,
  TEXT_STYLE_KEYS,
  trackAccepts,
} from "./lib/project";
import { DEFAULT_COLOR, takesColor } from "./lib/color";
import { FILTER_BY_ID } from "./lib/filters";
import type { FfmpegStatus } from "./lib/backend";
import { settings } from "./lib/settings";
import { defaultParams, effectById } from "./lib/plugins/registry";
import { applyAttrs, pasteableGroups, snapshotAttrs } from "./lib/attrs";
import type { AttrGroup, AttrSnapshot } from "./lib/attrs";
import { snapFrame, uid } from "./lib/time";
import {
  COLOR_KF_PROPS,
  MASK_FIELD,
  allKeyTimes,
  colorKeyOf,
  colorProp,
  isColorProp,
  isMaskProp,
  newKey,
  propAt,
  segmentKey,
  sortedKeys,
  writeProp,
} from "./lib/keyframes";
import type { ColorKfKey } from "./lib/keyframes";
import { defaultMask } from "./lib/effects";
import { breakCompound, buildCompound, dropMediaClips } from "./lib/compound";
import type { Cue } from "./lib/srt";
import type { ParsedSubtitleFile, ResolvedSubtitleClip } from "./lib/subtitleImport";
import { maxTransitionDur, prevAdjacent, pruneTransitions, trackCuts } from "./lib/transitions";
import { _t } from "./lib/i18n";

/** Volume range of the inspector slider and the timeline volume line, rounded to 0.1 dB. */
const clampDb = (v: number) => Math.round(Math.min(20, Math.max(-60, v)) * 10) / 10;
const DEFAULT_ADJUSTMENT_DURATION = 5;
const FREEZE_DURATION = 3;
const HISTORY_LIMIT = 200;
const COALESCE_MS = 600;

/** Drag from the resource panel: a media file, a transition preset or a filter. */
export interface MediaDrag {
  mediaId?: string;
  transition?: TransitionType;
  filter?: string;
  x: number;
  y: number;
}

interface EditorState {
  /** start screen (project library) or the editor */
  view: "home" | "editor";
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
  /** selected transition, by the id of its incoming clip (exclusive with clip selection) */
  selectedTransId: string | null;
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
  /** where ffmpeg / ffprobe come from and whether they run (null until checked) */
  ffmpegStatus: FfmpegStatus | null;
  /** GPU encoders that work on this machine (null while detecting) */
  hwEncoders: string[] | null;
  toast: { text: string; kind: "info" | "error" } | null;
  mediaDrag: MediaDrag | null;
  exportOpen: boolean;
  /** attributes copied with "copy attributes" (null = nothing copied yet) */
  attrClip: AttrSnapshot | null;
  pasteAttrsOpen: boolean;
  /** voice-over take in progress */
  recording: { startedAt: number } | null;
  /** preferences dialog, and the tab it shows */
  prefsOpen: boolean;
  prefsTab: string;
  /** pending subtitle file waiting in the import customization dialog */
  subtitleImport: ParsedSubtitleFile | null;
  /** preview plays proxies (where they exist) instead of the originals */
  proxyMode: boolean;
  /** media ids whose proxy is being generated */
  proxyBusy: string[];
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
  /** plugin effects on a clip */
  addClipFx: (clipId: string, fxId: string, params?: ClipFx["params"]) => void;
  updateClipFx: (clipId: string, index: number, patch: ClipFx["params"], key?: string) => void;
  removeClipFx: (clipId: string, index: number) => void;
  toggleClipFx: (clipId: string, index: number) => void;
  copySelection: () => void;
  cutSelection: () => void;
  paste: () => void;
  /** copy the selected clip's look/sound settings (not the clip itself) */
  copyAttrs: () => void;
  /** opens the "paste attributes" picker for the selected clips */
  openPasteAttrs: () => void;
  /** writes the chosen attribute groups of the copied clip onto every selected clip */
  pasteAttrs: (groups: AttrGroup[]) => void;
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
  /**
   * Puts a transition on the cut in front of clip `bId`; without it, on the cut nearest the playhead
   * (the selected clip's track first, then the main track).
   */
  applyTransition: (type: TransitionType, bId?: string) => void;
  updateTransition: (bId: string, patch: Partial<ClipTransition>, key?: string) => void;
  removeTransition: (bId: string) => void;
  selectTransition: (bId: string | null) => void;
  addText: () => void;
  /** Adds a full-frame adjustment layer at the playhead (colour settings apply to everything below it). */
  addAdjustment: () => void;
  /**
   * Adds a filter block: an adjustment-layer clip carrying the filter, which grades everything below it for its length.
   * Without options it spans the selected clips (or 5 s at the playhead); `start` / `duration` / `trackId` place it.
   */
  addFilterBlock: (filterId: string, opts?: { start?: number; duration?: number; trackId?: string }) => void;
  /** Sets (or swaps) the filter carried by one clip, keeping its strength. */
  applyFilter: (filterId: string, clipId: string) => void;
  setFilterIntensity: (clipId: string, intensity: number, undoKey?: string) => void;
  removeFilter: (clipId: string) => void;
  /**
   * Changes the playback speed of a video / audio clip (and of the audio extracted from it). The source range
   * stays the same, so the clip gets shorter or longer on the timeline.
   */
  setSpeed: (id: string, patch: Partial<ClipSpeed>, key?: string) => void;
  /** Inserts a 3 s still of the frame under the playhead and pushes the rest of the track back. */
  freezeFrame: () => void;
  addSubtitles: (cues: Cue[]) => void;
  addSubtitleClips: (
    entries: ResolvedSubtitleClip[],
    placement: { trackMode: "new" | "existing" | "byStyle"; trackId: string; trackName: string },
  ) => void;
  /** Groups the selected clips into one compound clip (Alt+G). */
  makeCompound: () => void;
  /** Turns the selected compound clip(s) back into separate clips (Alt+Shift+G). */
  breakCompound: () => void;
  splitAtPlayhead: () => void;
  splitAt: (clipId: string, t: number) => void;
  deleteSelected: () => void;
  rippleDelete: (side: "left" | "right") => void;
  detachAudio: (clipId: string) => void;
  updateClip: (id: string, patch: Partial<Clip>, key?: string) => void;
  updateTransform: (id: string, patch: Partial<Transform>, key?: string) => void;
  /** Edits the clip's mask (creates it from `base` when the clip has none); animated fields get a keyframe. */
  updateMask: (id: string, patch: Partial<ClipMask>, key?: string) => void;
  /** colour settings; keyframed sliders get a key at the playhead instead of a new static value */
  updateColor: (id: string, patch: Partial<ClipColor>, key?: string) => void;
  /** removes all colour settings, including their keyframes */
  resetColor: (id: string) => void;
  /** Removes the mask and its keyframes. */
  removeMask: (id: string) => void;
  updateAudio: (id: string, patch: Partial<Clip["audio"]>, key?: string) => void;
  updateText: (id: string, patch: Partial<TextProps>, key?: string) => void;
  /** Timeline volume line: static volume (dB) of a clip without volume keyframes. */
  setVolume: (clipId: string, db: number, key?: string) => void;
  /** Adds a volume keyframe at clip-local time `u` (value of the curve there unless given); returns its id. */
  addVolumeKey: (clipId: string, u: number, db?: number) => string | null;
  /** Moves a volume keyframe (time stays when `u` is omitted), kept between its neighbours. */
  moveVolumeKey: (clipId: string, keyId: string, u: number | undefined, db: number, key?: string) => void;
  /** Removes a volume keyframe; the last one leaves its value as the static volume. */
  removeVolumeKey: (clipId: string, keyId: string) => void;
  /** ◇ button: add a keyframe at the playhead with the current value, or remove the one there. */
  toggleKeyframe: (clipId: string, props: KfProp[]) => void;
  /** Sets the easing of the segment at the playhead (or of a specific keyframe). */
  setKeyEase: (clipId: string, prop: KfProp, ease: Ease, bezier?: [number, number, number, number], keyId?: string) => void;
  clearKeyframes: (clipId: string, prop: KfProp) => void;
  /** Jump to the previous/next keyframe of a clip (one property, or any). */
  gotoKeyframe: (clipId: string, dir: -1 | 1, prop?: KfProp) => void;
  /** eyedropper active: the next click on the preview picks the chroma-key colour of this clip */
  colorPick: { clipId: string } | null;
  /** show draggable handles for the selected clip's mask on the preview */
  maskEdit: boolean;
  /** Bezier graph editor target */
  graphEdit: { clipId: string; prop: KfProp; keyId: string } | null;
  /** Copies a text clip's style (not its content) and Y position to every other text clip on its track. */
  applyTextStyleToTrack: (clipId: string) => void;
  updateTrack: (id: string, patch: Partial<Pick<Track, "hidden" | "muted" | "locked" | "name">>) => void;
  addTrack: (kind: TrackKind) => void;
  removeTrack: (id: string) => void;
  removeMedia: (id: string) => void;
  /** creates a resource-panel folder and returns its id */
  addBin: (name: string) => string;
  renameBin: (id: string, name: string) => void;
  /** deletes a folder; its media move back to the top level */
  removeBin: (id: string) => void;
  /** moves media into a folder (undefined = top level) */
  moveMedia: (ids: string[], bin: string | undefined) => void;
  /** points a media item at a different file (undoable; marks it online again) */
  relinkMedia: (id: string, patch: Partial<MediaItem>) => void;
  /** Updates cached media info (filmstrips) in the project and all history snapshots, without an undo step. */
  patchMediaQuiet: (id: string, patch: Partial<MediaItem>) => void;

  loadProject: (p: Project, path: string | null) => void;
  newProject: () => void;
  markSaved: (path: string | null) => void;
}

export type Store = EditorState & EditorActions;

const initialProject = createProject();

/** Writes `value` as a keyframed property's static value (used when its last keyframe goes away). Mutates the clip. */
function setStaticProp(c: Clip, prop: KfProp, value: number) {
  if (prop === "volumeDb") c.audio.volumeDb = value;
  else if (isMaskProp(prop)) {
    if (c.mask) (c.mask as unknown as Record<string, number>)[MASK_FIELD[prop]] = value;
  } else if (isColorProp(prop)) {
    c.color = { ...DEFAULT_COLOR, ...c.color, [colorKeyOf(prop)]: value };
  } else (c.transform as unknown as Record<string, number>)[prop] = value;
}

export const useStore = create<Store>()((set, get) => ({
  view: "home",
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
  selectedTransId: null,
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
  magnet: settings().magnetDefault,
  snap: settings().snapDefault,
  previewZoom: "fit",
  fonts: [],
  ffmpegVersion: null,
  ffmpegStatus: null,
  hwEncoders: null,
  toast: null,
  mediaDrag: null,
  exportOpen: false,
  attrClip: null,
  pasteAttrsOpen: false,
  recording: null,
  prefsOpen: false,
  prefsTab: "general",
  subtitleImport: null,
  proxyMode: localStorage.getItem("ez-proxy-mode") !== "off",
  proxyBusy: [],

  edit: (recipe, key) => {
    const s = get();
    const now = performance.now();
    const coalesce = key != null && key === s.lastKey && now - s.lastKeyAt < COALESCE_MS;
    const next = produce(s.project, (draft) => {
      recipe(draft);
      if (s.magnet) packMain(draft);
      pruneTransitions(draft);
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
  select: (id) => set({ selectedClipId: id, selectedIds: id ? [id] : [], selectedTransId: null }),
  toggleSelect: (id) => {
    const s = get();
    const has = s.selectedIds.includes(id);
    const ids = has ? s.selectedIds.filter((x) => x !== id) : [...s.selectedIds, id];
    set({ selectedIds: ids, selectedClipId: has ? (ids[ids.length - 1] ?? null) : id, selectedTransId: null });
  },
  selectIds: (ids) => set({ selectedIds: ids, selectedClipId: ids[ids.length - 1] ?? null, selectedTransId: null }),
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
    get().notify(_t("미리보기 축(호버 스크러빙) {0}", on ? _t("켜짐") : _t("꺼짐")));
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
    s.notify(_t("클립 {0}개를 복사했습니다", clips.length));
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
  copyAttrs: () => {
    const s = get();
    const c = s.project.clips.find((x) => x.id === s.selectedClipId);
    if (!c) return s.notify(_t("속성을 복사할 클립을 선택하세요"), "error");
    const snap = snapshotAttrs(c);
    set({ attrClip: snap });
    s.notify(_t("속성을 복사했습니다 ({0}개 항목) — Ctrl+Alt+V로 붙여넣기", Object.keys(snap.groups).length));
  },
  openPasteAttrs: () => {
    const s = get();
    const targets = s.project.clips.filter((c) => s.selectedIds.includes(c.id));
    if (!s.attrClip) return s.notify(_t("먼저 클립을 선택하고 속성을 복사하세요 (Ctrl+Alt+C)"), "error");
    if (!targets.length) return s.notify(_t("속성을 붙여넣을 클립을 선택하세요"), "error");
    if (!pasteableGroups(s.attrClip, targets).length) return s.notify(_t("선택한 클립에 붙여넣을 수 있는 속성이 없습니다"), "error");
    set({ pasteAttrsOpen: true });
  },
  pasteAttrs: (groups) => {
    const s = get();
    const ids = editableSelection(s);
    const snap = s.attrClip;
    set({ pasteAttrsOpen: false });
    if (!snap || !ids.length || !groups.length) return;
    let n = 0;
    s.edit((p) => {
      for (const c of p.clips) if (ids.includes(c.id) && applyAttrs(c, snap, groups)) n++;
    });
    s.notify(n ? _t("클립 {0}개에 속성을 붙여넣었습니다", n) : _t("붙여넣을 수 있는 속성이 없었습니다"), n ? "info" : "error");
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
      s.notify(_t("오디오를 분리했습니다"));
      return;
    }
    s.edit((p) => {
      p.clips = p.clips.filter((x) => x.linkedVideoId !== video.id);
      const v = p.clips.find((x) => x.id === video.id);
      if (v) v.audioDetached = false;
    });
    s.select(video.id);
    s.notify(_t("오디오를 원래 클립으로 복원했습니다"));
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
    if (first) s.notify(_t("볼륨 {0} dB", first.audio.volumeDb.toFixed(1)));
  },
  setZoom: (z) => set({ zoom: Math.min(600, Math.max(4, z)) }),
  setTool: (t) => set({ tool: t }),
  toggleMagnet: () => {
    const on = !get().magnet;
    set({ magnet: on });
    if (on) get().edit(() => {}, "magnet");
  },
  toggleSnap: () => set({ snap: !get().snap }),
  addClipFx: (clipId, fxId, params) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      if (!c) return;
      const def = effectById(fxId);
      c.fx = [...(c.fx ?? []), { id: fxId, params: { ...(def ? defaultParams(def) : {}), ...params } }];
    }),
  updateClipFx: (clipId, index, patch, key) =>
    get().edit((p) => {
      const fx = p.clips.find((x) => x.id === clipId)?.fx?.[index];
      if (fx) Object.assign(fx.params, patch);
    }, key),
  removeClipFx: (clipId, index) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      if (!c?.fx) return;
      c.fx.splice(index, 1);
      if (!c.fx.length) delete c.fx;
    }),
  toggleClipFx: (clipId, index) =>
    get().edit((p) => {
      const fx = p.clips.find((x) => x.id === clipId)?.fx?.[index];
      if (fx) fx.off = !fx.off;
    }),
  setPreviewZoom: (z) => set({ previewZoom: z }),
  setAspect: (a) =>
    get().edit((p) => {
      p.aspect = a;
      const size = aspectSize(a);
      p.width = size.width;
      p.height = size.height;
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
      const dur = m.kind === "image" ? settings().imageSec : Math.max(1 / p.fps, m.duration);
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

  applyTransition: (type, bId) => {
    const s = get();
    const p0 = s.project;
    let b = bId ? p0.clips.find((c) => c.id === bId) : undefined;
    if (!b) {
      const sel = p0.clips.find((c) => c.id === s.selectedClipId);
      const main = p0.tracks.find((t) => t.kind === "main");
      let cuts = [
        ...(sel && sel.type !== "audio" ? trackCuts(p0, sel.trackId) : []),
        ...(main && main.id !== sel?.trackId ? trackCuts(p0, main.id) : []),
      ];
      // nothing there: any unlocked video/overlay track
      if (!cuts.length) {
        cuts = p0.tracks.filter((t) => t.kind !== "audio" && !t.locked).flatMap((t) => trackCuts(p0, t.id));
      }
      // a cut on the selected clip's own edges wins; otherwise the one closest to the playhead
      const own = sel && cuts.find((x) => x.b.id === sel.id || x.a.id === sel.id);
      const near = [...cuts].sort((x, y) => Math.abs(x.t - s.playhead) - Math.abs(y.t - s.playhead))[0];
      b = (own ?? near)?.b;
    }
    const a = b && prevAdjacent(p0, b);
    if (!b || !a) {
      s.notify(_t("전환을 넣을 컷이 없습니다. 같은 트랙에서 맞붙은 두 클립 사이에 놓으세요"), "error");
      return;
    }
    const track = p0.tracks.find((t) => t.id === b!.trackId);
    if (track?.locked) {
      s.notify(_t("잠긴 트랙입니다"), "error");
      return;
    }
    const id = b.id;
    const dur = Math.min(b.transIn?.duration ?? settings().transSec, maxTransitionDur(a, b));
    s.edit((p) => {
      const c = p.clips.find((x) => x.id === id);
      if (c) c.transIn = { type, duration: dur };
    });
    set({ selectedTransId: id, selectedClipId: null, selectedIds: [] });
  },
  updateTransition: (bId, patch, key) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === bId);
      if (c?.transIn) Object.assign(c.transIn, patch);
    }, key),
  removeTransition: (bId) => {
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === bId);
      if (c) delete c.transIn;
    });
    if (get().selectedTransId === bId) set({ selectedTransId: null });
  },
  selectTransition: (bId) => set({ selectedTransId: bId, selectedClipId: null, selectedIds: [] }),

  addText: () => {
    const s = get();
    let createdId: string | null = null;
    s.edit((p) => {
      const t = snapFrame(s.playhead, p.fps);
      const track = findFreeTrack(p, "overlay", t, settings().textSec);
      const c = newClip("text", track.id, t, settings().textSec);
      c.text = defaultText(pickFont(s.fonts));
      c.name = _t("텍스트");
      p.clips.push(c);
      createdId = c.id;
    });
    if (createdId) get().select(createdId);
  },

  addAdjustment: () => {
    const s = get();
    let createdId: string | null = null;
    s.edit((p) => {
      const t = snapFrame(s.playhead, p.fps);
      const track = findFreeTrack(p, "overlay", t, DEFAULT_ADJUSTMENT_DURATION);
      const c = newClip("adjustment", track.id, t, DEFAULT_ADJUSTMENT_DURATION);
      c.color = { ...DEFAULT_COLOR };
      c.name = _t("조정 레이어");
      p.clips.push(c);
      createdId = c.id;
    });
    if (createdId) get().select(createdId);
  },

  addFilterBlock: (filterId, opts) => {
    const s = get();
    const def = FILTER_BY_ID.get(filterId);
    if (!def) return;
    let createdId: string | null = null;
    s.edit((p) => {
      let start = opts?.start;
      let dur = opts?.duration;
      if (start === undefined && dur === undefined) {
        // cover the selected picture clips, when there are any
        const sel = p.clips.filter((c) => s.selectedIds.includes(c.id) && c.type !== "audio");
        if (sel.length) {
          start = Math.min(...sel.map((c) => c.start));
          dur = Math.max(...sel.map((c) => c.start + c.duration)) - start;
        }
      }
      start = snapFrame(Math.max(0, start ?? s.playhead), p.fps);
      dur = Math.max(1 / p.fps, dur ?? DEFAULT_ADJUSTMENT_DURATION);
      const wanted = opts?.trackId ? p.tracks.find((t) => t.id === opts.trackId) : undefined;
      const track =
        wanted && wanted.kind === "overlay" && !wanted.locked && !overlaps(p, wanted.id, start, dur)
          ? wanted
          : findFreeTrack(p, "overlay", start, dur);
      const c = newClip("adjustment", track.id, start, dur);
      c.name = def.name;
      c.filter = { id: filterId, intensity: 100 };
      p.clips.push(c);
      createdId = c.id;
    });
    if (createdId) get().select(createdId);
  },

  applyFilter: (filterId, clipId) => {
    const s = get();
    const c0 = s.project.clips.find((c) => c.id === clipId);
    if (!FILTER_BY_ID.has(filterId) || !c0) return;
    if (!takesColor(c0)) {
      s.notify(_t("이 클립에는 필터를 적용할 수 없습니다"), "error");
      return;
    }
    if (s.project.tracks.find((t) => t.id === c0.trackId)?.locked) {
      s.notify(_t("잠긴 트랙의 클립입니다"), "error");
      return;
    }
    s.edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      // keep the strength when the filter is swapped
      if (c) c.filter = { id: filterId, intensity: c.filter?.intensity ?? 100 };
    });
  },

  setFilterIntensity: (clipId, intensity, undoKey) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      if (c?.filter) c.filter = { ...c.filter, intensity: Math.min(100, Math.max(0, Math.round(intensity))) };
    }, undoKey),

  removeFilter: (clipId) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      if (c) delete c.filter;
    }),

  setSpeed: (id, patch, key) =>
    get().edit((p) => {
      const c0 = p.clips.find((x) => x.id === id);
      if (!c0 || (c0.type !== "video" && c0.type !== "audio")) return;
      // a video clip and the audio extracted from it share one speed
      const vid = c0.type === "video" ? c0.id : c0.linkedVideoId;
      const group = p.clips.filter((x) => x.id === c0.id || (!!vid && (x.id === vid || x.linkedVideoId === vid)));
      for (const c of group) {
        if (isFreeze(c) || (c.type !== "video" && c.type !== "audio")) continue;
        const oldRate = speedOf(c);
        const next: ClipSpeed = {
          rate: oldRate,
          keepPitch: c.speed?.keepPitch ?? true,
          reverse: c.speed?.reverse ?? false,
          curve: c.speed?.curve,
          ...patch,
        };
        next.rate = Math.min(100, Math.max(0.1, next.rate));
        // exact (not frame-snapped): rounding on every slider step would let the source range drift
        let nd = Math.max(1 / p.fps, Math.round(((c.duration * oldRate) / next.rate) * 10000) / 10000);
        const track = p.tracks.find((t) => t.id === c.trackId);
        if (nd > c.duration && track?.kind !== "main") {
          // outside the main track a longer clip must not run into the next one
          const nextStart = Math.min(
            Infinity,
            ...p.clips.filter((o) => o.trackId === c.trackId && o.id !== c.id && o.start >= clipEnd(c) - 1e-4).map((o) => o.start),
          );
          nd = Math.max(1 / p.fps, Math.min(nd, nextStart - c.start));
        }
        c.duration = nd;
        c.audio.fadeIn = Math.min(c.audio.fadeIn, nd);
        c.audio.fadeOut = Math.min(c.audio.fadeOut, nd);
        if (!next.curve?.length) delete next.curve;
        c.speed = next.rate === 1 && !next.reverse && next.keepPitch && !next.curve ? undefined : next;
      }
    }, key),

  freezeFrame: () => {
    const s = get();
    const p0 = s.project;
    const t = snapFrame(s.playhead, p0.fps);
    const under = (c: Clip) =>
      c.type === "video" &&
      !c.disabled &&
      t > c.start + 1e-4 &&
      t < clipEnd(c) - 1e-4 &&
      !p0.tracks.find((x) => x.id === c.trackId)?.locked;
    const sel = p0.clips.find((c) => c.id === s.selectedClipId);
    const main = p0.tracks.find((x) => x.kind === "main");
    const target =
      sel && under(sel) ? sel : (p0.clips.find((c) => under(c) && c.trackId === main?.id) ?? p0.clips.find(under));
    if (!target) {
      s.notify(_t("재생 헤드 아래에 동영상 클립이 없습니다"), "error");
      return;
    }
    if (isFreeze(target)) {
      s.notify(_t("이미 정지 프레임입니다"), "error");
      return;
    }
    const m = getMedia(p0, target.mediaId);
    if (!m) return;
    const srcT = Math.min(Math.max(0, sourceTime(target, t - target.start)), Math.max(0, m.duration - 1 / p0.fps));
    let createdId: string | null = null;
    s.edit((p) => {
      if (!splitClip(p, target.id, t)) return;
      // extracted audio is cut at the same point so it stays in step with the picture
      const linked = p.clips.filter(
        (a) => a.type === "audio" && a.linkedVideoId === target.id && t > a.start + 1e-4 && t < clipEnd(a) - 1e-4,
      );
      for (const a of linked) splitClip(p, a.id, t);
      const tracks = new Set([target.trackId, ...linked.map((a) => a.trackId)]);
      for (const o of p.clips) if (tracks.has(o.trackId) && o.start >= t - 1e-4) o.start += FREEZE_DURATION;
      const f = newClip("video", target.trackId, t, FREEZE_DURATION, target.mediaId);
      f.in = srcT;
      f.speed = { rate: 0, keepPitch: true };
      f.audioDetached = true;
      f.name = _t("{0} (정지)", target.name ?? m.name);
      f.transform = { ...target.transform };
      if (target.blend) f.blend = target.blend;
      if (target.chroma) f.chroma = { ...target.chroma };
      if (target.color) f.color = { ...target.color, lut: target.color.lut && { ...target.color.lut } };
      if (target.filter) f.filter = { ...target.filter };
      p.clips.push(f);
      createdId = f.id;
    });
    if (createdId) get().select(createdId);
  },

  addSubtitles: (cues) => {
    const s = get();
    if (!cues.length) return;
    s.edit((p) => {
      const track = addTrack(p, "overlay");
      track.name = _t("자막");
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

  addSubtitleClips: (entries, placement) => {
    const s = get();
    if (!entries.length) return;
    s.edit((p) => {
      const groupTracks = new Map<string, Track>();
      const resolveTrack = (group?: string) => {
        if (placement.trackMode === "existing") {
          const existing = p.tracks.find((t) => t.id === placement.trackId && t.kind === "overlay" && !t.locked);
          if (existing) return existing;
        }
        const key = placement.trackMode === "byStyle" ? (group || _t("기본")) : "__single__";
        let t = groupTracks.get(key);
        if (!t) {
          t = addTrack(p, "overlay");
          t.name = placement.trackMode === "byStyle" ? `${placement.trackName || _t("자막")} · ${key}` : placement.trackName || _t("자막");
          groupTracks.set(key, t);
        }
        return t;
      };
      for (const entry of entries) {
        const track = resolveTrack(entry.trackGroup);
        const start = snapFrame(entry.start, p.fps);
        const dur = Math.max(1 / p.fps, snapFrame(entry.start + entry.duration, p.fps) - start);
        const c = newClip("text", track.id, start, dur);
        c.text = { ...entry.text };
        c.transform.x = entry.x;
        c.transform.y = entry.y;
        c.transform.anchorX = entry.anchorX;
        c.transform.anchorY = entry.anchorY;
        c.name = entry.name;
        p.clips.push(c);
      }
    });
  },

  makeCompound: () => {
    const s = get();
    const ids = editableSelection(s);
    if (!ids.length) return s.notify(_t("컴파운드 클립으로 묶을 클립을 선택하세요"), "error");
    let created: string | null = null;
    s.edit((p) => {
      created = buildCompound(p, ids);
    });
    if (!created) return;
    get().select(created);
    s.notify(ids.length === 1 ? _t("클립을 컴파운드 클립으로 만들었습니다") : _t("클립 {0}개를 컴파운드 클립으로 묶었습니다 — Alt+Shift+G로 해제", ids.length));
  },

  breakCompound: () => {
    const s = get();
    const ids = editableSelection(s).filter((id) => s.project.clips.find((c) => c.id === id)?.type === "compound");
    if (!ids.length) return s.notify(_t("해제할 컴파운드 클립을 선택하세요"), "error");
    const restored: string[] = [];
    s.edit((p) => {
      for (const id of ids) restored.push(...breakCompound(p, id));
    });
    if (restored.length) get().selectIds(restored);
    s.notify(_t("컴파운드 클립을 해제했습니다 (클립 {0}개)", restored.length));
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
    if (s.selectedTransId) return s.removeTransition(s.selectedTransId);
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
      if (c.speed) a.speed = { ...c.speed };
      a.audio = { ...c.audio };
      a.name = _t("{0} (오디오)", m.name);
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
  updateMask: (id, patch, key) => {
    const u = get().playhead;
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === id);
      if (!c) return;
      c.mask ??= defaultMask(p, c);
      const local = snapFrame(u - c.start, p.fps);
      const byField = Object.fromEntries(Object.entries(MASK_FIELD).map(([k, f]) => [f, k])) as Record<string, KfProp>;
      for (const [f, v] of Object.entries(patch)) {
        const prop = byField[f];
        if (prop && typeof v === "number" && writeProp(c, prop, v, local, p.fps)) continue;
        (c.mask as unknown as Record<string, unknown>)[f] = v;
      }
    }, key);
  },
  updateColor: (id, patch, key) => {
    const u = get().playhead;
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === id);
      if (!c) return;
      const local = snapFrame(u - c.start, p.fps);
      c.color = { ...DEFAULT_COLOR, ...c.color };
      for (const [k, v] of Object.entries(patch)) {
        if (typeof v === "number" && COLOR_KF_PROPS.includes(colorProp(k as ColorKfKey)) && writeProp(c, colorProp(k as ColorKfKey), v, local, p.fps)) continue;
        (c.color as unknown as Record<string, unknown>)[k] = v;
      }
    }, key);
  },
  resetColor: (id) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === id);
      if (!c) return;
      delete c.color;
      for (const prop of COLOR_KF_PROPS) delete c.keyframes?.[prop];
      if (c.keyframes && !Object.keys(c.keyframes).length) delete c.keyframes;
    }),
  removeMask: (id) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === id);
      if (!c) return;
      delete c.mask;
      for (const prop of Object.keys(MASK_FIELD) as KfProp[]) delete c.keyframes?.[prop];
    }),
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
  setVolume: (clipId, db, key) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      if (c) c.audio.volumeDb = clampDb(db);
    }, key),
  addVolumeKey: (clipId, u, db) => {
    let id: string | null = null;
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      if (!c) return;
      const t = Math.min(c.duration, Math.max(0, snapFrame(u, p.fps)));
      const v = clampDb(db ?? propAt(c, "volumeDb", t));
      c.keyframes ??= {};
      const ks = (c.keyframes.volumeDb ??= []);
      const near = ks.find((k) => Math.abs(k.t - t) < 0.5 / p.fps);
      if (near) {
        id = near.id;
        return;
      }
      const prev = [...ks].sort((a, b) => a.t - b.t).filter((k) => k.t < t).pop();
      const k = newKey(t, v, prev?.ease === "hold" ? "linear" : (prev?.ease ?? "linear"));
      ks.push(k);
      id = k.id;
    });
    return id;
  },
  moveVolumeKey: (clipId, keyId, u, db, key) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      const ks = c?.keyframes?.volumeDb;
      if (!c || !ks) return;
      const sorted = [...ks].sort((a, b) => a.t - b.t);
      const i = sorted.findIndex((k) => k.id === keyId);
      if (i < 0) return;
      const k = ks.find((x) => x.id === keyId)!;
      if (u != null) {
        const lo = i > 0 ? sorted[i - 1].t + 1 / p.fps : 0;
        const hi = i < sorted.length - 1 ? sorted[i + 1].t - 1 / p.fps : c.duration;
        k.t = Math.min(Math.max(snapFrame(u, p.fps), lo), Math.max(lo, hi));
      }
      k.v = clampDb(db);
    }, key),
  removeVolumeKey: (clipId, keyId) =>
    get().edit((p) => {
      const c = p.clips.find((x) => x.id === clipId);
      const ks = c?.keyframes?.volumeDb;
      if (!c || !ks) return;
      const i = ks.findIndex((k) => k.id === keyId);
      if (i < 0) return;
      const value = ks[i].v;
      ks.splice(i, 1);
      if (!ks.length) {
        delete c.keyframes!.volumeDb;
        c.audio.volumeDb = value;
      }
    }),
  graphEdit: null,
  colorPick: null,
  maskEdit: true,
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
          setStaticProp(c, prop, value);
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
      setStaticProp(c, prop, value);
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
    if (count) get().notify(_t("텍스트 {0}개에 스타일을 적용했습니다", count));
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
      p.clips = dropMediaClips(p.clips, id);
    });
    set(keepExisting(get(), get().project));
  },

  addBin: (name) => {
    const id = uid("b_");
    get().edit((p) => {
      (p.bins ??= []).push({ id, name: name.trim() || _t("새 폴더") });
    });
    return id;
  },
  renameBin: (id, name) => {
    const n = name.trim();
    if (!n) return;
    get().edit((p) => {
      const b = p.bins?.find((x) => x.id === id);
      if (b) b.name = n;
    });
  },
  removeBin: (id) =>
    get().edit((p) => {
      p.bins = (p.bins ?? []).filter((b) => b.id !== id);
      for (const m of p.media) if (m.bin === id) delete m.bin;
    }),
  moveMedia: (ids, bin) =>
    get().edit((p) => {
      for (const m of p.media) if (ids.includes(m.id)) bin ? (m.bin = bin) : delete m.bin;
    }),
  relinkMedia: (id, patch) =>
    get().edit((p) => {
      const m = p.media.find((x) => x.id === id);
      if (m) Object.assign(m, patch, { offline: false });
    }),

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
      selectedTransId: null,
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
function keepExisting(
  s: EditorState,
  p: Project,
): Pick<EditorState, "selectedIds" | "selectedClipId" | "selectedTransId"> {
  const ids = s.selectedIds.filter((id) => p.clips.some((c) => c.id === id));
  const trans = s.selectedTransId && p.clips.some((c) => c.id === s.selectedTransId && c.transIn) ? s.selectedTransId : null;
  return {
    selectedIds: ids,
    selectedClipId: ids.includes(s.selectedClipId ?? "") ? s.selectedClipId : (ids[ids.length - 1] ?? null),
    selectedTransId: trans,
  };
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
