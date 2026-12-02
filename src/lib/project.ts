import type {
  AspectPreset,
  AudioProps,
  Clip,
  ClipType,
  MediaItem,
  Project,
  TextProps,
  Track,
  TrackKind,
  Transform,
} from "../types";
import { snapFrame, uid } from "./time";
import { current, isDraft } from "immer";
import { shiftKeyframes, truncateKeyframes } from "./keyframes";
import { splitAnim } from "./animation";

export const ASPECTS: Record<AspectPreset, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
};

export const DEFAULT_IMAGE_DURATION = 5;
export const DEFAULT_TEXT_DURATION = 3;

export const defaultTransform = (): Transform => ({
  x: 0,
  y: 0,
  scale: 1,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  anchorX: 0.5,
  anchorY: 0.5,
  opacity: 1,
});

export const defaultAudio = (): AudioProps => ({ volumeDb: 0, fadeIn: 0, fadeOut: 0 });

export const defaultText = (font = "Malgun Gothic"): TextProps => ({
  text: "텍스트를 입력하세요",
  fontFamily: font,
  fontSize: 96,
  color: "#ffffff",
  align: "center",
  bold: true,
  italic: false,
  strokeColor: "#000000",
  strokeWidth: 0,
  bgEnabled: false,
  bgColor: "#000000",
  bgOpacity: 0.6,
  bgPadding: 24,
  bgRadius: 16,
  shadowEnabled: false,
  shadowColor: "#000000",
  shadowOpacity: 0.6,
  shadowAngle: 45,
  shadowDistance: 6,
  shadowBlur: 8,
});

/** Style fields shared when applying one text clip's look to others (content and box size excluded). */
export const TEXT_STYLE_KEYS = [
  "fontFamily", "fontSize", "color", "align", "bold", "italic", "strokeColor", "strokeWidth",
  "bgEnabled", "bgColor", "bgOpacity", "bgPadding", "bgRadius",
  "shadowEnabled", "shadowColor", "shadowOpacity", "shadowAngle", "shadowDistance", "shadowBlur",
] as const;

export const subtitleText = (text: string, font = "Malgun Gothic"): TextProps => ({
  ...defaultText(font),
  text,
  fontSize: 64,
  strokeColor: "#000000",
  strokeWidth: 6,
});

export function createTrack(kind: TrackKind, name: string): Track {
  return { id: uid("t_"), kind, name, hidden: false, muted: false, locked: false };
}

export function createProject(aspect: AspectPreset = "16:9"): Project {
  return {
    version: 1,
    name: "새 프로젝트",
    aspect,
    ...ASPECTS[aspect],
    fps: 30,
    media: [],
    tracks: [createTrack("main", "메인"), createTrack("audio", "오디오 1")],
    clips: [],
  };
}

export const clipEnd = (c: Clip) => c.start + c.duration;

export function projectDuration(p: Project) {
  return p.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
}

export function trackAccepts(kind: TrackKind, type: ClipType) {
  if (kind === "audio") return type === "audio";
  if (kind === "main") return type === "video" || type === "image";
  return type === "video" || type === "image" || type === "text";
}

export function clipTypeForMedia(m: MediaItem): ClipType {
  return m.kind;
}

export function getMedia(p: Project, id?: string) {
  return id ? p.media.find((m) => m.id === id) : undefined;
}

/** Longest the clip may become given its source in-point (Infinity for stills/text). */
export function maxClipDuration(p: Project, c: Clip) {
  if (c.type === "image" || c.type === "text") return Infinity;
  const m = getMedia(p, c.mediaId);
  return m ? Math.max(0, m.duration - c.in) : Infinity;
}

export function overlaps(p: Project, trackId: string, start: number, dur: number, exclude: string[] = []) {
  const eps = 1e-4;
  return p.clips.some(
    (c) =>
      c.trackId === trackId &&
      !exclude.includes(c.id) &&
      start < clipEnd(c) - eps &&
      start + dur > c.start + eps,
  );
}

/**
 * Inserts a new track. Display order is: main, overlays (each new one below the previous),
 * then audio tracks at the bottom.
 */
export function addTrack(p: Project, kind: TrackKind): Track {
  const count = p.tracks.filter((t) => t.kind === kind).length + 1;
  const t = createTrack(kind, kind === "audio" ? `오디오 ${count}` : `오버레이 ${count}`);
  if (kind === "audio") p.tracks.push(t);
  else {
    const firstAudio = p.tracks.findIndex((x) => x.kind === "audio");
    p.tracks.splice(firstAudio < 0 ? p.tracks.length : firstAudio, 0, t);
  }
  return t;
}

/**
 * Projects saved before overlays moved below main listed them above it, topmost layer first.
 * Reorders to main → overlays (lowest layer first) → audio so stacking is unchanged.
 */
