/**
 * Thumbnails for the filter list. The picture they show is the project's own: a frame of the clip at the playhead
 * (its media thumbnail) run through the same colour maths as the preview (colorParams → saturation → baked wheels /
 * curves / HSL LUT → vignette → grain), on the CPU. With no picture in the project the thumbnails are plain black.
 * If the frame can't be read back (a cross-origin image taints the canvas) a built-in sample scene stands in.
 */
import { colorParams } from "./color";
import { FILTER_BY_ID, mergeFilter } from "./filters";
import { gradeLut } from "./grade";
import type { ClipColor } from "../types";

const W = 160;
const H = 100;

/** What the thumbnails are made from. */
export type PreviewSource = ImageData | "scene" | "black";

let sceneData: ImageData | null = null;

/** Built-in sample scene (sky, hills, skin, colour chips, a grey ramp), used when no real frame can be read. */
function scene(): ImageData {
  if (sceneData) return sceneData;
  const k = W / 96;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!;
  const sky = g.createLinearGradient(0, 0, 0, H * 0.62);
  sky.addColorStop(0, "#3b82d6");
  sky.addColorStop(1, "#bcd9f2");
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  const sun = g.createRadialGradient(W * 0.8, H * 0.22, 1, W * 0.8, H * 0.22, 16 * k);
  sun.addColorStop(0, "rgba(255,240,190,1)");
  sun.addColorStop(1, "rgba(255,240,190,0)");
  g.fillStyle = sun;
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#2f7d3a";
  g.beginPath();
  g.moveTo(0, H * 0.62);
  g.quadraticCurveTo(W * 0.3, H * 0.38, W * 0.62, H * 0.6);
  g.quadraticCurveTo(W * 0.82, H * 0.5, W, H * 0.58);
  g.lineTo(W, H);
  g.lineTo(0, H);
  g.fill();
  g.fillStyle = "#6aa84f";
  g.fillRect(0, H * 0.72, W, H * 0.28);
  g.fillStyle = "#e0a98a";
  g.beginPath();
  g.arc(W * 0.28, H * 0.55, 10 * k, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#4a2f20";
  g.beginPath();
  g.arc(W * 0.28, H * 0.5, 10 * k, Math.PI, Math.PI * 2);
  g.fill();
  ["#d93a3a", "#f2c230", "#2f6fd6", "#8a4fc9"].forEach((col, i) => {
    g.fillStyle = col;
    g.fillRect(W * 0.52 + i * 11 * k, H * 0.7, 9 * k, 9 * k);
  });
  for (let x = 0; x < W; x++) {
    const v = Math.round((x / (W - 1)) * 255);
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect(x, H - 6 * k, 1, 6 * k);
  }
  sceneData = g.getImageData(0, 0, W, H);
  return sceneData;
}

/* ---------- reading a project picture ---------- */

const loaded = new Map<string, Promise<ImageData | null>>();

/** Loads an image URL, cover-fitted into the thumbnail size. null when it can't be loaded or read back. */
export function loadPreviewSource(url: string): Promise<ImageData | null> {
  let p = loaded.get(url);
  if (!p) {
    p = new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const c = document.createElement("canvas");
          c.width = W;
          c.height = H;
          const g = c.getContext("2d")!;
          const k = Math.max(W / img.naturalWidth, H / img.naturalHeight);
          const w = img.naturalWidth * k;
          const h = img.naturalHeight * k;
          g.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
          resolve(g.getImageData(0, 0, W, H)); // throws when the canvas is tainted
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
    loaded.set(url, p);
  }
  return p;
}

/* ---------- grading ---------- */

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function render(color: ClipColor, src: ImageData): string {
  const out = new ImageData(W, H);
  const q = colorParams(color);
  const lut = gradeLut(color)?.data;
  const n = lut?.size ?? 0;
  const sat = q.saturation;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const v = [src.data[i] / 255, src.data[i + 1] / 255, src.data[i + 2] / 255];
      for (let c = 0; c < 3; c++) {
        let t = clamp01(v[c] * q.gain[c]);
        t = clamp01(t + q.shadows * (1 - t) ** 3 + q.highlights * t ** 3);
        v[c] = clamp01((t - 0.5) * q.contrast + 0.5);
      }
      const l = 0.299 * v[0] + 0.587 * v[1] + 0.114 * v[2];
      for (let c = 0; c < 3; c++) v[c] = clamp01(l + (v[c] - l) * sat);
      if (lut) {
        // trilinear lookup, red index fastest
        const fr = v[0] * (n - 1);
        const fg = v[1] * (n - 1);
        const fb = v[2] * (n - 1);
        const r0 = Math.min(n - 2, Math.floor(fr));
        const g0 = Math.min(n - 2, Math.floor(fg));
        const b0 = Math.min(n - 2, Math.floor(fb));
        const dr = fr - r0;
        const dg = fg - g0;
        const db = fb - b0;
        const res = [0, 0, 0];
        for (let cb = 0; cb < 2; cb++)
          for (let cg = 0; cg < 2; cg++)
            for (let cr = 0; cr < 2; cr++) {
              const w = (cr ? dr : 1 - dr) * (cg ? dg : 1 - dg) * (cb ? db : 1 - db);
              const o = (((b0 + cb) * n + (g0 + cg)) * n + (r0 + cr)) * 3;
              res[0] += w * lut.rgb[o];
              res[1] += w * lut.rgb[o + 1];
              res[2] += w * lut.rgb[o + 2];
            }
        v[0] = res[0];
        v[1] = res[1];
        v[2] = res[2];
      }
      if (q.vignette > 0) {
        const d = Math.hypot((x + 0.5) / W - 0.5, (y + 0.5) / H - 0.5) * 1.41421356;
        const t = clamp01((d - 0.25) / 0.75);
        const f = 1 - q.vignette * t * t * (3 - 2 * t);
        v[0] *= f;
        v[1] *= f;
        v[2] *= f;
      }
      if (q.grain > 0) {
        // a fixed pseudo-random speckle
        const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
        const nz = (s - Math.floor(s) - 0.5) * q.grain * 0.35;
        v[0] += nz;
        v[1] += nz;
        v[2] += nz;
      }
      out.data[i] = Math.round(clamp01(v[0]) * 255);
      out.data[i + 1] = Math.round(clamp01(v[1]) * 255);
      out.data[i + 2] = Math.round(clamp01(v[2]) * 255);
      out.data[i + 3] = 255;
    }
  }
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  c.getContext("2d")!.putImageData(out, 0, 0);
  return c.toDataURL("image/jpeg", 0.85);
}

const NEUTRAL: ClipColor = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0, temperature: 0, tint: 0, sharpen: 0, vignette: 0, grain: 0 };
const BLACK = (() => {
  const c = document.createElement("canvas");
  c.width = 2;
  c.height = 2;
  const g = c.getContext("2d")!;
  g.fillStyle = "#000";
  g.fillRect(0, 0, 2, 2);
  return c.toDataURL("image/png");
})();

let cache = new Map<string, string>();
let cacheKey = "";

/**
 * Thumbnail of a filter at full strength over `source`. `key` identifies the source (e.g. the image URL) so the
 * results can be cached; changing it drops the old ones.
 */
export function filterThumb(id: string, source: PreviewSource, key: string): string {
  if (source === "black") return BLACK;
  if (key !== cacheKey) {
    cache = new Map();
    cacheKey = key;
  }
  let url = cache.get(id);
  if (!url) {
    const data = source === "scene" ? scene() : source;
    url = render(FILTER_BY_ID.has(id) ? mergeFilter(NEUTRAL, { id, intensity: 100 }) : NEUTRAL, data);
    cache.set(id, url);
  }
  return url;
}
