/**
 * Live L/R level meter. Every media element the preview plays is routed through one Web Audio graph
 * (element → master gain → splitter → two analysers, master → speakers), so the meter sees exactly
 * what is audible. If Web Audio is unavailable or refuses an element, playback simply stays direct.
 */
import { settings, useSettings } from "./settings";

// the buffer's type is inferred so it type-checks on TypeScript versions with and without generic typed arrays
const makeBuf = (n: number) => new Float32Array(n);
type Buf = ReturnType<typeof makeBuf>;

interface Graph {
  ctx: AudioContext;
  master: GainNode;
  left: AnalyserNode;
  right: AnalyserNode;
  bufL: Buf;
  bufR: Buf;
}

let graph: Graph | null = null;

/** Sends the shared audio context to the output device chosen in Preferences ("" = system default). */
function applySink(ctx: AudioContext) {
  const sink = (ctx as unknown as { setSinkId?: (id: string) => Promise<void> }).setSinkId;
  if (!sink) return;
  sink.call(ctx, settings().audioDevice).catch(() => {
    /* device gone: stay on the default */
  });
}
let failed = false;
const sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();

function ensure(): Graph | null {
  if (graph || failed) return graph;
  try {
    const rate = settings().sampleRate;
    const ctx = new AudioContext(rate ? { latencyHint: "interactive", sampleRate: rate } : { latencyHint: "interactive" });
    applySink(ctx);
    // switching the output device in Preferences takes effect at once
    useSettings.subscribe((s, prev) => {
      if (s.audioDevice !== prev.audioDevice) applySink(ctx);
    });
    const master = ctx.createGain();
    const split = ctx.createChannelSplitter(2);
    const left = ctx.createAnalyser();
    const right = ctx.createAnalyser();
    left.fftSize = right.fftSize = 1024;
    left.smoothingTimeConstant = right.smoothingTimeConstant = 0;
    master.connect(ctx.destination);
    master.connect(split);
    split.connect(left, 0);
    split.connect(right, 1);
    graph = {
      ctx,
      master,
      left,
      right,
      bufL: makeBuf(left.fftSize),
      bufR: makeBuf(right.fftSize),
    };
  } catch {
    failed = true;
  }
  return graph;
}

/** The shared audio context and its master bus (for sources that aren't media elements). */
export function meterGraph(): { ctx: AudioContext; master: GainNode } | null {
  const g = ensure();
  return g && { ctx: g.ctx, master: g.master };
}

/** Routes a media element through the meter (idempotent). Must be called before the element plays. */
export function attachMeter(el: HTMLMediaElement) {
  if (sources.has(el)) return;
  const g = ensure();
  if (!g) return;
  try {
    const src = g.ctx.createMediaElementSource(el);
    src.connect(g.master);
    sources.set(el, src);
  } catch {
    /* already captured by another context, or unsupported */
  }
}

export function detachMeter(el: HTMLMediaElement) {
  const src = sources.get(el);
  if (!src) return;
  try {
    src.disconnect();
  } catch {
    /* ignore */
  }
  // a media element can be captured only once; the dead source keeps it silent, so the element must be dropped
  sources.delete(el);
}

/** Browsers keep the context suspended until a user gesture; call when playback starts. */
export function resumeMeter() {
  if (graph && graph.ctx.state === "suspended") graph.ctx.resume().catch(() => {});
}

export interface Levels {
  /** linear peak 0..1 of the last ~20 ms */
  l: number;
  r: number;
}

function peakOf(a: AnalyserNode, buf: Buf) {
  a.getFloatTimeDomainData(buf);
  let m = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = Math.abs(buf[i]);
    if (v > m) m = v;
  }
  return m;
}

export function readLevels(): Levels {
  if (!graph) return { l: 0, r: 0 };
  return { l: peakOf(graph.left, graph.bufL), r: peakOf(graph.right, graph.bufR) };
}

/** Meter scale: dB range shown, bottom → top. */
export const METER_MIN_DB = -60;
export const METER_MAX_DB = 6;

export function toMeterDb(linear: number) {
  return linear > 1e-6 ? 20 * Math.log10(linear) : -Infinity;
}

/** 0..1 position of a linear level on the meter. */
export function meterPos(linear: number) {
  const db = toMeterDb(linear);
  return Math.min(1, Math.max(0, (db - METER_MIN_DB) / (METER_MAX_DB - METER_MIN_DB)));
}
