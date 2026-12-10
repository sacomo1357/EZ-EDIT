import type { BlendMode, Clip, ClipChroma, ClipMask, ClipMotionBlur, MaskShape, Project } from "../types";
import { blitFx, glState, renderFx } from "./fxGL";
import { colorAt, colorParams, hasColor, peekLut } from "./color";
import { gradeLut } from "./grade";
import { drawText, layoutText } from "./text";
import { propAt } from "./keyframes";
import { baseSize } from "./project";
import { _t } from "./i18n";

/* ---------- blend modes ---------- */

export const BLEND_MODES: BlendMode[] = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "add",
  "softlight",
  "hardlight",
  "difference",
];

export const BLEND_LABEL: Record<BlendMode, string> = {
  normal: _t("일반"),
  multiply: _t("곱하기 (Multiply)"),
  screen: _t("스크린 (Screen)"),
  overlay: _t("오버레이 (Overlay)"),
  darken: _t("어둡게 (Darken)"),
  lighten: _t("밝게 (Lighten)"),
  add: _t("더하기 (Add)"),
  softlight: _t("소프트 라이트"),
  hardlight: _t("하드 라이트"),
  difference: _t("차이 (Difference)"),
};

/** Canvas 2D composite operation for each blend mode. */
export const CANVAS_BLEND: Record<BlendMode, GlobalCompositeOperation> = {
  normal: "source-over",
  multiply: "multiply",
  screen: "screen",
  overlay: "overlay",
  darken: "darken",
  lighten: "lighten",
  add: "lighter",
  softlight: "soft-light",
  hardlight: "hard-light",
  difference: "difference",
};

/** ffmpeg `blend` filter mode for each blend mode. */
export const FFMPEG_BLEND: Record<Exclude<BlendMode, "normal">, string> = {
  multiply: "multiply",
  screen: "screen",
  overlay: "overlay",
  darken: "darken",
  lighten: "lighten",
  add: "addition",
  softlight: "softlight",
  hardlight: "hardlight",
  difference: "difference",
};

export function blendOf(c: Clip): BlendMode {
  return c.blend ?? "normal";
}

/* ---------- motion blur ---------- */

export const DEFAULT_MOTION_BLUR: ClipMotionBlur = { enabled: true, shutterAngle: 180, blend: 50 };

export interface MotionBlurSpec {
  angle: number;
  blend: number;
  frames: number;
  weights: number[];
}

/** Computes temporal frame-blending tap weights from shutter angle (0..360°) and blend strength (0..100%). */
export function motionBlurSpec(c: Clip): MotionBlurSpec | null {
  const mb = c.motionBlur;
  if (!mb?.enabled || c.type === "audio" || c.type === "adjustment") return null;
  const angle = Math.max(0, Math.min(360, mb.shutterAngle ?? 180));
  const blend = Math.max(0, Math.min(100, mb.blend ?? 50));
  if (angle <= 0 || blend <= 0) return null;
  const frames = Math.max(2, Math.min(7, 1 + Math.round((angle / 360) * 6)));
  const strength = blend / 100;
  const weights: number[] = [];
  for (let i = 0; i < frames; i++) {
    if (i === frames - 1) weights.push(1);
    else weights.push(Math.max(0.01, Math.round(((i + 1) / frames) * strength * 1000) / 1000));
  }
  return { angle, blend, frames, weights };
}

/* ---------- mask ---------- */

export const MASK_SHAPES: MaskShape[] = ["split", "mirror", "circle", "rect"];

export const MASK_LABEL: Record<MaskShape, string> = {
  split: _t("분할"),
  mirror: _t("미러"),
  circle: _t("원형"),
  rect: _t("사각형"),
};

/** A fresh mask sized to about half of the clip's box. */
export function defaultMask(p: Project, c: Clip, shape: MaskShape = "circle"): ClipMask {
  const { w, h } = clipBox(p, c);
  return {
    shape,
    x: 0,
    y: 0,
    w: Math.round(w * 0.5),
    h: Math.round(h * 0.5),
    rotation: 0,
    feather: 0,
    round: 0,
    invert: false,
  };
}

