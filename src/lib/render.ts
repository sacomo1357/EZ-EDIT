import type { Clip, Project } from "../types";
import { axisScale, baseSize, getMedia, visualLayers } from "./project";
import { drawText, layoutText } from "./text";
import { transformAt } from "./keyframes";
import { transDelta, visualSpan, visualTransform } from "./transitions";
import { CANVAS_BLEND, blendOf, hasEffects, motionBlurSpec, renderFxLayer } from "./effects";
import { colorAt, colorParams, hasColor, peekLut } from "./color";
import { gradeLut } from "./grade";
import { blitFx, renderFx } from "./fxGL";
import { innerProject, innerTime } from "./compound";
import { activeCanvasFx, guard, usePlugins } from "./plugins/registry";
import type { FxFrame } from "./plugins/registry";

export function clipSize(p: Project, c: Clip) {
  if (c.type === "text" && c.text) {
    const L = layoutText(c.text);
    return { w: L.w, h: L.h };
  }
  return baseSize(p, c);
}

/** The clip's transform at timeline time t (keyframes applied), or its static transform when t is omitted. */
export function trAt(c: Clip, t?: number) {
  return t == null ? c.transform : transformAt(c, t - c.start);
}

/** What is drawn at timeline time t: keyframes, animation presets (in/out/combo) and transitions. */
export function visualTrAt(p: Project, c: Clip, t: number) {
  return visualTransform(p, c, t);
}

/**
 * Maps clip-local box coordinates (0..w, 0..h) into project canvas coordinates at timeline time t.
 * `visual` includes animation presets (what is drawn); without it the matrix is the editable rest pose.
 */
export function clipMatrix(p: Project, c: Clip, t?: number, visual = false) {
  const { w, h } = clipSize(p, c);
  const tr = visual && t != null ? visualTrAt(p, c, t) : trAt(c, t);
  const { sx, sy } = axisScale(tr);
  return new DOMMatrix()
    .translate(p.width / 2 + tr.x, p.height / 2 + tr.y)
    .rotate(tr.rotation)
    .scale(sx, sy)
    .translate(-tr.anchorX * w, -tr.anchorY * h);
}

/**
 * Visual clips visible at time t, bottom layer first. Clips in a transition are visible over their
 * handles too; within a track they are ordered by start so the incoming clip draws over the outgoing one.
 */
export function visibleClipsAt(p: Project, t: number): Clip[] {
  const out: Clip[] = [];
  for (const track of visualLayers(p)) {
    if (track.hidden) continue;
    const row: Clip[] = [];
    for (const c of p.clips) {
      if (c.trackId !== track.id || c.disabled || c.type === "audio") continue;
      const span = visualSpan(p, c);
      if (t >= span.from && t < span.to) row.push(c);
    }
    if (row.length > 1) row.sort((a, b) => a.start - b.start);
    out.push(...row);
  }
  return out;
}

export type SourceLookup = (c: Clip) => CanvasImageSource | null;

/** Offscreen picture of each compound clip (its content composited on transparency), reused frame to frame. */
const compoundLayers = new Map<string, HTMLCanvasElement>();
const COMPOUND_CACHE = 12;

function compoundLayer(p: Project, c: Clip, t: number, source: SourceLookup): HTMLCanvasElement {
  let cv = compoundLayers.get(c.id);
  if (!cv) {
    if (compoundLayers.size >= COMPOUND_CACHE) compoundLayers.delete(compoundLayers.keys().next().value as string);
    cv = document.createElement("canvas");
    compoundLayers.set(c.id, cv);
  }
  if (cv.width !== p.width || cv.height !== p.height) {
    cv.width = p.width;
    cv.height = p.height;
  }
  drawFrame(cv.getContext("2d")!, innerProject(p, c), innerTime(c, t), source, true);
  return cv;
}

/** Scratch picture a clip's plugin effects work on (clips are drawn one after another, so one is enough). */
let fxScratch: HTMLCanvasElement | null = null;
/** Scratch canvas for temporal motion-blur accumulation (one full-canvas pass per blurred clip). */
let mbStage: HTMLCanvasElement | null = null;
/** Single-clip content snapshot used when accumulating motion blur sub-frames. */
let mbClipScratch: HTMLCanvasElement | null = null;
/** Recent rendered content frames per motion-blurred clip (for temporal video pixel blur). */
const mbHistory = new Map<string, { t: number; cv: HTMLCanvasElement }[]>();
const MB_PREVIEW_MAX = 960;

