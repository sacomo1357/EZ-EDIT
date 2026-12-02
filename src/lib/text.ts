import type { TextProps } from "../types";

export interface TextLayout {
  /** full box incl. padding/stroke margin, px at scale 1 */
  w: number;
  h: number;
  lines: string[];
  lineH: number;
  margin: number;
  /** y of the first line's top inside the box (vertical centring in a fixed-height box) */
  textTop: number;
  /** extra room around the visible box so the drop shadow is not clipped */
  shadowPad: number;
}

export function shadowOf(t: TextProps) {
  if (!t.shadowEnabled) return null;
  const angle = ((t.shadowAngle ?? 45) * Math.PI) / 180;
  const dist = t.shadowDistance ?? 6;
  return {
    dx: Math.cos(angle) * dist,
    dy: Math.sin(angle) * dist,
    blur: Math.max(0, t.shadowBlur ?? 8),
    color: hexToRgba(t.shadowColor ?? "#000000", t.shadowOpacity ?? 0.6),
    pad: Math.ceil(dist + Math.max(0, t.shadowBlur ?? 8) * 1.5),
  };
}

let measureCtx: CanvasRenderingContext2D | null = null;
const cache = new WeakMap<TextProps, TextLayout>();

export function fontString(t: TextProps) {
  return `${t.italic ? "italic " : ""}${t.bold ? 700 : 400} ${t.fontSize}px "${t.fontFamily}", "Malgun Gothic", sans-serif`;
}

/** Breaks one paragraph to fit maxW: by words first, by characters for words longer than a line. */
function wrap(ctx: CanvasRenderingContext2D, para: string, maxW: number): string[] {
  if (ctx.measureText(para).width <= maxW) return [para];
  const out: string[] = [];
  let line = "";
  const pushChars = (word: string) => {
    for (const ch of word) {
      if (line && ctx.measureText(line + ch).width > maxW) {
        out.push(line);
        line = "";
      }
      line += ch;
    }
  };
  for (const word of para.split(/(\s+)/)) {
    if (!word) continue;
    const candidate = line + word;
    if (ctx.measureText(candidate).width <= maxW) {
      line = candidate;
    } else if (/^\s+$/.test(word)) {
      out.push(line);
      line = "";
    } else {
      if (line.trim()) out.push(line.trimEnd());
      line = "";
      if (ctx.measureText(word).width > maxW) pushChars(word);
      else line = word;
    }
  }
  if (line || !out.length) out.push(line);
  return out;
}

/** Measures a text clip in project pixels (scale 1). Cached per immutable TextProps object. */
export function layoutText(t: TextProps): TextLayout {
  const hit = cache.get(t);
  if (hit) return hit;
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d")!;
  const ctx = measureCtx;
  ctx.font = fontString(t);
  const lineH = t.fontSize * 1.25;
  const paragraphs = (t.text || " ").split("\n");
  const fixedW = t.boxWidth && t.boxWidth > 0 ? t.boxWidth : null;
  const lines = fixedW ? paragraphs.flatMap((pp) => wrap(ctx, pp, fixedW)) : paragraphs;
  const contentW = fixedW ?? Math.max(t.fontSize * 0.5, ...lines.map((l) => ctx.measureText(l).width));
  const textH = lines.length * lineH;
  const contentH = Math.max(textH, t.boxHeight ?? 0);
  const shadowPad = shadowOf(t)?.pad ?? 0;
  const margin = (t.bgEnabled ? t.bgPadding : 0) + t.strokeWidth + shadowPad;
  const layout: TextLayout = {
    w: Math.ceil(contentW + margin * 2),
    h: Math.ceil(contentH + margin * 2),
    lines,
    lineH,
    margin,
    textTop: margin + (contentH - textH) / 2,
    shadowPad,
  };
  cache.set(t, layout);
  return layout;
}

function hexToRgba(hex: string, a: number) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Draws the text box with its top-left at (0,0) in the current transform. */
export function drawText(ctx: CanvasRenderingContext2D, t: TextProps) {
  const L = layoutText(t);
  const sp = L.shadowPad;
  const shadow = shadowOf(t);
  ctx.save();
  if (shadow) {
    // canvas shadows ignore the current transform; map the local offset/blur through it so the
    // shadow scales and rotates with the clip exactly like the ffmpeg export does
    const m = ctx.getTransform();
    ctx.shadowColor = shadow.color;
    ctx.shadowOffsetX = m.a * shadow.dx + m.c * shadow.dy;
    ctx.shadowOffsetY = m.b * shadow.dx + m.d * shadow.dy;
    ctx.shadowBlur = shadow.blur * Math.hypot(m.a, m.b);
  }
  if (t.bgEnabled) {
    const bw = L.w - sp * 2;
    const bh = L.h - sp * 2;
    ctx.fillStyle = hexToRgba(t.bgColor, t.bgOpacity);
    ctx.beginPath();
    ctx.roundRect(sp, sp, bw, bh, Math.min(t.bgRadius, bh / 2));
    ctx.fill();
    // with a background box the box casts the shadow, not each glyph
    ctx.shadowColor = "transparent";
  }
  ctx.font = fontString(t);
  ctx.textBaseline = "middle";
  ctx.textAlign = t.align;
  const x = t.align === "left" ? L.margin : t.align === "right" ? L.w - L.margin : L.w / 2;
  L.lines.forEach((line, i) => {
    const y = L.textTop + L.lineH * (i + 0.5);
    if (t.strokeWidth > 0) {
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.lineWidth = t.strokeWidth * 2;
      ctx.strokeStyle = t.strokeColor;
      ctx.strokeText(line, x, y);
      // the outline already casts the shadow; don't darken the fill twice
      ctx.shadowColor = "transparent";
    }
    ctx.fillStyle = t.color;
    ctx.fillText(line, x, y);
    if (shadow && !t.bgEnabled && t.strokeWidth > 0) ctx.shadowColor = shadow.color;
  });
  ctx.restore();
}