/** The clip's own box in project px. */
export function clipBox(p: Project, c: Clip) {
  if (c.type === "text" && c.text) return layoutText(c.text);
  return baseSize(p, c);
}

/** Mask parameters at clip-local time u (keyframes applied), or null when the clip has no mask. */
export function maskAt(c: Clip, u: number): ClipMask | null {
  const m = c.mask;
  if (!m) return null;
  if (!c.keyframes) return m;
  return {
    ...m,
    x: propAt(c, "maskX", u),
    y: propAt(c, "maskY", u),
    w: propAt(c, "maskW", u),
    h: propAt(c, "maskH", u),
    rotation: propAt(c, "maskRot", u),
    feather: Math.max(0, propAt(c, "maskFeather", u)),
  };
}

/* ---------- chroma key ---------- */

export const DEFAULT_CHROMA: ClipChroma = { enabled: true, color: "#00ff00", strength: 30, shadow: 0 };

/** Key-colour distance below which a pixel is fully removed ("similarity") and the soft edge width. */
export function chromaParams(ch: ClipChroma) {
  return { similarity: 0.02 + (Math.max(0, Math.min(100, ch.strength)) / 100) * 0.4, blend: 0.08 };
}

/**
 * Despill: the key colour's strongest channel (green for a green screen) is pulled down to the average of
 * the other two wherever it sticks out, by `amount` (0..1). Same maths in the shader, the CPU fallback and
 * the export. Null when despill is off.
 */
export function despillSpec(ch: ClipChroma): { channel: 0 | 1 | 2; amount: number } | null {
  const amount = Math.max(0, Math.min(1, (ch.despill ?? 0) / 100));
  if (amount <= 0) return null;
  const [r, g, b] = hexToRgb(ch.color);
  const channel = r >= g && r >= b ? 0 : g >= b ? 1 : 2;
  return { channel, amount };
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const v = m ? parseInt(m[1], 16) : 0x00ff00;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function chromaCbCr(r: number, g: number, b: number): [number, number] {
  return [128 + (-0.168736 * r - 0.331264 * g + 0.5 * b), 128 + (0.5 * r - 0.418688 * g - 0.081312 * b)];
}

export function lumaOf(r: number, g: number, b: number) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

export function hasChroma(c: Clip) {
  return !!c.chroma?.enabled && c.type !== "text" && c.type !== "audio";
}

export function hasEffects(c: Clip) {
  return !!c.mask || hasChroma(c) || (hasColor(c) && c.type !== "adjustment");
}

/* ---------- preview rendering ---------- */

/** Longest side of the scratch layer used for masked clips (keeps per-frame pixel work bounded). */
const FX_MAX = 1280;
/** Chroma keying runs per pixel on the CPU, so its layer is smaller. */
const FX_MAX_CHROMA = 640;
/** Layers keyed / graded by the shader keep nearly full resolution. */
const FX_MAX_GPU = 2048;

let maskCv: HTMLCanvasElement | null = null;
/** set once the webview refuses to hand out pixels of a video (cross-origin); chroma is then skipped in the preview */
export const fxState = {
  chromaBlocked: false,
  /** colour picker is open: the preview shows the unkeyed picture so the key colour can be picked from it */
  picking: false,
};

/** Last rendered layer of each clip: reused while neither the source frame nor the effect settings changed. */
const layerCache = new Map<string, { key: string; cv: HTMLCanvasElement }>();
const CACHE_LIMIT = 24;

function maskScratch(w: number, h: number) {
  const c = maskCv ?? (maskCv = document.createElement("canvas"));
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  } else {
    c.getContext("2d")!.clearRect(0, 0, w, h);
  }
  return c;
}

/** Identifies the picture currently in `src` (null: unknown, so the layer is never reused). */
function frameStamp(c: Clip, src: CanvasImageSource | null): string | null {
  if (c.type === "text") return JSON.stringify(c.text);
  if (typeof HTMLVideoElement !== "undefined" && src instanceof HTMLVideoElement) return `v${src.currentTime}`;
  if (typeof HTMLImageElement !== "undefined" && src instanceof HTMLImageElement) return `i${src.currentSrc}`;
  // the engine's "last frame" copies carry the time they were taken at, so a stalled seek isn't re-keyed every frame
  if (typeof HTMLCanvasElement !== "undefined" && src instanceof HTMLCanvasElement && src.dataset.t) return `c${src.dataset.t}`;
  return null;
}

