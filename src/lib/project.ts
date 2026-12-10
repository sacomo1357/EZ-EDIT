import type {
  AspectPreset,
  AudioProps,
  Clip,
  ClipType,
  MediaItem,
  Project,
  SpeedPoint,
  TextProps,
  Track,
  TrackKind,
  Transform,
} from "../types";
import { snapFrame, uid } from "./time";
import { current, isDraft } from "immer";
import { shiftKeyframes, truncateKeyframes } from "./keyframes";
import { splitAnim } from "./animation";
import { settings } from "./settings";
import { _t } from "./i18n";

export const ASPECTS: Record<AspectPreset, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
};

export const DEFAULT_IMAGE_DURATION = 5;
export const DEFAULT_TEXT_DURATION = 3;

/** Pixel size of a project with this aspect; the short side comes from Preferences (1080p or 4K). */
export function aspectSize(a: AspectPreset): { width: number; height: number } {
  const short = settings().newRes;
  const long = Math.round((short * 16) / 9 / 2) * 2;
  if (a === "16:9") return { width: long, height: short };
  if (a === "9:16") return { width: short, height: long };
  return { width: short, height: short };
}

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
  text: _t("텍스트를 입력하세요"),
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
  letterSpacing: 0,
  curve: 0,
});

/** Style fields shared when applying one text clip's look to others (content and box size excluded). */
export const TEXT_STYLE_KEYS = [
  "fontFamily", "fontSize", "color", "align", "bold", "italic", "strokeColor", "strokeWidth",
  "bgEnabled", "bgColor", "bgOpacity", "bgPadding", "bgRadius",
  "shadowEnabled", "shadowColor", "shadowOpacity", "shadowAngle", "shadowDistance", "shadowBlur",
  "letterSpacing", "curve",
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
    name: _t("새 프로젝트"),
    aspect,
    ...aspectSize(aspect),
    fps: settings().newFps,
    media: [],
    tracks: [createTrack("main", _t("메인")), createTrack("audio", _t("오디오 1"))],
    clips: [],
  };
}

export const clipEnd = (c: Clip) => c.start + c.duration;

export function projectDuration(p: Project) {
  return p.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
}

export function trackAccepts(kind: TrackKind, type: ClipType) {
  if (kind === "audio") return type === "audio";
  if (kind === "main") return type === "video" || type === "image" || type === "compound";
  return type === "video" || type === "image" || type === "text" || type === "adjustment" || type === "compound";
}

/** Clips that play a window [in, in + length] of something longer (a media file, or a compound's content). */
export const hasSourceRange = (c: Clip) => c.type === "video" || c.type === "audio" || c.type === "compound";

/** Length of a compound clip's content (its last inner clip's end), seconds. */
export function contentLength(c: Clip) {
  return (c.compound?.clips ?? []).reduce((m, x) => Math.max(m, x.start + x.duration), 0);
}

/* ---------- speed ---------- */

/** Playback rate of a clip: 1 = normal, 0 = freeze frame. */
export const speedOf = (c: Clip) => c.speed?.rate ?? 1;
export const isReverse = (c: Clip) => !!c.speed?.reverse && speedOf(c) > 0;
export const isFreeze = (c: Clip) => !!c.speed && c.speed.rate === 0;
/** True when the clip does not simply play its source 1:1 forward. */
export const hasSpeed = (c: Clip) => !!c.speed && (c.speed.rate !== 1 || !!c.speed.reverse || hasCurve(c));
/** Length of the source range the clip plays, seconds. */
export const srcSpan = (c: Clip) => c.duration * speedOf(c);
/** True when the clip has a speed ramp. */
export const hasCurve = (c: Clip) => !!c.speed?.curve && c.speed.curve.length >= 2 && speedOf(c) > 0;

/** Relative speed at x (0..1) of a piecewise-linear ramp; flat before the first / after the last point. */
export function curveValue(pts: SpeedPoint[], x: number) {
  if (x <= pts[0].x) return pts[0].v;
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i].x) {
      const a = pts[i - 1];
      const b = pts[i];
      return b.x === a.x ? b.v : a.v + ((b.v - a.v) * (x - a.x)) / (b.x - a.x);
    }
  }
  return pts[pts.length - 1].v;
}

/** ∫ of the ramp from 0 to x (x in 0..1). */
function curveArea(pts: SpeedPoint[], x: number) {
  let area = 0;
  let px = 0;
  let pv = pts[0].v;
  const advance = (nx: number, nv: number) => {
    area += ((pv + nv) / 2) * (nx - px);
    px = nx;
    pv = nv;
  };
  for (const p of pts) {
    if (p.x <= px) continue;
    if (p.x >= x) break;
    advance(p.x, p.v);
  }
  if (x > px) advance(x, curveValue(pts, x));
  return area;
}

/**
 * Fraction (0..1) of the clip's source window that has played at fraction x of its length. Beyond 0..1
 * (transition handles) it continues at the edge speed, so it stays monotonic and continuous.
 */
export function warp(pts: SpeedPoint[], x: number) {
  const total = curveArea(pts, 1);
  if (x < 0) return (x * pts[0].v) / total;
  if (x > 1) return 1 + ((x - 1) * pts[pts.length - 1].v) / total;
  return curveArea(pts, x) / total;
}

