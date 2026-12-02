import type { Clip, Project } from "../types";

function srtTime(t: number) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const p = (v: number, n = 2) => String(v).padStart(n, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(ms % 1000, 3)}`;
}

/** Text clips that become subtitle cues: all tracks, or just one. */
export function subtitleClips(p: Project, trackId: string | "all"): Clip[] {
  const visible = new Set(p.tracks.filter((t) => !t.hidden).map((t) => t.id));
  return p.clips
    .filter((c) => c.type === "text" && c.text?.text.trim() && !c.disabled && visible.has(c.trackId))
    .filter((c) => trackId === "all" || c.trackId === trackId)
    .sort((a, b) => a.start - b.start);
}

/**
 * Builds .srt (or plain .txt) from text clips. With an In/Out range, cues are clipped to it and
 * re-timed so the file lines up with a range-only video export.
 */
export function buildSubtitles(clips: Clip[], format: "srt" | "txt", range?: { start: number; end: number }) {
  const r0 = range?.start ?? 0;
  const r1 = range?.end ?? Infinity;
  const cues = clips
    .map((c) => ({ start: Math.max(c.start, r0), end: Math.min(c.start + c.duration, r1), text: c.text!.text.trim() }))
    .filter((c) => c.end > c.start);
  if (format === "txt") return cues.map((c) => c.text).join("\r\n\r\n") + "\r\n";
  return (
    cues
      .map((c, i) => `${i + 1}\r\n${srtTime(c.start - r0)} --> ${srtTime(c.end - r0)}\r\n${c.text.replace(/\n/g, "\r\n")}\r\n`)
      .join("\r\n") + "\r\n"
  );
}