function getMbStage(w: number, h: number) {
  const cv = (mbStage ??= document.createElement("canvas"));
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  } else {
    const c = cv.getContext("2d")!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = "source-over";
    c.clearRect(0, 0, w, h);
  }
  return cv;
}

function recordMbSnapshot(clipId: string, t: number, srcCanvas: HTMLCanvasElement, keep: number, minStep: number) {
  let list = mbHistory.get(clipId);
  if (!list) {
    list = [];
    mbHistory.set(clipId, list);
  }
  const last = list[list.length - 1];
  if (last && (t < last.t - 0.5 || t - last.t > 0.8)) {
    // Scrubbing backwards or large seek: discard stale frames
    list.length = 0;
  }
  const latest = list[list.length - 1];
  if (latest && Math.abs(latest.t - t) < minStep) return;
  const scale = Math.min(1, MB_PREVIEW_MAX / Math.max(srcCanvas.width, srcCanvas.height, 1));
  const sw = Math.max(1, Math.round(srcCanvas.width * scale));
  const sh = Math.max(1, Math.round(srcCanvas.height * scale));
  const snap = list.length >= keep ? list.shift()!.cv : document.createElement("canvas");
  if (snap.width !== sw || snap.height !== sh) {
    snap.width = sw;
    snap.height = sh;
  }
  const sc = snap.getContext("2d")!;
  sc.setTransform(1, 0, 0, 1, 0, 0);
  sc.clearRect(0, 0, sw, sh);
  sc.drawImage(srcCanvas, 0, 0, sw, sh);
  list.push({ t, cv: snap });
}

function renderClipBox(
  ctx: CanvasRenderingContext2D,
  p: Project,
  c: Clip,
  t: number,
  w: number,
  h: number,
  src: CanvasImageSource | null,
  pluginFx: ReturnType<typeof activeCanvasFx>,
) {
  if (pluginFx) {
    drawWithPluginFx(ctx, p, c, t, w, h, src, pluginFx);
  } else if (hasEffects(c)) {
    ctx.drawImage(renderFxLayer(c, t - c.start, w, h, src), 0, 0, w, h);
  } else if (c.type === "text" && c.text) {
    drawText(ctx, c.text);
  } else if (src) {
    try {
      ctx.drawImage(src, 0, 0, w, h);
    } catch {
      /* source not ready */
    }
  } else if (getMedia(p, c.mediaId)?.offline) {
    ctx.fillStyle = "#7f1d1d";
    ctx.fillRect(0, 0, w, h);
  }
}

/** Draws the clip's own picture into a scratch canvas, lets its plugin effects change it, and puts it on `ctx`. */
function drawWithPluginFx(
  ctx: CanvasRenderingContext2D,
  p: Project,
  c: Clip,
  t: number,
  w: number,
  h: number,
  src: CanvasImageSource | null,
  fxs: NonNullable<ReturnType<typeof activeCanvasFx>>,
) {
  const cv = (fxScratch ??= document.createElement("canvas"));
  const cw = Math.max(1, Math.round(w));
  const ch = Math.max(1, Math.round(h));
  if (cv.width !== cw || cv.height !== ch) {
    cv.width = cw;
    cv.height = ch;
  }
  const lc = cv.getContext("2d")!;
  lc.setTransform(1, 0, 0, 1, 0, 0);
  lc.globalAlpha = 1;
  lc.globalCompositeOperation = "source-over";
  lc.filter = "none";
  lc.clearRect(0, 0, cw, ch);
  if (hasEffects(c)) lc.drawImage(renderFxLayer(c, t - c.start, w, h, src), 0, 0, cw, ch);
  else if (c.type === "text" && c.text) drawText(lc, c.text);
  else if (src) {
    try {
      lc.drawImage(src, 0, 0, cw, ch);
    } catch {
      /* source not ready */
    }
  }
  const frame: FxFrame = {
    width: cw,
    height: ch,
    time: t - c.start,
    timelineTime: t,
    fps: p.fps,
    frame: Math.round((t - c.start) * p.fps),
    clip: c,
    project: p,
  };
  for (const { fx, def } of fxs) {
    guard(def.pluginId, `effect:${def.id}`, () => {
      lc.save();
      try {
        def.canvas!(lc, frame, fx.params);
      } finally {
        lc.restore();
      }
    });
  }
  ctx.drawImage(cv, 0, 0, w, h);
}

