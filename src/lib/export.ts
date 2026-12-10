import type { Clip, Project } from "../types";
import { settings } from "./settings";
import { effectById, guard } from "./plugins/registry";
import { backend } from "./backend";
import { axisScale, getMedia, hasCurve, hasSpeed, isFreeze, isReverse, projectDuration, speedOf, srcSpan, visualLayers, warp } from "./project";
import { DEFAULT_COLOR, colorParams, hasColor, loadLut, lutToCube } from "./color";
import { filterOffset, mergeFilter } from "./filters";
import { gradeLut } from "./grade";
import { colorProp, hasKeyframes, propAt, samplePoints } from "./keyframes";
import type { ColorKfKey } from "./keyframes";
import {
  COMBO_AMP,
  type AnimDelta,
  type AnimField,
  animAffects,
  edgeSpans,
  inDelta,
  outDelta,
} from "./animation";
import type { KfProp } from "../types";
import { clipSize } from "./render";
import { innerProject } from "./compound";
import { FFMPEG_BLEND, blendOf, chromaCbCr, chromaParams, despillSpec, hasChroma, hexToRgb, lumaOf, motionBlurSpec } from "./effects";
import { drawText } from "./text";
import {
  type TransSide,
  clipHandles,
  clipTrans,
  isWipe,
  sideDelta,
  sideWindow,
  transAffects,
  visualTransform,
} from "./transitions";
import { _t } from "./i18n";

export type VideoContainer = "mp4" | "mov";
export type AudioFormat = "mp3" | "wav" | "m4a" | "flac";

export type Resolution = 480 | 720 | 1080 | 1440 | 2160 | 4320;
export type Fps = 24 | 25 | 30 | 50 | 60;
export type VideoCodec = "h264" | "hevc" | "av1" | "prores";
export type ProResProfile = "proxy" | "lt" | "standard" | "hq" | "4444";
export type Quality = "low" | "medium" | "high" | "custom";

export interface VideoExportSettings {
  kind: "video";
  container: VideoContainer;
  resolution: Resolution;
  fps: Fps;
  codec: VideoCodec;
  /** ProRes profile (used when codec === "prores", defaults to "standard") */
  proresProfile?: ProResProfile;
  quality: Quality;
  /** custom quality only */
  bitrateMbps: number;
  rateControl: "vbr" | "cbr";
  /** use a GPU encoder (and hardware decoding) when one works on this machine */
  hwAccel: boolean;
  /** working hardware encoders reported by the backend, e.g. ["h264_nvenc"] */
  hwEncoders: string[];
  outPath: string;
}

const PRORES_LABEL: Record<ProResProfile, string> = {
  proxy: "ProRes 422 Proxy",
  lt: "ProRes 422 LT",
  standard: "ProRes 422",
  hq: "ProRes 422 HQ",
  "4444": "ProRes 4444",
};

export function codecLabel(codec: VideoCodec, proresProfile: ProResProfile = "standard") {
  if (codec === "h264") return "H.264";
  if (codec === "hevc") return "HEVC";
  if (codec === "av1") return "AV1";
  return PRORES_LABEL[proresProfile];
}

/** Picks the GPU encoder for a codec, if hardware acceleration is on and one is available. */
export function pickHwEncoder(codec: VideoCodec, hwAccel: boolean, available: string[], maxDim = 0) {
  if (!hwAccel || codec === "prores") return null;
  // Hardware H.264 encoders (NVENC/QSV/AMF) cap at 4096×4096; fall back to CPU for 8K.
  if (codec === "h264" && maxDim > 4096) return null;
  // the vendor picked in Preferences goes first; anything else that works is the fallback
  const pref = settings().hwVendor;
  const vendors = ["nvenc", "qsv", "amf"];
  const order = pref === "auto" ? vendors : [pref, ...vendors.filter((v) => v !== pref)];
  return order.map((v) => `${codec}_${v}`).find((e) => available.includes(e)) ?? null;
}

export function encoderLabel(enc: string | null, codec: VideoCodec) {
  if (!enc) {
    if (codec === "h264") return "CPU (x264)";
    if (codec === "hevc") return "CPU (x265)";
    if (codec === "av1") return "CPU (SVT-AV1)";
    return "CPU (ProRes)";
  }
  if (enc.endsWith("nvenc")) return "NVIDIA NVENC";
  if (enc.endsWith("qsv")) return "Intel Quick Sync";
  return "AMD AMF";
}

/** Constant-quality level per preset (lower = better). HEVC/AV1 use higher values for the same look. */
const QUALITY_Q: Record<Exclude<Quality, "custom">, number> = { low: 28, medium: 23, high: 19 };
const CODEC_Q_OFFSET: Record<Exclude<VideoCodec, "prores">, number> = { h264: 0, hevc: 3, av1: 7 };

function videoOutputPixFmt(s: VideoExportSettings) {
  if (s.codec === "prores") {
    return (s.proresProfile ?? "standard") === "4444" ? "yuv444p10le" : "yuv422p10le";
  }
  return "yuv420p";
}

function videoCodecArgs(s: VideoExportSettings, maxDim = 0): string[] {
  if (s.codec === "prores") {
    const profile = s.proresProfile ?? "standard";
    return ["-c:v", "prores_ks", "-profile:v", profile, "-vendor", "apl0", "-pix_fmt", videoOutputPixFmt(s)];
  }
  const enc = pickHwEncoder(s.codec, s.hwAccel, s.hwEncoders, maxDim);
  const custom = s.quality === "custom";
  const q = custom ? 0 : QUALITY_Q[s.quality as Exclude<Quality, "custom">] + CODEC_Q_OFFSET[s.codec];
  const b = Math.max(0.5, s.bitrateMbps);
  const rate = custom
    ? s.rateControl === "cbr"
      ? ["-b:v", `${b}M`, "-minrate", `${b}M`, "-maxrate", `${b}M`, "-bufsize", `${b * 2}M`]
      : ["-b:v", `${b}M`, "-maxrate", `${b * 1.5}M`, "-bufsize", `${b * 2}M`]
    : [];
  const out: string[] = [];
  if (!enc) {
    if (s.codec === "av1") {
      out.push("-c:v", "libsvtav1", "-preset", "6");
      if (custom) {
        // SVT-AV1 rejects -maxrate outside CRF and needs low-delay prediction for CBR
        out.push("-b:v", `${b}M`, ...(s.rateControl === "cbr" ? ["-svtav1-params", "rc=2:pred-struct=1"] : []));
      } else {
        out.push("-crf", String(q));
      }
    } else {
      out.push("-c:v", s.codec === "h264" ? "libx264" : "libx265", "-preset", "medium");
      out.push(...(custom ? rate : ["-crf", String(q)]));
    }
  } else if (enc.endsWith("nvenc")) {
    out.push("-c:v", enc, "-preset", "p5", "-tune", "hq");
    out.push(...(custom ? ["-rc", s.rateControl, ...rate] : ["-rc", "vbr", "-cq", String(q), "-b:v", "0"]));
  } else if (enc.endsWith("qsv")) {
    out.push("-c:v", enc, "-preset", "slower");
    out.push(...(custom ? rate : ["-global_quality", String(q)]));
  } else {
    out.push("-c:v", enc, "-quality", "quality");
    if (custom) {
      out.push("-rc", s.rateControl === "cbr" ? "cbr" : "vbr_peak", ...rate);
    } else if (s.codec === "av1") {
      // av1_amf qp_i/qp_p use 0..255 qindex, whereas qvbr_quality_level uses the 0..51 scale
      out.push("-rc", "qvbr", "-qvbr_quality_level", String(q));
    } else {
      out.push("-rc", "cqp", "-qp_i", String(q), "-qp_p", String(q));
    }
  }
  out.push("-pix_fmt", enc === "av1_qsv" ? "nv12" : "yuv420p");
  // Apple players need the hvc1 tag to play HEVC in MP4/MOV
  if (s.codec === "hevc") out.push("-tag:v", "hvc1");
  return out;
}

