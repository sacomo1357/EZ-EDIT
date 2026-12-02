import type { Clip, Project } from "../types";
import { backend } from "./backend";
import { axisScale, getMedia, projectDuration, visualLayers } from "./project";
import { hasKeyframes, propAt, samplePoints } from "./keyframes";
import {
  COMBO_AMP,
  type AnimDelta,
  type AnimField,
  animAffects,
  animatedTransform,
  edgeSpans,
  inDelta,
  outDelta,
} from "./animation";
import type { KfProp } from "../types";
import { clipSize } from "./render";
import { drawText } from "./text";

export type VideoContainer = "mp4" | "mov";
export type AudioFormat = "mp3" | "wav" | "m4a" | "flac";

export type Resolution = 480 | 720 | 1080 | 1440 | 2160;
export type Fps = 24 | 25 | 30 | 50 | 60;
export type VideoCodec = "h264" | "hevc";
export type Quality = "low" | "medium" | "high" | "custom";

export interface VideoExportSettings {
  kind: "video";
  container: VideoContainer;
  resolution: Resolution;
  fps: Fps;
  codec: VideoCodec;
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

/** Picks the GPU encoder for a codec, if hardware acceleration is on and one is available. */
export function pickHwEncoder(codec: VideoCodec, hwAccel: boolean, available: string[]) {
  if (!hwAccel) return null;
  return ["nvenc", "qsv", "amf"].map((v) => `${codec}_${v}`).find((e) => available.includes(e)) ?? null;
}

export function encoderLabel(enc: string | null, codec: VideoCodec) {
  if (!enc) return codec === "h264" ? "CPU (x264)" : "CPU (x265)";
  if (enc.endsWith("nvenc")) return "NVIDIA NVENC";
  if (enc.endsWith("qsv")) return "Intel Quick Sync";
  return "AMD AMF";
}

/** Constant-quality level per preset (lower = better). HEVC needs a slightly higher number for the same look. */
const QUALITY_Q: Record<Exclude<Quality, "custom">, number> = { low: 28, medium: 23, high: 19 };

function videoCodecArgs(s: VideoExportSettings): string[] {
  const enc = pickHwEncoder(s.codec, s.hwAccel, s.hwEncoders);
  const custom = s.quality === "custom";
  const q = custom ? 0 : QUALITY_Q[s.quality as Exclude<Quality, "custom">] + (s.codec === "hevc" ? 3 : 0);
  const b = Math.max(0.5, s.bitrateMbps);
  const rate = custom
    ? s.rateControl === "cbr"
      ? ["-b:v", `${b}M`, "-minrate", `${b}M`, "-maxrate", `${b}M`, "-bufsize", `${b * 2}M`]
      : ["-b:v", `${b}M`, "-maxrate", `${b * 1.5}M`, "-bufsize", `${b * 2}M`]
    : [];
  const out: string[] = [];
  if (!enc) {
    out.push("-c:v", s.codec === "h264" ? "libx264" : "libx265", "-preset", "medium");
    out.push(...(custom ? rate : ["-crf", String(q)]));
  } else if (enc.endsWith("nvenc")) {
    out.push("-c:v", enc, "-preset", "p5", "-tune", "hq");
    out.push(...(custom ? ["-rc", s.rateControl, ...rate] : ["-rc", "vbr", "-cq", String(q), "-b:v", "0"]));
  } else if (enc.endsWith("qsv")) {
    out.push("-c:v", enc, "-preset", "slower");
    out.push(...(custom ? rate : ["-global_quality", String(q)]));
  } else {
    out.push("-c:v", enc, "-quality", "quality");
    out.push(
      ...(custom
        ? ["-rc", s.rateControl === "cbr" ? "cbr" : "vbr_peak", ...rate]
        : ["-rc", "cqp", "-qp_i", String(q), "-qp_p", String(q)]),
    );
  }
  out.push("-pix_fmt", "yuv420p");
  // Apple players need the hvc1 tag to play HEVC in MP4/MOV
  if (s.codec === "hevc") out.push("-tag:v", "hvc1");
  return out;
}

/** Rough output size in MB: exact for custom bitrate, an estimate for quality presets. */
export function estimateSizeMB(p: Project, s: Pick<VideoExportSettings, "resolution" | "fps" | "codec" | "quality" | "bitrateMbps">, seconds: number) {
  let mbps: number;
  if (s.quality === "custom") mbps = s.bitrateMbps;
  else {
    const base = { low: 4, medium: 8, high: 14 }[s.quality]; // H.264 1080p30
    const { width, height } = exportSize(p, s.resolution);
    const pixels = (width * height) / (1920 * 1080);
    mbps = base * Math.pow(pixels, 0.85) * Math.pow(s.fps / 30, 0.7) * (s.codec === "hevc" ? 0.6 : 1);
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
  /** decode source video on the GPU (falls back to software automatically) */
  constructor(private hwDecode = false) {}

  add(args: string[]) {
    this.args.push(...args);
    return this.count++;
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
            n(c.duration),
            "-i",
            m.path,
          ]);
    this.byClip.set(c.id, idx);
    return idx;
  }
}

