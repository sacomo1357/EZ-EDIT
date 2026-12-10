import type { Clip, MediaItem } from "../types";
import { fileUrl } from "./backend";
import { meterGraph } from "./meter";
import { curveMean, curveValue, hasCurve, isReverse, sourceTime, speedOf } from "./project";

/**
 * Sound for clips a media element can't play: reversed, speed-ramped, or beyond 1/16x..16x.
 * The clip's audio is decoded once into an AudioBuffer and played by an AudioBufferSourceNode whose
 * playbackRate follows the clip's speed (a ramp is written as an automation curve). Pitch moves with the
 * speed here (preview only — the export keeps the pitch when "keep pitch" is on).
 */

type Entry = { buf: AudioBuffer | null; rev: AudioBuffer | null; loading: boolean };
const decoded = new Map<string, Entry>();

/** File whose sound is decoded: the small proxy when there is one (same audio, far fewer bytes to read). */
const audioPath = (m: MediaItem) => m.proxy ?? m.path;

function load(path: string): Entry {
  let e = decoded.get(path);
  if (e) return e;
  e = { buf: null, rev: null, loading: true };
  decoded.set(path, e);
  const g = meterGraph();
  const entry = e;
  if (!g) {
    entry.loading = false;
    return entry;
  }
  fetch(fileUrl(path))
    .then((r) => r.arrayBuffer())
    .then((data) => g.ctx.decodeAudioData(data))
    .then((buf) => {
      entry.buf = buf;
    })
    .catch(() => {
      /* no audio track / undecodable: stays silent */
    })
    .finally(() => {
      entry.loading = false;
    });
  return entry;
}

function reversedOf(e: Entry, ctx: BaseAudioContext): AudioBuffer | null {
  if (e.rev || !e.buf) return e.rev;
  const b = e.buf;
  const r = ctx.createBuffer(b.numberOfChannels, b.length, b.sampleRate);
  for (let ch = 0; ch < b.numberOfChannels; ch++) {
    const src = b.getChannelData(ch);
    const dst = r.getChannelData(ch);
    for (let i = 0, n = src.length; i < n; i++) dst[i] = src[n - 1 - i];
  }
  e.rev = r;
  return r;
}

/** Starts decoding a clip's sound ahead of time (so it is ready when playback reaches the clip). */
export function preloadStepAudio(m: MediaItem) {
  load(audioPath(m));
}

interface Voice {
  node: AudioBufferSourceNode;
  gain: GainNode;
  key: string;
  /** clip-local time and audio-clock time when it started, and the shuttle rate it was started for */
  u0: number;
  t0: number;
  shuttle: number;
}

const voices = new Map<string, Voice>();
let touched = new Set<string>();

/** Source seconds per timeline second at clip-local time u (before the shuttle rate). */
function rateAt(c: Clip, u: number) {
  const r = speedOf(c);
  if (!hasCurve(c)) return r;
  const pts = c.speed!.curve!;
  const x = Math.min(1, Math.max(0, u / c.duration));
  return (r * curveValue(pts, x)) / curveMean(pts);
}

function stop(id: string) {
  const v = voices.get(id);
  if (!v) return;
  try {
    v.node.stop();
  } catch {
    /* not started */
  }
  v.node.disconnect();
  v.gain.disconnect();
  voices.delete(id);
}

/**
 * Keeps the clip's sound playing at clip-local time u (call every frame while it should be heard).
 * `shuttle` = transport speed (1 normal, 2/4/8 with L). Returns false while the sound isn't decoded yet.
 */
export function playStepAudio(c: Clip, m: MediaItem, u: number, gain: number, shuttle: number): boolean {
  const g = meterGraph();
  if (!g) return false;
  const e = load(audioPath(m));
  if (!e.buf) return false;
  touched.add(c.id);
  const ctx = g.ctx;
  const key = `${c.in}|${c.duration}|${JSON.stringify(c.speed ?? null)}|${shuttle}`;
  let v = voices.get(c.id);
  if (v) {
    // restart after a seek, a change to the clip, or when the audio clock and the playhead drift apart
    const expected = v.u0 + (ctx.currentTime - v.t0) * v.shuttle;
    if (v.key !== key || Math.abs(expected - u) > 0.12) {
      stop(c.id);
      v = undefined;
    }
  }
  if (!v) {
    const rev = isReverse(c);
    const buf = rev ? reversedOf(e, ctx) : e.buf;
    if (!buf) return false;
    const src = sourceTime(c, u);
    // a reversed buffer is read from the other end
    const offset = rev ? buf.duration - src : src;
    if (offset < 0 || offset >= buf.duration) return true;
    const node = ctx.createBufferSource();
    node.buffer = buf;
    const gn = ctx.createGain();
    node.connect(gn);
    gn.connect(g.master);
    const t0 = ctx.currentTime + 0.01;
    const remain = Math.max(0.01, (c.duration - u) / shuttle);
    if (hasCurve(c)) {
      // speed ramp: playbackRate automated over the rest of the clip
      const n = Math.max(2, Math.min(256, Math.ceil(remain * 20)));
      const values = new Float32Array(n);
      for (let i = 0; i < n; i++) values[i] = Math.max(0.01, rateAt(c, u + ((c.duration - u) * i) / (n - 1)) * shuttle);
      node.playbackRate.setValueAtTime(values[0], t0);
      node.playbackRate.setValueCurveAtTime(values, t0, remain);
    } else {
      node.playbackRate.value = Math.max(0.01, speedOf(c) * shuttle);
    }
    node.start(t0, offset);
    node.stop(t0 + remain);
    v = { node, gain: gn, key, u0: u, t0, shuttle };
    voices.set(c.id, v);
  }
  v.gain.gain.setTargetAtTime(Math.max(0, Math.min(4, gain)), ctx.currentTime, 0.015);
  return true;
}

/** Call once per frame after all playStepAudio calls: silences every clip that wasn't asked to play. */
export function endStepAudioFrame() {
  for (const id of [...voices.keys()]) if (!touched.has(id)) stop(id);
  touched = new Set();
}

export function stopAllStepAudio() {
  for (const id of [...voices.keys()]) stop(id);
}