/** Apple ProRes target bitrates at 1080p30 (Mbps). Intra-frame, so they scale linearly with pixels & fps. */
const PRORES_MBPS_1080P30: Record<ProResProfile, number> = {
  proxy: 45,
  lt: 102,
  standard: 147,
  hq: 220,
  "4444": 330,
};

/** Rough output size in MB: exact for custom bitrate, an estimate for quality presets / ProRes profiles. */
export function estimateSizeMB(
  p: Project,
  s: Pick<VideoExportSettings, "resolution" | "fps" | "codec" | "proresProfile" | "quality" | "bitrateMbps">,
  seconds: number,
) {
  const { width, height } = exportSize(p, s.resolution);
  const pixels = (width * height) / (1920 * 1080);
  if (s.codec === "prores") {
    const base = PRORES_MBPS_1080P30[s.proresProfile ?? "standard"];
    const mbps = base * pixels * (s.fps / 30);
    return ((mbps + 1.536) * seconds) / 8;
  }
  let mbps: number;
  if (s.quality === "custom") mbps = s.bitrateMbps;
  else {
    const base = { low: 4, medium: 8, high: 14 }[s.quality]; // H.264 1080p30
    const mult = s.codec === "av1" ? 0.45 : s.codec === "hevc" ? 0.6 : 1;
    mbps = base * Math.pow(pixels, 0.85) * Math.pow(s.fps / 30, 0.7) * mult;
  }
  return ((mbps + 0.192) * seconds) / 8;
}

export interface AudioExportSettings {
  kind: "audio";
  format: AudioFormat;
  /** kbps; ignored for lossless formats */
  bitrate: number;
  outPath: string;
}

export type ExportSettings = VideoExportSettings | AudioExportSettings;

export const LOSSLESS: AudioFormat[] = ["wav", "flac"];

export function exportSize(p: Project, resolution: number) {
  const k = resolution / Math.min(p.width, p.height);
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return { k, width: even(p.width * k), height: even(p.height * k) };
}

const n = (v: number) => (Math.round(v * 10000) / 10000).toString();

/** Rasterises a text clip at its final on-screen size so ffmpeg only has to rotate/position it. */
async function renderTextPng(c: Clip, scaleX: number, scaleY: number): Promise<string> {
  const size = clipSize({ width: 1, height: 1 } as Project, c);
  const cv = document.createElement("canvas");
  cv.width = Math.max(1, Math.ceil(size.w * scaleX));
  cv.height = Math.max(1, Math.ceil(size.h * scaleY));
  const ctx = cv.getContext("2d")!;
  ctx.scale(scaleX, scaleY);
  drawText(ctx, c.text!);
  const b64 = cv.toDataURL("image/png").split(",")[1];
  return backend.writeExportAsset(`text_${c.id}.png`, b64);
}

/** Collects ffmpeg inputs; a clip's media input is shared by its video and audio chains. */
class Inputs {
  args: string[] = [];
  private count = 0;
  private byClip = new Map<string, number>();
  private seq = 0;
  /** decode source video on the GPU (falls back to software automatically) */
  constructor(private hwDecode = false) {}

  add(args: string[]) {
    this.args.push(...args);
    return this.count++;
  }

  /** a number never handed out before: keeps filter labels unique across nested (compound) graphs */
  nextId() {
    return this.seq++;
  }

  media(p: Project, c: Clip, fps: number) {
    const hit = this.byClip.get(c.id);
    if (hit != null) return hit;
    const m = getMedia(p, c.mediaId)!;
    const idx =
      c.type === "image"
        ? this.add(["-loop", "1", "-framerate", String(fps), "-t", n(c.duration), "-i", m.path])
        : this.add([
            ...(this.hwDecode && c.type === "video" ? ["-hwaccel", "auto"] : []),
            "-ss",
            n(c.in),
            "-t",
            // the source range the clip plays: longer than the clip when sped up, a single frame for a freeze
            n(isFreeze(c) ? 0.5 : srcSpan(c)),
            "-i",
            m.path,
          ]);
    this.byClip.set(c.id, idx);
    return idx;
  }

  /**
   * Picture source for a clip shown `pre` s before its start and `post` s after its end (transition
   * handles). Uses real source frames where the file has them; the rest is held by `tpad`.
   * Returns the input index and the head filters that place it on the timeline.
   */
  visual(p: Project, c: Clip, fps: number, pre: number, post: number) {
    const place = (freezePre: number, freezePost: number) => {
      const head = ["setpts=PTS-STARTPTS", ...videoSpeedFilters(c, fps)];
      if (freezePre > 1e-4 || freezePost > 1e-4) {
        head.push(`tpad=start_duration=${n(freezePre)}:start_mode=clone:stop_duration=${n(freezePost)}:stop_mode=clone`);
      }
      head.push(`setpts=PTS+${n(c.start - pre)}/TB`);
      return head;
    };
    if (pre <= 0 && post <= 0) return { input: this.media(p, c, fps), head: place(0, 0) };
    // sped-up / reversed / frozen clips don't map handles onto source frames: the edge frames are held instead
    if (c.type === "video" && (hasSpeed(c) || isFreeze(c))) return { input: this.media(p, c, fps), head: place(pre, post) };
    const m = getMedia(p, c.mediaId)!;
    const span = c.duration + pre + post;
    if (c.type === "image") {
      return { input: this.add(["-loop", "1", "-framerate", String(fps), "-t", n(span), "-i", m.path]), head: place(0, 0) };
    }
    // a separate input: the shared one (also feeding the audio mix) must keep the clip's exact range
    const aPre = Math.min(pre, c.in);
    const aPost = Math.min(post, Math.max(0, m.duration - c.in - c.duration));
    const input = this.add([
      ...(this.hwDecode ? ["-hwaccel", "auto"] : []),
      "-ss",
      n(c.in - aPre),
      "-t",
      n(c.duration + aPre + aPost),
      "-i",
      m.path,
    ]);
    return { input, head: place(pre - aPre, post - aPost) };
  }
}

const GEO_PROPS = ["x", "y", "scale", "scaleX", "scaleY", "rotation"] as const;

/** Re-times a clip's picture from its source range to its timeline length (the stream starts at pts 0). */
function videoSpeedFilters(c: Clip, fps: number): string[] {
  if (c.type !== "video") return [];
  if (isFreeze(c)) {
    // one frame, held for the whole clip
    return ["trim=end_frame=1", "setpts=PTS-STARTPTS", `tpad=stop_duration=${n(c.duration + 1 / fps)}:stop_mode=clone`];
  }
  const f: string[] = [];
  if (isReverse(c)) f.push("reverse", "setpts=PTS-STARTPTS");
  if (hasCurve(c)) f.push(`setpts='${curveSetpts(c)}'`);
  else if (speedOf(c) !== 1) f.push(`setpts=PTS/${n(speedOf(c))}`);
  return f;
}

/** Pieces a speed ramp is cut into for export (more = smoother ramp, longer filter graph). */
const CURVE_SEGS = 16;

/**
 * Knots of a speed ramp: u = timeline seconds into the clip, s = seconds into the clip's (forward-running)
 * source window. For a reversed clip the stream is flipped first, so the same mapping applies.
 */
function curveKnots(c: Clip) {
  const span = srcSpan(c);
  const pts = c.speed!.curve!;
  return Array.from({ length: CURVE_SEGS + 1 }, (_, k) => {
    const x = k / CURVE_SEGS;
    return { u: x * c.duration, s: span * warp(pts, x) };
  });
}

/** setpts expression mapping a source timestamp to its place on the timeline (piecewise linear through the knots). */
function curveSetpts(c: Clip) {
  const k = curveKnots(c);
  const T = "(PTS*TB)";
  const lin = (i: number) => `(${n(k[i].u)}+(${T}-${n(k[i].s)})*${(k[i + 1].u - k[i].u) / Math.max(1e-6, k[i + 1].s - k[i].s)})/TB`;
  let e = lin(k.length - 2);
  for (let i = k.length - 3; i >= 0; i--) e = `if(lt(${T},${n(k[i + 1].s)}),${lin(i)},${e})`;
  return e;
}

