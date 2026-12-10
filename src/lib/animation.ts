import type { AnimComboType, AnimEdgeType, Clip, ClipAnim, Transform } from "../types";
import { transformAt } from "./keyframes";
import { _t } from "./i18n";

/**
 * Animation presets (entrance / exit / combo loop) layered on top of a clip's transform and keyframes.
 * Each preset yields a delta: offsets added to position/rotation, multipliers on scale/opacity.
 * The static transform and keyframes are never changed, so presets can be swapped or removed freely.
 */

export interface AnimDelta {
  dx: number;
  dy: number;
  /** scale multiplier */
  sm: number;
  rot: number;
  /** opacity multiplier */
  om: number;
}

export const NO_DELTA: AnimDelta = { dx: 0, dy: 0, sm: 1, rot: 0, om: 1 };

/** Slide distance in project pixels. */
const SLIDE = 320;

export const EDGE_TYPES: AnimEdgeType[] = ["fade", "zoomIn", "zoomOut", "slideL", "slideR", "slideU", "slideD", "spin", "pop"];
export const COMBO_TYPES: AnimComboType[] = ["pulse", "swing", "float", "shake", "spin", "blink"];

export const EDGE_LABEL: Record<"in" | "out", Record<AnimEdgeType, string>> = {
  in: {
    fade: _t("페이드 인"),
    zoomIn: _t("확대 등장"),
    zoomOut: _t("축소 등장"),
    slideL: _t("왼쪽에서"),
    slideR: _t("오른쪽에서"),
    slideU: _t("위에서"),
    slideD: _t("아래에서"),
    spin: _t("회전 등장"),
    pop: _t("팝"),
  },
  out: {
    fade: _t("페이드 아웃"),
    zoomIn: _t("축소 퇴장"),
    zoomOut: _t("확대 퇴장"),
    slideL: _t("왼쪽으로"),
    slideR: _t("오른쪽으로"),
    slideU: _t("위로"),
    slideD: _t("아래로"),
    spin: _t("회전 퇴장"),
    pop: _t("팝"),
  },
};

export const COMBO_LABEL: Record<AnimComboType, string> = {
  pulse: _t("맥박 (확대·축소)"),
  swing: _t("흔들기 (좌우 회전)"),
  float: _t("둥실 (위아래)"),
  shake: _t("떨림"),
  spin: _t("계속 회전"),
  blink: _t("깜빡임"),
};

export const DEFAULT_EDGE_DUR = 0.5;
export const DEFAULT_COMBO_PERIOD = 1.5;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOutCubic = (p: number) => 1 - (1 - p) ** 3;
/** overshoots past 1 then settles (scale "pop") */
const easeOutBack = (p: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2;
};

/**
 * Delta of an entrance/exit at progress p (0 = fully hidden, 1 = settled).
 * Exits use the same shape played backwards, so "slideL" enters from / leaves to the left.
 */
function edgeDelta(type: AnimEdgeType, p: number): AnimDelta {
  p = clamp01(p);
  if (type === "pop") {
    return { ...NO_DELTA, sm: Math.max(0.02, easeOutBack(p)), om: clamp01(p * 4) };
  }
  const h = 1 - easeOutCubic(p); // hiddenness
  const om = 1 - h;
  switch (type) {
    case "fade":
      return { ...NO_DELTA, om };
    case "zoomIn":
      return { ...NO_DELTA, sm: 1 - 0.6 * h, om };
    case "zoomOut":
      return { ...NO_DELTA, sm: 1 + 0.6 * h, om };
    case "slideL":
      return { ...NO_DELTA, dx: -SLIDE * h, om };
    case "slideR":
      return { ...NO_DELTA, dx: SLIDE * h, om };
    case "slideU":
      return { ...NO_DELTA, dy: -SLIDE * h, om };
    case "slideD":
      return { ...NO_DELTA, dy: SLIDE * h, om };
    case "spin":
      return { ...NO_DELTA, rot: -180 * h, sm: 1 - 0.7 * h, om };
  }
}

/** Amplitudes of the combo loops; shared by the preview and the export expressions. */
export const COMBO_AMP = { pulse: 0.06, swing: 8, float: 14, shakeX: 9, shakeY: 5, blink: 0.4 };

function comboDelta(type: AnimComboType, period: number, u: number): AnimDelta {
  const ph = (2 * Math.PI * u) / Math.max(0.05, period);
  switch (type) {
    case "pulse":
      return { ...NO_DELTA, sm: 1 + COMBO_AMP.pulse * Math.sin(ph) };
    case "swing":
      return { ...NO_DELTA, rot: COMBO_AMP.swing * Math.sin(ph) };
    case "float":
      return { ...NO_DELTA, dy: COMBO_AMP.float * Math.sin(ph) };
    case "shake":
      return { ...NO_DELTA, dx: COMBO_AMP.shakeX * Math.sin(ph), dy: COMBO_AMP.shakeY * Math.sin(2 * ph) };
    case "spin":
      return { ...NO_DELTA, rot: (360 * u) / Math.max(0.05, period) };
    case "blink":
      return { ...NO_DELTA, om: 1 - COMBO_AMP.blink * (1 - Math.cos(ph)) };
  }
}