/** Plugin hooks that draw on the whole preview frame (before = under the clips, after = over them). */
function runDrawHooks(phase: "before" | "after", ctx: CanvasRenderingContext2D, p: Project, t: number) {
  const hooks = usePlugins.getState().drawHooks;
  for (const h of hooks) {
    if (h.phase !== phase) continue;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    guard(h.pluginId, `draw:${phase}`, () => h.fn(ctx, { width: p.width, height: p.height, time: t, project: p }));
    ctx.restore();
  }
}

/** `transparent`: leave the canvas see-through instead of black behind the clips (compound content). */
export function drawFrame(
  ctx: CanvasRenderingContext2D,
  p: Project,
  t: number,
  source: SourceLookup,
  transparent = false,
) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  if (transparent) ctx.clearRect(0, 0, p.width, p.height);
  else {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, p.width, p.height);
  }
  if (!transparent) runDrawHooks("before", ctx, p, t);
  for (const c of visibleClipsAt(p, t)) {
    if (c.type === "adjustment") {
      applyAdjustment(ctx, p, c, t);
      continue;
    }
    const blend = blendOf(c);
    const { w, h } = clipSize(p, c);
    const src = c.type === "text" ? null : c.type === "compound" ? compoundLayer(p, c, t, source) : source(c);
    const pluginFx = activeCanvasFx(c);
    const mb = motionBlurSpec(c);
    if (mb) {
      // Rasterize the clip's own picture once, then accumulate premultiplied weighted samples onto mbStage.
      const clipCv = (mbClipScratch ??= document.createElement("canvas"));
      const cw = Math.max(1, Math.round(w));
      const ch = Math.max(1, Math.round(h));
      if (clipCv.width !== cw || clipCv.height !== ch) {
        clipCv.width = cw;
        clipCv.height = ch;
      }
      const cc = clipCv.getContext("2d")!;
      cc.setTransform(1, 0, 0, 1, 0, 0);
      cc.globalAlpha = 1;
      cc.globalCompositeOperation = "source-over";
      cc.clearRect(0, 0, cw, ch);
      cc.save();
      cc.scale(cw / Math.max(1e-4, w), ch / Math.max(1e-4, h));
      renderClipBox(cc, p, c, t, w, h, src, pluginFx);
      cc.restore();

      const dynamicContent = c.type === "video" || c.type === "compound";
      if (dynamicContent) recordMbSnapshot(c.id, t, clipCv, mb.frames, 0.45 / p.fps);
      const hist = dynamicContent ? mbHistory.get(c.id) : undefined;
      const span = visualSpan(p, c);
      const samples: { ti: number; weight: number; op: number; img: HTMLCanvasElement }[] = [];
      for (let i = 0; i < mb.frames; i++) {
        const ti = t - (mb.frames - 1 - i) / p.fps;
        if (ti < span.from - 1e-4 || ti >= span.to) continue;
        const op = Math.max(0, Math.min(1, visualTrAt(p, c, ti).opacity));
        if (op <= 0) continue;
        let img = clipCv;
        if (i < mb.frames - 1 && hist?.length) {
          let best: { t: number; cv: HTMLCanvasElement } | null = null;
          let bestDt = 2.5 / p.fps;
          for (const hItem of hist) {
            const dt = Math.abs(hItem.t - ti);
            if (dt < bestDt) {
              bestDt = dt;
              best = hItem;
            }
          }
          if (best) img = best.cv;
        }
        samples.push({ ti, weight: mb.weights[i], op, img });
      }
      const totalW = samples.reduce((acc, s) => acc + s.weight, 0);
      if (totalW > 0) {
        const stage = getMbStage(p.width, p.height);
        const sc = stage.getContext("2d")!;
        sc.globalCompositeOperation = "lighter";
        for (const s of samples) {
          sc.save();
          sc.setTransform(clipMatrix(p, c, s.ti, true));
          sc.globalAlpha = (s.weight / totalW) * s.op;
          const sWipe = transDelta(p, c, s.ti).wipe;
          if (sWipe) {
            const rw = w * Math.max(0, Math.min(1, sWipe.q));
            sc.beginPath();
            sc.rect(sWipe.dir === "r" ? 0 : w - rw, 0, rw, h);
            sc.clip();
          }
          sc.drawImage(s.img, 0, 0, w, h);
          sc.restore();
        }
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        if (blend !== "normal") ctx.globalCompositeOperation = CANVAS_BLEND[blend];
        ctx.drawImage(stage, 0, 0);
        ctx.restore();
        continue;
      }
    } else if (mbHistory.has(c.id)) {
      mbHistory.delete(c.id);
    }

    const m = clipMatrix(p, c, t, true);
    ctx.save();
    ctx.setTransform(m);
    ctx.globalAlpha = Math.max(0, Math.min(1, visualTrAt(p, c, t).opacity));
    const wipe = transDelta(p, c, t).wipe;
    if (wipe) {
      // wipe transition: only the revealed part of the clip's box is drawn
      const rw = w * Math.max(0, Math.min(1, wipe.q));
      ctx.beginPath();
      ctx.rect(wipe.dir === "r" ? 0 : w - rw, 0, rw, h);
      ctx.clip();
    }
    if (blend !== "normal") ctx.globalCompositeOperation = CANVAS_BLEND[blend];
    renderClipBox(ctx, p, c, t, w, h, src, pluginFx);
    ctx.restore();
  }
  if (!transparent) runDrawHooks("after", ctx, p, t);
}

