/**
 * HSL bands, tone curves and colour wheels.
 *
 * These are per-pixel colour operations, so instead of writing them twice (a shader and ffmpeg filters)
 * they are baked once into a small 3D LUT. The preview shader and the export (`lut3d`) both read that LUT,
 * so the two always agree. Order: wheels → curves → HSL, applied after the basic sliders and before the
 * external LUT (see colorFilters() in export.ts and grade() in fxGL.ts).
 */
import type {
  ClipColor,
  ColorWheel,
  CurveChannel,
  CurvePoint,
  HslAdjust,
  HslBand,
  WheelRange,
} from "../types";
import type { LutData } from "./color";
import { _t } from "./i18n";

/* ---------- parameters ---------- */

export const HSL_BANDS: { key: HslBand; label: string; hue: number; half: number; swatch: string }[] = [
  { key: "red", label: _t("빨강"), hue: 0, half: 30, swatch: "#ef4444" },
  { key: "orange", label: _t("주황"), hue: 30, half: 25, swatch: "#f97316" },
  { key: "yellow", label: _t("노랑"), hue: 60, half: 35, swatch: "#eab308" },
  { key: "green", label: _t("초록"), hue: 120, half: 60, swatch: "#22c55e" },
  { key: "cyan", label: _t("청록"), hue: 180, half: 45, swatch: "#06b6d4" },
  { key: "blue", label: _t("파랑"), hue: 240, half: 50, swatch: "#3b82f6" },
  { key: "purple", label: _t("보라"), hue: 275, half: 40, swatch: "#a855f7" },
  { key: "magenta", label: _t("자홍"), hue: 320, half: 45, swatch: "#ec4899" },
];

export const CURVE_CHANNELS: { key: CurveChannel; label: string; color: string }[] = [
  { key: "luma", label: _t("휘도"), color: "#e5e7eb" },
  { key: "r", label: "R", color: "#ef4444" },
  { key: "g", label: "G", color: "#22c55e" },
  { key: "b", label: "B", color: "#3b82f6" },
];

export const WHEEL_RANGES: { key: WheelRange; label: string }[] = [
  { key: "shadows", label: _t("어두운 영역") },
  { key: "midtones", label: _t("중간 톤") },
  { key: "highlights", label: _t("밝은 영역") },
  { key: "offset", label: _t("오프셋") },
];

export const NEUTRAL_HSL: HslAdjust = { h: 0, s: 0, l: 0 };
export const NEUTRAL_WHEEL: ColorWheel = { x: 0, y: 0, lum: 0 };
export const IDENTITY_CURVE: CurvePoint[] = [
  { x: 0, y: 0 },
  { x: 1, y: 1 },
];

export const isNeutralHsl = (a?: HslAdjust) => !a || (a.h === 0 && a.s === 0 && a.l === 0);
export const isNeutralWheel = (w?: ColorWheel) => !w || (w.x === 0 && w.y === 0 && w.lum === 0);
export function isIdentityCurve(pts?: CurvePoint[]) {
  return !pts || pts.every((p) => Math.abs(p.x - p.y) < 1e-4);
}

/** True when the HSL / curves / wheels settings change the picture at all. */
export function hasGrade(k?: ClipColor) {
  if (!k) return false;
  if (k.hsl && HSL_BANDS.some((b) => !isNeutralHsl(k.hsl![b.key]))) return true;
  if (k.curves && CURVE_CHANNELS.some((c) => !isIdentityCurve(k.curves![c.key]))) return true;
  if (k.wheels && WHEEL_RANGES.some((r) => !isNeutralWheel(k.wheels![r.key]))) return true;
  return false;
}

/* ---------- curves ---------- */

const TABLE = 256;