/**
 * Draws a clip's picture with chroma key and mask applied and returns the canvas holding it
 * (the caller draws it back into the w×h box).
 */
export function renderFxLayer(
  c: Clip,
  u: number,
  w: number,
  h: number,
  src: CanvasImageSource | null,
): HTMLCanvasElement {
  const chromaOn = hasChroma(c) && !!src && !fxState.chromaBlocked && !fxState.picking;
  // colour correction only runs on the GPU; without WebGL the preview shows the ungraded picture
  const colorOn = hasColor(c) && !!src && !glState.failed;
  const col = colorOn ? colorAt(c, u) : null;
  const seed = col && (col.grain ?? 0) > 0 ? Math.floor(u * 24) : 0;
  const lutSpec = col?.lut;
  const lutData = lutSpec ? peekLut(lutSpec.path) : null;
  const lutUse = lutSpec && lutData ? { key: lutSpec.path, data: lutData, intensity: lutSpec.intensity / 100 } : null;
  // the GPU path can afford the full layer size; only the CPU fallback needs the smaller one
  const cap = glState.failed ? (chromaOn ? FX_MAX_CHROMA : FX_MAX) : chromaOn || colorOn ? FX_MAX_GPU : FX_MAX;
  const k = Math.min(1, cap / Math.max(w, h, 1));
  const pw = Math.max(1, Math.round(w * k));
  const ph = Math.max(1, Math.round(h * k));
  const m = maskAt(c, u);

  const stamp = frameStamp(c, src);
  const key =
    stamp == null
      ? ""
      : `${pw}x${ph}|${stamp}|${chromaOn ? JSON.stringify(c.chroma) : "-"}|${col ? JSON.stringify(col) + (lutUse ? "L" : "l") + seed : "-"}|${m ? JSON.stringify(m) : "-"}`;
  let entry = layerCache.get(c.id);
  if (!entry) {
    if (layerCache.size >= CACHE_LIMIT) layerCache.delete(layerCache.keys().next().value as string);
    entry = { key: "", cv: document.createElement("canvas") };
    layerCache.set(c.id, entry);
  }
  const cv = entry.cv;
  if (key && entry.key === key && cv.width === pw && cv.height === ph) return cv;

  if (cv.width !== pw || cv.height !== ph) {
    cv.width = pw;
    cv.height = ph;
  }
  // a CPU-backed canvas only pays off for the getImageData fallback; otherwise keep the layer on the GPU
  const ctx = cv.getContext("2d", { willReadFrequently: glState.failed })!;
  ctx.clearRect(0, 0, pw, ph);

  let keyed = false;
  if ((chromaOn || colorOn) && src) {
    const ch = chromaOn ? c.chroma! : null;
    const [kr, kg, kb] = ch ? hexToRgb(ch.color) : [0, 0, 0];
    const fx = renderFx(src, pw, ph, {
      chroma: ch && {
        key: [kr / 255, kg / 255, kb / 255],
        similarity: chromaParams(ch).similarity,
        blend: chromaParams(ch).blend,
        shadow: Math.max(0, Math.min(1, ch.shadow / 100)),
        despill: despillSpec(ch),
      },
      color: col ? colorParams(col) : null,
      lut: lutUse,
      grade: col ? gradeLut(col) : null,
      seed,
    });
    if (fx) {
      blitFx(ctx, fx, pw, ph);
      keyed = true;
    }
  }
  if (!keyed) {
    ctx.save();
    ctx.scale(k, k);
    if (c.type === "text" && c.text) drawText(ctx, c.text);
    else if (src) {
      try {
        ctx.drawImage(src, 0, 0, w, h);
      } catch {
        /* source not ready */
      }
    }
    ctx.restore();
    if (chromaOn) {
      try {
        applyChroma(ctx, pw, ph, c.chroma!);
      } catch {
        fxState.chromaBlocked = true;
      }
    }
  }
  if (m) {
    const mc = maskScratch(pw, ph);
    drawMask(mc.getContext("2d")!, m, w, h, k);
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(mc, 0, 0);
    ctx.globalCompositeOperation = "source-over";
  }
  entry.key = key;
  return cv;
}

