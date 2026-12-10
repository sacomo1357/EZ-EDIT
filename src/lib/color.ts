import type { Clip, ClipColor } from "../types";
import { backend, extOf } from "./backend";
import { hasFilter, mergeFilter } from "./filters";
import { hasGrade } from "./grade";
import { COLOR_KF_KEYS, COLOR_KF_PROPS, colorProp, hasKeyframes, propAt } from "./keyframes";
import { _t } from "./i18n";

/* ---------- parameters ---------- */

export const DEFAULT_COLOR: ClipColor = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  temperature: 0,
  tint: 0,
  sharpen: 0,
  vignette: 0,
  grain: 0,
};

export type ColorKey = Exclude<keyof ClipColor, "lut" | "hsl" | "curves" | "wheels">;

export const COLOR_FIELDS: { key: ColorKey; label: string; min: number; max: number }[] = [
  { key: "exposure", label: _t("노출"), min: -100, max: 100 },
  { key: "contrast", label: _t("대비"), min: -100, max: 100 },
  { key: "highlights", label: _t("하이라이트"), min: -100, max: 100 },
  { key: "shadows", label: _t("그림자"), min: -100, max: 100 },
  { key: "saturation", label: _t("채도"), min: -100, max: 100 },
  { key: "temperature", label: _t("색온도"), min: -100, max: 100 },
  { key: "tint", label: _t("색조"), min: -100, max: 100 },
  { key: "sharpen", label: _t("선명도"), min: 0, max: 100 },
  { key: "vignette", label: _t("비네팅"), min: 0, max: 100 },
  { key: "grain", label: _t("입자"), min: 0, max: 100 },
];

/** Clips that can carry a colour correction. */
export function takesColor(c: Clip) {
  return c.type === "video" || c.type === "image" || c.type === "adjustment" || c.type === "compound";
}

/** True when the clip's colour settings change the picture at all. */
export function hasColor(c: Clip) {
  if (!takesColor(c)) return false;
  if (colorAnimated(c)) return true;
  if (hasFilter(c.filter)) return true;
  const k = c.color;
  if (!k) return false;
  return COLOR_FIELDS.some((f) => (k[f.key] ?? 0) !== 0) || (!!k.lut && k.lut.intensity > 0) || hasGrade(k);
}

/** Does any colour slider of the clip carry keyframes? */
export function colorAnimated(c: Clip) {
  return COLOR_KF_PROPS.some((p) => hasKeyframes(c, p));
}

/** What the picture is graded with at clip-local time u: the clip's own colour (keyframes evaluated) plus its filter. */
export function colorAt(c: Clip, u: number): ClipColor {
  return mergeFilter(ownColorAt(c, u), c.filter);
}

/** The clip's own colour settings (without the filter) at clip-local time u, with the keyframed sliders evaluated. */
export function ownColorAt(c: Clip, u: number): ClipColor {
  const k = c.color ?? DEFAULT_COLOR;
  if (!c.keyframes) return k;
  let out = k;
  for (const key of COLOR_KF_KEYS) {
    const p = colorProp(key);
    if (!hasKeyframes(c, p)) continue;
    if (out === k) out = { ...k };
    out[key] = propAt(c, p, u);
  }
  return out;
}

/**
 * The maths shared by the preview shader and the export filters (see fxGL.ts / export.ts):
 *   per channel:  x = clip(v · gain);  x += shadows·(1-x)³ + highlights·x³;  x = (x-½)·contrast + ½
 *   then saturation around the luma, the LUT, a 3×3 sharpen and the vignette.
 */
export function colorParams(k: ClipColor) {
  const e = Math.pow(2, ((k.exposure ?? 0) / 100) * 1.5);
  const t = (k.temperature ?? 0) / 100;
  const tint = (k.tint ?? 0) / 100;
  return {
    gain: [e * (1 + 0.3 * t), e * (1 - 0.2 * tint), e * (1 - 0.3 * t)] as [number, number, number],
    shadows: 0.3 * ((k.shadows ?? 0) / 100),
    highlights: 0.3 * ((k.highlights ?? 0) / 100),
    contrast: 1 + (k.contrast ?? 0) / 100,
    saturation: 1 + (k.saturation ?? 0) / 100,
    sharpen: Math.max(0, Math.min(1, (k.sharpen ?? 0) / 100)),
    vignette: Math.max(0, Math.min(1, (k.vignette ?? 0) / 100)),
    grain: Math.max(0, Math.min(1, (k.grain ?? 0) / 100)),
  };
}

export type ColorParams = ReturnType<typeof colorParams>;

/* ---------- 3D LUTs (.cube / .3dl) ---------- */

export interface LutData {
  size: number;
  /** size³ RGB triplets in 0..1, red index varying fastest, then green, then blue */
  rgb: Float32Array;
}

const nums = (line: string) => line.trim().split(/\s+/).map(Number);
const isNumeric = (line: string) => /^[\s\d.eE+-]+$/.test(line) && /\d/.test(line);

