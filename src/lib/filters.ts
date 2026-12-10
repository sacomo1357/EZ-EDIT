/**
 * Filters: one-click looks. A filter is a preset made of the same colour controls a clip already has
 * (basic sliders, wheels, HSL, curves), stored on the clip as `{ id, intensity }`. It is folded into the clip's
 * colour when the picture is drawn / exported (see `mergeFilter`, used by colorAt() in color.ts and colorFilters()
 * in export.ts), so the preview and the export share all the colour maths and the clip's own sliders stay untouched.
 */
import type { ClipColor, ClipFilter, ColorWheel, CurveChannel, CurvePoint, HslAdjust, HslBand, WheelRange } from "../types";
import { isIdentityCurve } from "./grade";
import { _t } from "./i18n";

/** The most filters the app ships with. */
export const FILTER_LIMIT = 40;

export type FilterGroup = "popular" | "portrait" | "scenery" | "film" | "mono" | "cinema" | "retro" | "mood";

export const FILTER_GROUPS: { id: FilterGroup; label: string }[] = [
  { id: "popular", label: _t("인기") },
  { id: "portrait", label: _t("인물") },
  { id: "scenery", label: _t("풍경") },
  { id: "film", label: _t("필름") },
  { id: "mono", label: _t("흑백") },
  { id: "cinema", label: _t("시네마") },
  { id: "retro", label: _t("레트로") },
  { id: "mood", label: _t("감성") },
];

/** What a filter changes, at full strength. Missing = neutral. */
export interface FilterLook {
  exposure?: number;
  contrast?: number;
  highlights?: number;
  shadows?: number;
  saturation?: number;
  temperature?: number;
  tint?: number;
  sharpen?: number;
  vignette?: number;
  grain?: number;
  wheels?: Partial<Record<WheelRange, ColorWheel>>;
  hsl?: Partial<Record<HslBand, HslAdjust>>;
  curves?: Partial<Record<CurveChannel, CurvePoint[]>>;
}

export interface FilterDef {
  id: string;
  name: string;
  group: FilterGroup;
  look: FilterLook;
}

/* ---------- tiny builders ---------- */

/** A wheel puck by hue (0 red, 60 yellow, 120 green, 180 cyan, 240 blue, 300 magenta), strength 0..1 and level. */
const wheel = (hue: number, r: number, lum = 0): ColorWheel => ({
  x: Math.round(Math.cos((hue * Math.PI) / 180) * r * 1000) / 1000,
  y: Math.round(Math.sin((hue * Math.PI) / 180) * r * 1000) / 1000,
  lum,
});
const hsl = (h: number, s: number, l = 0): HslAdjust => ({ h, s, l });
/** Lifted blacks / lowered whites: the faded, matte look. */
const matte = (black: number, white = 1): CurvePoint[] => [
  { x: 0, y: black },
  { x: 1, y: white },
];
/** A gentle S curve; `k` 0..0.2 */
const sCurve = (k: number): CurvePoint[] => [
  { x: 0, y: 0 },
  { x: 0.25, y: 0.25 - k },
  { x: 0.75, y: 0.75 + k },
  { x: 1, y: 1 },
];

const f = (id: string, name: string, group: FilterGroup, look: FilterLook): FilterDef => ({ id, name, group, look });

