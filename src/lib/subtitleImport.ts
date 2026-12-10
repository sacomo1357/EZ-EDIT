import type { Project, TextAlign, TextProps } from "../types";
import { subtitleText } from "./project";
import { parseSrt, type Cue } from "./srt";
import { _t } from "./i18n";

export type SubtitleFormat = "srt" | "lrc" | "ass";

export interface AssStyle {
  name: string;
  fontName: string;
  fontSize: number;
  primaryColor: string;
  primaryAlpha: number;
  outlineColor: string;
  outlineAlpha: number;
  backColor: string;
  backAlpha: number;
  bold: boolean;
  italic: boolean;
  borderStyle: number;
  outline: number;
  shadow: number;
  alignment: number;
  marginL: number;
  marginR: number;
  marginV: number;
}

export interface ParsedAssCue {
  start: number;
  end: number;
  text: string;
  styleName: string;
  marginL: number;
  marginR: number;
  marginV: number;
  pos?: { x: number; y: number };
  an?: number;
  bold?: boolean;
  italic?: boolean;
  fontName?: string;
  fontSize?: number;
  color?: string;
  strokeColor?: string;
  strokeWidth?: number;
}

export interface ParsedLrcEntry {
  /** timestamp in seconds (before user sync offset) */
  time: number;
  /** empty string marks an explicit clear / instrumental break */
  text: string;
}

export interface ParsedSubtitleFile {
  format: SubtitleFormat;
  fileName: string;
  playResX: number;
  playResY: number;
  assStyles: Record<string, AssStyle>;
  assStyleOrder: string[];
  assCues: ParsedAssCue[];
  lrcMeta: {
    title?: string;
    artist?: string;
    album?: string;
    offsetMs: number;
  };
  lrcEntries: ParsedLrcEntry[];
  srtCues: Cue[];
}

export interface AssStyleCustom {
  enabled: boolean;
  fontFamily?: string;
  fontSize?: number;
  color?: string;
  strokeColor?: string;
  strokeWidth?: number;
  align?: TextAlign;
  posPreset?: "ass" | "bottom" | "center" | "top";
}

export interface SubtitleImportOptions {
  /** where clips are placed */
  trackMode: "new" | "existing" | "byStyle";
  trackId: string;
  trackName: string;
  /** LRC timing & parsing */
  lrcEndMode: "next" | "fixed";
  lrcMaxDur: number;
  lrcLastDur: number;
  lrcFixedDur: number;
  lrcOffsetMs: number;
  lrcMergeSameTime: boolean;
  lrcStripKaraoke: boolean;
  /** ASS styling & filtering */
  assStyleMode: "preserve" | "custom";
  assKeepPos: boolean;
  assStyles: Record<string, AssStyleCustom>;
  /** Shared/custom placement & style */
  posPreset: "auto" | "bottom" | "center" | "top";
  yOffset: number;
  style: TextProps;
}

export interface ResolvedSubtitleClip {
  start: number;
  duration: number;
  text: TextProps;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  trackGroup?: string;
  name: string;
}

/* ---------- ASS color / time / tag helpers ---------- */

function parseAssColor(raw: string): { hex: string; alpha: number } {
  const clean = raw.trim().replace(/^&?H/i, "").replace(/&$/, "");
  const padded = clean.padStart(clean.length > 6 ? 8 : 6, "0");
  if (padded.length >= 8) {
    const aa = parseInt(padded.slice(0, 2), 16) || 0;
    const bb = padded.slice(2, 4);
    const gg = padded.slice(4, 6);
    const rr = padded.slice(6, 8);
    return { hex: `#${rr}${gg}${bb}`.toLowerCase(), alpha: Math.max(0, Math.min(1, 1 - aa / 255)) };
  }
  const bb = padded.slice(0, 2);
  const gg = padded.slice(2, 4);
  const rr = padded.slice(4, 6);
  return { hex: `#${rr}${gg}${bb}`.toLowerCase(), alpha: 1 };
}

