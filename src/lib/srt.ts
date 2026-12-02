export interface Cue {
  start: number;
  end: number;
  text: string;
}

function parseTs(s: string) {
  const m = s.trim().match(/(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})/);
  if (!m) return NaN;
  return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, "0") / 1000;
}

/** Parses SubRip (.srt). Tolerates missing indices, CRLF and basic HTML tags. */
export function parseSrt(src: string): Cue[] {
  const blocks = src.replace(/\r/g, "").split(/\n\s*\n/);
  const cues: Cue[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    const idx = lines.findIndex((l) => l.includes("-->"));
    if (idx < 0) continue;
    const [a, b] = lines[idx].split("-->");
    const start = parseTs(a);
    const end = parseTs(b);
    if (!isFinite(start) || !isFinite(end) || end <= start) continue;
    const text = lines
      .slice(idx + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .replace(/\{\\[^}]*\}/g, "")
      .trim();
    if (text) cues.push({ start, end, text });
  }
  return cues.sort((x, y) => x.start - y.start);
}
