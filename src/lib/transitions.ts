import type { Clip, Project, Transform, TransitionType } from "../types";
import { animatedTransform, type AnimDelta, type AnimField, NO_DELTA } from "./animation";
import { _t } from "./i18n";

/**
 * Transitions between two clips that touch on the same track (A ends exactly where B starts).
 * The transition is stored on B (`transIn`) and is centred on the cut: over [cut - d/2, cut + d/2]
 * A keeps showing past its end and B shows before its start, while each side gets a delta
 * (offset / scale / opacity multipliers, plus an optional wipe mask) driven by progress q = 0..1.
 */

export const TRANSITION_TYPES: TransitionType[] = [
  "dissolve",
  "dipBlack",
  "slideL",
  "slideR",
  "slideU",
  "slideD",
  "zoomIn",
  "zoomOut",
  "wipeR",
  "wipeL",
];

export const TRANSITION_LABEL: Record<TransitionType, string> = {
  dissolve: _t("크로스 디졸브"),
  dipBlack: _t("딥 투 블랙"),
  slideL: _t("슬라이드 ←"),
  slideR: _t("슬라이드 →"),
  slideU: _t("슬라이드 ↑"),
  slideD: _t("슬라이드 ↓"),
  zoomIn: _t("줌 인"),
  zoomOut: _t("줌 아웃"),
  wipeR: _t("와이프 →"),
  wipeL: _t("와이프 ←"),
};

export const DEFAULT_TRANSITION_DUR = 0.8;
export const MIN_TRANSITION_DUR = 0.1;
const EPS = 1e-3;

/** Wipe mask in the clip's own box: the part of the width that is shown. */
export interface Wipe {
  dir: "r" | "l";
  /** 0..1 revealed fraction */
  q: number;
}

export interface TransDelta extends AnimDelta {
  wipe?: Wipe;
}

/** One side of an effective (valid, clamped) transition on a clip. */
export interface TransSide {
  type: TransitionType;
  /** effective duration */
  d: number;
  /** timeline time of the cut */
  cut: number;
}