/** Audio counterpart: atempo keeps the pitch, asetrate shifts it with the speed. Expects 48 kHz input. */
function audioSpeedFilters(c: Clip): string[] {
  const f: string[] = [];
  if (isReverse(c)) f.push("areverse");
  if (speedOf(c) === 1) return f;
  return [...f, ...tempoFilters(speedOf(c), c.speed?.keepPitch ?? true)];
}

function tempoFilters(rate: number, keepPitch: boolean): string[] {
  let r = rate;
  const f: string[] = [];
  if (keepPitch) {
    // atempo accepts 0.5..100 per instance
    while (r < 0.5) {
      f.push("atempo=0.5");
      r /= 0.5;
    }
    f.push(`atempo=${n(Math.min(100, r))}`);
  } else {
    f.push(`asetrate=${Math.round(48000 * r)}`, "aresample=48000");
  }
  return f;
}

/**
 * Audio of a speed-ramped clip: the (already 48 kHz stereo) input is cut into CURVE_SEGS pieces of equal
 * timeline length, each re-timed at its own constant speed, and joined again. Returns the output label.
 */
function curveAudio(c: Clip, idx: number, tag: string, filters: string[]): string {
  const k = curveKnots(c);
  const keep = c.speed?.keepPitch ?? true;
  const outs = k.slice(0, -1).map((_, i) => `[${tag}_${i}]`);
  filters.push(
    `[${idx}:a]asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo${isReverse(c) ? ",areverse" : ""},asplit=${CURVE_SEGS}${outs.join("")}`,
  );
  const joined: string[] = [];
  for (let i = 0; i < CURVE_SEGS; i++) {
    const dur = k[i + 1].u - k[i].u;
    const rate = Math.max(0.1, Math.min(100, (k[i + 1].s - k[i].s) / Math.max(1e-6, dur)));
    filters.push(
      `${outs[i]}atrim=start=${n(k[i].s)}:end=${n(k[i + 1].s)},asetpts=PTS-STARTPTS,${tempoFilters(rate, keep).join(",")}[${tag}_t${i}]`,
    );
    joined.push(`[${tag}_t${i}]`);
  }
  filters.push(`${joined.join("")}concat=n=${CURVE_SEGS}:v=0:a=1[${tag}_c]`);
  return `${tag}_c`;
}

/**
 * Colour correction as ffmpeg filters, in the order of the preview shader (see colorParams()):
 * per-channel tone (lutrgb) → saturation (colorchannelmixer) → LUT (lut3d on a file already blended with
 * the identity at the chosen intensity) → 3×3 sharpen (convolution) → vignette (geq). All keep the alpha.
 */
/** Plugin effects the last export could not apply (preview-only effect, or its plugin is off). */
const skippedFx = new Set<string>();

/** ffmpeg filters from the plugin effects of a clip. */
function pluginFilters(p: Project, c: Clip, fps: number): string[] {
  if (!c.fx?.length) return [];
  const out: string[] = [];
  for (const fx of c.fx) {
    if (fx.off) continue;
    const def = effectById(fx.id);
    if (!def) {
      skippedFx.add(_t("{0} (플러그인이 꺼져 있음)", fx.id));
      continue;
    }
    if (!def.ffmpeg) {
      skippedFx.add(_t("{0} (미리보기 전용)", def.name));
      continue;
    }
    const r = guard(def.pluginId, `ffmpeg:${def.id}`, () => def.ffmpeg!(fx.params, { fps, duration: c.duration, clip: c, project: p }));
    for (const f of Array.isArray(r) ? r : r ? [r] : []) if (typeof f === "string" && f.trim()) out.push(f.trim());
  }
  return out;
}

async function colorFilters(c: Clip): Promise<string[]> {
  if (!hasColor(c)) return [];
  const own = c.color ?? DEFAULT_COLOR;
  // the clip's colour with its filter laid on top; a keyframed slider gets the filter's share added as an offset
  const k = mergeFilter(own, c.filter);
  const q = colorParams(k);
  const f: string[] = ["format=rgba"];

  // Keyframed sliders can't go through lutrgb / colorchannelmixer (no time variable there), so those stages
  // become per-pixel `geq` passes whose parameters are expressions of the timeline time T.
  const U = `(T-${n(c.start)})`;
  const anim = (key: ColorKfKey) => hasKeyframes(c, colorProp(key));
  const off = (key: ColorKfKey) => filterOffset(c.filter, key);
  const ex = (key: ColorKfKey) => (anim(key) ? `(${propExpr(c, colorProp(key), U)}+${n(off(key))})` : n(k[key] ?? 0));
  /** the largest value a keyframed slider reaches (for the stages that can't be animated) */
  const peak = (key: ColorKfKey) =>
    anim(key) ? Math.max(...samplePoints(c, colorProp(key)).map((p) => p.v)) + off(key) : (k[key] ?? 0);

  const toneAnim = (["exposure", "temperature", "tint", "shadows", "highlights", "contrast"] as const).some(anim);
  const toneOn =
    q.gain.some((g) => Math.abs(g - 1) > 1e-6) || q.shadows !== 0 || q.highlights !== 0 || Math.abs(q.contrast - 1) > 1e-6;
  if (toneAnim) {
    const e = `pow(2,(${ex("exposure")})/100*1.5)`;
    const t = `(${ex("temperature")})/100`;
    const ti = `(${ex("tint")})/100`;
    const gains = [`${e}*(1+0.3*${t})`, `${e}*(1-0.2*${ti})`, `${e}*(1-0.3*${t})`];
    const ch = (plane: "r" | "g" | "b", i: number) =>
      [
        `st(0,${gains[i]})`,
        `st(1,0.3*(${ex("shadows")})/100)`,
        `st(2,0.3*(${ex("highlights")})/100)`,
        `st(3,1+(${ex("contrast")})/100)`,
        `st(4,clip(${plane}(X,Y)/255*ld(0),0,1))`,
        "st(4,clip(ld(4)+ld(1)*pow(1-ld(4),3)+ld(2)*pow(ld(4),3),0,1))",
        "clip((ld(4)-0.5)*ld(3)+0.5,0,1)*255",
      ].join(";");
    f.push(`geq=r='${ch("r", 0)}':g='${ch("g", 1)}':b='${ch("b", 2)}':a='alpha(X,Y)'`, "format=rgba");
  } else if (toneOn) {
    const ch = (g: number) =>
      [
        `st(0,clip(val/maxval*${n(g)},0,1))`,
        `st(0,clip(ld(0)+${n(q.shadows)}*pow(1-ld(0),3)+${n(q.highlights)}*pow(ld(0),3),0,1))`,
        `clip((ld(0)-0.5)*${n(q.contrast)}+0.5,0,1)*maxval`,
      ].join(";");
    f.push(`lutrgb=r='${ch(q.gain[0])}':g='${ch(q.gain[1])}':b='${ch(q.gain[2])}'`);
  }

  if (anim("saturation")) {
    const pre = `st(0,1+(${ex("saturation")})/100);st(1,0.299*r(X,Y)+0.587*g(X,Y)+0.114*b(X,Y))`;
    const out = (plane: "r" | "g" | "b") => `${pre};clip(ld(1)+ld(0)*(${plane}(X,Y)-ld(1)),0,255)`;
    f.push(`geq=r='${out("r")}':g='${out("g")}':b='${out("b")}':a='alpha(X,Y)'`, "format=rgba");
  } else if (Math.abs(q.saturation - 1) > 1e-6) {
    const s = q.saturation;
    const [lr, lg, lb] = [0.299, 0.587, 0.114].map((l) => l * (1 - s));
    f.push(
      `colorchannelmixer=rr=${n(lr + s)}:rg=${n(lg)}:rb=${n(lb)}:gr=${n(lr)}:gg=${n(lg + s)}:gb=${n(lb)}:br=${n(lr)}:bg=${n(lg)}:bb=${n(lb + s)}`,
    );
  }

  // HSL / curves / wheels, baked into one small LUT (the preview samples the same data)
  const grade = gradeLut(k);
  if (grade) {
    const file = await backend.writeExportAsset(`grade_${c.id}.cube`, utf8Base64(lutToCube(grade.data, 1)));
    f.push(`lut3d=file='${graphPath(file)}':interp=trilinear`);
  }

  if (k.lut && k.lut.intensity > 0) {
    try {
      const lut = await loadLut(k.lut.path);
      const file = await backend.writeExportAsset(`lut_${c.id}.cube`, utf8Base64(lutToCube(lut, k.lut.intensity / 100)));
      f.push(`lut3d=file='${graphPath(file)}':interp=trilinear`);
    } catch (e) {
      throw new Error(_t("LUT를 불러올 수 없습니다 ({0}): {1}", k.lut.name, e instanceof Error ? e.message : String(e)));
    }
  }

  // the convolution matrix is fixed per filter, so an animated sharpen uses its peak for the whole clip
  const sharpen = Math.max(0, Math.min(1, peak("sharpen") / 100));
  if (sharpen > 0) {
    // centre 1+4a, the four neighbours -a (same as the preview); alpha plane is left alone
    const m = `0 ${n(-sharpen)} 0 ${n(-sharpen)} ${n(1 + 4 * sharpen)} ${n(-sharpen)} 0 ${n(-sharpen)} 0`;
    f.push("format=gbrap", `convolution=0m='${m}':1m='${m}':2m='${m}'`, "format=rgba");
  }

  if (anim("vignette") || q.vignette > 0) {
    const pre = "st(0,clip((hypot((X+0.5)/W-0.5,(Y+0.5)/H-0.5)*1.41421356-0.25)/0.75,0,1))";
    const amt = anim("vignette") ? `clip((${ex("vignette")})/100,0,1)` : n(q.vignette);
    const fac = `(1-${amt}*ld(0)*ld(0)*(3-2*ld(0)))`;
    f.push(`geq=r='${pre};r(X,Y)*${fac}':g='${pre};g(X,Y)*${fac}':b='${pre};b(X,Y)*${fac}':a='alpha(X,Y)'`, "format=rgba");
  }

  // film grain: temporal uniform noise on the colour planes (strength can't be animated: the peak is used)
  const grain = Math.max(0, Math.min(1, peak("grain") / 100));
  if (grain > 0) {
    const s = Math.max(1, Math.round(grain * 50));
    f.push(`noise=c0s=${s}:c1s=${s}:c2s=${s}:c0f=t+u:c1f=t+u:c2f=t+u`, "format=rgba");
  }
  return f;
}

