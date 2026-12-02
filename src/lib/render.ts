import type { Clip, Project } from "../types";
import { axisScale, baseSize, clipEnd, getMedia, visualLayers } from "./project";
import { drawText, layoutText } from "./text";
import { transformAt } from "./keyframes";
import { animatedTransform } from "./animation";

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

/** What is drawn at timeline time t: keyframes plus animation presets (in/out/combo). */
export function visualTrAt(c: Clip, t: number) {
  return animatedTransform(c, t - c.start);
}

/**
 * Maps clip-local box coordinates (0..w, 0..h) into project canvas coordinates at timeline time t.
 * `visual` includes animation presets (what is drawn); without it the matrix is the editable rest pose.
 */
export function clipMatrix(p: Project, c: Clip, t?: number, visual = false) {
  const { w, h } = clipSize(p, c);
  const tr = visual && t != null ? visualTrAt(c, t) : trAt(c, t);
  const { sx, sy } = axisScale(tr);
  return new DOMMatrix()
    .translate(p.width / 2 + tr.x, p.height / 2 + tr.y)
    .rotate(tr.rotation)
    .scale(sx, sy)
    .translate(-tr.anchorX * w, -tr.anchorY * h);
}

/** Visual clips visible at time t, bottom layer first. */
export function visibleClipsAt(p: Project, t: number): Clip[] {
  const out: Clip[] = [];
  for (const track of visualLayers(p)) {
    if (track.hidden) continue;
    for (const c of p.clips) {
      if (c.trackId === track.id && !c.disabled && t >= c.start && t < clipEnd(c)) out.push(c);
    }
  }
  return out;
}

export type SourceLookup = (c: Clip) => CanvasImageSource | null;

export function drawFrame(
  ctx: CanvasRenderingContext2D,
  p: Project,
  t: number,
  source: SourceLookup,
) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, p.width, p.height);
  for (const c of visibleClipsAt(p, t)) {
    const m = clipMatrix(p, c, t, true);
    ctx.save();
    ctx.setTransform(m);
    ctx.globalAlpha = Math.max(0, Math.min(1, visualTrAt(c, t).opacity));
    if (c.type === "text" && c.text) {
      drawText(ctx, c.text);
    } else {
      const src = source(c);
      const { w, h } = clipSize(p, c);
      if (src) {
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
    ctx.restore();
  }
}

/** Topmost visible clip under a canvas point. */
export function hitTest(p: Project, t: number, x: number, y: number): Clip | null {
  const clips = visibleClipsAt(p, t);
  for (let i = clips.length - 1; i >= 0; i--) {
    const c = clips[i];
    const { w, h } = clipSize(p, c);
    const local = clipMatrix(p, c, t, true).inverse().transformPoint(new DOMPoint(x, y));
    if (local.x >= 0 && local.y >= 0 && local.x <= w && local.y <= h) return c;
  }
  return null;
}