function parseAssTime(raw: string): number {
  const m = raw.trim().match(/(\d+):(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?/);
  if (!m) return NaN;
  const frac = m[4] ? +m[4].padEnd(3, "0").slice(0, 3) / 1000 : 0;
  return +m[1] * 3600 + +m[2] * 60 + +m[3] + frac;
}

function splitLimited(line: string, count: number): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < count - 1; i++) {
    const idx = line.indexOf(",", start);
    if (idx < 0) break;
    out.push(line.slice(start, idx));
    start = idx + 1;
  }
  out.push(line.slice(start));
  return out;
}

function defaultAssStyle(name = "Default"): AssStyle {
  return {
    name,
    fontName: "Malgun Gothic",
    fontSize: 48,
    primaryColor: "#ffffff",
    primaryAlpha: 1,
    outlineColor: "#000000",
    outlineAlpha: 1,
    backColor: "#000000",
    backAlpha: 0.6,
    bold: false,
    italic: false,
    borderStyle: 1,
    outline: 2,
    shadow: 0,
    alignment: 2,
    marginL: 10,
    marginR: 10,
    marginV: 24,
  };
}

function parseAss(src: string, fileName: string): ParsedSubtitleFile {
  const lines = src.replace(/\r/g, "").split("\n");
  let section = "";
  let playResX = 0;
  let playResY = 0;
  let styleCols: string[] = [];
  let eventCols: string[] = [];
  const assStyles: Record<string, AssStyle> = {};
  const assStyleOrder: string[] = [];
  const assCues: ParsedAssCue[] = [];
  const isSsa = fileName.toLowerCase().endsWith(".ssa");

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";")) continue;
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) {
      section = sec[1].trim().toLowerCase();
      continue;
    }
    if (section === "script info") {
      const m = line.match(/^([^:]+):\s*(.*)$/);
      if (!m) continue;
      const key = m[1].trim().toLowerCase();
      const val = m[2].trim();
      if (key === "playresx") playResX = parseInt(val, 10) || playResX;
      else if (key === "playresy") playResY = parseInt(val, 10) || playResY;
      continue;
    }
    if (section === "v4+ styles" || section === "v4 styles") {
      if (/^format:/i.test(line)) {
        styleCols = line
          .replace(/^format:\s*/i, "")
          .split(",")
          .map((c) => c.trim().toLowerCase());
      } else if (/^style:/i.test(line)) {
        const vals = line.replace(/^style:\s*/i, "").split(",").map((v) => v.trim());
        const get = (k: string) => {
          const i = styleCols.indexOf(k);
          return i >= 0 ? vals[i] ?? "" : "";
        };
        const name = get("name") || "Default";
        const pri = get("primarycolour") ? parseAssColor(get("primarycolour")) : { hex: "#ffffff", alpha: 1 };
        const outC = get("outlinecolour") ? parseAssColor(get("outlinecolour")) : { hex: "#000000", alpha: 1 };
        const backRaw = get("backcolour") || get("tertiarycolour");
        const backC = backRaw ? parseAssColor(backRaw) : { hex: "#000000", alpha: 0.6 };
        let alignment = parseInt(get("alignment"), 10) || 2;
        // SSA v4 used 1/2/3 bottom, 5/6/7 top, 9/10/11 mid instead of numpad 1..9
        if (isSsa || section === "v4 styles") {
          const map: Record<number, number> = { 1: 1, 2: 2, 3: 3, 5: 7, 6: 8, 7: 9, 9: 4, 10: 5, 11: 6 };
          alignment = map[alignment] ?? 2;
        }
        const st: AssStyle = {
          name,
          fontName: get("fontname") || "Malgun Gothic",
          fontSize: Math.max(8, parseFloat(get("fontsize")) || 48),
          primaryColor: pri.hex,
          primaryAlpha: pri.alpha,
          outlineColor: outC.hex,
          outlineAlpha: outC.alpha,
          backColor: backC.hex,
          backAlpha: backC.alpha,
          bold: Number(get("bold")) !== 0,
          italic: Number(get("italic")) !== 0,
          borderStyle: parseInt(get("borderstyle"), 10) || 1,
          outline: Math.max(0, parseFloat(get("outline")) || 0),
          shadow: Math.max(0, parseFloat(get("shadow")) || 0),
          alignment,
          marginL: parseInt(get("marginl"), 10) || 10,
          marginR: parseInt(get("marginr"), 10) || 10,
          marginV: parseInt(get("marginv"), 10) || 20,
        };
        assStyles[name] = st;
        if (!assStyleOrder.includes(name)) assStyleOrder.push(name);
      }
      continue;
    }
    if (section === "events") {
      if (/^format:/i.test(line)) {
        eventCols = line
          .replace(/^format:\s*/i, "")
          .split(",")
          .map((c) => c.trim().toLowerCase());
      } else if (/^dialogue:/i.test(line)) {
        const body = line.replace(/^dialogue:\s*/i, "");
        const cols = eventCols.length ? eventCols : ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"];
        const vals = splitLimited(body, cols.length);
        const get = (k: string) => {
          const i = cols.indexOf(k);
          return i >= 0 ? (vals[i] ?? "").trim() : "";
        };
        const start = parseAssTime(get("start"));
        const end = parseAssTime(get("end"));
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

        const styleName = get("style") || "Default";
        const rawText = get("text");
        // Skip vector drawing lines ({\p1}..{\p0})
        if (/\{\\[^}]*\\p[1-9][^}]*\}/.test(rawText)) continue;

        const cue: ParsedAssCue = {
          start,
          end,
          text: "",
          styleName,
          marginL: parseInt(get("marginl"), 10) || 0,
          marginR: parseInt(get("marginr"), 10) || 0,
          marginV: parseInt(get("marginv"), 10) || 0,
        };

        // Extract top-level inline override tags before stripping
        for (const match of rawText.matchAll(/\{([^}]*)\}/g)) {
          const tags = match[1];
          const anM = tags.match(/\\an([1-9])/);
          if (anM) cue.an = parseInt(anM[1], 10);
          const posM = tags.match(/\\pos\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*\)/);
          if (posM) cue.pos = { x: parseFloat(posM[1]), y: parseFloat(posM[2]) };
          const fnM = tags.match(/\\fn([^\\}]+)/);
          if (fnM && fnM[1].trim()) cue.fontName = fnM[1].trim();
          const fsM = tags.match(/\\fs(\d+(?:\.\d+)?)/);
          if (fsM) cue.fontSize = parseFloat(fsM[1]);
          const bM = tags.match(/\\b([01])/);
          if (bM) cue.bold = bM[1] === "1";
          const iM = tags.match(/\\i([01])/);
          if (iM) cue.italic = iM[1] === "1";
          const cM = tags.match(/\\1?c&H([0-9a-fA-F]{6,8})&?/);
          if (cM) cue.color = parseAssColor(cM[1]).hex;
          const ocM = tags.match(/\\3c&H([0-9a-fA-F]{6,8})&?/);
          if (ocM) cue.strokeColor = parseAssColor(ocM[1]).hex;
          const bordM = tags.match(/\\bord(\d+(?:\.\d+)?)/);
          if (bordM) cue.strokeWidth = parseFloat(bordM[1]);
        }

        const clean = rawText
          .replace(/\{[^}]*\}/g, "")
          .replace(/\\N/g, "\n")
          .replace(/\\n/g, "\n")
          .replace(/\\h/g, " ")
          .trim();
        if (!clean) continue;
        cue.text = clean;
        assCues.push(cue);
        if (!assStyles[styleName]) {
          assStyles[styleName] = defaultAssStyle(styleName);
          if (!assStyleOrder.includes(styleName)) assStyleOrder.push(styleName);
        }
      }
    }
  }

  assCues.sort((a, b) => a.start - b.start);
  return {
    format: "ass",
    fileName,
    playResX: playResX || 1280,
    playResY: playResY || 720,
    assStyles,
    assStyleOrder,
    assCues,
    lrcMeta: { offsetMs: 0 },
    lrcEntries: [],
    srtCues: [],
  };
}