/** Exactly five per group. Names are the translation keys. */
export const FILTERS: FilterDef[] = [
  // popular
  f("vivid", _t("선명"), "popular", { saturation: 35, contrast: 15, sharpen: 20 }),
  f("fresh", _t("청량"), "popular", { temperature: -15, saturation: 15, exposure: 8, contrast: 8, hsl: { cyan: hsl(0, 20) } }),
  f("warm", _t("따뜻함"), "popular", { temperature: 35, tint: 5, saturation: 10, exposure: 5 }),
  f("cool", _t("차가움"), "popular", { temperature: -35, tint: -3, saturation: 5 }),
  f("bright", _t("밝게"), "popular", { exposure: 25, shadows: 25, contrast: -8, saturation: 8 }),

  // portrait
  f("skin", _t("피부톤"), "portrait", { exposure: 12, temperature: 12, saturation: -5, highlights: -10, contrast: -8, wheels: { midtones: wheel(25, 0.2) } }),
  f("radiant", _t("화사"), "portrait", { exposure: 20, contrast: -10, saturation: 10, shadows: 20, wheels: { highlights: wheel(40, 0.15) } }),
  f("peach", _t("복숭아"), "portrait", { temperature: 18, tint: 12, saturation: 5, exposure: 10, wheels: { shadows: wheel(15, 0.25) } }),
  f("porcelain", _t("맑은 얼굴"), "portrait", { exposure: 18, saturation: -10, contrast: -5, shadows: 15, temperature: 5 }),
  f("soft", _t("소프트"), "portrait", { contrast: -18, highlights: -12, shadows: 15, saturation: -5, exposure: 6, curves: { luma: matte(0.04) } }),

  // scenery
  f("sky", _t("푸른 하늘"), "scenery", { saturation: 12, contrast: 10, hsl: { blue: hsl(0, 35, -10), cyan: hsl(0, 20) } }),
  f("forest", _t("초록 숲"), "scenery", { saturation: 8, temperature: -4, contrast: 10, hsl: { green: hsl(0, 30, -8) } }),
  f("sunset", _t("노을"), "scenery", {
    temperature: 40,
    tint: 8,
    saturation: 15,
    contrast: 12,
    wheels: { highlights: wheel(30, 0.35), shadows: wheel(280, 0.2) },
  }),
  f("autumn", _t("가을"), "scenery", { temperature: 30, saturation: 5, hsl: { yellow: hsl(-10, 25), orange: hsl(0, 20), green: hsl(-20, -30) } }),
  f("ocean", _t("바다"), "scenery", { temperature: -25, saturation: 15, contrast: 10, hsl: { cyan: hsl(0, 35), blue: hsl(0, 20) } }),

  // film
  f("gold", _t("골드 필름"), "film", {
    temperature: 22,
    contrast: 12,
    saturation: 15,
    grain: 20,
    vignette: 15,
    wheels: { shadows: wheel(50, 0.15) },
  }),
  f("fuji", _t("그린 필름"), "film", {
    saturation: 8,
    contrast: 10,
    temperature: -6,
    grain: 18,
    hsl: { green: hsl(0, 10) },
    wheels: { shadows: wheel(170, 0.15) },
  }),
  f("grainy", _t("필름 그레인"), "film", { grain: 45, contrast: 8, saturation: -5, vignette: 12 }),
  f("cross", _t("크로스 프로세스"), "film", { contrast: 20, saturation: 15, wheels: { shadows: wheel(180, 0.3), highlights: wheel(60, 0.3) } }),
  f("polaroid", _t("폴라로이드"), "film", {
    temperature: 12,
    saturation: -8,
    contrast: -5,
    vignette: 25,
    curves: { luma: matte(0.07, 0.95) },
    wheels: { shadows: wheel(190, 0.2) },
  }),

  // mono
  f("mono", _t("흑백"), "mono", { saturation: -100 }),
  f("monoHard", _t("강한 흑백"), "mono", { saturation: -100, contrast: 40, curves: { luma: sCurve(0.06) } }),
  f("monoSoft", _t("부드러운 흑백"), "mono", { saturation: -100, contrast: -15, exposure: 8, shadows: 20 }),
  f("sepia", _t("세피아"), "mono", {
    saturation: -100,
    contrast: 5,
    wheels: { shadows: wheel(30, 0.4), midtones: wheel(35, 0.55), highlights: wheel(45, 0.35) },
  }),
  f("noir", _t("누아르"), "mono", { saturation: -100, contrast: 35, exposure: -10, vignette: 40, grain: 25, curves: { luma: sCurve(0.06) } }),

  // cinema
  f("tealOrange", _t("틸 앤 오렌지"), "cinema", {
    contrast: 12,
    saturation: 8,
    wheels: { shadows: wheel(190, 0.5), highlights: wheel(35, 0.5) },
  }),
  f("blockbuster", _t("블록버스터"), "cinema", {
    contrast: 25,
    saturation: 10,
    temperature: -8,
    vignette: 20,
    sharpen: 15,
    wheels: { shadows: wheel(200, 0.35), highlights: wheel(40, 0.25) },
  }),
  f("cinematic", _t("시네마틱"), "cinema", {
    contrast: 15,
    saturation: -8,
    vignette: 25,
    curves: { luma: sCurve(0.04) },
    wheels: { shadows: wheel(200, 0.3), highlights: wheel(45, 0.2) },
  }),
  f("darkMood", _t("다크 무드"), "cinema", { exposure: -18, contrast: 20, saturation: -15, shadows: -10, vignette: 35, temperature: -8 }),
  f("cyber", _t("사이버펑크"), "cinema", {
    saturation: 30,
    contrast: 20,
    wheels: { shadows: wheel(290, 0.5), highlights: wheel(190, 0.4) },
  }),

  // retro
  f("vintage", _t("빈티지"), "retro", {
    saturation: -20,
    temperature: 18,
    contrast: -8,
    grain: 25,
    vignette: 25,
    curves: { luma: matte(0.06, 0.96) },
    wheels: { shadows: wheel(40, 0.2) },
  }),
  f("seventies", _t("70년대"), "retro", {
    temperature: 30,
    tint: 8,
    saturation: -5,
    contrast: 5,
    grain: 20,
    hsl: { orange: hsl(0, 20), yellow: hsl(-8, 0) },
    wheels: { shadows: wheel(20, 0.3) },
  }),
  f("nineties", _t("90년대"), "retro", {
    temperature: 8,
    saturation: 10,
    contrast: 10,
    grain: 30,
    vignette: 15,
    wheels: { highlights: wheel(60, 0.15) },
  }),
  f("faded", _t("바랜 사진"), "retro", { saturation: -30, contrast: -20, temperature: 10, curves: { luma: matte(0.12, 0.9) } }),
  f("vhs", _t("비디오 테이프"), "retro", {
    saturation: 20,
    contrast: 15,
    tint: 10,
    grain: 35,
    vignette: 10,
    wheels: { shadows: wheel(220, 0.3), highlights: wheel(340, 0.2) },
  }),

  // mood
  f("pastel", _t("파스텔"), "mood", {
    exposure: 15,
    contrast: -22,
    saturation: -12,
    shadows: 30,
    curves: { luma: matte(0.1) },
    wheels: { highlights: wheel(330, 0.15) },
  }),
  f("dreamy", _t("몽환"), "mood", {
    exposure: 12,
    contrast: -18,
    saturation: 8,
    tint: 12,
    vignette: 10,
    wheels: { shadows: wheel(280, 0.25), highlights: wheel(320, 0.2) },
  }),
  f("romantic", _t("로맨틱"), "mood", {
    temperature: 12,
    tint: 14,
    saturation: 8,
    exposure: 10,
    contrast: -8,
    hsl: { red: hsl(0, 15) },
    wheels: { highlights: wheel(340, 0.25) },
  }),
  f("blue", _t("우울"), "mood", { temperature: -22, saturation: -28, contrast: 8, exposure: -8, wheels: { shadows: wheel(220, 0.3) } }),
  f("neon", _t("네온 나이트"), "mood", {
    exposure: -10,
    contrast: 25,
    saturation: 35,
    shadows: -15,
    vignette: 20,
    hsl: { blue: hsl(0, 30), magenta: hsl(0, 30) },
    wheels: { shadows: wheel(260, 0.4), highlights: wheel(320, 0.3) },
  }),
];