/** Monotone cubic (Fritsch–Carlson) through the points, sampled at 256 steps. Flat outside the end points. */
export function curveTable(points?: CurvePoint[]): Float32Array {
  const out = new Float32Array(TABLE);
  const pts = (points && points.length >= 2 ? [...points] : IDENTITY_CURVE).sort((a, b) => a.x - b.x);
  const n = pts.length;
  const dx: number[] = [];
  const m: number[] = []; // secant slopes
  for (let i = 0; i < n - 1; i++) {
    dx.push(Math.max(1e-6, pts[i + 1].x - pts[i].x));
    m.push((pts[i + 1].y - pts[i].y) / dx[i]);
  }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
  t.push(m[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) {
      const tau = 3 / Math.sqrt(s);
      t[i] = tau * a * m[i];
      t[i + 1] = tau * b * m[i];
    }
  }
  let seg = 0;
  for (let j = 0; j < TABLE; j++) {
    const x = j / (TABLE - 1);
    if (x <= pts[0].x) {
      out[j] = pts[0].y;
      continue;
    }
    if (x >= pts[n - 1].x) {
      out[j] = pts[n - 1].y;
      continue;
    }
    while (seg < n - 2 && x > pts[seg + 1].x) seg++;
    const h = dx[seg];
    const u = (x - pts[seg].x) / h;
    const u2 = u * u;
    const u3 = u2 * u;
    out[j] =
      (2 * u3 - 3 * u2 + 1) * pts[seg].y +
      (u3 - 2 * u2 + u) * h * t[seg] +
      (-2 * u3 + 3 * u2) * pts[seg + 1].y +
      (u3 - u2) * h * t[seg + 1];
    out[j] = Math.min(1, Math.max(0, out[j]));
  }
  return out;
}

function sampleTable(tab: Float32Array, v: number) {
  const p = Math.min(1, Math.max(0, v)) * (TABLE - 1);
  const i = Math.floor(p);
  const f = p - i;
  return tab[i] + (tab[Math.min(TABLE - 1, i + 1)] - tab[i]) * f;
}

/* ---------- wheels ---------- */

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** RGB shift of a wheel puck: hue from the angle (red to the right, counter-clockwise), strength from the radius. */
export function wheelTint(w: ColorWheel): [number, number, number] {
  let { x, y } = w;
  const len = Math.hypot(x, y);
  if (len < 1e-6) return [0, 0, 0];
  if (len > 1) {
    x /= len;
    y /= len;
  }
  const r = Math.min(1, len);
  const hue = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const [cr, cg, cb] = hsvToRgb(hue, 1, 1);
  const mean = (cr + cg + cb) / 3;
  return [(cr - mean) * r, (cg - mean) * r, (cb - mean) * r];
}

export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const hh = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  const m = v - c;
  const [r, g, b] = hh < 1 ? [c, x, 0] : hh < 2 ? [x, c, 0] : hh < 3 ? [0, c, x] : hh < 4 ? [0, x, c] : hh < 5 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}

const TINT_AMP = 0.3;
const LUM_AMP = 0.25;
const OFFSET_AMP = 0.5; // the offset wheel is a plain add to the whole range, so it is gentler