function utf8Base64(text: string) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * The filter graph goes to a file (`-/filter_complex <file>`): animated clips produce long
 * expressions that would overflow Windows' 32K command-line limit.
 */
async function graphFile(filters: string[]) {
  return backend.writeExportAsset("graph.txt", utf8Base64(filters.join(";\n")));
}

/** Path inside a filtergraph option: forward slashes, drive colon escaped (quoted by the caller). */
function graphPath(path: string) {
  return path.replace(/\\/g, "/").replace(/:/g, "\\:");
}

/**
 * ffmpeg expression for a property over clip-local time `u` (an expression string):
 * the static value, or a piecewise-linear chain through the keyframe curve (eased segments subdivided).
 */
function propExpr(c: Clip, prop: KfProp, u: string): string {
  if (!hasKeyframes(c, prop)) return n(propAt(c, prop, 0));
  return pwlExpr(samplePoints(c, prop), u);
}

/** Piecewise-linear expression through points (held flat before the first / after the last). */
function pwlExpr(pts: { t: number; v: number }[], u: string): string {
  let e = n(pts[pts.length - 1].v);
  for (let i = pts.length - 2; i >= 0; i--) {
    const a = pts[i];
    const b = pts[i + 1];
    const span = b.t - a.t;
    const seg = span <= 1e-6 ? n(b.v) : `${n(a.v)}+(${n(b.v - a.v)})*(${u}-${n(a.t)})/${n(span)}`;
    e = `if(lt(${u},${n(b.t)}),${seg},${e})`;
  }
  return `if(lt(${u},${n(pts[0].t)}),${n(pts[0].v)},${e})`;
}

const NEUTRAL: Record<AnimField, number> = { dx: 0, dy: 0, sm: 1, rot: 0, om: 1 };
/** transparent px around a frame before `perspective` (see animatedChain) */
const BORDER = 2;
const EDGE_STEPS = 16;

/**
 * Expression for one animation-preset field over clip-local time u: the entrance and exit are sampled
 * piecewise-linearly over their windows, the combo loop is written analytically (it spans the whole clip).
 * Offsets are summed, multipliers multiplied.
 */
function animExpr(c: Clip, f: AnimField, u: string): string {
  const mul = f === "sm" || f === "om";
  const parts: string[] = [];
  const { inD, outD } = edgeSpans(c);
  const sample = (fn: (c: Clip, u: number) => AnimDelta, t0: number, t1: number) => {
    const pts = [];
    for (let i = 0; i <= EDGE_STEPS; i++) {
      const t = t0 + ((t1 - t0) * i) / EDGE_STEPS;
      pts.push({ t, v: fn(c, t)[f] });
    }
    if (pts.every((p) => Math.abs(p.v - NEUTRAL[f]) < 1e-6)) return;
    parts.push(`(${pwlExpr(pts, u)})`);
  };
  if (c.anim?.in && inD > 0) sample(inDelta, 0, inD);
  if (c.anim?.out && outD > 0) sample(outDelta, c.duration - outD, c.duration);
  const combo = c.anim?.combo;
  if (combo) {
    const P = n(Math.max(0.05, combo.period));
    const ph = `(2*PI*${u}/${P})`;
    const e = {
      pulse: { sm: `(1+${COMBO_AMP.pulse}*sin(${ph}))` },
      swing: { rot: `(${COMBO_AMP.swing}*sin(${ph}))` },
      float: { dy: `(${COMBO_AMP.float}*sin(${ph}))` },
      shake: { dx: `(${COMBO_AMP.shakeX}*sin(${ph}))`, dy: `(${COMBO_AMP.shakeY}*sin(2*${ph}))` },
      spin: { rot: `(360*${u}/${P})` },
      blink: { om: `(1-${COMBO_AMP.blink}*(1-cos(${ph})))` },
    }[combo.type] as Partial<Record<AnimField, string>>;
    if (e[f]) parts.push(e[f]!);
  }
  if (!parts.length) return n(NEUTRAL[f]);
  return parts.join(mul ? "*" : "+");
}

/**
 * Expression for a transition's contribution to one field over raw clip-local time u (negative in the
 * lead-in handle): each side is sampled over its window and held flat (neutral) outside it.
 */
function transExpr(p: Project, c: Clip, f: AnimField, u: string): string | null {
  const tr = clipTrans(p, c);
  const mul = f === "sm" || f === "om";
  const parts: string[] = [];
  const sample = (side: TransSide, which: "a" | "b") => {
    const { t0 } = sideWindow(side);
    const pts = [];
    for (let i = 0; i <= EDGE_STEPS; i++) {
      const q = i / EDGE_STEPS;
      pts.push({ t: t0 - c.start + side.d * q, v: sideDelta(side.type, which, q, p.width, p.height)[f] });
    }
    if (pts.every((x) => Math.abs(x.v - NEUTRAL[f]) < 1e-6)) return;
    parts.push(`(${pwlExpr(pts, u)})`);
  };
  if (tr.in) sample(tr.in, "b");
  if (tr.out) sample(tr.out, "a");
  return parts.length ? parts.join(mul ? "*" : "+") : null;
}

