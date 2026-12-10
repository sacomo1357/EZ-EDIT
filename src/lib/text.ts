import type { TextProps } from "../types";

export interface CurvedGlyph {
  ch: string;
  x: number;
  y: number;
  angle: number;
}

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
  /** font size actually drawn: `fontSize`, or scaled to fit a sized box */
  fontSize: number;
  /** precomputed glyph placements when curved text is active */
  curved?: {
    ox: number;
    oy: number;
    glyphs: CurvedGlyph[];
  };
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
type SegmenterLike = { segment: (s: string) => Iterable<{ segment: string }> };
const SegmenterCtor =
  typeof Intl !== "undefined"
    ? (Intl as unknown as { Segmenter?: new (loc: undefined, opts: { granularity: string }) => SegmenterLike }).Segmenter
    : undefined;
const segmenter = SegmenterCtor ? new SegmenterCtor(undefined, { granularity: "grapheme" }) : null;

function splitGraphemes(s: string): string[] {
  if (!s) return [];
  return segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s);
}

export function fontString(t: TextProps, size = t.fontSize) {
  return `${t.italic ? "italic " : ""}${t.bold ? 700 : 400} ${size}px "${t.fontFamily}", "Malgun Gothic", sans-serif`;
}

function measureLine(ctx: CanvasRenderingContext2D, line: string, spacing: number) {
  const chars = splitGraphemes(line);
  if (!chars.length) return { chars, widths: [] as number[], width: 0 };
  if (spacing === 0) {
    const widths = chars.map((ch) => ctx.measureText(ch).width);
    return { chars, widths, width: ctx.measureText(line).width };
  }
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const width = Math.max(0, widths.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1));
  return { chars, widths, width };
}

function computeCurved(
  ctx: CanvasRenderingContext2D,
  t: TextProps,
  lines: string[],
  fontSize: number,
  spacing: number,
) {
  ctx.font = fontString(t, fontSize);
  const lineH = fontSize * 1.25;
  const measured = lines.map((l) => measureLine(ctx, l, spacing));
  const maxW = Math.max(fontSize * 0.5, ...measured.map((m) => m.width));
  const curve = Math.max(-100, Math.min(100, t.curve ?? 0));
  const amt = Math.abs(curve) / 100;
  const sign = curve > 0 ? 1 : -1;
  const refSpan = Math.max(fontSize * 3, maxW);
  const sweep = amt * Math.PI * 1.9;
  const baseR = refSpan / Math.max(1e-4, sweep);

  const spanLines = (lines.length - 1) * lineH;
  const outerR =
    sign > 0
      ? Math.max(baseR + spanLines / 2, spanLines + fontSize * 0.9)
      : Math.max(baseR - spanLines / 2, fontSize * 0.9);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const expandBox = (cx: number, cy: number, w: number, h: number, angle: number) => {
    const hw = w / 2;
    const hh = h / 2;
    const ca = Math.abs(Math.cos(angle));
    const sa = Math.abs(Math.sin(angle));
    const rx = hw * ca + hh * sa;
    const ry = hw * sa + hh * ca;
    if (cx - rx < minX) minX = cx - rx;
    if (cx + rx > maxX) maxX = cx + rx;
    if (cy - ry < minY) minY = cy - ry;
    if (cy + ry > maxY) maxY = cy + ry;
  };

  const glyphs: CurvedGlyph[] = [];
  for (let i = 0; i < measured.length; i++) {
    const m = measured[i];
    const R = sign > 0 ? outerR - i * lineH : outerR + i * lineH;
    const u0 = t.align === "left" ? -maxW / 2 : t.align === "right" ? maxW / 2 - m.width : -m.width / 2;
    if (!m.chars.length) {
      const phi = sign > 0 ? -Math.PI / 2 : Math.PI / 2;
      expandBox(R * Math.cos(phi), R * Math.sin(phi), fontSize * 0.5, lineH, 0);
      continue;
    }
    let u = u0;
    for (let j = 0; j < m.chars.length; j++) {
      const gw = m.widths[j];
      const uc = u + gw / 2;
      const phi = sign > 0 ? -Math.PI / 2 + uc / R : Math.PI / 2 - uc / R;
      const gx = R * Math.cos(phi);
      const gy = R * Math.sin(phi);
      const angle = sign > 0 ? phi + Math.PI / 2 : phi - Math.PI / 2;
      glyphs.push({ ch: m.chars[j], x: gx, y: gy, angle });
      expandBox(gx, gy, Math.max(gw, fontSize * 0.15), lineH, angle);
      u += gw + spacing;
    }
  }
  if (!Number.isFinite(minX)) {
    minX = -fontSize * 0.25;
    maxX = fontSize * 0.25;
    minY = -lineH / 2;
    maxY = lineH / 2;
  }
  return { glyphs, minX, maxX, minY, maxY, natW: Math.max(1, maxX - minX), natH: Math.max(1, maxY - minY), lineH };
}

