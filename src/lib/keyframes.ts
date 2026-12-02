import type { Clip, Ease, Keyframe, KfProp, Transform } from "../types";
import { uid } from "./time";

/** Properties that can be keyframed, in inspector order. */
export const KF_PROPS: KfProp[] = ["x", "y", "scale", "scaleX", "scaleY", "rotation", "opacity", "volumeDb"];

export const EASE_LABEL: Record<Exclude<Ease, "custom">, string> = {
  linear: "선형 (Linear)",
  in: "천천히 시작 (Ease In)",
  out: "천천히 끝 (Ease Out)",
  inout: "천천히 시작·끝 (Ease In-Out)",
  hold: "정지 (Hold)",
};

/** Cubic-bezier control points (CSS convention) for each preset. */
export const EASE_BEZIER: Record<Exclude<Ease, "custom" | "hold">, [number, number, number, number]> = {
  linear: [0, 0, 1, 1],
  in: [0.42, 0, 1, 1],
  out: [0, 0, 0.58, 1],
  inout: [0.42, 0, 0.58, 1],
};

export function bezierOf(k: Keyframe): [number, number, number, number] | null {
  if (k.ease === "hold") return null;
  if (k.ease === "custom" && k.bezier) return k.bezier;
  return EASE_BEZIER[k.ease === "custom" ? "linear" : k.ease];
}