/**
 * Wipe transition: multiplies the clip's alpha by a moving edge in its own box (before rotation and
 * placement), only while the wipe runs. T is timeline time because the stream was placed with setpts.
 */
function wipeFilters(p: Project, c: Clip): string[] {
  const side = clipTrans(p, c).in;
  if (!side || !isWipe(side.type)) return [];
  const { t0, t1 } = sideWindow(side);
  const Q = `clip((T-${n(t0)})/${n(side.d)},0,1)`;
  const soft = "(W*0.02+1)";
  const mask = side.type === "wipeR" ? `clip((W*${Q}-X)/${soft},0,1)` : `clip((X-W*(1-${Q}))/${soft},0,1)`;
  return [`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*${mask}':enable='between(t,${n(t0)},${n(t1)})'`];
}

/**
 * Chroma key. Without shadow retention this is ffmpeg's `chromakey` (fast); with it, one `geq` that
 * does the same CbCr distance and brings the darkness of shaded screen areas back as black.
 */
function chromaFilters(c: Clip): string[] {
  if (!hasChroma(c)) return [];
  const keyed = keyFilters(c);
  const ds = despillSpec(c.chroma!);
  if (!ds) return keyed;
  // despill: the key channel is pulled down to the average of the other two where it sticks out (as in the preview)
  const planes = ["r", "g", "b"] as const;
  const k = planes[ds.channel];
  const [o1, o2] = [planes[(ds.channel + 1) % 3], planes[(ds.channel + 2) % 3]];
  const fix = `${k}(X,Y)-${n(ds.amount)}*max(0,${k}(X,Y)-(${o1}(X,Y)+${o2}(X,Y))/2)`;
  const expr = (p: (typeof planes)[number]) => (p === k ? fix : `${p}(X,Y)`);
  return [...keyed, `geq=r='${expr("r")}':g='${expr("g")}':b='${expr("b")}':a='alpha(X,Y)'`, "format=rgba"];
}

/** The key itself: transparent where the picture is close to the key colour. */
function keyFilters(c: Clip): string[] {
  const ch = c.chroma!;
  const { similarity, blend } = chromaParams(ch);
  const [kr, kg, kb] = hexToRgb(ch.color);
  if (ch.shadow <= 0) {
    const hex = [kr, kg, kb].map((v) => v.toString(16).padStart(2, "0")).join("");
    return ["format=yuva444p", `chromakey=color=0x${hex}:similarity=${n(similarity)}:blend=${n(blend)}`, "format=rgba"];
  }
  const [kcb, kcr] = chromaCbCr(kr, kg, kb);
  const ky = Math.max(1, lumaOf(kr, kg, kb));
  const pre = [
    "st(0,r(X,Y))",
    "st(1,g(X,Y))",
    "st(2,b(X,Y))",
    "st(3,128+(-0.168736*ld(0)-0.331264*ld(1)+0.5*ld(2)))",
    "st(4,128+(0.5*ld(0)-0.418688*ld(1)-0.081312*ld(2)))",
    // 5 = alpha from the key distance, 6 = shadow part, 7 = resulting alpha
    `st(5,clip((hypot(ld(3)-${n(kcb)},ld(4)-${n(kcr)})/360.6245-${n(similarity)})/${n(blend)},0,1))`,
    `st(6,clip(1-(0.299*ld(0)+0.587*ld(1)+0.114*ld(2))/${n(ky)},0,1)*${n(Math.min(1, ch.shadow / 100))}*(1-ld(5)))`,
    "st(7,ld(5)+(1-ld(5))*ld(6))",
  ].join(";");
  const colour = (reg: number) => `${pre};ld(${reg})*ld(5)/max(ld(7),0.0001)`;
  return [
    "format=rgba",
    `geq=r='${colour(0)}':g='${colour(1)}':b='${colour(2)}':a='${pre};alpha(X,Y)*ld(7)'`,
    "format=rgba",
  ];
}

function motionBlurFilters(c: Clip): string[] {
  const mb = motionBlurSpec(c);
  if (!mb) return [];
  // Premultiply before tmix so transparent edges fade cleanly without dark fringes.
  return ["premultiply=inplace=1", `tmix=frames=${mb.frames}:weights='${mb.weights.join(" ")}'`, "unpremultiply=inplace=1"];
}

/**
 * Shape mask: multiplies the clip's alpha by a signed-distance mask evaluated per pixel in the clip's own
 * box (before rotation/placement), so it follows the clip. Animated fields use the keyframe curves over
 * timeline time T. Mirrors drawMask() in effects.ts.
 */
const MASK_PROPS: KfProp[] = ["maskX", "maskY", "maskW", "maskH", "maskRot", "maskFeather"];
const maskAnimated = (c: Clip) => MASK_PROPS.some((pr) => hasKeyframes(c, pr));

/** Placeholder in a clip's filter chain where the mask goes; pushChain() resolves it (see there). */
const MASK_MARK = "@mask";
const maskSlot = (c: Clip): string[] => (c.mask ? [MASK_MARK] : []);

/** Mask coverage (0..1 expression, evaluated per pixel by geq) multiplied by `scale` (alpha(X,Y) or 255). */
function maskCoverage(c: Clip, base: { w: number; h: number }, scale: string): string {
  const m = c.mask!;
  const U = `(T-${n(c.start)})`;
  const e = (prop: KfProp) => propExpr(c, prop, U);
  const HW = `max(0.5,(${e("maskW")})/2)`;
  const HH = `max(0.5,(${e("maskH")})/2)`;
  const st: string[] = [
    `st(0,(X+0.5)/W*${n(base.w)}-(${n(base.w / 2)}+(${e("maskX")})))`,
    `st(1,(Y+0.5)/H*${n(base.h)}-(${n(base.h / 2)}+(${e("maskY")})))`,
    `st(2,(${e("maskRot")})*PI/180)`,
    // rotate into the mask's own frame: 3 = along it, 4 = across it
    "st(3,ld(0)*cos(ld(2))+ld(1)*sin(ld(2)))",
    "st(4,-ld(0)*sin(ld(2))+ld(1)*cos(ld(2)))",
  ];
  let dist: string;
  if (m.shape === "circle") {
    st.push(`st(7,${HW})`, `st(8,${HH})`);
    dist = "(sqrt(pow(ld(3)/ld(7),2)+pow(ld(4)/ld(8),2))-1)*min(ld(7),ld(8))";
  } else if (m.shape === "rect") {
    st.push(`st(7,${HW})`, `st(8,${HH})`, `st(9,min(ld(7),ld(8))*${n(Math.max(0, Math.min(1, m.round)))})`);
    st.push("st(10,abs(ld(3))-(ld(7)-ld(9)))", "st(11,abs(ld(4))-(ld(8)-ld(9)))");
    dist = "hypot(max(ld(10),0),max(ld(11),0))+min(max(ld(10),ld(11)),0)-ld(9)";
  } else if (m.shape === "mirror") {
    st.push(`st(8,${HH})`);
    dist = "abs(ld(4))-ld(8)";
  } else {
    dist = "ld(4)";
  }
  st.push(`st(5,${dist})`, `st(6,max(1,${e("maskFeather")}))`);
  const inside = "clip(0.5-ld(5)/ld(6),0,1)";
  return `${st.join(";")};${scale}*${m.invert ? `(1-${inside})` : inside}`;
}

/**
 * Writes one clip's filter chain into the graph. A shape mask is a per-pixel `geq` expression, which costs
 * seconds per second of video at 1080p. A mask that does not move is the same on every frame, so it is
 * evaluated once, on a single gray frame, and multiplied into the clip's alpha (bit-identical, ~40x faster).
 * A keyframed mask still has to be computed frame by frame.
 */