export const FILTER_BY_ID = new Map(FILTERS.map((x) => [x.id, x]));

/* ---------- applying a filter to a colour ---------- */

type BasicKey = "exposure" | "contrast" | "highlights" | "shadows" | "saturation" | "temperature" | "tint" | "sharpen" | "vignette" | "grain";
const BASIC: { key: BasicKey; min: number; max: number }[] = [
  { key: "exposure", min: -100, max: 100 },
  { key: "contrast", min: -100, max: 100 },
  { key: "highlights", min: -100, max: 100 },
  { key: "shadows", min: -100, max: 100 },
  { key: "saturation", min: -100, max: 100 },
  { key: "temperature", min: -100, max: 100 },
  { key: "tint", min: -100, max: 100 },
  { key: "sharpen", min: 0, max: 100 },
  { key: "vignette", min: 0, max: 100 },
  { key: "grain", min: 0, max: 100 },
];
const RANGES: WheelRange[] = ["shadows", "midtones", "highlights", "offset"];
const BANDS: HslBand[] = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "magenta"];
const CHANNELS: CurveChannel[] = ["luma", "r", "g", "b"];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The filter's definition and its strength 0..1, or null when the clip's filter does nothing. */
export function activeFilter(f?: ClipFilter): { def: FilterDef; amount: number } | null {
  const def = f && FILTER_BY_ID.get(f.id);
  const amount = f ? clamp(f.intensity / 100, 0, 1) : 0;
  return def && amount > 0 ? { def, amount } : null;
}