/* ---------- LRC parser ---------- */

function parseLrcTs(tag: string): number {
  const m = tag.match(/(\d+):(\d{1,2})(?:[.:](\d{1,3}))?/);
  if (!m) return NaN;
  const min = +m[1];
  const sec = +m[2];
  let frac = 0;
  if (m[3]) {
    frac = +m[3] / Math.pow(10, m[3].length);
  }
  return min * 60 + sec + frac;
}

function parseLrc(src: string, fileName: string): ParsedSubtitleFile {
  const lines = src.replace(/\r/g, "").split("\n");
  const lrcMeta: ParsedSubtitleFile["lrcMeta"] = { offsetMs: 0 };
  const entries: ParsedLrcEntry[] = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    // Metadata tag (no digits before colon)
    const meta = line.match(/^\[(ti|ar|al|offset):([^\]]*)\]$/i);
    if (meta) {
      const k = meta[1].toLowerCase();
      const v = meta[2].trim();
      if (k === "ti" && v) lrcMeta.title = v;
      else if (k === "ar" && v) lrcMeta.artist = v;
      else if (k === "al" && v) lrcMeta.album = v;
      else if (k === "offset") lrcMeta.offsetMs = parseInt(v, 10) || 0;
      continue;
    }

    const tsRegex = /\[(\d+:\d{1,2}(?:[.:]\d{1,3})?)\]/g;
    const times: number[] = [];
    let lastEnd = 0;
    for (const m of line.matchAll(tsRegex)) {
      const t = parseLrcTs(m[1]);
      if (Number.isFinite(t)) times.push(t);
      lastEnd = (m.index ?? 0) + m[0].length;
    }
    if (!times.length) continue;

    // Text after the last timestamp (or between/around timestamps if someone placed text first, though standard is after)
    const text = line.slice(lastEnd).replace(tsRegex, "").trim();
    for (const t of times) entries.push({ time: t, text });
  }

  entries.sort((a, b) => a.time - b.time);
  return {
    format: "lrc",
    fileName,
    playResX: 1920,
    playResY: 1080,
    assStyles: {},
    assStyleOrder: [],
    assCues: [],
    lrcMeta,
    lrcEntries: entries,
    srtCues: [],
  };
}