function pushChain(filters: string[], src: string, chain: string[], out: string, c: Clip, base: { w: number; h: number }, vi: number) {
  const i = chain.indexOf(MASK_MARK);
  if (i < 0) {
    filters.push(`[${src}]${chain.join(",")}[${out}]`);
    return;
  }
  const before = chain.slice(0, i);
  const after = chain.slice(i + 1);
  if (maskAnimated(c)) {
    const geq = `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='${maskCoverage(c, base, "alpha(X,Y)")}'`;
    filters.push(`[${src}]${[...before, geq, ...after].join(",")}[${out}]`);
    return;
  }
  const id = `mk${vi}`;
  filters.push(`[${src}]${[...before, "split=3"].join(",")}[${id}a][${id}b][${id}c]`);
  filters.push(`[${id}a]alphaextract[${id}al]`);
  filters.push(`[${id}b]trim=end_frame=1,format=gray,geq=lum='${maskCoverage(c, base, "255")}'[${id}m]`);
  filters.push(`[${id}al][${id}m]blend=all_mode=multiply[${id}ma]`);
  filters.push(`[${id}c][${id}ma]alphamerge,${["format=rgba", ...after].join(",")}[${out}]`);
}

/**
 * Puts a clip's layer over the running composite. Normal blend is a plain overlay; other modes build the
 * clip on a transparent canvas, blend that with the backdrop and lay the result back through the clip's alpha.
 */
function composite(
  filters: string[],
  last: string,
  layer: string,
  overlayArgs: string,
  c: Clip,
  vi: number,
  size: { W: number; H: number; fps: number; total: number; alpha?: boolean },
): string {
  const out = `o${vi}`;
  const mode = blendOf(c);
  // inside a compound the backdrop is transparent: the overlay must keep its alpha
  const keep = size.alpha ? ":format=auto" : "";
  if (mode === "normal") {
    filters.push(`[${last}][${layer}]overlay=${overlayArgs}${keep}:eof_action=pass[${out}]`);
    return out;
  }
  const { W, H, fps, total } = size;
  filters.push(`color=c=black@0:s=${W}x${H}:r=${fps}:d=${n(total)},format=rgba[bgc${vi}]`);
  filters.push(`[bgc${vi}][${layer}]overlay=${overlayArgs}:format=auto:eof_action=pass[ly${vi}]`);
  filters.push(`[ly${vi}]split[la${vi}][lb${vi}]`);
  filters.push(`[lb${vi}]alphaextract[am${vi}]`);
  filters.push(`[la${vi}]format=gbrp[lg${vi}]`);
  filters.push(`[${last}]split[ka${vi}][kb${vi}]`);
  filters.push(`[ka${vi}]format=gbrp[kg${vi}]`);
  // first input is the blended layer (top), second the backdrop (bottom)
  filters.push(`[lg${vi}][kg${vi}]blend=all_mode=${FFMPEG_BLEND[mode]}:all_opacity=1[bl${vi}]`);
  filters.push(`[bl${vi}][am${vi}]alphamerge[ba${vi}]`);
  filters.push(`[kb${vi}][ba${vi}]overlay=0:0${keep}:eof_action=pass[${out}]`);
  return out;
}

/**
 * Opacity: static → colorchannelmixer; keyframed → a sendcmd file that sets the mixer's alpha gain
 * every frame (colorchannelmixer accepts runtime commands; timestamps are timeline time).
 */
async function opacityFilters(p: Project, c: Clip, fps: number, vi: number): Promise<string[]> {
  if (!hasKeyframes(c, "opacity") && !animAffects(c, "om") && !transAffects(p, c, "om")) {
    return c.transform.opacity < 1 ? [`colorchannelmixer=aa=${n(c.transform.opacity)}`] : [];
  }
  const name = `op${vi}`;
  const lines: string[] = [];
  // the whole drawn span, transition handles included
  const { pre, post } = clipHandles(p, c);
  const t0 = c.start - pre;
  const frames = Math.ceil((c.duration + pre + post) * fps);
  const opacity = (t: number) => Math.min(1, Math.max(0, visualTransform(p, c, t).opacity));
  let prev = NaN;
  for (let f = 0; f <= frames; f++) {
    const t = t0 + f / fps;
    const v = Math.round(opacity(t) * 1000) / 1000;
    if (v === prev) continue;
    prev = v;
    lines.push(`${n(t)} colorchannelmixer@${name} aa ${v};`);
  }
  const file = await backend.writeExportAsset(`opacity_${c.id}.txt`, utf8Base64(lines.join("\n")));
  const v0 = opacity(t0);
  return [`sendcmd=f='${graphPath(file)}'`, `colorchannelmixer@${name}=aa=${n(v0)}`];
}

/**
 * Animated clip: the source is scaled once to its largest on-screen size, padded to a transparent
 * canvas, then `perspective` (sense=destination, evaluated per frame) places the padded frame's corners
 * through the same affine transform the preview uses. Time comes from the frame index after an
 * `fps` filter, so u = in / fps.
 */
async function animatedChain(
  p: Project,
  c: Clip,
  g: Graph,
  base: { w: number; h: number },
  k: number,
  W: number,
  H: number,
  vi: number,
) {
  const { s } = g;
  const { pre, post } = clipHandles(p, c);
  const span = c.duration + pre + post;
  // largest effective scale over the drawn span, so zooming in never upsamples a small frame
  let maxSx = 0.01;
  let maxSy = 0.01;
  const probes = Math.max(2, Math.ceil(span * 10));
  for (let i = 0; i <= probes; i++) {
    const tr = visualTransform(p, c, c.start - pre + (span * i) / probes);
    maxSx = Math.max(maxSx, Math.abs(tr.scale * (tr.scaleX ?? 1)));
    maxSy = Math.max(maxSy, Math.abs(tr.scale * (tr.scaleY ?? 1)));
  }
  const cap = (Math.max(W, H) * 2) / k;
  maxSx = Math.min(maxSx, cap / base.w);
  maxSy = Math.min(maxSy, cap / base.h);
  const sw = Math.max(2, Math.round(base.w * maxSx * k));
  const sh = Math.max(2, Math.round(base.h * maxSy * k));
  const PW = Math.max(W, sw);
  const PH = Math.max(H, sh);

  const src = await clipSource(p, c, g, pre, post, maxSx * k, maxSy * k);
  const f: string[] = [...src.head, `fps=${s.fps}`];
  f.push(`scale=${sw}:${sh}:flags=bicubic`, "format=rgba");
  f.push(...chromaFilters(c), ...(await colorFilters(c)), ...maskSlot(c), ...pluginFilters(p, c, s.fps));
  f.push(...(await opacityFilters(p, c, s.fps, vi)));
  f.push(...wipeFilters(p, c));
  // `perspective` fills whatever maps outside its input with the nearest edge pixel, so the frame gets
  // a transparent border on every side: otherwise a clip moved right/down smears its edge across the canvas
  f.push(`pad=${PW + 2 * BORDER}:${PH + 2 * BORDER}:${BORDER}:${BORDER}:color=black@0`);

  // frame index counts from the start of the drawn span (pre seconds before the clip starts)
  const Uraw = pre > 0 ? `(in/${s.fps}-${n(pre)})` : `(in/${s.fps})`;
  // keyframes and presets are evaluated inside the clip and held at its edges during handles
  const U = pre > 0 || post > 0 ? `clip(${Uraw},0,${n(c.duration)})` : Uraw;
  // keyframed value combined with the animation preset and the transition (only when they touch it)
  const withAnim = (base: string, f: AnimField, op: "+" | "*") => {
    let e = animAffects(c, f) ? `(${base})${op}(${animExpr(c, f, U)})` : base;
    const t = transAffects(p, c, f) ? transExpr(p, c, f, Uraw) : null;
    if (t) e = `(${e})${op}(${t})`;
    return e;
  };
  const X = withAnim(propExpr(c, "x", U), "dx", "+");
  const Y = withAnim(propExpr(c, "y", U), "dy", "+");
  const S = withAnim(propExpr(c, "scale", U), "sm", "*");
  const SX = `(${S})*(${propExpr(c, "scaleX", U)})`;
  const SY = `(${S})*(${propExpr(c, "scaleY", U)})`;
  const R = `(${withAnim(propExpr(c, "rotation", U), "rot", "+")})*${n(Math.PI / 180)}`;
  const ax = c.transform.anchorX * base.w;
  const ay = c.transform.anchorY * base.h;
  // padded-frame corner (px) → clip-local box coords (project px) → export canvas
  const corner = (px: number, py: number) => {
    const lu = n(((px - BORDER) / sw) * base.w - ax);
    const lv = n(((py - BORDER) / sh) * base.h - ay);
    const xe = `${n(W / 2)}+${n(k)}*(${X})+cos(${R})*${SX}*${n(k)}*(${lu})-sin(${R})*${SY}*${n(k)}*(${lv})`;
    const ye = `${n(H / 2)}+${n(k)}*(${Y})+sin(${R})*${SX}*${n(k)}*(${lu})+cos(${R})*${SY}*${n(k)}*(${lv})`;
    return [xe, ye];
  };
  const [x0, y0] = corner(0, 0);
  const [x1, y1] = corner(PW + 2 * BORDER, 0);
  const [x2, y2] = corner(0, PH + 2 * BORDER);
  const [x3, y3] = corner(PW + 2 * BORDER, PH + 2 * BORDER);
  f.push(
    `perspective=x0='${x0}':y0='${y0}':x1='${x1}':y1='${y1}':x2='${x2}':y2='${y2}':x3='${x3}':y3='${y3}':sense=destination:eval=frame`,
  );
  f.push(...motionBlurFilters(c));
  return { label: src.label, filters: f };
}