/** Does the filter change anything? */
export const hasFilter = (f?: ClipFilter) => !!activeFilter(f);

/**
 * `k` (a clip's own colour) with the filter laid on top: the sliders add up (clamped to their range), wheel and
 * HSL offsets add up, and a filter curve is used for each channel the clip has no curve of its own on.
 */
export function mergeFilter(k: ClipColor, filter?: ClipFilter): ClipColor {
  const act = activeFilter(filter);
  if (!act) return k;
  const { def, amount: a } = act;
  const L = def.look;
  const out: ClipColor = { ...k };
  for (const b of BASIC) {
    const add = (L[b.key] ?? 0) * a;
    if (add) out[b.key] = clamp((k[b.key] ?? 0) + add, b.min, b.max);
  }
  if (L.wheels) {
    const w = { ...k.wheels };
    for (const r of RANGES) {
      const fw = L.wheels[r];
      if (!fw) continue;
      const bw = w[r] ?? { x: 0, y: 0, lum: 0 };
      w[r] = { x: bw.x + fw.x * a, y: bw.y + fw.y * a, lum: clamp(bw.lum + fw.lum * a, -100, 100) };
    }
    out.wheels = w;
  }
  if (L.hsl) {
    const h = { ...k.hsl };
    for (const b of BANDS) {
      const fh = L.hsl[b];
      if (!fh) continue;
      const bh = h[b] ?? { h: 0, s: 0, l: 0 };
      h[b] = { h: clamp(bh.h + fh.h * a, -100, 100), s: clamp(bh.s + fh.s * a, -100, 100), l: clamp(bh.l + fh.l * a, -100, 100) };
    }
    out.hsl = h;
  }
  if (L.curves) {
    const c = { ...k.curves };
    for (const ch of CHANNELS) {
      const fc = L.curves[ch];
      if (!fc || (c[ch] && !isIdentityCurve(c[ch]))) continue;
      c[ch] = fc.map((p) => ({ x: p.x, y: p.x + (p.y - p.x) * a }));
    }
    out.curves = c;
  }
  return out;
}

/** How much the filter adds to one basic slider (before clamping) — for sliders that are keyframed. */
export function filterOffset(filter: ClipFilter | undefined, key: BasicKey): number {
  const act = activeFilter(filter);
  return act ? (act.def.look[key] ?? 0) * act.amount : 0;
}