export function parseSubtitleFile(src: string, fileName: string): ParsedSubtitleFile {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "srt";
  if (ext === "lrc") return parseLrc(src, fileName);
  if (ext === "ass" || ext === "ssa") return parseAss(src, fileName);
  return {
    format: "srt",
    fileName,
    playResX: 1920,
    playResY: 1080,
    assStyles: {},
    assStyleOrder: [],
    assCues: [],
    lrcMeta: { offsetMs: 0 },
    lrcEntries: [],
    srtCues: parseSrt(src),
  };
}

/* ---------- Options & clip builder ---------- */

export function defaultSubtitleImportOptions(parsed: ParsedSubtitleFile, defaultFont: string): SubtitleImportOptions {
  const assStyles: Record<string, AssStyleCustom> = {};
  for (const name of parsed.assStyleOrder) {
    assStyles[name] = { enabled: true };
  }
  const titleName = parsed.lrcMeta.title ? _t("자막 · {0}", parsed.lrcMeta.title) : _t("자막");
  return {
    trackMode: "new",
    trackId: "",
    trackName: titleName,
    lrcEndMode: "next",
    lrcMaxDur: 8,
    lrcLastDur: 4,
    lrcFixedDur: 3,
    lrcOffsetMs: parsed.lrcMeta.offsetMs || 0,
    lrcMergeSameTime: true,
    lrcStripKaraoke: true,
    assStyleMode: "preserve",
    assKeepPos: true,
    assStyles,
    posPreset: parsed.format === "ass" ? "auto" : "bottom",
    yOffset: 0,
    style: subtitleText("", defaultFont),
  };
}