/** Average of the ramp (what the speed tab's "배속" means). */
export const curveMean = (pts: SpeedPoint[]) => curveArea(pts, 1);

/** The part [a, b] of a ramp as a ramp of its own (x re-based to 0..1). */
export function cropCurve(pts: SpeedPoint[], a: number, b: number): SpeedPoint[] {
  const out: SpeedPoint[] = [{ x: 0, v: curveValue(pts, a) }];
  for (const p of pts) if (p.x > a + 1e-6 && p.x < b - 1e-6) out.push({ x: (p.x - a) / (b - a), v: p.v });
  out.push({ x: 1, v: curveValue(pts, b) });
  return out;
}

/**
 * Source time shown at clip-local time u. The clip plays the window [in, in + srcSpan]: forward from `in`,
 * or backwards from its end when reversed. Linear (unless ramped), so it also holds for transition handles
 * outside [0, duration].
 */
export function sourceTime(c: Clip, u: number) {
  const r = speedOf(c);
  if (r === 0) return c.in;
  if (hasCurve(c)) {
    const w = warp(c.speed!.curve!, u / c.duration);
    return isReverse(c) ? c.in + srcSpan(c) * (1 - w) : c.in + srcSpan(c) * w;
  }
  return isReverse(c) ? c.in + (c.duration - u) * r : c.in + u * r;
}

/** How far (timeline seconds) the left edge may still move earlier before it runs out of source. */
export function maxLeftExtend(p: Project, c: Clip) {
  const r = speedOf(c);
  if (r === 0) return Infinity;
  if (!isReverse(c)) return c.in / r;
  const m = getMedia(p, c.mediaId);
  return m ? Math.max(0, m.duration - (c.in + c.duration * r)) / r : Infinity;
}

/** Source in-point after the left edge moved by `delta` timeline seconds (positive = shortened). */
export function inAfterLeftTrim(c: Clip, delta: number) {
  return speedOf(c) === 0 || isReverse(c) ? c.in : c.in + delta * speedOf(c);
}

/** Source in-point after the clip's length became `nd` by moving its right edge. */
export function inAfterRightTrim(c: Clip, nd: number) {
  return isReverse(c) ? c.in + (c.duration - nd) * speedOf(c) : c.in;
}

export function clipTypeForMedia(m: MediaItem): ClipType {
  return m.kind;
}

export function getMedia(p: Project, id?: string) {
  return id ? p.media.find((m) => m.id === id) : undefined;
}

/** Longest the clip may become given its source in-point (Infinity for stills/text). */
export function maxClipDuration(p: Project, c: Clip) {
  if (c.type === "image" || c.type === "text" || c.type === "adjustment") return Infinity;
  // a compound can't run past the end of what it contains
  if (c.type === "compound") return Math.max(1 / p.fps, contentLength(c) - c.in);
  const r = speedOf(c);
  if (r === 0) return Infinity;
  const m = getMedia(p, c.mediaId);
  if (!m) return Infinity;
  // reversed: growing the right edge walks the window down towards the start of the source
  return isReverse(c) ? c.duration + c.in / r : Math.max(0, m.duration - c.in) / r;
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
  const t = createTrack(kind, kind === "audio" ? _t("오디오 {0}", count) : _t("오버레이 {0}", count));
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
  const rightDur = c.duration - leftDur;
  const r = speedOf(c);
  const curve = (c.type === "video" || c.type === "audio") && hasCurve(c) ? c.speed!.curve! : null;
  if (!hasSourceRange(c)) right.in = 0;
  else if (curve) {
    // a speed ramp: each half takes the part of the window the ramp has played by the cut, and the matching part of the ramp
    const f = leftDur / c.duration;
    const wf = warp(curve, f);
    const span = srcSpan(c);
    const rev = isReverse(c);
    const lc = cropCurve(curve, 0, f);
    const rc = cropCurve(curve, f, 1);
    right.in = rev ? c.in : c.in + span * wf;
    c.in = rev ? c.in + span * (1 - wf) : c.in;
    c.speed = { ...c.speed!, rate: (span * wf) / leftDur, curve: lc };
    right.speed = { ...right.speed!, rate: (span * (1 - wf)) / rightDur, curve: rc };
  } else if (r === 0) right.in = c.in;
  else if (isReverse(c)) {
    // reversed: the earlier half of the timeline plays the later part of the source window
    right.in = c.in;
    c.in = c.in + rightDur * r;
  } else right.in = c.in + leftDur * r;
  right.duration = rightDur;
  c.duration = leftDur;
  // fades belong to the outer edges
  right.audio.fadeIn = 0;
  c.audio.fadeOut = 0;
  // keyframes: both halves keep the animation exactly as it played before the cut
  shiftKeyframes(right, leftDur);
  truncateKeyframes(c, leftDur);
  splitAnim(c, right);
  // a transition belongs to the cut in front of the original clip, i.e. to the left piece
  delete right.transIn;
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
    if (hasSourceRange(c)) c.in = inAfterLeftTrim(c, removed);
    c.duration -= removed;
    c.audio.fadeIn = Math.min(c.audio.fadeIn, c.duration);
    shiftKeyframes(c, removed);
  } else {
    if (hasSourceRange(c)) c.in = inAfterRightTrim(c, c.duration - removed);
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
