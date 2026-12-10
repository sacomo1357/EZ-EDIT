import { useEffect, useState } from "react";
import { backend, inTauri } from "./backend";

/** Waveform summaries (one byte per 1/50 s, 0–255) keyed by media path. */
export const PEAKS_PER_SEC = 50;

const cache = new Map<string, Uint8Array | null>();
const pending = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

export function peekPeaks(path: string): Uint8Array | null | undefined {
  return cache.get(path);
}

/** Starts loading the peaks of `path` once; resolves when they are cached. */
export function loadPeaks(path: string): Promise<void> {
  if (!inTauri || cache.has(path)) return Promise.resolve();
  let p = pending.get(path);
  if (!p) {
    p = backend
      .peaks(path)
      .then((a) => void cache.set(path, a.length ? Uint8Array.from(a) : null))
      .catch(() => void cache.set(path, null))
      .finally(() => {
        pending.delete(path);
        listeners.forEach((l) => l());
      });
    pending.set(path, p);
  }
  return p;
}

/** Peaks of a media file; `undefined` while loading, `null` when it has no audio. Triggers loading. */
export function usePeaks(path: string | undefined, enabled = true) {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!path || !enabled) return;
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    loadPeaks(path);
    return () => void listeners.delete(l);
  }, [path, enabled]);
  return path && enabled ? cache.get(path) : undefined;
}

/**
 * Draws a mirrored waveform for source time [from, from+span] into the canvas (device pixels).
 * `gain` is a linear volume multiplier. Quiet audio is boosted slightly so it stays readable.
 */
export function drawWaveform(
  canvas: HTMLCanvasElement,
  peaks: Uint8Array,
  from: number,
  span: number,
  opts: { color: string; gain?: number; mirror?: boolean; reverse?: boolean },
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (w < 1 || h < 1 || span <= 0) return;
  ctx.fillStyle = opts.color;
  const gain = opts.gain ?? 1;
  const mid = opts.mirror === false ? h : h / 2;
  const amp = opts.mirror === false ? h : h / 2;
  for (let x = 0; x < w; x++) {
    const f0 = x / w;
    const f1 = (x + 1) / w;
    const a = opts.reverse ? 1 - f1 : f0;
    const b = opts.reverse ? 1 - f0 : f1;
    const i0 = Math.max(0, Math.floor((from + a * span) * PEAKS_PER_SEC));
    const i1 = Math.min(peaks.length - 1, Math.max(i0, Math.floor((from + b * span) * PEAKS_PER_SEC)));
    let m = 0;
    for (let i = i0; i <= i1 && i < peaks.length; i++) if (peaks[i] > m) m = peaks[i];
    const v = Math.min(1, (m / 255) ** 0.8 * gain);
    const bar = Math.max(1, v * amp);
    if (opts.mirror === false) ctx.fillRect(x, mid - bar, 1, bar);
    else ctx.fillRect(x, mid - bar, 1, bar * 2);
  }
}