/** Everything a (possibly nested) video graph needs while it is being built. */
interface Graph {
  s: VideoExportSettings;
  inputs: Inputs;
  filters: string[];
  /** shared by nested graphs so every clip gets a label no other clip has */
  counter: { n: number };
}

/**
 * Picture source and placement filters for a clip (text is rasterised at the given scale; a compound's
 * content is composited into a graph of its own first). `label` is the stream to read, e.g. "3:v".
 */
async function clipSource(
  p: Project,
  c: Clip,
  g: Graph,
  pre: number,
  post: number,
  textSx: number,
  textSy: number,
) {
  const { s, inputs } = g;
  if (c.type === "text") {
    const png = await renderTextPng(c, textSx, textSy);
    const input = inputs.add(["-loop", "1", "-framerate", String(s.fps), "-t", n(c.duration + pre + post), "-i", png]);
    return { label: `${input}:v`, head: ["setpts=PTS-STARTPTS", `setpts=PTS+${n(c.start - pre)}/TB`] };
  }
  if (c.type === "compound") {
    // the content's own timeline, cut to the window the clip shows; transition handles hold the edge frames
    const tag = `cp${g.counter.n++}`;
    const content = innerProject(p, c);
    const label = await composeLayers(content, g, c.in + c.duration, tag, true);
    const head = [`trim=start=${n(c.in)}:end=${n(c.in + c.duration)}`, "setpts=PTS-STARTPTS"];
    if (pre > 1e-4 || post > 1e-4) {
      head.push(`tpad=start_duration=${n(pre)}:start_mode=clone:stop_duration=${n(post)}:stop_mode=clone`);
    }
    head.push(`setpts=PTS+${n(c.start - pre)}/TB`);
    return { label, head };
  }
  const v = inputs.visual(p, c, s.fps, pre, post);
  return { label: `${v.input}:v`, head: v.head };
}

/**
 * Video graph reproducing the preview compositor:
 * position = anchor offset from canvas centre, rotation/scale around the anchor, opacity, timing.
 */
async function videoGraph(p: Project, s: VideoExportSettings, inputs: Inputs, total: number, filters: string[]) {
  const g: Graph = { s, inputs, filters, counter: { n: 0 } };
  const last = await composeLayers(p, g, total, "base", false);
  filters.push(`[${last}]format=${videoOutputPixFmt(s)}[vout]`);
  const { width, height } = exportSize(p, s.resolution);
  return { width, height };
}

/**
 * Composites a project's picture tracks over a black canvas (or a transparent one inside a compound clip)
 * and returns the label of the result. Time inside is the project's own time, starting at 0.
 */
async function composeLayers(p: Project, g: Graph, total: number, base0: string, transparent: boolean): Promise<string> {
  const { s, filters } = g;
  const { k, width: W, height: H } = exportSize(p, s.resolution);
  filters.push(
    transparent
      ? `color=c=black@0:s=${W}x${H}:r=${s.fps}:d=${n(total)},format=rgba[${base0}]`
      : `color=c=black:s=${W}x${H}:r=${s.fps}:d=${n(total)}[${base0}]`,
  );
  let last = base0;
  const keep = transparent ? ":format=auto" : "";

  for (const track of visualLayers(p)) {
    if (track.hidden) continue;
    const clips = p.clips.filter((c) => c.trackId === track.id).sort((a, b) => a.start - b.start);
    for (const c of clips) {
      if (c.disabled) continue;
      const vi = g.counter.n++;
      if (c.type === "adjustment") {
        // everything composited so far goes through the colour chain; the graded copy is laid back over it
        // for the clip's span, mixed in by the layer's opacity
        if (!hasColor(c)) continue;
        const grade = [...(await colorFilters(c)), ...(await opacityFilters(p, c, s.fps, vi))];
        const win = `enable='between(t,${n(c.start)},${n(c.start + c.duration)})'`;
        filters.push(`[${last}]split[ja${vi}][jb${vi}]`);
        filters.push(`[jb${vi}]${grade.join(",")}[jc${vi}]`);
        filters.push(`[ja${vi}][jc${vi}]overlay=x=0:y=0:${win}${keep}:eof_action=pass[o${vi}]`);
        last = `o${vi}`;
        continue;
      }
      if (c.type !== "text" && c.type !== "compound") {
        const m = getMedia(p, c.mediaId);
        if (!m || m.offline) continue;
      }
      const tr = c.transform;
      const opacityAnimated = hasKeyframes(c, "opacity") || animAffects(c, "om") || transAffects(p, c, "om");
      if (!opacityAnimated && tr.opacity <= 0) continue;
      const base = clipSize(p, c);
      // drawn span, including transition handles
      const { pre, post } = clipHandles(p, c);
      const enable = `enable='between(t,${n(c.start - pre)},${n(c.start + c.duration + post)})'`;

      // ---- animated position/scale/rotation: perspective with per-frame expressions ----
      const geoAnim = (["dx", "dy", "sm", "rot"] as const).some((f) => animAffects(c, f) || transAffects(p, c, f));
      if (geoAnim || GEO_PROPS.some((pr) => hasKeyframes(c, pr))) {
        const chain = await animatedChain(p, c, g, base, k, W, H, vi);
        pushChain(filters, chain.label, chain.filters, `v${vi}`, c, base, vi);
        last = composite(filters, last, `v${vi}`, `x=0:y=0:${enable}`, c, vi, { W, H, fps: s.fps, total, alpha: transparent });
        continue;
      }

      const { sx, sy } = axisScale(tr);
      if (sx <= 0 || sy <= 0) continue;
      const bw = base.w * sx * k;
      const bh = base.h * sy * k;

      const src = await clipSource(p, c, g, pre, post, sx * k, sy * k);
      const chain: string[] = [...src.head];
      if (c.type !== "text") {
        chain.push(`scale=${Math.max(1, Math.round(bw))}:${Math.max(1, Math.round(bh))}:flags=bicubic`);
      }
      chain.push("format=rgba");
      chain.push(...chromaFilters(c), ...(await colorFilters(c)), ...maskSlot(c), ...pluginFilters(p, c, s.fps));
      chain.push(...(await opacityFilters(p, c, s.fps, vi)));
      chain.push(...wipeFilters(p, c));
      if (motionBlurSpec(c) && (c.type === "video" || c.type === "compound")) {
        chain.push(`fps=${s.fps}`, ...motionBlurFilters(c));
      }
      const rad = (tr.rotation * Math.PI) / 180;
      if (Math.abs(tr.rotation % 360) > 1e-3) {
        chain.push(`rotate=${n(rad)}:ow='rotw(${n(rad)})':oh='roth(${n(rad)})':c=none`);
      }
      // centre of the (rotated) box in export pixels
      const dx = (0.5 - tr.anchorX) * bw;
      const dy = (0.5 - tr.anchorY) * bh;
      const cx = W / 2 + tr.x * k + dx * Math.cos(rad) - dy * Math.sin(rad);
      const cy = H / 2 + tr.y * k + dx * Math.sin(rad) + dy * Math.cos(rad);

      pushChain(filters, src.label, chain, `v${vi}`, c, base, vi);
      last = composite(filters, last, `v${vi}`, `x='${n(cx)}-w/2':y='${n(cy)}-h/2':${enable}`, c, vi, {
        W,
        H,
        fps: s.fps,
        total,
        alpha: transparent,
      });
    }
  }
  return last;
}