/** Solves a CSS-style cubic-bezier timing curve: progress x (0..1) → eased y. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number, x: number) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x1 === y1 && x2 === y2) return x;
  const bx = (t: number) => 3 * x1 * t * (1 - t) ** 2 + 3 * x2 * t * t * (1 - t) + t ** 3;
  const by = (t: number) => 3 * y1 * t * (1 - t) ** 2 + 3 * y2 * t * t * (1 - t) + t ** 3;
  // bisection is plenty precise for 0..1 and never diverges
  let lo = 0;
  let hi = 1;
  let t = x;
  for (let i = 0; i < 30; i++) {
    t = (lo + hi) / 2;
    if (bx(t) < x) lo = t;
    else hi = t;
  }
  return by(t);
}

export function sortedKeys(c: Clip, prop: KfProp): Keyframe[] {
  const ks = c.keyframes?.[prop];
  return ks && ks.length ? [...ks].sort((a, b) => a.t - b.t) : [];
}

export function hasKeyframes(c: Clip, prop?: KfProp) {
  if (!c.keyframes) return false;
  if (prop) return (c.keyframes[prop]?.length ?? 0) > 0;
  return Object.values(c.keyframes).some((ks) => ks && ks.length > 0);
}

/** Value of a keyframed property at clip-local time u. Each keyframe's ease shapes the segment after it. */
export function evalKeys(keys: Keyframe[], u: number): number {
  if (u <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (u >= last.t) return last.v;
  let i = 0;
  while (i < keys.length - 2 && u >= keys[i + 1].t) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const span = b.t - a.t;
  if (span <= 0) return b.v;
  const bz = bezierOf(a);
  if (!bz) return a.v; // hold
  const p = cubicBezier(bz[0], bz[1], bz[2], bz[3], (u - a.t) / span);
  return a.v + (b.v - a.v) * p;
}

function baseValue(c: Clip, prop: KfProp): number {
  if (prop === "volumeDb") return c.audio.volumeDb;
  const tr = c.transform as Transform;
  return (tr[prop] as number | undefined) ?? (prop === "scaleX" || prop === "scaleY" ? 1 : 0);
}

/** Effective value of a property at clip-local time u (keyframes if any, else the static value). */
export function propAt(c: Clip, prop: KfProp, u: number) {
  const keys = sortedKeys(c, prop);
  return keys.length ? evalKeys(keys, u) : baseValue(c, prop);
}

/** The clip's transform at clip-local time u with keyframes applied. Returns the same object when nothing is keyframed. */
export function transformAt(c: Clip, u: number): Transform {
  if (!c.keyframes || !hasKeyframes(c)) return c.transform;
  const tr = { ...c.transform };
  for (const prop of ["x", "y", "scale", "scaleX", "scaleY", "rotation", "opacity"] as const) {
    if (c.keyframes[prop]?.length) tr[prop] = propAt(c, prop, u);
  }
  return tr;
}

/** Keyframe sitting on clip-local time u (within half a frame), if any. */
export function keyAt(c: Clip, prop: KfProp, u: number, fps: number) {
  return c.keyframes?.[prop]?.find((k) => Math.abs(k.t - u) < 0.5 / fps);
}

/** The keyframe whose outgoing segment contains u (used for "set easing here"). */
export function segmentKey(c: Clip, prop: KfProp, u: number, fps: number) {
  const on = keyAt(c, prop, u, fps);
  if (on) return on;
  const keys = sortedKeys(c, prop);
  let found: Keyframe | undefined;
  for (const k of keys) if (k.t <= u) found = k;
  return found && found !== keys[keys.length - 1] ? found : undefined;
}

export function newKey(t: number, v: number, ease: Ease = "linear"): Keyframe {
  return { id: uid("k_"), t, v, ease };
}

/** Sets a property value at local time u: updates/creates a keyframe when the prop is animated. Mutates the clip. */
export function writeProp(c: Clip, prop: KfProp, v: number, u: number, fps: number): boolean {
  const ks = c.keyframes?.[prop];
  if (!ks || !ks.length) return false;
  const on = ks.find((k) => Math.abs(k.t - u) < 0.5 / fps);
  if (on) on.v = v;
  else {
    // a new key inherits the easing of the segment it splits
    const prev = [...ks].sort((a, b) => a.t - b.t).filter((k) => k.t < u).pop();
    ks.push(newKey(u, v, prev?.ease === "hold" ? "linear" : (prev?.ease ?? "linear")));
  }
  return true;
}

/**
 * Re-bases keyframes after the clip's start moved by `delta` seconds into its content (left trim / split).
 * Keys that fall before the new start are dropped and replaced by one key at 0 holding the value there,
 * so the animation looks the same on screen.
 */
export function shiftKeyframes(c: Clip, delta: number) {
  if (!c.keyframes || Math.abs(delta) < 1e-9) return;
  for (const prop of Object.keys(c.keyframes) as KfProp[]) {
    const ks = c.keyframes[prop];
    if (!ks?.length) continue;
    const sorted = [...ks].sort((a, b) => a.t - b.t);
    const atStart = evalKeys(sorted, delta);
    const moved = sorted.map((k) => ({ ...k, t: k.t - delta })).filter((k) => k.t > 1e-6);
    if (delta > 0 && !moved.some((k) => Math.abs(k.t) < 1e-6)) {
      const prevEase = sorted.filter((k) => k.t <= delta).pop()?.ease ?? "linear";
      moved.unshift({ ...newKey(0, atStart, prevEase), bezier: sorted.filter((k) => k.t <= delta).pop()?.bezier });
    }
    c.keyframes[prop] = moved.length ? moved : [newKey(0, atStart)];
  }
}

/** Keeps only keyframes up to `dur`, adding a closing key at `dur` so the cut end keeps its value. */
export function truncateKeyframes(c: Clip, dur: number) {
  if (!c.keyframes) return;
  for (const prop of Object.keys(c.keyframes) as KfProp[]) {
    const ks = c.keyframes[prop];
    if (!ks?.length) continue;
    const sorted = [...ks].sort((a, b) => a.t - b.t);
    const atEnd = evalKeys(sorted, dur);
    const kept = sorted.filter((k) => k.t < dur - 1e-6);
    if (sorted.some((k) => k.t > dur + 1e-6)) kept.push(newKey(dur, atEnd));
    else kept.push(...sorted.filter((k) => Math.abs(k.t - dur) <= 1e-6));
    c.keyframes[prop] = kept;
  }
}

/** All keyframe times of a clip (any property), for timeline markers. */
export function allKeyTimes(c: Clip): number[] {
  if (!c.keyframes) return [];
  const set = new Set<number>();
  for (const ks of Object.values(c.keyframes)) for (const k of ks ?? []) set.add(Math.round(k.t * 1000) / 1000);
  return [...set].sort((a, b) => a - b);
}

/**
 * Piecewise-linear samples of a property over the clip for export expressions: exact at keyframes,
 * linear segments need only their endpoints, eased segments are subdivided.
 */
export function samplePoints(c: Clip, prop: KfProp, steps = 10): { t: number; v: number }[] {
  const keys = sortedKeys(c, prop);
  if (!keys.length) return [];
  const pts: { t: number; v: number }[] = [{ t: keys[0].t, v: keys[0].v }];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    const bz = bezierOf(a);
    if (!bz) {
      // hold: jump just before the next key
      pts.push({ t: Math.max(a.t, b.t - 1e-3), v: a.v }, { t: b.t, v: b.v });
      continue;
    }
    const linear = bz[0] === bz[1] && bz[2] === bz[3];
    const n = linear ? 1 : steps;
    for (let j = 1; j <= n; j++) {
      const t = a.t + ((b.t - a.t) * j) / n;
      pts.push({ t, v: evalKeys(keys, t) });
    }
  }
  return pts;
}