/* ---------- HSL ---------- */

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 1e-9) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s <= 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    t = ((t % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const hh = h / 360;
  return [f(hh + 1 / 3), f(hh), f(hh - 1 / 3)];
}

const hueDist = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/* ---------- the bake ---------- */

export const GRADE_LUT_SIZE = 33;

const cache = new Map<string, LutData>();
const CACHE_LIMIT = 24;

/** Everything that feeds the bake, as a string: the cache key and the change detector for the preview. */
export function gradeKey(k?: ClipColor) {
  return k ? JSON.stringify([k.hsl ?? null, k.curves ?? null, k.wheels ?? null]) : "";
}

/** The baked LUT for a clip's HSL / curves / wheels, or null when those are all neutral. */
export function gradeLut(k?: ClipColor): { key: string; data: LutData } | null {
  if (!k || !hasGrade(k)) return null;
  const key = "grade:" + gradeKey(k);
  let data = cache.get(key);
  if (!data) {
    data = bake(k);
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
    cache.set(key, data);
  }
  return { key, data };
}

function bake(k: ClipColor): LutData {
  const n = GRADE_LUT_SIZE;
  const rgb = new Float32Array(n * n * n * 3);

  const wheels = (["shadows", "midtones", "highlights", "offset"] as WheelRange[]).map((r) => {
    const w = k.wheels?.[r];
    return w && !isNeutralWheel(w) ? { tint: wheelTint(w), lum: w.lum / 100, range: r } : null;
  });
  const useWheels = wheels.some(Boolean);

  const lumaOn = !isIdentityCurve(k.curves?.luma);
  const lumaTab = lumaOn ? curveTable(k.curves!.luma) : null;
  const chTab = (["r", "g", "b"] as const).map((c) => (isIdentityCurve(k.curves?.[c]) ? null : curveTable(k.curves![c])));
  const useCurves = lumaOn || chTab.some(Boolean);

  const bands = HSL_BANDS.map((b) => ({ b, a: k.hsl?.[b.key] })).filter((x) => !isNeutralHsl(x.a));
  const useHsl = bands.length > 0;

  let i = 0;
  for (let bi = 0; bi < n; bi++) {
    for (let gi = 0; gi < n; gi++) {
      for (let ri = 0; ri < n; ri++, i += 3) {
        let r = ri / (n - 1);
        let g = gi / (n - 1);
        let b = bi / (n - 1);

        if (useWheels) {
          const l = 0.299 * r + 0.587 * g + 0.114 * b;
          const ws = 1 - smooth(0, 0.5, l);
          const wh = smooth(0.5, 1, l);
          const wm = Math.max(0, 1 - ws - wh);
          let dr = 0;
          let dg = 0;
          let db = 0;
          for (const w of wheels) {
            if (!w) continue;
            const wt = w.range === "shadows" ? ws : w.range === "midtones" ? wm : w.range === "highlights" ? wh : 1;
            const tint = w.range === "offset" ? TINT_AMP * OFFSET_AMP : TINT_AMP;
            const lum = (w.range === "offset" ? LUM_AMP * OFFSET_AMP : LUM_AMP) * w.lum;
            dr += wt * (w.tint[0] * tint + lum);
            dg += wt * (w.tint[1] * tint + lum);
            db += wt * (w.tint[2] * tint + lum);
          }
          r = Math.min(1, Math.max(0, r + dr));
          g = Math.min(1, Math.max(0, g + dg));
          b = Math.min(1, Math.max(0, b + db));
        }

        if (useCurves) {
          if (lumaTab) {
            r = sampleTable(lumaTab, r);
            g = sampleTable(lumaTab, g);
            b = sampleTable(lumaTab, b);
          }
          if (chTab[0]) r = sampleTable(chTab[0], r);
          if (chTab[1]) g = sampleTable(chTab[1], g);
          if (chTab[2]) b = sampleTable(chTab[2], b);
        }

        if (useHsl) {
          const [h, s, l] = rgbToHsl(r, g, b);
          // grey pixels have no hue: fade the effect out as the colour loses saturation
          const gate = smooth(0.02, 0.2, s);
          if (gate > 0) {
            let wsum = 0;
            let dh = 0;
            let ds = 0;
            let dl = 0;
            const ws: number[] = [];
            for (const { b: band } of bands) {
              const t = Math.max(0, 1 - hueDist(h, band.hue) / band.half);
              ws.push(t * t * (3 - 2 * t));
            }
            for (const w of ws) wsum += w;
            const norm = wsum > 1 ? 1 / wsum : 1;
            bands.forEach((x, bj) => {
              const w = ws[bj] * norm * gate;
              if (w <= 0) return;
              dh += w * (x.a!.h / 100) * 30;
              ds += w * (x.a!.s / 100);
              dl += w * (x.a!.l / 100);
            });
            const s2 = Math.min(1, Math.max(0, s * (1 + ds)));
            const l2 = Math.min(1, Math.max(0, l + dl * 0.4 * Math.min(1, 4 * l * (1 - l))));
            [r, g, b] = hslToRgb(h + dh, s2, l2);
          }
        }

        rgb[i] = Math.min(1, Math.max(0, r));
        rgb[i + 1] = Math.min(1, Math.max(0, g));
        rgb[i + 2] = Math.min(1, Math.max(0, b));
      }
    }
  }
  return { size: n, rgb };
}