/** Measures a text clip in project pixels (scale 1). Cached per immutable TextProps object. */
export function layoutText(t: TextProps): TextLayout {
  const hit = cache.get(t);
  if (hit) return hit;
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d")!;
  const ctx = measureCtx;
  const spacing = t.letterSpacing ?? 0;
  const lines = (t.text || " ").split("\n");
  const boxW = t.boxWidth && t.boxWidth > 0 ? t.boxWidth : null;
  const boxH = t.boxHeight && t.boxHeight > 0 ? t.boxHeight : null;
  const shadowPad = shadowOf(t)?.pad ?? 0;
  const margin = (t.bgEnabled ? t.bgPadding : 0) + t.strokeWidth + shadowPad;

  if (Math.abs(t.curve ?? 0) >= 0.5) {
    const nat = computeCurved(ctx, t, lines, t.fontSize, spacing);
    const fit = boxW || boxH ? Math.min(boxW ? boxW / nat.natW : Infinity, boxH ? boxH / nat.natH : Infinity) : 1;
    const fontSize = Math.max(0.5, t.fontSize * fit);
    const scaledSpacing = spacing * fit;
    const res = fit === 1 ? nat : computeCurved(ctx, t, lines, fontSize, scaledSpacing);
    const contentW = boxW ?? res.natW;
    const contentH = boxH ?? res.natH;
    const ox = margin + (contentW - res.natW) / 2 - res.minX;
    const oy = margin + (contentH - res.natH) / 2 - res.minY;
    const layout: TextLayout = {
      w: Math.ceil(contentW + margin * 2),
      h: Math.ceil(contentH + margin * 2),
      lines,
      lineH: res.lineH,
      margin,
      textTop: margin + (contentH - res.natH) / 2,
      shadowPad,
      fontSize,
      curved: { ox, oy, glyphs: res.glyphs },
    };
    cache.set(t, layout);
    return layout;
  }

  ctx.font = fontString(t);
  // lines break only where the text has line breaks; a sized box scales the text instead of wrapping it
  const natW = Math.max(t.fontSize * 0.5, ...lines.map((l) => measureLine(ctx, l, spacing).width));
  const natH = lines.length * t.fontSize * 1.25;
  // largest size that fits inside the box, both ways: a bigger box makes bigger text
  const fit = boxW || boxH ? Math.min(boxW ? boxW / natW : Infinity, boxH ? boxH / natH : Infinity) : 1;
  const fontSize = Math.max(0.5, t.fontSize * fit);
  const lineH = fontSize * 1.25;
  const textH = lines.length * lineH;
  const contentW = boxW ?? natW * fit;
  const contentH = boxH ?? textH;
  const layout: TextLayout = {
    w: Math.ceil(contentW + margin * 2),
    h: Math.ceil(contentH + margin * 2),
    lines,
    lineH,
    margin,
    textTop: margin + (contentH - textH) / 2,
    shadowPad,
    fontSize,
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
  ctx.font = fontString(t, L.fontSize);
  ctx.textBaseline = "middle";
  const drawGlyph = (text: string, gx: number, gy: number) => {
    if (t.strokeWidth > 0) {
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.lineWidth = t.strokeWidth * 2;
      ctx.strokeStyle = t.strokeColor;
      ctx.strokeText(text, gx, gy);
      // the outline already casts the shadow; don't darken the fill twice
      ctx.shadowColor = "transparent";
    }
    ctx.fillStyle = t.color;
    ctx.fillText(text, gx, gy);
    if (shadow && !t.bgEnabled && t.strokeWidth > 0) ctx.shadowColor = shadow.color;
  };

  if (L.curved) {
    ctx.textAlign = "center";
    const { ox, oy, glyphs } = L.curved;
    for (const g of glyphs) {
      ctx.save();
      ctx.translate(ox + g.x, oy + g.y);
      ctx.rotate(g.angle);
      drawGlyph(g.ch, 0, 0);
      ctx.restore();
    }
  } else {
    const spacing = (t.letterSpacing ?? 0) * (L.fontSize / t.fontSize);
    if (Math.abs(spacing) > 1e-4) {
      ctx.textAlign = "center";
      L.lines.forEach((line, i) => {
        const y = L.textTop + L.lineH * (i + 0.5);
        const m = measureLine(ctx, line, spacing);
        let x = t.align === "left" ? L.margin : t.align === "right" ? L.w - L.margin - m.width : (L.w - m.width) / 2;
        for (let j = 0; j < m.chars.length; j++) {
          const gw = m.widths[j];
          drawGlyph(m.chars[j], x + gw / 2, y);
          x += gw + spacing;
        }
      });
    } else {
      ctx.textAlign = t.align;
      const x = t.align === "left" ? L.margin : t.align === "right" ? L.w - L.margin : L.w / 2;
      L.lines.forEach((line, i) => {
        const y = L.textTop + L.lineH * (i + 0.5);
        drawGlyph(line, x, y);
      });
    }
  }
  ctx.restore();
}