function posFromPreset(p: Project, preset: "bottom" | "center" | "top", yOffset: number) {
  const baseY =
    preset === "top"
      ? -p.height / 2 + p.height * 0.12
      : preset === "center"
        ? 0
        : p.height / 2 - p.height * 0.12;
  return { x: 0, y: Math.round(baseY + yOffset), anchorX: 0.5, anchorY: 0.5 };
}

function cleanLrcText(text: string, stripKaraoke: boolean) {
  return (stripKaraoke ? text.replace(/<\d+:\d{1,2}(?:[.:]\d{1,3})?>/g, "") : text).trim();
}

export function buildLrcCues(parsed: ParsedSubtitleFile, opts: SubtitleImportOptions): Cue[] {
  const shift = opts.lrcOffsetMs / 1000;
  const rows: { time: number; text: string }[] = [];
  for (const e of parsed.lrcEntries) {
    const time = Math.max(0, e.time + shift);
    const text = cleanLrcText(e.text, opts.lrcStripKaraoke);
    if (opts.lrcMergeSameTime && text && rows.length && rows[rows.length - 1].text && Math.abs(rows[rows.length - 1].time - time) <= 0.025) {
      rows[rows.length - 1].text += `\n${text}`;
    } else {
      rows.push({ time, text });
    }
  }

  const cues: Cue[] = [];
  for (let i = 0; i < rows.length; i++) {
    const cur = rows[i];
    if (!cur.text) continue; // clearing timestamp only cuts off the previous lyric
    const next = rows[i + 1];
    let end: number;
    if (opts.lrcEndMode === "fixed") {
      end = cur.time + Math.max(0.2, opts.lrcFixedDur);
      if (next && next.time > cur.time + 0.05) end = Math.min(end, next.time);
    } else if (next) {
      end = Math.min(cur.time + Math.max(0.5, opts.lrcMaxDur), Math.max(cur.time + 0.2, next.time));
    } else {
      end = cur.time + Math.max(0.5, opts.lrcLastDur);
    }
    if (end > cur.time + 0.05) cues.push({ start: cur.time, end, text: cur.text });
  }
  return cues;
}

function assAnchor(an: number): { align: TextAlign; anchorX: number; anchorY: number; h: -1 | 0 | 1; v: -1 | 0 | 1 } {
  const col = (an - 1) % 3; // 0=left, 1=center, 2=right
  const row = Math.floor((an - 1) / 3); // 0=bottom, 1=middle, 2=top
  return {
    align: col === 0 ? "left" : col === 2 ? "right" : "center",
    anchorX: col === 0 ? 0 : col === 2 ? 1 : 0.5,
    anchorY: row === 0 ? 1 : row === 2 ? 0 : 0.5,
    h: (col - 1) as -1 | 0 | 1,
    v: row === 0 ? 1 : row === 2 ? -1 : 0,
  };
}