/** Mixes every audible clip (audio clips + video clips that still carry their sound) into [aout]. */
function audioGraph(p: Project, inputs: Inputs, total: number, filters: string[], fps: number) {
  const labels = audioClips(p, inputs, filters, fps);
  if (labels.length) {
    filters.push(
      `${labels.join("")}amix=inputs=${labels.length}:normalize=0:dropout_transition=0,apad,atrim=duration=${n(total)}[aout]`,
    );
  } else {
    filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${n(total)}[aout]`);
  }
  return labels.length;
}

/**
 * Filter chains for every audible clip of a project, each already delayed to its place on the timeline.
 * Returns their output labels (to be mixed). A compound clip mixes its own content first, cuts it to the window
 * it shows, and then takes the compound's volume / fades / position like a clip of its own.
 */
function audioClips(p: Project, inputs: Inputs, filters: string[], fps: number): string[] {
  const labels: string[] = [];
  for (const track of p.tracks) {
    if (track.muted) continue;
    for (const c of p.clips.filter((x) => x.trackId === track.id)) {
      if (c.disabled) continue;
      const volAnimated = hasKeyframes(c, "volumeDb");
      if (!volAnimated && c.audio.volumeDb <= -60) continue;
      const id = inputs.nextId();
      let from: string;
      let head: string[];
      if (c.type === "compound") {
        const sub = audioClips(innerProject(p, c), inputs, filters, fps);
        if (!sub.length) continue;
        const end = c.in + c.duration;
        filters.push(
          `${sub.join("")}amix=inputs=${sub.length}:normalize=0:dropout_transition=0,apad,atrim=duration=${n(end)}[cm${id}]`,
        );
        from = `cm${id}`;
        head = [`atrim=start=${n(c.in)}:end=${n(end)}`, "asetpts=PTS-STARTPTS"];
      } else {
        const m = getMedia(p, c.mediaId);
        if (!m || m.offline || !m.hasAudio) continue;
        const audible = c.type === "audio" || (c.type === "video" && !c.audioDetached);
        if (!audible) continue;
        // a freeze frame has no sound
        if (isFreeze(c)) continue;
        const ramp = hasCurve(c);
        const idx = inputs.media(p, c, fps);
        from = ramp ? curveAudio(c, idx, `acv${id}`, filters) : `${idx}:a`;
        head = ramp
          ? []
          : [
              "asetpts=PTS-STARTPTS",
              "aformat=sample_rates=48000:channel_layouts=stereo",
              // re-timed before anything else, so volume curves / fades / delay below run on timeline time
              ...audioSpeedFilters(c),
            ];
      }
      const a = [
        ...head,
        // keyframed volume: dB curve over clip-local t, evaluated per audio frame
        volAnimated
          ? `volume=eval=frame:volume='if(lte(${propExpr(c, "volumeDb", "t")},-60),0,pow(10,(${propExpr(c, "volumeDb", "t")})/20))'`
          : `volume=${n(c.audio.volumeDb)}dB`,
      ];
      if (c.audio.fadeIn > 0) a.push(`afade=t=in:st=0:d=${n(c.audio.fadeIn)}`);
      if (c.audio.fadeOut > 0)
        a.push(`afade=t=out:st=${n(Math.max(0, c.duration - c.audio.fadeOut))}:d=${n(c.audio.fadeOut)}`);
      const ms = Math.round(c.start * 1000);
      if (ms > 0) a.push(`adelay=${ms}:all=1`);
      filters.push(`[${from}]${a.join(",")}[a${id}]`);
      labels.push(`[a${id}]`);
    }
  }
  return labels;
}

const AUDIO_CODEC: Record<AudioFormat, (kbps: number) => string[]> = {
  mp3: (kbps) => ["-c:a", "libmp3lame", "-b:a", `${kbps}k`],
  m4a: (kbps) => ["-c:a", "aac", "-b:a", `${kbps}k`],
  wav: () => ["-c:a", "pcm_s16le"],
  flac: () => ["-c:a", "flac"],
};

/**
 * Builds the full ffmpeg argument list for the chosen export.
 * `range` (In/Out points) renders only that part of the timeline.
 */
export async function buildExportArgs(p: Project, s: ExportSettings, range?: { start: number; end: number }) {
  const total = projectDuration(p);
  if (total <= 0) throw new Error(_t("타임라인이 비어 있습니다"));
  const r0 = range ? Math.max(0, range.start) : 0;
  const r1 = range ? Math.min(total, range.end) : total;
  if (r1 - r0 <= 0) throw new Error(_t("내보낼 구간이 비어 있습니다 (In/Out 지점을 확인하세요)"));
  const outLen = r1 - r0;
  const outSize = s.kind === "video" ? exportSize(p, s.resolution) : null;
  const maxDim = outSize ? Math.max(outSize.width, outSize.height) : 0;
  const inputs = new Inputs(s.kind === "video" && s.hwAccel && pickHwEncoder(s.codec, true, s.hwEncoders, maxDim) != null);
  const filters: string[] = [];
  // cut the finished mix down to the In/Out range
  const trimTo = (label: string, kind: "v" | "a") => {
    if (!range) return label;
    const out = `${label}r`;
    filters.push(
      kind === "v"
        ? `[${label}]trim=start=${n(r0)}:end=${n(r1)},setpts=PTS-STARTPTS[${out}]`
        : `[${label}]atrim=start=${n(r0)}:end=${n(r1)},asetpts=PTS-STARTPTS[${out}]`,
    );
    return out;
  };

  if (s.kind === "audio") {
    const sources = audioGraph(p, inputs, total, filters, 30);
    if (!sources) throw new Error(_t("내보낼 오디오가 없습니다 (모든 클립이 음소거되었거나 소리가 없습니다)"));
    const a = trimTo("aout", "a");
    return {
      args: [
        ...inputs.args,
        "-/filter_complex",
        await graphFile(filters),
        "-map",
        `[${a}]`,
        "-vn",
        ...AUDIO_CODEC[s.format](s.bitrate),
        "-t",
        n(outLen),
        s.outPath,
      ],
      total: outLen,
    };
  }

  skippedFx.clear();
  await videoGraph(p, s, inputs, total, filters);
  audioGraph(p, inputs, total, filters, s.fps);
  const v = trimTo("vout", "v");
  const a = trimTo("aout", "a");
  return {
    args: [
      ...inputs.args,
      "-/filter_complex",
      await graphFile(filters),
      "-map",
      `[${v}]`,
      "-map",
      `[${a}]`,
      ...videoCodecArgs(s, maxDim),
      "-r",
      String(s.fps),
      ...(s.codec === "prores" ? ["-c:a", "pcm_s16le"] : ["-c:a", "aac", "-b:a", "192k"]),
      "-t",
      n(outLen),
      "-movflags",
      "+faststart",
      s.outPath,
    ],
    total: outLen,
    /** plugin effects that were left out of this export */
    notes: [...skippedFx],
  };
}