const GEO_PROPS = ["x", "y", "scale", "scaleX", "scaleY", "rotation"] as const;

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
 * Opacity: static → colorchannelmixer; keyframed → a sendcmd file that sets the mixer's alpha gain
 * every frame (colorchannelmixer accepts runtime commands; timestamps are timeline time).
 */
async function opacityFilters(c: Clip, fps: number, vi: number): Promise<string[]> {
  if (!hasKeyframes(c, "opacity") && !animAffects(c, "om")) {
    return c.transform.opacity < 1 ? [`colorchannelmixer=aa=${n(c.transform.opacity)}`] : [];
  }
  const name = `op${vi}`;
  const lines: string[] = [];
  const frames = Math.ceil(c.duration * fps);
  let prev = NaN;
  for (let f = 0; f <= frames; f++) {
    const u = f / fps;
    const v = Math.round(Math.min(1, Math.max(0, animatedTransform(c, u).opacity)) * 1000) / 1000;
    if (v === prev) continue;
    prev = v;
    lines.push(`${n(c.start + u)} colorchannelmixer@${name} aa ${v};`);
  }
  const file = await backend.writeExportAsset(`opacity_${c.id}.txt`, utf8Base64(lines.join("\n")));
  const v0 = Math.min(1, Math.max(0, animatedTransform(c, 0).opacity));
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
  s: VideoExportSettings,
  inputs: Inputs,
  base: { w: number; h: number },
  k: number,
  W: number,
  H: number,
  vi: number,
) {
  // largest effective scale over the clip, so zooming in never upsamples a small frame
  let maxSx = 0.01;
  let maxSy = 0.01;
  const probes = Math.max(2, Math.ceil(c.duration * 10));
  for (let i = 0; i <= probes; i++) {
    const tr = animatedTransform(c, (c.duration * i) / probes);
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

  let input: number;
  const f: string[] = [`setpts=PTS-STARTPTS+${n(c.start)}/TB`, `fps=${s.fps}`];
  if (c.type === "text") {
    const png = await renderTextPng(c, maxSx * k, maxSy * k);
    input = inputs.add(["-loop", "1", "-framerate", String(s.fps), "-t", n(c.duration), "-i", png]);
  } else {
    input = inputs.media(p, c, s.fps);
  }
  f.push(`scale=${sw}:${sh}:flags=bicubic`, "format=rgba");
  f.push(...(await opacityFilters(c, s.fps, vi)));
  f.push(`pad=${PW}:${PH}:0:0:color=black@0`);

  const U = `(in/${s.fps})`;
  // keyframed value combined with the animation preset (only when the preset touches it)
  const withAnim = (base: string, f: AnimField, op: "+" | "*") =>
    animAffects(c, f) ? `(${base})${op}(${animExpr(c, f, U)})` : base;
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
    const lu = n((px / sw) * base.w - ax);
    const lv = n((py / sh) * base.h - ay);
    const xe = `${n(W / 2)}+${n(k)}*(${X})+cos(${R})*${SX}*${n(k)}*(${lu})-sin(${R})*${SY}*${n(k)}*(${lv})`;
    const ye = `${n(H / 2)}+${n(k)}*(${Y})+sin(${R})*${SX}*${n(k)}*(${lu})+cos(${R})*${SY}*${n(k)}*(${lv})`;
    return [xe, ye];
  };
  const [x0, y0] = corner(0, 0);
  const [x1, y1] = corner(PW, 0);
  const [x2, y2] = corner(0, PH);
  const [x3, y3] = corner(PW, PH);
  f.push(
    `perspective=x0='${x0}':y0='${y0}':x1='${x1}':y1='${y1}':x2='${x2}':y2='${y2}':x3='${x3}':y3='${y3}':sense=destination:eval=frame`,
  );
  return { input, filters: f };
}

/**
 * Video graph reproducing the preview compositor:
 * position = anchor offset from canvas centre, rotation/scale around the anchor, opacity, timing.
 */