/** Same maths as the export: chroma distance in CbCr, soft edge, optional shadow retention. */
function applyChroma(ctx: CanvasRenderingContext2D, w: number, h: number, ch: ClipChroma) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const [kr, kg, kb] = hexToRgb(ch.color);
  const [kcb, kcr] = chromaCbCr(kr, kg, kb);
  const ky = Math.max(1, lumaOf(kr, kg, kb));
  const { similarity: sim, blend } = chromaParams(ch);
  const shadow = Math.max(0, Math.min(1, ch.shadow / 100));
  const inv = 1 / (2 * 255 * 255);
  const lo2 = sim * sim;
  const hi = sim + blend;
  const hi2 = hi * hi;
  // hot loop: no allocations, no calls. Pixels far from the key colour stay untouched (the common case)
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const du = 128 + (-0.168736 * r - 0.331264 * g + 0.5 * b) - kcb;
    const dv = 128 + (0.5 * r - 0.418688 * g - 0.081312 * b) - kcr;
    const d2 = (du * du + dv * dv) * inv;
    if (d2 >= hi2) continue;
    const ak = d2 <= lo2 ? 0 : (Math.sqrt(d2) - sim) / blend;
    if (shadow <= 0) {
      if (ak <= 0) d[i + 3] = 0;
      else d[i + 3] *= ak;
      continue;
    }
    // shaded screen keeps the key hue but is darker: bring that darkness back as black
    const shade = Math.min(1, Math.max(0, 1 - (0.299 * r + 0.587 * g + 0.114 * b) / ky));
    const a = ak + (1 - ak) * shadow * shade * (1 - ak);
    const scale = a > 1e-4 ? ak / a : 0;
    d[i] = r * scale;
    d[i + 1] = g * scale;
    d[i + 2] = b * scale;
    d[i + 3] *= a;
  }
  const ds = despillSpec(ch);
  if (ds) {
    const k = ds.channel;
    const o1 = (k + 1) % 3;
    const o2 = (k + 2) % 3;
    for (let i = 0; i < d.length; i += 4) {
      const spill = d[i + k] - (d[i + o1] + d[i + o2]) / 2;
      if (spill > 0) d[i + k] -= spill * ds.amount;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** Fills the mask canvas: opaque where the clip stays visible, soft at the edge. */
function drawMask(ctx: CanvasRenderingContext2D, m: ClipMask, w: number, h: number, k: number) {
  const feather = Math.max(0, m.feather);
  ctx.save();
  ctx.scale(k, k);
  // canvas blur radii are in layer pixels, not box units
  const blur = feather > 1 ? feather * 0.3 * k : 0;
  const shape = () => {
    ctx.save();
    ctx.translate(w / 2 + m.x, h / 2 + m.y);
    ctx.rotate((m.rotation * Math.PI) / 180);
    const hw = Math.max(0.5, m.w / 2);
    const hh = Math.max(0.5, m.h / 2);
    const big = Math.max(w, h) * 4 + Math.abs(m.x) + Math.abs(m.y);
    ctx.beginPath();
    if (m.shape === "circle") ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
    else if (m.shape === "rect") ctx.roundRect(-hw, -hh, hw * 2, hh * 2, Math.min(hw, hh) * Math.max(0, Math.min(1, m.round)));
    else if (m.shape === "mirror") ctx.rect(-big, -hh, big * 2, hh * 2);
    else ctx.rect(-big, -big, big * 2, big); // split: the side above the line stays
    ctx.fill();
    ctx.restore();
  };
  ctx.fillStyle = "#fff";
  if (m.invert) {
    ctx.fillRect(-w, -h, w * 3, h * 3);
    ctx.globalCompositeOperation = "destination-out";
  }
  ctx.filter = blur ? `blur(${blur}px)` : "none";
  shape();
  ctx.restore();
}