/**
 * Adjustment layer: everything drawn so far goes through the colour shader and is put back,
 * mixed in by the layer's opacity (its "strength").
 */
function applyAdjustment(ctx: CanvasRenderingContext2D, p: Project, c: Clip, t: number) {
  if (!hasColor(c)) return;
  const op = Math.max(0, Math.min(1, visualTrAt(p, c, t).opacity));
  if (op <= 0) return;
  const col = colorAt(c, t - c.start);
  const lutSpec = col.lut;
  const lutData = lutSpec ? peekLut(lutSpec.path) : null;
  const res = renderFx(ctx.canvas, p.width, p.height, {
    seed: Math.floor(t * 24),
    color: colorParams(col),
    lut: lutSpec && lutData ? { key: lutSpec.path, data: lutData, intensity: lutSpec.intensity / 100 } : null,
    grade: gradeLut(col),
  });
  if (!res) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = op;
  blitFx(ctx, res, p.width, p.height);
  ctx.restore();
}

/** Is the compound's last drawn picture non-transparent at its layer point (x, y)? True when it can't be told. */
function compoundPixelVisible(c: Clip, x: number, y: number) {
  const cv = compoundLayers.get(c.id);
  if (!cv) return true;
  try {
    const px = Math.min(cv.width - 1, Math.max(0, Math.floor(x)));
    const py = Math.min(cv.height - 1, Math.max(0, Math.floor(y)));
    return cv.getContext("2d")!.getImageData(px, py, 1, 1).data[3] > 8;
  } catch {
    return true;
  }
}

/** Topmost visible clip under a canvas point (adjustment layers are never picked: they cover everything). */
export function hitTest(p: Project, t: number, x: number, y: number): Clip | null {
  const clips = visibleClipsAt(p, t);
  for (let i = clips.length - 1; i >= 0; i--) {
    const c = clips[i];
    if (c.type === "adjustment") continue;
    const { w, h } = clipSize(p, c);
    const local = clipMatrix(p, c, t, true).inverse().transformPoint(new DOMPoint(x, y));
    if (local.x >= 0 && local.y >= 0 && local.x <= w && local.y <= h) {
      // a compound covers the whole canvas: only its visible pixels count, so clips below stay clickable
      if (c.type === "compound" && !compoundPixelVisible(c, local.x, local.y)) continue;
      return c;
    }
  }
  return null;
}