export function parseLut(text: string, ext: string): LutData {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (ext === "3dl") return parse3dl(lines);
  return parseCube(lines);
}

function parseCube(lines: string[]): LutData {
  let size = 0;
  let dmin = [0, 0, 0];
  let dmax = [1, 1, 1];
  const vals: number[] = [];
  for (const l of lines) {
    if (/^LUT_1D_SIZE/i.test(l)) throw new Error(_t("1D LUT는 지원하지 않습니다 (3D LUT만)"));
    if (/^LUT_3D_SIZE/i.test(l)) size = Number(l.split(/\s+/)[1]);
    else if (/^DOMAIN_MIN/i.test(l)) dmin = nums(l.replace(/^\S+/, ""));
    else if (/^DOMAIN_MAX/i.test(l)) dmax = nums(l.replace(/^\S+/, ""));
    else if (isNumeric(l)) {
      const v = nums(l);
      if (v.length >= 3) vals.push(v[0], v[1], v[2]);
    }
  }
  if (!Number.isInteger(size) || size < 2 || size > 129) throw new Error(_t("LUT 크기를 읽을 수 없습니다"));
  if (vals.length !== size ** 3 * 3) throw new Error(_t("LUT 데이터 개수가 맞지 않습니다"));
  const rgb = new Float32Array(vals.length);
  for (let i = 0; i < vals.length; i++) {
    const c = i % 3;
    const span = dmax[c] - dmin[c] || 1;
    rgb[i] = Math.min(1, Math.max(0, (vals[i] - dmin[c]) / span));
  }
  return { size, rgb };
}

function parse3dl(lines: string[]): LutData {
  const rows = lines.filter(isNumeric).map(nums);
  if (!rows.length) throw new Error(_t("LUT 데이터를 찾을 수 없습니다"));
  let size: number;
  let data = rows;
  if (rows[0].length !== 3) {
    // first line lists the grid points (e.g. 0 64 128 … 1023)
    size = rows[0].length;
    data = rows.slice(1);
  } else {
    size = Math.round(Math.cbrt(rows.length));
  }
  if (size < 2 || size > 129 || data.length !== size ** 3) throw new Error(_t("LUT 데이터 개수가 맞지 않습니다"));
  let max = 0;
  for (const r of data) max = Math.max(max, r[0], r[1], r[2]);
  const peak = max <= 1.0001 ? 1 : max <= 1023 ? 1023 : max <= 4095 ? 4095 : 65535;
  const rgb = new Float32Array(size ** 3 * 3);
  // .3dl lists red outermost, blue innermost
  data.forEach((row, i) => {
    const b = i % size;
    const g = Math.floor(i / size) % size;
    const r = Math.floor(i / (size * size));
    const o = ((b * size + g) * size + r) * 3;
    rgb[o] = Math.min(1, row[0] / peak);
    rgb[o + 1] = Math.min(1, row[1] / peak);
    rgb[o + 2] = Math.min(1, row[2] / peak);
  });
  return { size, rgb };
}

/** A .cube file whose entries are the LUT blended with the identity by `intensity` (0..1): what ffmpeg's lut3d loads. */
export function lutToCube(lut: LutData, intensity: number): string {
  const n = lut.size;
  const out: string[] = [`LUT_3D_SIZE ${n}`];
  const f = (v: number) => (Math.round(v * 100000) / 100000).toString();
  let i = 0;
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++, i += 3) {
        const id = [r / (n - 1), g / (n - 1), b / (n - 1)];
        out.push(
          `${f(id[0] + (lut.rgb[i] - id[0]) * intensity)} ${f(id[1] + (lut.rgb[i + 1] - id[1]) * intensity)} ${f(id[2] + (lut.rgb[i + 2] - id[2]) * intensity)}`,
        );
      }
    }
  }
  return out.join("\n") + "\n";
}

const lutCache = new Map<string, LutData | Error | Promise<LutData>>();

/** Loads and parses a LUT file once. */
export function loadLut(path: string): Promise<LutData> {
  const hit = lutCache.get(path);
  if (hit instanceof Promise) return hit;
  if (hit instanceof Error) return Promise.reject(hit);
  if (hit) return Promise.resolve(hit);
  const p = backend
    .readText(path)
    .then((text) => parseLut(text, extOf(path)))
    .then((d) => {
      lutCache.set(path, d);
      return d;
    })
    .catch((e) => {
      const err = e instanceof Error ? e : new Error(String(e));
      lutCache.set(path, err);
      throw err;
    });
  lutCache.set(path, p);
  return p;
}

/** The parsed LUT if it is ready (starts loading it otherwise), so the preview can pick it up on a later frame. */
export function peekLut(path: string): LutData | null {
  const hit = lutCache.get(path);
  if (!hit) {
    loadLut(path).catch(() => {});
    return null;
  }
  return hit instanceof Promise || hit instanceof Error ? null : hit;
}
