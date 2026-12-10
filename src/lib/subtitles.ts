import type { Clip, Project } from "../types";

export type SubtitleExportFormat = "srt" | "lrc" | "ass" | "txt";

function srtTime(t: number) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const p = (v: number, n = 2) => String(v).padStart(n, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(ms % 1000, 3)}`;
}

function lrcTime(t: number) {
  const cs = Math.max(0, Math.round(t * 100));
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  const p = (v: number) => String(v).padStart(2, "0");
  return `${p(m)}:${p(s)}.${p(c)}`;
}

function assTime(t: number) {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360_000);
  const m = Math.floor((cs % 360_000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  const p = (v: number) => String(v).padStart(2, "0");
  return `${h}:${p(m)}:${p(s)}.${p(c)}`;
}

function toAssColor(hex: string, alpha = 1) {
  const clean = hex.replace("#", "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.padEnd(6, "0");
  const rr = full.slice(0, 2).toUpperCase();
  const gg = full.slice(2, 4).toUpperCase();
  const bb = full.slice(4, 6).toUpperCase();
  const aa = Math.round((1 - Math.max(0, Math.min(1, alpha))) * 255)
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
  return `&H${aa}${bb}${gg}${rr}`;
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
 * Builds .srt, .lrc, .ass, or plain .txt from text clips. With an In/Out range, cues are clipped to it and
 * re-timed so the file lines up with a range-only video export.
 */
export function buildSubtitles(
  clips: Clip[],
  format: SubtitleExportFormat,
  range?: { start: number; end: number },
  project?: Pick<Project, "name" | "width" | "height">,
) {
  const r0 = range?.start ?? 0;
  const r1 = range?.end ?? Infinity;
  const cues = clips
    .map((c) => ({
      start: Math.max(c.start, r0),
      end: Math.min(c.start + c.duration, r1),
      text: c.text!.text.trim(),
      clip: c,
    }))
    .filter((c) => c.end > c.start);

  if (format === "txt") return cues.map((c) => c.text).join("\r\n\r\n") + "\r\n";

  if (format === "lrc") {
    const out: string[] = [];
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      out.push(`[${lrcTime(c.start - r0)}]${c.text.replace(/\n+/g, " / ")}`);
      const next = cues[i + 1];
      if (!next || next.start - c.end > 0.2) {
        out.push(`[${lrcTime(c.end - r0)}]`);
      }
    }
    return out.join("\r\n") + "\r\n";
  }

  if (format === "ass") {
    const w = project?.width ?? 1920;
    const h = project?.height ?? 1080;
    const first = cues[0]?.clip.text;
    const header = [
      "[Script Info]",
      `Title: ${project?.name ?? "EZ EDIT"}`,
      "ScriptType: v4.00+",
      `PlayResX: ${w}`,
      `PlayResY: ${h}`,
      "ScaledBorderAndShadow: yes",
      "",
      "[V4+ Styles]",
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
      `Style: Default,${first?.fontFamily ?? "Malgun Gothic"},${Math.round((first?.fontSize ?? 64) / 0.85)},${toAssColor(first?.color ?? "#ffffff")},${toAssColor("#ff0000")},${toAssColor(first?.strokeColor ?? "#000000")},${toAssColor(first?.bgColor ?? "#000000", first?.bgEnabled ? first.bgOpacity : (first?.shadowOpacity ?? 0.6))},${first?.bold ? -1 : 0},${first?.italic ? -1 : 0},0,0,100,100,${first?.letterSpacing ?? 0},0,${first?.bgEnabled ? 3 : 1},${first?.strokeWidth ?? 4},${first?.shadowEnabled ? (first.shadowDistance ?? 4) : 0},2,20,20,40,1`,
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ];
    const events = cues.map((c) => {
      const t = c.clip.text!;
      const tr = c.clip.transform;
      const tags: string[] = [];
      if (first) {
        if (t.fontFamily !== first.fontFamily) tags.push(`\\fn${t.fontFamily}`);
        if (Math.round(t.fontSize) !== Math.round(first.fontSize)) tags.push(`\\fs${Math.round(t.fontSize / 0.85)}`);
        if (t.color.toLowerCase() !== first.color.toLowerCase()) tags.push(`\\1c${toAssColor(t.color, 1).replace(/^&H00/, "&H")}&`);
      }
      if (tr.x !== 0 || Math.abs(tr.y - (h / 2 - h * 0.12)) > 2) {
        const px = Math.round(w / 2 + tr.x);
        const py = Math.round(h / 2 + tr.y);
        tags.push(`\\an5\\pos(${px},${py})`);
      }
      const prefix = tags.length ? `{${tags.join("")}}` : "";
      const body = c.text.replace(/\n/g, "\\N");
      return `Dialogue: 0,${assTime(c.start - r0)},${assTime(c.end - r0)},Default,,0,0,0,,${prefix}${body}`;
    });
    return [...header, ...events].join("\r\n") + "\r\n";
  }

  return (
    cues
      .map((c, i) => `${i + 1}\r\n${srtTime(c.start - r0)} --> ${srtTime(c.end - r0)}\r\n${c.text.replace(/\n/g, "\r\n")}\r\n`)
      .join("\r\n") + "\r\n"
  );
}