export interface ClipTrans {
  /** transition into this clip (this clip is B) */
  in?: TransSide;
  /** transition out of this clip (this clip is A) */
  out?: TransSide;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeInOut = (q: number) => (q < 0.5 ? 4 * q * q * q : 1 - (-2 * q + 2) ** 3 / 2);

/** The enabled clip on the same track that ends exactly at c.start. */
export function prevAdjacent(p: Project, c: Clip): Clip | undefined {
  if (c.disabled) return undefined;
  return p.clips.find(
    (o) => o.id !== c.id && o.trackId === c.trackId && !o.disabled && o.type !== "audio" && Math.abs(o.start + o.duration - c.start) < EPS,
  );
}

/** Longest a transition between a and b may be: it may use at most half of either clip. */
export function maxTransitionDur(a: Clip, b: Clip) {
  return Math.max(MIN_TRANSITION_DUR, Math.min(a.duration, b.duration));
}

const cache = new WeakMap<Project, Map<string, ClipTrans>>();

/** Effective transitions of every clip in the project (cached per immutable project snapshot). */
export function transitionMap(p: Project): Map<string, ClipTrans> {
  const hit = cache.get(p);
  if (hit) return hit;
  const m = new Map<string, ClipTrans>();
  for (const b of p.clips) {
    if (!b.transIn || b.type === "audio") continue;
    const a = prevAdjacent(p, b);
    if (!a) continue;
    const d = Math.min(Math.max(MIN_TRANSITION_DUR, b.transIn.duration), a.duration, b.duration);
    if (d <= 0) continue;
    const side: TransSide = { type: b.transIn.type, d, cut: b.start };
    m.set(b.id, { ...m.get(b.id), in: side });
    m.set(a.id, { ...m.get(a.id), out: side });
  }
  cache.set(p, m);
  return m;
}

export function clipTrans(p: Project, c: Clip): ClipTrans {
  return transitionMap(p).get(c.id) ?? {};
}

/** Extra time a clip is shown before its start / after its end because of transitions. */
export function clipHandles(p: Project, c: Clip) {
  const t = clipTrans(p, c);
  return { pre: t.in ? t.in.d / 2 : 0, post: t.out ? t.out.d / 2 : 0 };
}

/** Timeline span during which the clip is drawn (its own span plus transition handles). */
export function visualSpan(p: Project, c: Clip) {
  const { pre, post } = clipHandles(p, c);
  return { from: c.start - pre, to: c.start + c.duration + post };
}

/** Delta for one side ("a" = outgoing, "b" = incoming) at progress q. Neutral at a:q=0 and b:q=1. */
export function sideDelta(type: TransitionType, side: "a" | "b", q: number, W: number, H: number): TransDelta {
  q = clamp01(q);
  const e = easeInOut(q);
  if (side === "a") {
    switch (type) {
      case "dipBlack":
        return { ...NO_DELTA, om: clamp01(1 - 2 * q) };
      case "zoomIn":
        return { ...NO_DELTA, sm: 1 + 0.25 * e };
      case "zoomOut":
        return { ...NO_DELTA, sm: 1 - 0.2 * e };
      default:
        return NO_DELTA;
    }
  }
  switch (type) {
    case "dissolve":
      return { ...NO_DELTA, om: q };
    case "dipBlack":
      return { ...NO_DELTA, om: clamp01(2 * q - 1) };
    case "slideL":
      return { ...NO_DELTA, dx: W * (1 - e) };
    case "slideR":
      return { ...NO_DELTA, dx: -W * (1 - e) };
    case "slideU":
      return { ...NO_DELTA, dy: H * (1 - e) };
    case "slideD":
      return { ...NO_DELTA, dy: -H * (1 - e) };
    case "zoomIn":
      return { ...NO_DELTA, sm: 0.8 + 0.2 * e, om: q };
    case "zoomOut":
      return { ...NO_DELTA, sm: 1.25 - 0.25 * e, om: q };
    case "wipeR":
      return { ...NO_DELTA, wipe: { dir: "r", q } };
    case "wipeL":
      return { ...NO_DELTA, wipe: { dir: "l", q } };
  }
}

const SIDE_FIELDS: Record<TransitionType, { a: AnimField[]; b: AnimField[] }> = {
  dissolve: { a: [], b: ["om"] },
  dipBlack: { a: ["om"], b: ["om"] },
  slideL: { a: [], b: ["dx"] },
  slideR: { a: [], b: ["dx"] },
  slideU: { a: [], b: ["dy"] },
  slideD: { a: [], b: ["dy"] },
  zoomIn: { a: ["sm"], b: ["sm", "om"] },
  zoomOut: { a: ["sm"], b: ["sm", "om"] },
  wipeR: { a: [], b: [] },
  wipeL: { a: [], b: [] },
};

export function isWipe(type: TransitionType) {
  return type === "wipeR" || type === "wipeL";
}

/** Whether a transition on this clip moves the given field. */
export function transAffects(p: Project, c: Clip, f: AnimField) {
  const t = clipTrans(p, c);
  return (!!t.in && SIDE_FIELDS[t.in.type].b.includes(f)) || (!!t.out && SIDE_FIELDS[t.out.type].a.includes(f));
}

/** Window of a transition side in timeline time. */
export function sideWindow(s: TransSide) {
  return { t0: s.cut - s.d / 2, t1: s.cut + s.d / 2 };
}

/** Combined transition delta of a clip at timeline time t. */
export function transDelta(p: Project, c: Clip, t: number): TransDelta {
  const tr = clipTrans(p, c);
  if (!tr.in && !tr.out) return NO_DELTA;
  const r: TransDelta = { ...NO_DELTA };
  const add = (d: TransDelta) => {
    r.dx += d.dx;
    r.dy += d.dy;
    r.sm *= d.sm;
    r.rot += d.rot;
    r.om *= d.om;
    if (d.wipe) r.wipe = d.wipe;
  };
  if (tr.in) {
    const { t0 } = sideWindow(tr.in);
    const d = sideDelta(tr.in.type, "b", (t - t0) / tr.in.d, p.width, p.height);
    // a wipe only masks while it runs; once finished the clip is whole
    if (d.wipe && d.wipe.q >= 1) delete d.wipe;
    add(d);
  }
  if (tr.out) {
    const { t0 } = sideWindow(tr.out);
    add(sideDelta(tr.out.type, "a", (t - t0) / tr.out.d, p.width, p.height));
  }
  return r;
}

/**
 * What is drawn for a clip at timeline time t: keyframes and animation presets (evaluated inside the
 * clip, held at its edges during transition handles) plus the transition delta.
 */
export function visualTransform(p: Project, c: Clip, t: number): Transform {
  const u = Math.min(c.duration, Math.max(0, t - c.start));
  const tr = animatedTransform(c, u);
  const d = transDelta(p, c, t);
  if (d === NO_DELTA) return tr;
  return {
    ...tr,
    x: tr.x + d.dx,
    y: tr.y + d.dy,
    scale: tr.scale * d.sm,
    rotation: tr.rotation + d.rot,
    opacity: tr.opacity * d.om,
  };
}

/** Cuts on a track where a transition can go: pairs of touching clips (b = the incoming clip). */
export function trackCuts(p: Project, trackId: string) {
  const out: { a: Clip; b: Clip; t: number }[] = [];
  for (const b of p.clips) {
    if (b.trackId !== trackId || b.type === "audio") continue;
    const a = prevAdjacent(p, b);
    if (a) out.push({ a, b, t: b.start });
  }
  return out;
}

/** Drops transitions whose clip no longer touches a previous clip (after moves, deletes, trims). */
export function pruneTransitions(p: Project) {
  for (const c of p.clips) {
    if (c.transIn && !p.clips.some((o) => o.id !== c.id && o.trackId === c.trackId && Math.abs(o.start + o.duration - c.start) < EPS)) {
      delete c.transIn;
    }
  }
}