async function videoGraph(p: Project, s: VideoExportSettings, inputs: Inputs, total: number, filters: string[]) {
  const { k, width: W, height: H } = exportSize(p, s.resolution);
  filters.push(`color=c=black:s=${W}x${H}:r=${s.fps}:d=${n(total)}[base]`);
  let last = "base";
  let vi = 0;

  for (const track of visualLayers(p)) {
    if (track.hidden) continue;
    const clips = p.clips.filter((c) => c.trackId === track.id).sort((a, b) => a.start - b.start);
    for (const c of clips) {
      if (c.disabled) continue;
      if (c.type !== "text") {
        const m = getMedia(p, c.mediaId);
        if (!m || m.offline) continue;
      }
      const tr = c.transform;
      const opacityAnimated = hasKeyframes(c, "opacity") || animAffects(c, "om");
      if (!opacityAnimated && tr.opacity <= 0) continue;
      const base = clipSize(p, c);

      // ---- animated position/scale/rotation: perspective with per-frame expressions ----
      const geoAnim = (["dx", "dy", "sm", "rot"] as const).some((f) => animAffects(c, f));
      if (geoAnim || GEO_PROPS.some((pr) => hasKeyframes(c, pr))) {
        const chain = await animatedChain(p, c, s, inputs, base, k, W, H, vi);
        filters.push(`[${chain.input}:v]${chain.filters.join(",")}[v${vi}]`);
        filters.push(
          `[${last}][v${vi}]overlay=x=0:y=0:enable='between(t,${n(c.start)},${n(c.start + c.duration)})':eof_action=pass[o${vi}]`,
        );
        last = `o${vi}`;
        vi++;
        continue;
      }

      const { sx, sy } = axisScale(tr);
      if (sx <= 0 || sy <= 0) continue;
      const bw = base.w * sx * k;
      const bh = base.h * sy * k;

      let idx: number;
      const chain: string[] = [`setpts=PTS-STARTPTS+${n(c.start)}/TB`];
      if (c.type === "text") {
        const png = await renderTextPng(c, sx * k, sy * k);
        idx = inputs.add(["-loop", "1", "-framerate", String(s.fps), "-t", n(c.duration), "-i", png]);
      } else {
        idx = inputs.media(p, c, s.fps);
        chain.push(`scale=${Math.max(1, Math.round(bw))}:${Math.max(1, Math.round(bh))}:flags=bicubic`);
      }
      chain.push("format=rgba");
      chain.push(...(await opacityFilters(c, s.fps, vi)));
      const rad = (tr.rotation * Math.PI) / 180;
      if (Math.abs(tr.rotation % 360) > 1e-3) {
        chain.push(`rotate=${n(rad)}:ow='rotw(${n(rad)})':oh='roth(${n(rad)})':c=none`);
      }
      // centre of the (rotated) box in export pixels
      const dx = (0.5 - tr.anchorX) * bw;
      const dy = (0.5 - tr.anchorY) * bh;
      const cx = W / 2 + tr.x * k + dx * Math.cos(rad) - dy * Math.sin(rad);
      const cy = H / 2 + tr.y * k + dx * Math.sin(rad) + dy * Math.cos(rad);

      filters.push(`[${idx}:v]${chain.join(",")}[v${vi}]`);
      filters.push(
        `[${last}][v${vi}]overlay=x='${n(cx)}-w/2':y='${n(cy)}-h/2':enable='between(t,${n(c.start)},${n(c.start + c.duration)})':eof_action=pass[o${vi}]`,
      );
      last = `o${vi}`;
      vi++;
    }
  }
  filters.push(`[${last}]format=yuv420p[vout]`);
  return { width: W, height: H };
}

/** Mixes every audible clip (audio clips + video clips that still carry their sound) into [aout]. */
function audioGraph(p: Project, inputs: Inputs, total: number, filters: string[], fps: number) {
  const labels: string[] = [];
  for (const track of p.tracks) {
    if (track.muted) continue;
    for (const c of p.clips.filter((x) => x.trackId === track.id)) {
      if (c.disabled) continue;
      const m = getMedia(p, c.mediaId);
      if (!m || m.offline || !m.hasAudio) continue;
      const audible = c.type === "audio" || (c.type === "video" && !c.audioDetached);
      const volAnimated = hasKeyframes(c, "volumeDb");
      if (!audible || (!volAnimated && c.audio.volumeDb <= -60)) continue;
      const idx = inputs.media(p, c, fps);
      const a = [
        "asetpts=PTS-STARTPTS",
        "aformat=sample_rates=48000:channel_layouts=stereo",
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
      filters.push(`[${idx}:a]${a.join(",")}[a${labels.length}]`);
      labels.push(`[a${labels.length}]`);
    }
  }
  if (labels.length) {
    filters.push(
      `${labels.join("")}amix=inputs=${labels.length}:normalize=0:dropout_transition=0,apad,atrim=duration=${n(total)}[aout]`,
    );
  } else {
    filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${n(total)}[aout]`);
  }
  return labels.length;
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
  if (total <= 0) throw new Error("타임라인이 비어 있습니다");
  const r0 = range ? Math.max(0, range.start) : 0;
  const r1 = range ? Math.min(total, range.end) : total;
  if (r1 - r0 <= 0) throw new Error("내보낼 구간이 비어 있습니다 (In/Out 지점을 확인하세요)");
  const outLen = r1 - r0;
  const inputs = new Inputs(s.kind === "video" && s.hwAccel && pickHwEncoder(s.codec, true, s.hwEncoders) != null);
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
    if (!sources) throw new Error("내보낼 오디오가 없습니다 (모든 클립이 음소거되었거나 소리가 없습니다)");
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
      ...videoCodecArgs(s),
      "-r",
      String(s.fps),
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-t",
      n(outLen),
      "-movflags",
      "+faststart",
      s.outPath,
    ],
    total: outLen,
  };
}