export function resolveSubtitleClips(
  parsed: ParsedSubtitleFile,
  opts: SubtitleImportOptions,
  project: Project,
  fonts: string[],
): ResolvedSubtitleClip[] {
  const fontMatch = (wanted: string) => {
    const exact = fonts.find((f) => f.toLowerCase() === wanted.toLowerCase());
    return exact ?? wanted;
  };

  if (parsed.format === "ass") {
    const kx = project.width / Math.max(1, parsed.playResX);
    const ky = project.height / Math.max(1, parsed.playResY);
    const out: ResolvedSubtitleClip[] = [];

    for (const cue of parsed.assCues) {
      const ov = opts.assStyles[cue.styleName];
      if (ov && !ov.enabled) continue;
      const st = parsed.assStyles[cue.styleName] ?? defaultAssStyle(cue.styleName);
      const customMode = opts.assStyleMode === "custom";
      const an = cue.an ?? st.alignment;
      const anc = assAnchor(an);

      let textProps: TextProps;
      if (customMode) {
        textProps = { ...opts.style, text: cue.text };
      } else {
        const fontSize = Math.round(Math.max(12, Math.min(300, (ov?.fontSize ?? (cue.fontSize ?? st.fontSize) * ky * 0.85))));
        const strokeW = ov?.strokeWidth ?? Math.round((cue.strokeWidth ?? st.outline) * ky * 10) / 10;
        const boxMode = st.borderStyle === 3;
        textProps = {
          ...opts.style,
          text: cue.text,
          fontFamily: fontMatch(ov?.fontFamily || cue.fontName || st.fontName),
          fontSize,
          color: ov?.color ?? cue.color ?? st.primaryColor,
          align: ov?.align ?? anc.align,
          bold: cue.bold ?? st.bold,
          italic: cue.italic ?? st.italic,
          strokeColor: ov?.strokeColor ?? cue.strokeColor ?? st.outlineColor,
          strokeWidth: boxMode ? 0 : Math.max(0, strokeW),
          bgEnabled: boxMode,
          bgColor: st.backColor,
          bgOpacity: st.backAlpha,
          bgPadding: Math.max(8, Math.round(st.outline * ky * 2)),
          bgRadius: 8,
          shadowEnabled: !boxMode && st.shadow > 0,
          shadowColor: st.backColor,
          shadowOpacity: st.backAlpha,
          shadowDistance: Math.round(st.shadow * ky),
          shadowBlur: Math.round(st.shadow * ky),
        };
      }

      const effPreset = ov?.posPreset && ov.posPreset !== "ass" ? ov.posPreset : opts.posPreset;
      let x = 0;
      let y = 0;
      let anchorX = 0.5;
      let anchorY = 0.5;

      if (!customMode && opts.assKeepPos && effPreset === "auto") {
        anchorX = anc.anchorX;
        anchorY = anc.anchorY;
        if (cue.pos) {
          x = Math.round(cue.pos.x * kx - project.width / 2);
          y = Math.round(cue.pos.y * ky - project.height / 2);
        } else {
          const ml = (cue.marginL || st.marginL) * kx;
          const mr = (cue.marginR || st.marginR) * kx;
          const mv = (cue.marginV || st.marginV) * ky;
          x = anc.h < 0 ? Math.round(-project.width / 2 + ml) : anc.h > 0 ? Math.round(project.width / 2 - mr) : 0;
          y = anc.v > 0 ? Math.round(project.height / 2 - mv) : anc.v < 0 ? Math.round(-project.height / 2 + mv) : 0;
        }
        y += opts.yOffset;
      } else {
        const pos = posFromPreset(project, effPreset === "auto" ? "bottom" : effPreset, opts.yOffset);
        x = pos.x;
        y = pos.y;
      }

      out.push({
        start: cue.start,
        duration: cue.end - cue.start,
        text: textProps,
        x,
        y,
        anchorX,
        anchorY,
        trackGroup: cue.styleName,
        name: cue.text.split("\n")[0].slice(0, 24),
      });
    }
    return out;
  }

  const cues = parsed.format === "lrc" ? buildLrcCues(parsed, opts) : parsed.srtCues;
  const preset = opts.posPreset === "auto" ? "bottom" : opts.posPreset;
  const pos = posFromPreset(project, preset, opts.yOffset);
  return cues.map((cue) => ({
    start: cue.start,
    duration: cue.end - cue.start,
    text: { ...opts.style, text: cue.text },
    x: pos.x,
    y: pos.y,
    anchorX: pos.anchorX,
    anchorY: pos.anchorY,
    name: cue.text.split("\n")[0].slice(0, 24),
  }));
}