export function normalizeTrackOrder(p: Project) {
  const mainIdx = p.tracks.findIndex((t) => t.kind === "main");
  const overlays = p.tracks.filter((t) => t.kind === "overlay");
  const legacy = p.tracks.findIndex((t) => t.kind === "overlay") < mainIdx;
  p.tracks = [
    ...p.tracks.filter((t) => t.kind === "main"),
    ...(legacy ? overlays.reverse() : overlays),
    ...p.tracks.filter((t) => t.kind === "audio"),
  ];
}

/** Finds a track of the given kind with room at [start, start+dur), creating one if needed. */
export function findFreeTrack(p: Project, kind: TrackKind, start: number, dur: number): Track {
  const candidates = p.tracks.filter((t) => t.kind === kind && !t.locked);
  // display order already runs outward from main for both overlays and audio
  const free = candidates.find((t) => !overlaps(p, t.id, start, dur));
  return free ?? addTrack(p, kind);
}

/** Main-track magnet: clips are laid end to end starting at 0, in their current order. */
export function packMain(p: Project) {
  const main = p.tracks.find((t) => t.kind === "main");
  if (!main) return;
  const clips = p.clips.filter((c) => c.trackId === main.id).sort((a, b) => a.start - b.start);
  let t = 0;
  for (const c of clips) {
    c.start = snapFrame(t, p.fps);
    t = c.start + c.duration;
  }
}

/** Splits clip at absolute timeline time t. Returns the id of the right-hand piece. */
export function splitClip(p: Project, clipId: string, t: number): string | null {
  const c = p.clips.find((x) => x.id === clipId);
  if (!c) return null;
  const min = 1 / p.fps;
  if (t <= c.start + min / 2 || t >= clipEnd(c) - min / 2) return null;
  const leftDur = t - c.start;
  // c may be an immer draft (Proxy), which structuredClone rejects
  const right: Clip = structuredClone(isDraft(c) ? current(c) : c);
  right.id = uid("c_");
  right.start = t;
  right.in = c.type === "video" || c.type === "audio" ? c.in + leftDur : 0;
  right.duration = c.duration - leftDur;
  c.duration = leftDur;
  // fades belong to the outer edges
  right.audio.fadeIn = 0;
  c.audio.fadeOut = 0;
  // keyframes: both halves keep the animation exactly as it played before the cut
  shiftKeyframes(right, leftDur);
  truncateKeyframes(c, leftDur);
  splitAnim(c, right);
  p.clips.push(right);
  return right.id;
}

/** Removes part of a clip and pulls everything after it on the same track left. */
export function rippleTrim(p: Project, clipId: string, t: number, side: "left" | "right") {
  const c = p.clips.find((x) => x.id === clipId);
  if (!c || t <= c.start || t >= clipEnd(c)) return false;
  const removed = side === "left" ? t - c.start : clipEnd(c) - t;
  const oldEnd = clipEnd(c);
  if (side === "left") {
    if (c.type === "video" || c.type === "audio") c.in += removed;
    c.duration -= removed;
    c.audio.fadeIn = Math.min(c.audio.fadeIn, c.duration);
    shiftKeyframes(c, removed);
  } else {
    c.duration -= removed;
    c.audio.fadeOut = Math.min(c.audio.fadeOut, c.duration);
  }
  for (const o of p.clips) {
    if (o.trackId === c.trackId && o.id !== c.id && o.start >= oldEnd - 1e-4) o.start -= removed;
  }
  return true;
}

export function newClip(type: ClipType, trackId: string, start: number, duration: number, mediaId?: string): Clip {
  return {
    id: uid("c_"),
    trackId,
    type,
    mediaId,
    start,
    in: 0,
    duration,
    transform: defaultTransform(),
    audio: defaultAudio(),
  };
}

/** Base size of a visual clip in project pixels at scale 1 (media is fitted inside the canvas). */
export function baseSize(p: Project, c: Clip, textSize?: { w: number; h: number }) {
  if (c.type === "text") return textSize ?? { w: 400, h: 120 };
  const m = getMedia(p, c.mediaId);
  if (!m || !m.width || !m.height) return { w: p.width, h: p.height };
  const k = Math.min(p.width / m.width, p.height / m.height);
  return { w: m.width * k, h: m.height * k };
}

/** Effective horizontal / vertical scale of a clip. */
export function axisScale(tr: Transform) {
  return { sx: tr.scale * (tr.scaleX ?? 1), sy: tr.scale * (tr.scaleY ?? 1) };
}

/** Track order used for compositing, bottom layer first: main, then overlays top-to-bottom as listed. */
export function visualLayers(p: Project) {
  return p.tracks.filter((t) => t.kind !== "audio");
}