/** Effective entrance/exit lengths: both fit inside the clip (shrunk proportionally if they overlap). */
export function edgeSpans(c: Clip) {
  const a = c.anim;
  let i = a?.in ? Math.max(0, a.in.duration) : 0;
  let o = a?.out ? Math.max(0, a.out.duration) : 0;
  const dur = Math.max(0, c.duration);
  if (i + o > dur && i + o > 0) {
    const k = dur / (i + o);
    i *= k;
    o *= k;
  }
  return { inD: i, outD: o };
}

export function hasAnim(c: Clip) {
  const a = c.anim;
  return !!a && !!(a.in || a.out || a.combo);
}

/** Entrance contribution at clip-local time u (neutral once it has finished). */
export function inDelta(c: Clip, u: number): AnimDelta {
  const a = c.anim?.in;
  const { inD } = edgeSpans(c);
  if (!a || inD <= 0) return NO_DELTA;
  return edgeDelta(a.type, u / inD);
}

/** Exit contribution at clip-local time u (neutral before it starts). */
export function outDelta(c: Clip, u: number): AnimDelta {
  const a = c.anim?.out;
  const { outD } = edgeSpans(c);
  if (!a || outD <= 0) return NO_DELTA;
  return edgeDelta(a.type, (c.duration - u) / outD);
}

export function loopDelta(c: Clip, u: number): AnimDelta {
  const a = c.anim?.combo;
  return a ? comboDelta(a.type, a.period, u) : NO_DELTA;
}

function combine(...ds: AnimDelta[]): AnimDelta {
  const r = { ...NO_DELTA };
  for (const d of ds) {
    r.dx += d.dx;
    r.dy += d.dy;
    r.sm *= d.sm;
    r.rot += d.rot;
    r.om *= d.om;
  }
  return r;
}

export function animDelta(c: Clip, u: number): AnimDelta {
  if (!hasAnim(c)) return NO_DELTA;
  return combine(inDelta(c, u), outDelta(c, u), loopDelta(c, u));
}

/** What the viewer sees at clip-local time u: keyframed transform with the presets applied. */
export function animatedTransform(c: Clip, u: number): Transform {
  const tr = transformAt(c, u);
  if (!hasAnim(c)) return tr;
  const d = animDelta(c, u);
  return {
    ...tr,
    x: tr.x + d.dx,
    y: tr.y + d.dy,
    scale: tr.scale * d.sm,
    rotation: tr.rotation + d.rot,
    opacity: tr.opacity * d.om,
  };
}

export type AnimField = "dx" | "dy" | "sm" | "rot" | "om";

const EDGE_FIELDS: Record<AnimEdgeType, AnimField[]> = {
  fade: ["om"],
  zoomIn: ["sm", "om"],
  zoomOut: ["sm", "om"],
  slideL: ["dx", "om"],
  slideR: ["dx", "om"],
  slideU: ["dy", "om"],
  slideD: ["dy", "om"],
  spin: ["rot", "sm", "om"],
  pop: ["sm", "om"],
};

const COMBO_FIELDS: Record<AnimComboType, AnimField[]> = {
  pulse: ["sm"],
  swing: ["rot"],
  float: ["dy"],
  shake: ["dx", "dy"],
  spin: ["rot"],
  blink: ["om"],
};

/** Whether any preset on the clip moves this field. */
export function animAffects(c: Clip, f: AnimField) {
  const a = c.anim;
  if (!a) return false;
  const { inD, outD } = edgeSpans(c);
  return (
    (!!a.in && inD > 0 && EDGE_FIELDS[a.in.type].includes(f)) ||
    (!!a.out && outD > 0 && EDGE_FIELDS[a.out.type].includes(f)) ||
    (!!a.combo && COMBO_FIELDS[a.combo.type].includes(f))
  );
}

/** Trims presets for a clip cut in two: the left part keeps the entrance, the right part the exit. */
export function splitAnim(left: Clip, right: Clip) {
  if (!left.anim) return;
  const { in: inA, combo } = left.anim;
  const { out, combo: rCombo } = right.anim ?? {};
  left.anim = cleanAnim({ in: inA, combo });
  right.anim = cleanAnim({ out, combo: rCombo });
}

export function cleanAnim(a: ClipAnim): ClipAnim | undefined {
  const r: ClipAnim = {};
  if (a.in) r.in = a.in;
  if (a.out) r.out = a.out;
  if (a.combo) r.combo = a.combo;
  return r.in || r.out || r.combo ? r : undefined;
}
